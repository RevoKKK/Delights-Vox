@echo off
setlocal
title Delights Voice Clone - Smart Local Setup
cd /d "%~dp0"

echo.
echo  Starting Delights Voice Clone Smart Setup...
echo  (Checks Node.js, Python 3.10-3.12, NVIDIA CUDA, PyTorch, VoxCPM2, and builds the app)
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-delights.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [ERROR] Setup stopped with exit code %EXIT_CODE%. Please review the message above.
) else (
    echo [DONE] Everything is installed and built. You can close this window and launch Delights-Voice-Clone.vbs.
)
echo.
pause
exit /b %EXIT_CODE%