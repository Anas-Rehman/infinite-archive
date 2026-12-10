@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul
  if errorlevel 1 (
    echo Node or Python is required.
    pause
    exit /b 1
  )
  start "Infinite Archive server" python -m http.server 8137
) else (
  start "Infinite Archive server" node server.mjs
)
timeout /t 1 >nul
start "" http://localhost:8137
