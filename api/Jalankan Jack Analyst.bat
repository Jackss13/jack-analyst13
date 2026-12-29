@echo off
title Jack Analyst - Real-Time Server
cd /d "%~dp0"
echo ================================================
echo   Menjalankan Jack Analyst (Real-Time Live Mode)
echo ================================================
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8080"
python server.py
pause
