@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo .venv not found - running setup first...
  call setup.bat || exit /b 1
)
.venv\Scripts\python.exe run.py
