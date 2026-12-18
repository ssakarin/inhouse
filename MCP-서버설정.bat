@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0mcp\setup.ps1" -Mode Server
if errorlevel 1 echo Setup failed.
pause
