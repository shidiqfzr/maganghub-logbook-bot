param(
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$TaskName = "MagangHubLogbookBot"
$ProjectDir = Split-Path -Parent $PSScriptRoot
$EntryScript = Join-Path $ProjectDir "dist\index.js"
$NodeExe = (Get-Command node.exe -ErrorAction Stop).Source

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Task '$TaskName' removed from Windows Task Scheduler." -ForegroundColor Yellow
    exit 0
}

if (-not (Test-Path $EntryScript)) {
    Write-Error "Compiled entry file not found at '$EntryScript'. Run 'npm.cmd run build' first."
}

$Action = New-ScheduledTaskAction `
    -Execute $NodeExe `
    -Argument "`"$EntryScript`"" `
    -WorkingDirectory $ProjectDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn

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

Write-Host "Registered Windows Scheduled Task '$TaskName'!" -ForegroundColor Green
Write-Host "It will start automatically every time you log in to Windows."
Write-Host "To start it right now: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "To remove it later:    .\scripts\install-task.ps1 -Uninstall"
