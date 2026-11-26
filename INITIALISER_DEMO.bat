@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js est introuvable sur cet ordinateur. Installez Node.js 22.13 ou plus recent ^(https://nodejs.org^), puis relancez ce fichier. & pause & exit /b 1)
echo BBL Energy - creation de la base de DEMONSTRATION (donnees fictives)
node server\server.js --init --demo
pause
