@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js est introuvable sur cet ordinateur. Installez Node.js 22.13 ou plus recent ^(https://nodejs.org^), puis relancez ce fichier. & pause & exit /b 1)
if not exist "backend\.env" (echo Fichier backend\.env absent : connexion par defaut postgres://postgres@localhost:5432/bbl. Pour la configurer : copiez backend\.env.exemple sous le nom backend\.env et renseignez DATABASE_URL.)
if not exist "node_modules\pg" (echo Installation des dependances du backend... & call npm ci --omit=dev || (echo Installation impossible ^(connexion Internet ?^). & pause & exit /b 1))
echo BBL Energy - creation de la base de DEMONSTRATION (donnees fictives)
node backend\src\server.js --init --demo
pause
