@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo BBL Energy - demarrage du serveur (fermer cette fenetre pour l arreter)
node server\server.js
pause
