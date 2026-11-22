@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build_model.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%~1"=="" pause
endlocal & exit /b %EXIT_CODE%
