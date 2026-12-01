@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required. Ask your agent to install it first.
  pause
  exit /b 1
)
node "%~dp0bin\side-input.mjs" start
if errorlevel 1 pause
endlocal
