@echo off
setlocal
cd /d "%~dp0"
where python.exe >nul 2>nul
if errorlevel 1 (
    echo Python 3 is required to start the dashboard.
    pause
    exit /b 1
)
python.exe -B "%~dp0server.py" --open
if errorlevel 1 pause
