@echo off
chcp 65001 >nul
title Ruche Agent - Installation COMPLETE (~2 Go avec IA locale)
cd /d "%~dp0"

echo ============================================================
echo   Installation COMPLETE (GLOBALE) de Ruche Agent
echo   Inclut :
echo     - Backend + Frontend complets
echo     - Moteur LLM local embarque (node-llama-cpp, GGUF)
echo     - Embeddings semantiques locaux (@huggingface/transformers)
echo     - Dictee vocale locale Whisper (@huggingface/transformers)
echo     - Navigateur Chromium pour Playwright (Web / Scraping)
echo   Espace disque recommande : ~2 Go, plus vos modeles de chat .gguf
echo ============================================================
echo.

echo [1/4] Installation COMPLETE du backend...
pushd "%~dp0backend-node"
call npm install --include=optional
if errorlevel 1 (
    popd
    echo ERREUR lors de l'installation du backend.
    pause
    exit /b 1
)
if not exist ".env" if exist ".env.example" copy ".env.example" ".env" >nul
if not exist "models" mkdir "models"
if not exist "embedding" mkdir "embedding"
popd

echo.
echo [2/4] Installation de Chromium (Playwright)...
pushd "%~dp0backend-node"
call npx playwright install --only-shell chromium
if errorlevel 1 (
    echo AVERTISSEMENT : Playwright Chromium non installe (agents Web/Scraping limites).
)
popd

echo.
echo [3/4] Installation des dependances frontend...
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
echo [4/4] Installation complete terminee !
echo   - Embeddings locaux (Xenova/bge-m3, ~560 Mo) : telecharges au 1er demarrage.
echo   - Modeles LLM GGUF (optionnel) : placez-les dans backend-node\models\
echo   - Ou utilisez Ollama / LM Studio en local.
echo   - Lancez l'application avec "Demarrer Ruche Agent.bat"
echo.
pause
