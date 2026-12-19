@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js est introuvable sur cet ordinateur. Installez Node.js 22.13 ou plus recent ^(https://nodejs.org^), puis relancez ce fichier. & pause & exit /b 1)
if exist "config_bdd.bat" (call config_bdd.bat) else (echo Fichier config_bdd.bat absent : connexion par defaut postgres://postgres@localhost:5432/bbl ^(voir config_bdd.exemple.bat^).)
if not exist "node_modules\pg" (echo Installation du pilote PostgreSQL... & call npm ci --omit=dev || (echo Installation impossible ^(connexion Internet ?^). & pause & exit /b 1))
echo BBL Energy - creation de la base de DEMONSTRATION (donnees fictives)
node server\server.js --init --demo
pause
