$ErrorActionPreference = 'SilentlyContinue'

$proxyUrl = 'http://localhost:18899'
$statusUrl = 'http://127.0.0.1:18899/_companion/status'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$companionScript = Join-Path $scriptDir 'yuejian-pc-companion.mjs'

function Test-CompanionRunning {
    try {
        $resp = Invoke-RestMethod -Uri $statusUrl -Method Get -TimeoutSec 1
        return ($resp.app -eq 'YueJianCompanion')
    } catch {
        return $false
    }
}

if (-not (Test-CompanionRunning)) {
    $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $nodeExe) {
        $nodeExe = 'C:\Program Files\nodejs\node.exe'
    }
    if (Test-Path $nodeExe) {
        Start-Process -FilePath $nodeExe -ArgumentList "`"$companionScript`"" -WorkingDirectory $scriptDir -WindowStyle Hidden
        for ($i = 0; $i -lt 10; $i++) {
            Start-Sleep -Milliseconds 250
            if (Test-CompanionRunning) {
                break
            }
        }
    }
}

Start-Process $proxyUrl
