@echo off
setlocal
title LAAS server 8791 / https 8444
set PORT=8791
set HTTPS_PORT=8444
rem 8444 matches the 8240-panel launcher (launch_terrafront_laas.py). 8443 stays free for legacy terrafront.
cd /d D:\FastProjects\WebGPU\terrafront-laas
rem --- find the ONE process LISTENING on 8791 (IPv4 row only, dedupes dual-stack) ---
set OLDPID=
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /c:"0.0.0.0:8791 " ^| findstr /c:"LISTENING"') do set OLDPID=%%P
if not defined OLDPID goto start
if "%OLDPID%"=="0" goto start
echo [laas] stopping old listener PID %OLDPID%
taskkill /F /PID %OLDPID% >nul 2>&1
rem --- if it survived, refuse to start a second copy ---
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /c:"0.0.0.0:8791 " ^| findstr /c:"LISTENING"') do set STILL=%%P
if not defined STILL goto start
echo.
echo [laas] port 8791 is STILL held by PID %STILL%.
echo [laas] refusing to start a second server. kill it manually, then rerun:
echo        taskkill /F /PID %STILL%
pause
exit /b 1
:start
echo [laas] port 8791 free, starting server...
node src\server\index.mjs
echo.
echo [laas] server exited with code %ERRORLEVEL%
pause
