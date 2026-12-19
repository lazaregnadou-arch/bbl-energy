# BBL Energy — Application commerciale v7.0

Stocks, ventes, encaissements, commissions, contrats, réseau de distribution et suivi terrain.

Prérequis : **Node.js ≥ 22.13** (https://nodejs.org). Mode serveur : **PostgreSQL ≥ 15** et `npm ci --omit=dev`
(connexion par la variable `DATABASE_URL`, voir `docs/INSTALLATION.md`).

- **Démo locale** : le fichier `dist/BBL_Energy.html` n'est pas dans le dépôt (dossier `dist/` généré, exclu par `.gitignore`).
  Générez-le d'abord avec `node build.js`, puis ouvrez `dist/BBL_Energy.html` dans Chrome ou Edge (données fictives sur cet appareil).
- **Démo avec serveur** : `node server/server.js --init --demo` puis `node server/server.js` (ou `INITIALISER_DEMO.bat` puis `DEMARRER_SERVEUR.bat` sous Windows).
  Les identifiants sont écrits dans `data/IDENTIFIANTS_INITIAUX.txt`. Au démarrage, le serveur génère `dist/` s'il est absent.
- **Production** : `node server/server.js --init` et `node server/server.js` (ou `INITIALISER_PRODUCTION.bat` puis `DEMARRER_SERVEUR.bat`).
- **Venir de la v7.0 (SQLite)** : `node server/migrer_sqlite.js data/bbl.db` transfère tout vers PostgreSQL.

Documentation :
- `docs/INSTALLATION.md` — installation, mise en ligne HTTPS, sauvegardes.
- `docs/RAPPORT_CORRECTIONS.md` — audit, corrections, fonctionnalités opérationnelles et intégrations externes restantes.

Modifier le code dans `app/` puis lancer `node build.js`. Tests : `npm test`.
L'application d'origine (v6) est conservée sans modification dans `original/`.
