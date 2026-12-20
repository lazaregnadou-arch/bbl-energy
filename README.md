# BBL Energy — Application commerciale v7.1 — PostgreSQL (cahier des charges V7.0 détaillée du 26/11/2026)

Stocks, ventes, encaissements, commissions, contrats, réseau de distribution, suivi terrain,
**visibilité commerciale et dotations de supports**, **horaires d'activité** et **rapports intelligents**.

## Organisation du projet

```
backend/            API, droits, PostgreSQL, synchronisation par différences, rapports (Node.js + pilote « pg »)
  src/              server.js (API), config.js (fichier .env), db.js, tracker.js, sync.js, reports.js, migrer_sqlite.js
  tests/            tests du serveur (PostgreSQL requis)
  .env.exemple      modèle de configuration → copier en backend/.env (jamais publié)
frontend/           interface (page unique, fonctionne hors connexion, installable sur téléphone)
  src/              ui.js, ui_v7.js, styles.css, index.template.html…
  public/           service worker, manifeste, icônes
  build.js          construit frontend/dist/ (BBL_Energy.html + fichiers publics)
shared/             règles métier communes (engine.js) : exécutées par le backend, reprises par le frontend
  tests/            tests des règles métier (sans base)
deploy/  docs/      déploiement (Docker, systemd, Caddy) et documentation
```

Le backend ne génère aucune interface : il sert les fichiers construits par le frontend (`FRONTEND_DIST`, par défaut `frontend/dist`).
Le frontend ne parle au backend que par l'API `/api/…`.

## Démarrage

Prérequis : **Node.js ≥ 22.13** (https://nodejs.org) et, en mode serveur, **PostgreSQL ≥ 15**.

```bash
npm ci --omit=dev                      # dépendances du backend (espaces de travail npm)
cp backend/.env.exemple backend/.env   # puis renseigner DATABASE_URL (Windows : copy backend\.env.exemple backend\.env)
npm run build                          # construit le frontend (frontend/dist)
npm run init:demo                      # base de démonstration (ou npm run init:prod : base de production vide)
npm start                              # http://localhost:8080
```

- **Sous Windows** : `INITIALISER_DEMO.bat` (ou `INITIALISER_PRODUCTION.bat`) puis `DEMARRER_SERVEUR.bat`. Ils lisent `backend\.env`.
- **Démo sans serveur** : `npm run build`, puis ouvrir `frontend/dist/BBL_Energy.html` dans Chrome ou Edge (données fictives sur cet appareil).
- Les identifiants initiaux sont écrits dans `backend/data/IDENTIFIANTS_INITIAUX.txt` (à supprimer après distribution des accès).
- **Venir d'une base SQLite (v7.0)** : `npm run migrer:sqlite -- chemin/vers/bbl.db` transfère tout vers PostgreSQL (rapports et photos compris).
- **Tests** : `npm test` (PostgreSQL démarré ; base de test `TEST_DATABASE_URL`, schémas jetables). `npm run test:shared` : règles métier seules, sans base.
- Hébergement Render : `render.yaml` (production) et `render-recette.yaml` (recette).

## Documentation
- `docs/INSTALLATION.md` — installation locale / serveur Linux, configuration `.env`.
- `docs/DEPLOIEMENT_RENDER.md` — installation et déploiement Render, retour arrière.
- `docs/RECETTE.md` — environnement de recette (`render-recette.yaml`) et cahier de recette.
- `docs/SAUVEGARDE_RESTAURATION.md` — sauvegardes (photos comprises) et restauration.
- `docs/RAPPORT_CONFORMITE_V7.md` — tableau de conformité V7.0, anomalies corrigées, arbitrages, limites, étapes avant production.
- `docs/GUIDE_UTILISATEUR.md` — guide par profil.
- `docs/DROITS_GESTIONNAIRES.md` — droits des gestionnaires : audit, matrice, tests, vérification manuelle.
- `docs/RAPPORT_CORRECTIONS.md` — audit et corrections v6 → v7 (mission précédente).

L'application d'origine (v6) est conservée sans modification dans `original/`.
