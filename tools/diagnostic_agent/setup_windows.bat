@echo off
:: ============================================================================
::  setup_windows.bat — Installation one-shot du Diagnostic Agent sur Windows
::  Lance ce script en double-clic ou depuis une cmd. Il :
::    1. Vérifie que Python est installé
::    2. Crée un venv local et installe les deps
::    3. Demande les 4 valeurs de config (configure.py) et les écrit dans `.env`
::    4. Affiche les instructions pour lancer / installer en service
::
::  Re-lance le pour reconfigurer (il reprend les valeurs du .env existant).
:: ============================================================================

setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo.
echo ============================================================
echo  Diagnostic Agent - Setup Windows
echo ============================================================
echo.

:: ---- 1) Vérifier Python ----
where python >nul 2>nul
if errorlevel 1 (
    echo [ERREUR] Python n'est pas trouve dans le PATH.
    echo Installe Python 3.9+ depuis https://www.python.org/downloads/
    echo Coche bien "Add Python to PATH" pendant l'install.
    pause
    exit /b 1
)
for /f "tokens=2" %%v in ('python --version 2^>^&1') do set PYVER=%%v
echo [OK] Python !PYVER! detecte.

:: ---- 2) Venv + deps ----
if not exist "venv" (
    echo.
    echo [INFO] Creation du venv local...
    python -m venv venv
    if errorlevel 1 (
        echo [ERREUR] Creation du venv echouee.
        pause
        exit /b 1
    )
)

echo [INFO] Installation des dependances...
call venv\Scripts\activate.bat
python -m pip install --quiet --upgrade pip
python -m pip install --quiet -r requirements.txt
if errorlevel 1 (
    echo [ERREUR] Installation des deps echouee.
    pause
    exit /b 1
)
echo [OK] Dependances installees.

:: ---- 3) Configuration interactive ----
echo.
echo ============================================================
echo  Configuration
echo ============================================================
echo.
echo Dans OmenServer : Diagnostic, Ajouter un PC, Creer un jeton pour ce PC.
echo Garde la page ouverte : elle affiche les 4 valeurs demandees ici.
echo Jeton : clic droit pour coller, UNE seule fois (la saisie est masquee).
echo.
python configure.py
if errorlevel 1 (
    pause
    exit /b 1
)

echo.
echo ============================================================
echo  Setup termine
echo ============================================================
echo.
echo Pour LANCER l'agent maintenant :
echo   run.bat
echo.
echo Pour INSTALLER en service Windows (auto-start au boot) :
echo   install_service.bat   ^(necessite NSSM, voir README^)
echo.
pause
