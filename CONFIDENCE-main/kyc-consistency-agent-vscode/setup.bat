@echo off
REM One-time setup on Windows: creates .venv and installs packages.
REM Prefers Python 3.12 / 3.13 / 3.11 (some packages may not support 3.15 yet).
cd /d "%~dp0"
set "PY="
for %%v in (3.12 3.13 3.11 3.14) do (
  if not defined PY (
    py -%%v -c "import sys" >nul 2>&1 && set "PY=py -%%v"
  )
)
if not defined PY set "PY=python"
echo Using: %PY%
%PY% --version
if not exist .venv (
  %PY% -m venv .venv || (echo Could not create .venv & exit /b 1)
)
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt || (
  echo.
  echo Some packages failed to install. If you are on Python 3.15, install Python 3.12 from
  echo https://www.python.org/downloads/ , delete the .venv folder and run setup.bat again.
  exit /b 1
)
if not exist .env copy .env.example .env >nul
echo.
echo Setup complete. Start the app with run.bat, or press F5 in VS Code.
