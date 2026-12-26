$ErrorActionPreference = 'SilentlyContinue'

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

if (Test-CompanionRunning) {
    exit 0
}

$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) {
    $nodeExe = 'C:\Program Files\nodejs\node.exe'
}
if (-not (Test-Path $nodeExe)) {
    exit 1
}

Start-Process -FilePath $nodeExe -ArgumentList "`"$companionScript`"" -WorkingDirectory $scriptDir -WindowStyle Hidden

$started = $false
for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-CompanionRunning) {
        $started = $true
        break
    }
}

if ($started) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $notify = New-Object System.Windows.Forms.NotifyIcon
    $notify.Icon = [System.Drawing.SystemIcons]::Information
    $notify.Text = '阅见电脑端伴侣'
    $notify.Visible = $true
    $notify.ShowBalloonTip(
        5000,
        '阅见电脑端小伴侣已启动',
        '按 Ctrl+Alt+Y 或双击桌面「打开阅见」即可一键直连手机书架',
        [System.Windows.Forms.ToolTipIcon]::Info
    )
    Start-Sleep -Milliseconds 5500
    $notify.Visible = $false
    $notify.Dispose()
}
