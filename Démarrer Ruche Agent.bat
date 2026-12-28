@echo off
chcp 65001 >nul
title Ruche Agent - Development Servers
cd /d "%~dp0"

if not exist "%~dp0backend-node\.env" if exist "%~dp0backend-node\.env.example" copy "%~dp0backend-node\.env.example" "%~dp0backend-node\.env" >nul
if not exist "%~dp0frontend-svelte\.env" if exist "%~dp0frontend-svelte\.env.example" copy "%~dp0frontend-svelte\.env.example" "%~dp0frontend-svelte\.env" >nul

echo Starting backend (port 3010)...
start "" /b /d "%~dp0backend-node" cmd /c "npm run dev"

echo Starting frontend (port 3011)...
start "" /b /d "%~dp0frontend-svelte" cmd /c "npm run dev"

echo Waiting for backend and frontend to be ready...
echo (first backend startup can take 1 to 2 minutes: TypeScript compilation)
set count=0
:waitloop
set /a count+=1
set ready=1
curl.exe -s -o NUL --max-time 2 http://127.0.0.1:3010/health
if errorlevel 1 set ready=0
curl.exe -s -o NUL --max-time 2 http://127.0.0.1:3011/
if errorlevel 1 set ready=0
if %ready%==1 goto ready
if %count% geq 120 goto ready
goto waitloop

:ready
start "" "http://localhost:3011"

echo.
echo ============================================
echo   Ruche Agent is running.
echo   Backend  : http://localhost:3010
echo   Frontend : http://localhost:3011
echo.
echo   Close this window to stop the servers.
echo ============================================
echo.

:keepalive
timeout /t 3600 /nobreak >nul
goto keepalive
