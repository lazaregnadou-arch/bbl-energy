@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion
where node >nul 2>nul || (echo Node.js est introuvable sur cet ordinateur. Installez Node.js 22.13 ou plus recent ^(https://nodejs.org^), puis relancez ce fichier. & pause & exit /b 1)
echo ============================================================
echo  BBL Energy - CREATION D UNE NOUVELLE BASE DE PRODUCTION
echo ============================================================
echo  Cette operation cree une base de PRODUCTION VIDE et un compte
echo  manager avec un mot de passe provisoire.
echo  Une base existante n est jamais supprimee ni ecrasee : si elle
echo  existe deja, l operation est refusee sans rien modifier.
echo ============================================================
if exist "data\bbl.db" (echo Une base existe deja : data\bbl.db - operation annulee, aucune donnee modifiee. & pause & exit /b 1)
rem La question est posee AVANT chcp 65001 : en UTF-8, set /p peut lire une reponse vide.
set "REPONSE="
set /p "REPONSE=Pour continuer, tapez exactement OUI puis Entree : "
if not "!REPONSE!"=="OUI" (echo Operation annulee : aucune base n a ete creee. & pause & exit /b 1)
chcp 65001 >nul
echo BBL Energy - creation de la base de PRODUCTION (vide)
node server\server.js --init
pause
