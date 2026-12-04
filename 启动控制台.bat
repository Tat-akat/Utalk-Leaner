@echo off
setlocal
cd /d "%~dp0"
set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"
if not defined NODE if exist "%~dp0..\runtime\node.exe" set "NODE=%~dp0..\runtime\node.exe"
if not defined NODE for %%I in (node.exe) do if exist "%%~$PATH:I" set "NODE=%%~$PATH:I"
if not defined NODE (
  echo [x] Node.js not found. Install Node 22+ or drop node.exe into runtime\node.exe
  pause
  exit /b 1
)
echo Console: http://127.0.0.1:8787   (close this window to stop)
start "" http://127.0.0.1:8787
"%NODE%" "%~dp0scripts\server.mjs" 8787
pause