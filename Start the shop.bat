@echo off
cd /d "%~dp0"
title Bridge Street Barbers
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\start-shop.ps1"
if errorlevel 1 (
    echo.
    echo Setup stopped. Leave this window open if you need to ask for help.
    pause
)
