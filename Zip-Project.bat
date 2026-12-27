
@echo off
title Project ZIP Creator

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Zip-Project.ps1"

exit /b %ERRORLEVEL%
