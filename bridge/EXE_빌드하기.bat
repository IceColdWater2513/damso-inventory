@echo off
chcp 65001 >nul
pushd "%~dp0"
set PYTHONUTF8=1

set PYI=..\.venv\Scripts\pyinstaller.exe
if not exist "%PYI%" set PYI=..\..\damso_credit_deposit\.venv\Scripts\pyinstaller.exe

"%PYI%" --noconfirm --clean damso_inventory_bridge.spec
if errorlevel 1 (
    echo [오류] EXE 빌드 실패
    pause
    popd
    exit /b 1
)
echo [완료] bridge\dist\담소_전산재고_브리지.exe 생성 완료!
pause
popd
