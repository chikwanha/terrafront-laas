@echo off
set PORT=8791
cd /d D:\FastProjects\WebGPU\terrafront-laas
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":8791 .*LISTENING"') do taskkill /F /PID %%P
node src\server\index.mjs
pause
