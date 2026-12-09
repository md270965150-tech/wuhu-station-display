Option Explicit
Dim shell, fso, root, zone, port, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\B30VoiceServiceAB\1.7.7"
For Each zone In Array("A", "B")
  If zone = "A" Then
    port = "8768"
  Else
    port = "8769"
  End If
  command = "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File """ & root & "\B30VoiceBridge.ps1"" -Zone " & zone & " -Port " & port
  shell.Run command, 0, False
Next
