$ErrorActionPreference = "Continue"
$ProjectDir = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $ProjectDir "data"
$LogFile = Join-Path $DataDir "bot.log"
$PidFile = Join-Path $DataDir "bot.pid"
$EntryScript = Join-Path $ProjectDir "dist\index.js"
$NodeExe = (Get-Command node.exe -ErrorAction Stop).Source

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Set-Location $ProjectDir

# Prevent duplicate instances if already running
if (Test-Path $PidFile) {
    $ExistingPid = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($ExistingPid -and ($ExistingPid -match '^\d+$')) {
        $Running = Get-Process -Id ([int]$ExistingPid) -ErrorAction SilentlyContinue
        if ($Running) {
            exit 0
        }
    }
}

$PID | Set-Content -Path $PidFile -Encoding ascii

try {
    $MaxRestarts = 5
    $Attempt = 0
    while ($Attempt -le $MaxRestarts) {
        $Attempt++
        $Timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Add-Content -Path $LogFile -Value "=== [$Timestamp] Starting MagangHubLogbookBot (attempt $Attempt) ==="

        & $NodeExe $EntryScript *>> $LogFile
        $Code = $LASTEXITCODE

        if ($Code -eq 0) {
            break
        }

        $EndTime = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Add-Content -Path $LogFile -Value "=== [$EndTime] Exited with code $Code; restarting in 10s ==="
        Start-Sleep -Seconds 10
    }
} finally {
    Remove-Item -Force -ErrorAction SilentlyContinue $PidFile
}
