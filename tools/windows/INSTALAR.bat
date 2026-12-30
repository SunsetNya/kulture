@echo off
title Instalar Kulture
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0archivos\instalar.ps1"
if errorlevel 1 pause
