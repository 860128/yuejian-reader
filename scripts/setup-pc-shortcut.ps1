$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$openScript = Join-Path $scriptDir 'open-yuejian-pc.ps1'
$delayedVbs = Join-Path $scriptDir 'delayed-start-companion.vbs'

$desktopDir = [Environment]::GetFolderPath('Desktop')
$startupDir = [Environment]::GetFolderPath('Startup')
$desktopLnkPath = Join-Path $desktopDir '打开阅见.lnk'
$startupLnkPath = Join-Path $startupDir '阅见电脑端伴侣.lnk'

$wsh = New-Object -ComObject WScript.Shell

# 1. Desktop shortcut bound to Ctrl+Alt+Y
$desktopLnk = $wsh.CreateShortcut($desktopLnkPath)
$desktopLnk.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$desktopLnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$openScript`""
$desktopLnk.WorkingDirectory = $repoRoot
$desktopLnk.Hotkey = 'CTRL+ALT+Y'
$desktopLnk.WindowStyle = 7
$desktopLnk.Description = '一键打开阅见电脑端（固定入口 localhost:18899，自动发现手机）'
$desktopLnk.Save()

# 2. Startup shortcut (90s delayed silent launch + tray notification)
$startupLnk = $wsh.CreateShortcut($startupLnkPath)
$startupLnk.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$startupLnk.Arguments = "`"$delayedVbs`""
$startupLnk.WorkingDirectory = $scriptDir
$startupLnk.WindowStyle = 7
$startupLnk.Description = '开机 90 秒后静默启动阅见电脑端小伴侣并弹出提示'
$startupLnk.Save()

Write-Output "DESKTOP_SHORTCUT=$desktopLnkPath"
Write-Output "HOTKEY=$($desktopLnk.Hotkey)"
Write-Output "STARTUP_SHORTCUT=$startupLnkPath"
