@echo off
chcp 65001 >nul
title Ruche Agent
cd /d "%~dp0"

if not exist "%~dp0backend-node\.env" if exist "%~dp0backend-node\.env.example" copy "%~dp0backend-node\.env.example" "%~dp0backend-node\.env" >nul
if not exist "%~dp0frontend-svelte\.env" if exist "%~dp0frontend-svelte\.env.example" copy "%~dp0frontend-svelte\.env.example" "%~dp0frontend-svelte\.env" >nul

echo Starting Ruche Agent (port 3010)...
start "" /b /d "%~dp0backend-node" cmd /c "npm run app"

echo Waiting for the app to be ready...
echo (the first start, or the first one after an update, can take a few minutes)
set count=0
:waitloop
set /a count+=1
set ready=1
curl.exe -s -o NUL --max-time 2 http://127.0.0.1:3010/health
if errorlevel 1 set ready=0
if %ready%==1 goto ready
if %count% geq 150 goto ready
goto waitloop

:ready
start "" "http://localhost:3010"

echo.
echo ============================================
echo   Ruche Agent is running.
echo   Address : http://localhost:3010
echo.
echo   Close this window to stop it.
echo ============================================
echo.

:keepalive
timeout /t 3600 /nobreak >nul
goto keepalive
