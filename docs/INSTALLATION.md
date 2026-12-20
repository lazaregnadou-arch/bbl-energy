# BBL Energy — Installation et lancement

Deux façons d'utiliser l'application, avec **le même fichier d'interface** :

| | Mode local (démo) | Mode serveur (production) |
|---|---|---|
| Lancement | Ouvrir `frontend/dist/BBL_Energy.html` dans Chrome / Edge | `npm start` puis ouvrir l'adresse du serveur |
| Données | Navigateur de **cet appareil uniquement** | Base **PostgreSQL** centralisée, partagée par tous |
| Connexion | Bouton de profil (démonstration, **aucune sécurité**) | Identifiant + mot de passe, droits contrôlés par le serveur |
| Plusieurs appareils | Non | Oui (synchronisation toutes les 20 s et à chaque opération) |
| Sauvegarde | Export / import manuel d'un fichier JSON | Automatique + manuelle + points de restauration |

---

## 1. Prérequis (mode serveur)

- **Node.js 22.13 ou plus récent** (recommandé : Node.js 24 LTS) — <https://nodejs.org>.
- **PostgreSQL 15 ou plus récent** (testé avec la 18) — <https://www.postgresql.org/download/>, ou une base gérée par l'hébergeur (Render, etc.).
- Une seule dépendance Node (backend) : le pilote `pg`, installé par `npm ci --omit=dev` à la racine (les fichiers `.bat` le font automatiquement au premier lancement).
- Organisation : `backend/` (serveur), `frontend/` (interface, construite par `npm run build` dans `frontend/dist`), `shared/` (règles métier communes). Voir `README.md`.
- Un ordinateur ou serveur allumé en permanence (Windows, Linux ou macOS).
- **Pour une utilisation sur téléphone : une adresse HTTPS** (nom de domaine + certificat). Sans HTTPS, les navigateurs mobiles **bloquent le GPS et la caméra**. Voir § 4.

Vérifier : `node --version` doit afficher `v22.13` ou plus, `psql --version` 15 ou plus.

### Créer la base PostgreSQL

```sql
-- en tant qu'administrateur PostgreSQL (psql -U postgres)
CREATE USER bbl WITH PASSWORD 'un-mot-de-passe-solide';
CREATE DATABASE bbl OWNER bbl;
```

Le serveur crée lui-même ses tables au premier lancement.

### Configurer le backend : fichier `backend/.env`

Copier `backend/.env.exemple` en **`backend/.env`** et renseigner au minimum
`DATABASE_URL=postgres://bbl:MOTDEPASSE@localhost:5432/bbl`. Toutes les variables du serveur y sont décrites (port, proxy, sauvegardes, recette, IA…).
- Le fichier contient des secrets : il est exclu de Git (`.gitignore`) et de l'image Docker (`.dockerignore`).
- Les variables déjà définies par l'hébergeur, systemd ou la ligne de commande sont **prioritaires** sur le fichier.
- Autre fichier : `ENV_FILE=/chemin/fichier.env` ; aucun fichier : `ENV_FILE=aucun`.
- Chemins relatifs (`DATA_DIR`, `FRONTEND_DIST`) : par rapport au dossier `backend/`.

### Configurer le frontend : fichier `frontend/.env` (facultatif)

Copier `frontend/.env.exemple` en **`frontend/.env`** pour changer les réglages de l'interface, puis relancer `npm run build`
(le serveur recharge la page tout seul). Sans ce fichier, les valeurs par défaut s'appliquent.

| Variable | Défaut | Rôle |
|---|---|---|
| `BBL_APP_TITLE` | BBL Energy — Application commerciale | titre de l'onglet |
| `BBL_API_URL` | `api/` | chemin de l'API sur le même site, terminé par `api/` (ex. `/bbl/api/` derrière un proxy) |
| `BBL_SYNC_SECONDS` | 20 | synchronisation automatique (5 à 600 s) |
| `BBL_RETRY_SECONDS` | 15 | nouvelle tentative si le serveur est injoignable (5 à 600 s) |
| `BBL_GPS_TIMEOUT_SECONDS` | 20 | délai maximal de la position GPS (5 à 120 s) |
| `BBL_PAGE_SIZE` | 10 | lignes par page dans les longs tableaux et listes (5 à 100) |

- Ces valeurs sont **écrites dans la page** : elles sont publiques. **Aucun secret** dans ce fichier (les secrets vont dans `backend/.env`).
- Seules les variables `BBL_…` sont lues ; une valeur invalide arrête la construction avec un message clair.
- Les variables d'environnement déjà définies (Render, Docker `--build-arg`, ligne de commande) sont prioritaires ;
  autre fichier : `FRONTEND_ENV_FILE=/chemin/fichier.env` ; aucun fichier : `FRONTEND_ENV_FILE=aucun`.

## 2. Essai rapide sur un PC Windows

1. Décompresser le dossier, par exemple dans `C:\BBL-Energy`. Installer PostgreSQL et créer la base (§ 1).
2. Copier `backend\.env.exemple` en **`backend\.env`** et y mettre le mot de passe de la base (`DATABASE_URL`).
3. Double-cliquer **`INITIALISER_DEMO.bat`** (base de démonstration, données fictives) — ou **`INITIALISER_PRODUCTION.bat`** (base vide).
   Les identifiants provisoires s'affichent et sont écrits dans `backend\data\IDENTIFIANTS_INITIAUX.txt`.
4. Double-cliquer **`DEMARRER_SERVEUR.bat`**.
5. Ouvrir <http://localhost:8080> dans Chrome ou Edge, se connecter avec `admin` et le mot de passe provisoire, puis choisir un nouveau mot de passe.
6. **Supprimer `backend\data\IDENTIFIANTS_INITIAUX.txt`** après avoir distribué les accès.

Depuis un autre appareil du même réseau Wi-Fi : `http://<adresse-IP-du-PC>:8080` (autoriser le port 8080 dans le pare-feu Windows). GPS et caméra resteront bloqués sur téléphone tant que l'accès n'est pas en HTTPS.

## 3. Commandes

```bash
# depuis la racine du projet
npm run build                                  # construit le frontend (frontend/dist) après modification de frontend/src ou shared/engine.js
npm run init:demo                              # base de démonstration (+ comptes de test pour chaque profil)
npm run init:prod -- --admin dg.bbl            # base de production vide, compte manager « dg.bbl »
npm start                                      # démarrage du backend
node backend/src/server.js --reset-password koffi   # nouveau mot de passe provisoire (compte oublié ou bloqué)
node backend/src/server.js --restaurer-complet backend/data/backups/bbl-complet-….json.gz   # restauration d'une copie intégrale (serveur arrêté)
npm run migrer:sqlite -- data/bbl.db           # transfert d'une base SQLite de la v7.0 vers PostgreSQL (§ 8)
npm test                                       # tous les tests (règles métier + serveur ; PostgreSQL démarré)
npm run test:unitaires                         # tests unitaires : règles métier + frontend, sans base
npm run test:integration                       # tests d’intégration : serveur + API + PostgreSQL
```

Hébergement Render : voir `docs/DEPLOIEMENT_RENDER.md`. Sauvegardes : `docs/SAUVEGARDE_RESTAURATION.md`.

Variables d'environnement : `DATABASE_URL` (postgres://postgres@localhost:5432/bbl), `DB_SCHEMA` (optionnel), `PGSSL=1` (connexion TLS à une base distante),
`PORT` (8080), `HOST` (0.0.0.0), `DATA_DIR` (backend/data : sauvegardes fichiers et identifiants initiaux), `FRONTEND_DIST` (frontend/dist), `SESSION_HOURS` (12),
`BACKUP_HOURS` (6), `BACKUP_KEEP` (30), `DB_BACKUP_KEEP` (7 copies intégrales), `TRUST_PROXY=1` (derrière un proxy HTTPS), `FORCE_SECURE_COOKIE=1`,
`REPORT_HOUR` (8, heure UTC = heure d'Abidjan), `AI_PROVIDER` / `AI_API_KEY` / `AI_MODEL` (reformulation IA facultative, après validation du DCM).
Toutes ces variables peuvent être écrites dans `backend/.env`. Les tests utilisent `TEST_DATABASE_URL` (lue aussi dans `backend/.env`) (postgres://postgres@localhost:5432/bbl_test) et un schéma jetable supprimé à la fin.

## 4. Mise en production (accès par téléphone, HTTPS)

Recommandé : un petit serveur Linux (VPS) avec un nom de domaine, par exemple `app.bbl-energy.ci`.

1. Copier le projet dans `/opt/bbl-energy`, installer Node.js 24 et PostgreSQL, créer la base (§ 1), puis `npm ci --omit=dev && npm run build`.
2. Copier `backend/.env.exemple` en `backend/.env` (droits 600, propriétaire `bbl`) et y écrire `DATABASE_URL=…`, puis `cd /opt/bbl-energy && npm run init:prod -- --admin <identifiant>`
3. Installer le service : `deploy/bbl-energy.service` (redémarrage automatique, lit `/etc/bbl-energy.env`).
4. Installer **Caddy** (<https://caddyserver.com>) avec `deploy/Caddyfile` : le certificat HTTPS est obtenu et renouvelé automatiquement.
5. Ouvrir `https://app.bbl-energy.ci` sur les téléphones → menu du navigateur → « Ajouter à l'écran d'accueil ».
6. Programmer `deploy/sauvegarde_externe.sh` (dump PostgreSQL quotidien + sauvegardes fichiers, hors du serveur).

Alternatives : `render.yaml` (Render : service web + base PostgreSQL gérée, créés ensemble) ou `deploy/Dockerfile` (conteneur).

## 5. Premiers pas en production

1. **Paramètres → Équipe & catalogue** : vérifier les prix du catalogue, créer les commerciaux BBL et leurs objectifs.
2. **Réseaux → Créer un partenaire ou un distributeur** (le contrat est créé avec l'organisation), puis **Contrats** pour ajuster prix, crédit, échéances.
3. **Stocks → Entrée usine / fournisseur** pour le stock initial du dépôt (approbation puis comptage à la réception).
4. **Paramètres → Comptes** : créer un compte par personne (profil + périmètre). Le mot de passe provisoire est affiché une seule fois.
5. Les commerciaux créent les PDV sur le terrain (position GPS capturée devant le point de vente).

## 6. Sauvegarde et restauration

- **Automatique** : fichier compressé toutes les 6 h dans `backend/data/backups/` (30 conservés) + au démarrage et à l'arrêt.
- **Points de restauration** (dans PostgreSQL) : toutes les 200 opérations, au plus tard toutes les heures s'il y a eu de l'activité, au démarrage, avant chaque restauration (60 conservés).
- **Manuelle** : Paramètres → Sauvegardes → « Télécharger une sauvegarde complète ».
- **Restauration** : Paramètres → Sauvegardes (point de restauration ou fichier). L'état précédent est conservé.
- **Sauvegarde intégrale** (comptes, journal et photos compris) : `pg_dump --format=custom -f bbl.dump "$DATABASE_URL"`, restauration par `pg_restore`.
  Sur Render, la base gérée est aussi sauvegardée par l'hébergeur (selon l'offre).
- Indispensable : conserver une copie **hors du serveur** (§ 4, étape 6).

## 8. Passage d'une installation v7.0 (SQLite) à PostgreSQL

1. Arrêter le serveur v7.0. Garder une copie de `data/bbl.db`.
2. Installer PostgreSQL, créer la base (§ 1) et définir `DATABASE_URL`.
3. `npm ci --omit=dev`, renseigner `backend/.env`, puis `npm run migrer:sqlite -- data/bbl.db`
   (état métier, comptes et mots de passe, journal, photos, points de restauration ; le fichier SQLite n'est jamais modifié).
4. Démarrer le serveur : chaque utilisateur se reconnecte une fois (les sessions ne sont pas transférées).

## 9. Organisation des données dans PostgreSQL

- `bbl_rows` : une ligne par vente, mouvement, versement, commission, visite, ligne du grand livre… (colonne `coll` = type).
  Une opération n'écrit que les lignes qu'elle modifie (quelques Ko), quelle que soit la taille de l'historique.
- `bbl_docs` : stocks, paramètres, catalogue, objectifs ; `bbl_meta` : version des données.
- Tables techniques : `users`, `sessions`, `commands` (journal de toutes les opérations), `snapshots`, `photos`, `login_fail`.
- **Vues pour les rapports SQL** (lecture seule, utilisables depuis Excel, Metabase, Power BI…) :
  `v_ventes`, `v_mouvements`, `v_versements`, `v_commissions`, `v_grand_livre`.
  Exemple : `SELECT vendeur, SUM(montant) FROM v_ventes WHERE date > now() - interval '30 days' GROUP BY vendeur;`
- **Synchronisation des navigateurs par différences** : après le premier chargement, chaque opération et chaque rafraîchissement
  ne transportent que les lignes modifiées depuis la version du navigateur, filtrées selon ses droits (quelques Ko au lieu de la vue complète).
  La vue complète est renvoyée automatiquement si le navigateur a plus de 2 000 versions de retard, après un redémarrage du serveur,
  une restauration, ou si son périmètre change (rattachement, nouveau PDV, nouvel utilisateur…).
- Ne **jamais modifier** ces tables à la main : le serveur garde une copie de travail en mémoire et ne relit la base qu'au démarrage.
  Un seul serveur doit être connecté à une même base.

## 7. Mode local (démo sur un seul appareil)

Lancer `npm run build` puis ouvrir `frontend/dist/BBL_Energy.html`. Les données restent dans le navigateur ; le menu `⋯` permet d'exporter / importer une sauvegarde et de réinitialiser la démo.
Ce mode ne doit pas être utilisé pour des données réelles partagées.
