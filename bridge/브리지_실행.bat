@echo off
chcp 65001 >nul
pushd "%~dp0"
set PYTHONUTF8=1

set PY=..\.venv\Scripts\python.exe
if not exist "%PY%" set PY=..\..\damso_credit_deposit\.venv\Scripts\python.exe
if not exist "%PY%" set PY=python

"%PY%" run_bridge.py %*
if errorlevel 1 (
    echo [오류] 브리지 실행에 실패했습니다.
    pause
)
popd
