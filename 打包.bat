@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"
set "PROJ=%CD%"
set "PROJ_FWD=%CD:\=/%"

echo [1/4] Building frontend and Electron main process...
call pnpm build
if errorlevel 1 (
  echo [FAIL] Build failed. Packaging aborted.
  goto :fail
)

echo [2/4] Preparing project-local temp dir...
if not exist "%PROJ%\.build-tmp" mkdir "%PROJ%\.build-tmp"
set "TEMP=%PROJ_FWD%/.build-tmp"
set "TMP=%PROJ_FWD%/.build-tmp"

echo [3/4] Building NSIS installer...
node node_modules\electron-builder\cli.js --publish never --config.electronDist="%PROJ_FWD%/node_modules/electron/dist" --config.nsis.perMachine=true --config.nsis.include="%PROJ_FWD%/scripts/installer-no-uac.nsh"
if errorlevel 1 (
  echo [FAIL] NSIS packaging failed. See log above.
  goto :fail
)

echo [4/4] Cleaning intermediate files, keeping installer exe only...
for %%F in ("%PROJ%\dist\*.zip") do del /q "%%F" >nul 2>&1
for %%F in ("%PROJ%\dist\*.7z") do del /q "%%F" >nul 2>&1
for %%F in ("%PROJ%\dist\*.blockmap") do del /q "%%F" >nul 2>&1
for %%F in ("%PROJ%\dist\builder-*.yml") do del /q "%%F" >nul 2>&1
if exist "%PROJ%\dist\win-unpacked" rmdir /s /q "%PROJ%\dist\win-unpacked" >nul 2>&1
rmdir /s /q "%PROJ%\.build-tmp" >nul 2>&1

echo.
echo [DONE] Installer exe:
dir /b "%PROJ%\dist\*.exe"
exit /b 0

:fail
endlocal
exit /b 1
