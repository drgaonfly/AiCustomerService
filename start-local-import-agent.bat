@echo off
chcp 65001 >nul
cd /d "%~dp0"
node scripts\local-import-agent.js
pause
