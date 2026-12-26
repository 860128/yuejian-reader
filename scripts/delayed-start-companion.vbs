Option Explicit
' Wait 90 seconds after Windows login so boot speed is completely unaffected
WScript.Sleep 90000

Dim shell, cmd
Set shell = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""C:\Users\wyh\.gemini\antigravity\scratch\yuejian-reader\scripts\start-companion-notify.ps1"""
shell.Run cmd, 0, False
