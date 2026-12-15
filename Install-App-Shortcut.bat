@echo off
title Install Delights Voice Clone App Shortcut
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-app-shortcut.ps1"
echo.
pause