@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0register_protocol.ps1" -Action unregister
if not "%~1"=="--nopause" pause
