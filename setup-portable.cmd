@echo off
chcp 65001>nul
cd /d "%~dp0"
setlocal
set "NODE_EXE="
for /d %%D in ("%USERPROFILE%\.dsh\dsh-runtimes\*") do if exist "%%~fD\dependencies\node\bin\node.exe" set "NODE_EXE=%%~fD\dependencies\node\bin\node.exe"
if not defined NODE_EXE (
  for /f "delims=" %%N in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
)
if not defined NODE_EXE (
  echo Node.js was not found. Install Node.js or run from a machine with DSH runtime.
  pause
  exit /b 1
)
"%NODE_EXE%" "scripts\setup-portable.mjs" %*
echo.
pause
