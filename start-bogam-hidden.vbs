Option Explicit
Dim shell, files, root, manager, command, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
manager = files.BuildPath(root, "bogam-bridge\manage-bridge.ps1")
If Not files.FileExists(manager) Then
    MsgBox "Keep this file beside start-bogam-bridge.bat. Use a shortcut in Startup.", 48, "Bogam Bridge"
    WScript.Quit 1
End If
shell.Environment("Process")("BOGAM_LAUNCHER_DIR") = root
command = """" & shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -Command ""$ErrorActionPreference='Stop'; $manager=Join-Path $env:BOGAM_LAUNCHER_DIR 'bogam-bridge\manage-bridge.ps1'; Unblock-File -LiteralPath $manager; Unblock-File -LiteralPath (Join-Path $env:BOGAM_LAUNCHER_DIR 'bogam-bridge\query.ps1'); & $manager -Action Start -WaitForNetwork; if ($LASTEXITCODE) { exit $LASTEXITCODE }"""
result = shell.Run(command, 0, True)
If result <> 0 Then MsgBox "Startup failed. Run start-bogam-bridge.bat for details.", 48, "Bogam Bridge"
WScript.Quit result
