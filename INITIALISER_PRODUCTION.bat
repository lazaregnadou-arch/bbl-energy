@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo BBL Energy - creation de la base de PRODUCTION (vide)
node server\server.js --init
pause
