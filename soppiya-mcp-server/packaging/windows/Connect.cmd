@echo off
setlocal
set "shell=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "shell=%ProgramFiles%\PowerShell\7\pwsh.exe"
"%shell%" -NoLogo -NoProfile -STA -File "%~dp0Connect.ps1"
set "result=%ERRORLEVEL%"
pause
exit /b %result%
