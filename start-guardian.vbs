Option Explicit
Dim fso, ws, root, command, result
Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & root & "\start.ps1"""
If WScript.Arguments.Count > 0 Then command = command & " -NoBrowser"
result = ws.Run(command, 0, True)
If result <> 0 And WScript.Arguments.Count = 0 Then
  MsgBox "TiYan could not start. See run\launcher.log and run\server.log in the project folder.", vbExclamation, "TiYan"
End If
