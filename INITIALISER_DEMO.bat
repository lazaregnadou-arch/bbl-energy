@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo BBL Energy - creation de la base de DEMONSTRATION (donnees fictives)
node server\server.js --init --demo
pause
