@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion
where node >nul 2>nul || (echo Node.js est introuvable sur cet ordinateur. Installez Node.js 22.13 ou plus recent ^(https://nodejs.org^), puis relancez ce fichier. & pause & exit /b 1)
if not exist "backend\.env" (echo Fichier backend\.env absent : connexion par defaut postgres://postgres@localhost:5432/bbl. Pour la configurer : copiez backend\.env.exemple sous le nom backend\.env et renseignez DATABASE_URL.)
if not exist "node_modules\pg" (echo Installation des dependances du backend... & call npm ci --omit=dev || (echo Installation impossible ^(connexion Internet ?^). & pause & exit /b 1))
echo ============================================================
echo  BBL Energy - CREATION D UNE NOUVELLE BASE DE PRODUCTION
echo ============================================================
echo  Cette operation cree une base de PRODUCTION VIDE et un compte
echo  manager avec un mot de passe provisoire.
echo  Une base existante n est jamais supprimee ni ecrasee : si elle
echo  contient deja des donnees, l operation est refusee sans rien modifier.
echo ============================================================
rem La question est posee AVANT chcp 65001 : en UTF-8, set /p peut lire une reponse vide.
set "REPONSE="
set /p "REPONSE=Pour continuer, tapez exactement OUI puis Entree : "
if not "!REPONSE!"=="OUI" (echo Operation annulee : aucune base n a ete creee. & pause & exit /b 1)
chcp 65001 >nul
echo BBL Energy - creation de la base de PRODUCTION (vide)
node backend\src\server.js --init
pause
