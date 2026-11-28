# BBL Energy — Application commerciale v7.0 (cahier des charges V7.0 détaillée du 26/11/2026)

Stocks, ventes, encaissements, commissions, contrats, réseau de distribution, suivi terrain,
**visibilité commerciale et dotations de supports**, **horaires d'activité** et **rapports intelligents**.

- **Démo immédiate** : ouvrir `dist/BBL_Energy.html` dans Chrome ou Edge (données fictives sur cet appareil).
- **Production** : Node.js ≥ 22.13, puis `node server/server.js --init` et `node server/server.js` (ou les fichiers `.bat` sous Windows). Hébergement Render : `render.yaml`.

Documentation :
- `docs/RAPPORT_CONFORMITE_V7.md` — tableau de conformité V7.0, anomalies corrigées, arbitrages, limites, étapes avant production.
- `docs/DEPLOIEMENT_RENDER.md` — installation et déploiement Render, retour arrière.
- `docs/RECETTE.md` — environnement de recette (`render-recette.yaml`) et cahier de recette.
- `docs/SAUVEGARDE_RESTAURATION.md` — sauvegardes (photos comprises) et restauration.
- `docs/GUIDE_UTILISATEUR.md` — guide par profil.
- `docs/DROITS_GESTIONNAIRES.md` — droits des gestionnaires : audit, matrice, tests, vérification manuelle.
- `docs/INSTALLATION.md` — installation locale / serveur Linux.
- `docs/RAPPORT_CORRECTIONS.md` — audit et corrections v6 → v7 (mission précédente).

Code : `app/engine.js` (règles métier, exécutées par le serveur), `app/ui.js` + `app/ui_v7.js` (interface), `server/server.js` (base, droits, API),
`server/reports.js` (planification 08h00 des rapports). Après modification : `node build.js`. Tests : `npm test` (74 tests).
L'application d'origine (v6) est conservée sans modification dans `original/`.