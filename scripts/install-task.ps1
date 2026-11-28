param(
    [switch]$Uninstall,
    [switch]$StartNow
)

$ErrorActionPreference = "Stop"
$TaskName = "MagangHubLogbookBot"
$ProjectDir = Split-Path -Parent $PSScriptRoot
$EntryScript = Join-Path $ProjectDir "dist\index.js"
$RunnerScript = Join-Path $ProjectDir "scripts\run-bot.ps1"
$PidFile = Join-Path $ProjectDir "data\bot.pid"
$StartupDir = [Environment]::GetFolderPath("Startup")
$StartupLauncher = Join-Path $StartupDir "$TaskName.vbs"

function Stop-RunningBot {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (Test-Path $PidFile) {
        $SavedPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($SavedPid -and ($SavedPid -match '^\d+$')) {
            Get-CimInstance Win32_Process -Filter "ParentProcessId = $SavedPid" -ErrorAction SilentlyContinue |
                ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
            Stop-Process -Id ([int]$SavedPid) -Force -ErrorAction SilentlyContinue
        }
        Remove-Item -Force -ErrorAction SilentlyContinue $PidFile
    }
    # Also terminate any orphaned node.exe running this project's dist/index.js
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*maganghub-logbook-bot*dist*index.js*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Uninstall) {
    Stop-RunningBot
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Force -ErrorAction SilentlyContinue $StartupLauncher
    Write-Host "Auto-start for '$TaskName' removed and running bot stopped." -ForegroundColor Yellow
    exit 0
}

if (-not (Test-Path $EntryScript)) {
    Write-Error "Compiled entry file not found at '$EntryScript'. Run 'npm.cmd run build' first."
}

$CurrentUser = "$env:USERDOMAIN\$env:USERNAME"
$InstalledVia = ""

# 1. Try Windows Task Scheduler (per-user logon trigger) first
try {
    $Action = New-ScheduledTaskAction `
        -Execute "powershell.exe" `
        -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$RunnerScript`"" `
        -WorkingDirectory $ProjectDir

    $Trigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser

    $Settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 5) `
        -ExecutionTimeLimit (New-TimeSpan -Days 365)

    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $Action `
        -Trigger $Trigger `
        -Settings $Settings `
        -Description "Checks Monev MagangHub logbook at 17:00 WIB (Mon-Fri) and runs Telegram AI Logbook Assistant." `
        -Force | Out-Null

    $InstalledVia = "TaskScheduler"
    Write-Host "Registered Windows Scheduled Task '$TaskName'!" -ForegroundColor Green
} catch {
    # 2. Fallback: Windows User Startup Folder (requires zero Admin privileges, runs completely hidden)
    $VbsContent = @"
Set WshShell = CreateObject("WScript.Shell")
WshShell.Run "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$RunnerScript""", 0, False
"@
    Set-Content -Path $StartupLauncher -Value $VbsContent -Encoding ascii
    $InstalledVia = "StartupFolder"
    Write-Host "Installed Windows Startup launcher at: $StartupLauncher" -ForegroundColor Green
}

if ($StartNow) {
    Stop-RunningBot
    if ($InstalledVia -eq "TaskScheduler") {
        Start-ScheduledTask -TaskName $TaskName
    } else {
        Start-Process -FilePath "wscript.exe" -ArgumentList "`"$StartupLauncher`""
    }
    Write-Host "Started '$TaskName' in background!" -ForegroundColor Cyan
}

Write-Host "Logs:      $(Join-Path $ProjectDir 'data\bot.log')"
Write-Host "Uninstall: powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -Uninstall"
