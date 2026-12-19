@echo off
rem ============================================================
rem  BBL Energy - connexion a la base PostgreSQL (Windows)
rem  1. Copiez ce fichier sous le nom  config_bdd.bat
rem  2. Remplacez MOTDEPASSE (et l'hote / la base si besoin)
rem  config_bdd.bat contient un mot de passe : il est exclu de Git
rem  (.gitignore) et ne doit pas etre partage.
rem ============================================================
set "DATABASE_URL=postgres://bbl:MOTDEPASSE@localhost:5432/bbl"
