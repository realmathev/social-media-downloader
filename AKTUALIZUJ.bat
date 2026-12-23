@echo off
chcp 65001 >nul
title Social Media Downloader - aktualizacja
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0rozszerzenie\aktualizuj.ps1"
echo.
pause
