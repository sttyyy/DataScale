@echo off
setlocal
chcp 65001 >nul
set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
title DataScale V3.18

if exist "runtime\python.exe" goto portable
if exist ".venv-crewai\Scripts\python.exe" goto use_venv
for %%V in (3.12 3.13) do (
    py -%%V -V >nul 2>&1
    if not errorlevel 1 (
        py -%%V start_platform.py %*
        goto finished
    )
)
python start_platform.py %*
goto finished

:portable
"runtime\python.exe" start_platform.py %*
goto finished

:use_venv
".venv-crewai\Scripts\python.exe" start_platform.py %*

:finished
set "START_EXIT=%ERRORLEVEL%"
if "%START_EXIT%"=="0" exit /b 0
echo.
echo Startup failed. Please check the error above.
pause
exit /b %START_EXIT%
