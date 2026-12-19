# BBL Energy — Application commerciale v7.1 — PostgreSQL (cahier des charges V7.0 détaillée du 26/11/2026)

Stocks, ventes, encaissements, commissions, contrats, réseau de distribution, suivi terrain,
**visibilité commerciale et dotations de supports**, **horaires d'activité** et **rapports intelligents**.

Prérequis : **Node.js ≥ 22.13** (https://nodejs.org). Mode serveur : **PostgreSQL ≥ 15** et `npm ci --omit=dev`
(connexion par la variable `DATABASE_URL`, voir `docs/INSTALLATION.md`).

- **Démo immédiate** : générez `dist/BBL_Energy.html` avec `node build.js` (dossier `dist/` exclu du dépôt), puis ouvrez-le dans Chrome ou Edge (données fictives sur cet appareil).
- **Démo avec serveur** : `node server/server.js --init --demo` puis `node server/server.js` (ou `INITIALISER_DEMO.bat` puis `DEMARRER_SERVEUR.bat` sous Windows).
  Les identifiants sont écrits dans `data/IDENTIFIANTS_INITIAUX.txt`. Au démarrage, le serveur génère `dist/` s'il est absent.
- **Production** : `node server/server.js --init` et `node server/server.js` (ou `INITIALISER_PRODUCTION.bat` puis `DEMARRER_SERVEUR.bat`). Hébergement Render : `render.yaml`.
- **Venir d'une base SQLite (v7.0)** : `node server/migrer_sqlite.js data/bbl.db` transfère tout vers PostgreSQL (rapports et photos compris).

Documentation :
- `docs/RAPPORT_CONFORMITE_V7.md` — tableau de conformité V7.0, anomalies corrigées, arbitrages, limites, étapes avant production.
- `docs/DEPLOIEMENT_RENDER.md` — installation et déploiement Render, retour arrière.
- `docs/RECETTE.md` — environnement de recette (`render-recette.yaml`) et cahier de recette.
- `docs/SAUVEGARDE_RESTAURATION.md` — sauvegardes (photos comprises) et restauration.
- `docs/GUIDE_UTILISATEUR.md` — guide par profil.
- `docs/DROITS_GESTIONNAIRES.md` — droits des gestionnaires : audit, matrice, tests, vérification manuelle.
- `docs/INSTALLATION.md` — installation locale / serveur Linux.
- `docs/RAPPORT_CORRECTIONS.md` — audit et corrections v6 → v7 (mission précédente).

Code : `app/engine.js` (règles métier, exécutées par le serveur), `app/ui.js` + `app/ui_v7.js` (interface), `server/server.js` (droits, API), `server/db.js` (PostgreSQL), `server/tracker.js` + `server/sync.js` (écritures et synchronisation par différences),
`server/reports.js` (planification 08h00 des rapports). Après modification : `node build.js`. Tests : `npm test` (PostgreSQL démarré).
L'application d'origine (v6) est conservée sans modification dans `original/`.