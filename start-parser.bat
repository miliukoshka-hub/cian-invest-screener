@echo off
chcp 65001 >nul
title CIAN parser
cd /d "%~dp0"

set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"

echo Starting local server on http://localhost:3456
if exist "%CHROME%" (
  start "" "%CHROME%" "http://localhost:3456/cian-parser-dashboard.html"
) else (
  echo Google Chrome was not found. Install Chrome, then run this file again.
)

"C:\Users\Admin\AppData\Local\nodejs\node.exe" "parser\server.js"
pause
