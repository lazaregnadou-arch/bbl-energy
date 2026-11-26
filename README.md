# BBL Energy — Application commerciale v7.0

Stocks, ventes, encaissements, commissions, contrats, réseau de distribution et suivi terrain.

- **Démo immédiate** : ouvrir `dist/BBL_Energy.html` dans Chrome ou Edge (données fictives sur cet appareil).
- **Production** : Node.js ≥ 22.13, puis `node server/server.js --init` et `node server/server.js` (ou les fichiers `.bat` sous Windows).

Documentation :
- `docs/INSTALLATION.md` — installation, mise en ligne HTTPS, sauvegardes.
- `docs/RAPPORT_CORRECTIONS.md` — audit, corrections, fonctionnalités opérationnelles et intégrations externes restantes.

Modifier le code dans `app/` puis lancer `node build.js`. Tests : `npm test`.
L'application d'origine (v6) est conservée sans modification dans `original/`.
