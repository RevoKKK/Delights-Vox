@echo off
title Build Delights Voice Clone (Production)
cd /d "%~dp0.."
echo Building Delights Voice Clone for fast local production mode...
call npm run lint
if errorlevel 1 (
    echo [ERROR] TypeScript check failed.
    pause
    exit /b 1
)
call npm run build
if errorlevel 1 (
    echo [ERROR] Next.js build failed.
    pause
    exit /b 1
)
echo Build complete! You can now launch Delights-Voice-Clone.vbs in fast production mode.
pause