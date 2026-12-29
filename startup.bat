@echo off
setlocal
cd /d "%~dp0"
echo Starting Speech Studio (tauri dev)...
call npm run tauri dev
set EXIT_CODE=%ERRORLEVEL%
if %EXIT_CODE% neq 0 (
  echo.
  echo tauri dev exited with code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%
