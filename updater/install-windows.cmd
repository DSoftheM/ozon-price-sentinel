@echo off
setlocal
set "PS_UPDATER_DIR=%~dp0"
set "arch=amd64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "arch=arm64"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "arch=arm64"
powershell.exe -NoProfile -Command "$id = Read-Host 'Price Sentinel extension ID (Settings > Updates)'; if ($id -cnotmatch '^[a-p]{32}$') {Write-Error 'Invalid extension ID'; exit 1}; & (Join-Path $env:PS_UPDATER_DIR ('bin/updater-windows-' + $env:arch + '.exe')) register $id; exit $LASTEXITCODE"
pause
