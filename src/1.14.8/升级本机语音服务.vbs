Option Explicit
Dim shell, fso, base, result
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
result = shell.Run("""" & base & "\Install_AB_Voice.cmd""", 1, True)
WScript.Quit result
