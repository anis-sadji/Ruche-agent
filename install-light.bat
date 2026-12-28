@echo off
chcp 65001 >nul
title Ruche Agent - Installation LEGERE (API / Ollama / LM Studio)
cd /d "%~dp0"

echo ============================================================
echo   Installation LEGERE de Ruche Agent
echo   Pour API Cloud (Anthropic, OpenAI, Gemini, Mistral,
echo   DeepSeek, Groq, OpenRouter) ou serveur local (Ollama, LM Studio).
echo   Exclut les runtimes IA embarques lourds et les modeles locaux.
echo ============================================================
echo.

echo [1/3] Installation des dependances backend (mode leger)...
pushd "%~dp0backend-node"
call npm install --omit=optional
if errorlevel 1 (
    popd
    echo ERREUR lors de l'installation du backend.
    pause
    exit /b 1
)
if not exist ".env" if exist ".env.example" copy ".env.example" ".env" >nul
popd

echo.
echo [2/3] Installation des dependances frontend...
pushd "%~dp0frontend-svelte"
call npm install
if errorlevel 1 (
    popd
    echo ERREUR lors de l'installation du frontend.
    pause
    exit /b 1
)
if not exist ".env" if exist ".env.example" copy ".env.example" ".env" >nul
popd

echo.
echo [3/3] Installation terminee !
echo   Lancez l'application avec "Demarrer Ruche Agent.bat"
echo   Configurez votre IA dans Parametres -^> LLM.
echo   Pour passer au mode complet (~5 Go) : lancez install-full.bat
echo.
pause
