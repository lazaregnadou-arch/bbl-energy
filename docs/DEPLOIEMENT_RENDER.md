# BBL Energy — Déploiement sur Render (production)

Procédure écrite pour une personne non développeuse. Les étapes marquées 🔐 demandent **vos** identifiants (GitHub, Render) : personne d’autre ne doit les saisir.
La recette (environnement d’essai séparé) est décrite dans `docs/RECETTE.md` : elle se fait **avant** toute mise à jour de la production.

---

## 1. Principes

- L’application est **un seul service web** Node.js 24 : le backend (`backend/`) sert l’interface construite par le frontend (`frontend/dist`). Une seule dépendance, le pilote PostgreSQL `pg`.
- ⚠️ **Depuis la séparation backend / frontend, les commandes du service changent** : *Build Command* `npm ci --omit=dev && npm run build`, *Start Command* `node backend/src/server.js --auto-init`. À modifier dans **Settings** du service (production et recette, créés à la main) **avant** de déployer cette version, sinon le déploiement échoue.
- Depuis la v7.1, la base **PostgreSQL**, hébergée chez **Neon** (neon.tech, hors de Render ; variable `DATABASE_URL` = adresse de connexion Neon, § 3 bis), contient tout : comptes, ventes, stocks, visites, **photos et preuves**, rapports IA, journal. `DATA_DIR` ne reçoit plus que les sauvegardes. Reprise d’une base SQLite existante : `npm run migrer:sqlite -- /var/data/bbl.db` depuis l’onglet **Shell** du service, une fois `DATABASE_URL` renseignée (`docs/INSTALLATION.md`).
- Sur Render, `DATA_DIR` doit être un **disque persistant** monté sur `/var/data` (sauvegardes). Sans `DATABASE_URL` ou sans disque, le démarrage est refusé.
- **Garde-fou** : sur Render, la production **refuse de démarrer** si `DATA_DIR` n’est pas défini. Elle affiche alors dans les journaux « Démarrage refusé : stockage non persistant ».
- **Mot de passe administrateur obligatoire** : au tout premier démarrage sur un disque vide, `ADMIN_PASSWORD` (10 caractères minimum) doit être défini. Sinon le démarrage est refusé et aucune base n’est créée. Aucun mot de passe n’est jamais écrit dans les journaux.
- Avec un disque, Render n’autorise qu’**une instance**. Un déploiement provoque une interruption de quelques secondes : déployez hors des heures de terrain.
- **Branches Git** : `main` = production, déployée **à la main uniquement** ; `recette` = recette, déployée automatiquement à chaque envoi sur cette branche.

## 2. État constaté du service de production (lecture du 27/11/2026)

| Réglage | Actuel | Requis | Action |
|---|---|---|---|
| Nom / adresse | `bbl-energy` · `https://bbl-energy.onrender.com` | inchangé | — |
| Mode de création | manuel (pas de Blueprint) | manuel | Les réglages se font **dans la page Render** ; `render.yaml` sert de référence |
| Offre | **Free** | **Starter** | 🔐 à changer (§ 3, étape 2) |
| Disque persistant | **aucun** | 1 Go sur `/var/data` | 🔐 à ajouter (§ 3, étape 3) |
| `DATA_DIR` | **absent** | `/var/data` | 🔐 à ajouter (§ 3, étape 4) |
| Déploiement automatique | **On Commit** | **Off** | 🔐 à désactiver **en premier** (§ 3, étape 1) |
| Branche | `main` | `main` | ✅ |
| Build / Start / Health | `npm ci --omit=dev && npm run build` · `node backend/src/server.js --auto-init` · `/api/health` | à mettre à jour (v7.1) | 🔐 |
| Région | Frankfurt | Frankfurt | ✅ |
| Variables présentes | `ADMIN_LOGIN`, `ADMIN_PASSWORD`, `FORCE_SECURE_COOKIE`, `NODE_NO_WARNINGS`, `NODE_VERSION`, `TRUST_PROXY` | + `DATA_DIR`, `BACKUP_KEEP`, `DB_BACKUP_KEEP` | 🔐 § 3, étape 4 |
| Version en ligne | `cf50b67` (V7 du 26/11) | V7.0 détaillée | après la recette (§ 4) |

Aucune donnée réelle n’a été saisie dans ce service (confirmé le 27/11/2026) : il n’y a rien à sauvegarder avant ces changements.
La page *Settings* affiche une adresse secrète de déclenchement des déploiements (*Deploy Hook*) : ne la communiquez à personne. En cas de doute, cliquez sur *Regenerate hook*.

## 3. Mettre le service de production en conformité (🔐 vous, dans Render) — avant toute publication de `main`

Dans <https://dashboard.render.com> → projet *My project* → service **bbl-energy**.

1. **Settings → Auto-Deploy → Edit → Off → Save.** C’est indispensable avant de publier `main` : sinon, la publication déploierait immédiatement en production.
2. **Settings → Instance Type (Compute Plan) → Starter.** Changement payant (environ 7 USD par mois) : relisez le montant affiché avant de confirmer.
3. **Disks → Add Disk** :
   - *Name* : `bbl-data` ;
   - *Mount Path* : `/var/data` ;
   - *Size* : `1` Go.
4. **Environment → Add Environment Variable** :
   - `DATABASE_URL` = adresse de connexion du projet Neon de production (§ 3 bis) ;
   - `DATA_DIR` = `/var/data` ;
   - `BACKUP_KEEP` = `30` ;
   - `DB_BACKUP_KEEP` = `7`.
   - Vérifier aussi que `NODE_VERSION` vaut `24`, et que `ADMIN_PASSWORD` est défini avec **au moins 10 caractères**. Sinon, saisissez-en un nouveau, conservé dans un endroit sûr.
5. Enregistrer. Render redémarre le service sur l’**ancienne version** (`cf50b67`), qui crée une base vide sur le disque. C’est normal, puisqu’aucune donnée n’existait.
6. Vérifier dans **Logs** la ligne `Base de production créée`, puis la connexion avec `admin`.

## 3 bis. Base de données Neon (🔐 vous, sur <https://console.neon.tech>)

1. **Créer un projet** par environnement : `bbl-production` et `bbl-recette`, région **AWS Europe Central 1 (Frankfurt)**, la même que Render. Base : `bbl`.
   Jamais une *branche* Neon de la production pour la recette : elle en copierait les données réelles.
2. **Connect** → base `bbl` → cocher **Connection pooling** → copier l’adresse complète :
   `postgresql://…@ep-…-pooler.eu-central-1.aws.neon.tech/bbl?sslmode=require&channel_binding=require`.
   La coller dans Render → **Environment** → `DATABASE_URL` (valeur secrète : ne jamais l’écrire dans un fichier publié). `PGSSL` est inutile : l’adresse impose déjà le chiffrement.
3. Ne pas définir `DB_SCHEMA` avec l’adresse *pooler* (refusé au démarrage) ; le serveur crée lui-même ses tables au premier démarrage.
4. **Points d’attention** :
   - offre gratuite : **0,5 Go** par projet, et **les photos sont stockées dans la base** (environ 50 à 100 Ko chacune) : surveiller *Storage* dans la console Neon et passer à l’offre payante avant la limite ;
   - la base se met en **veille** après quelques minutes sans activité : la première requête qui suit attend son réveil (en général moins d’une seconde) ; les connexions coupées pendant la veille sont rétablies automatiquement ;
   - Neon permet de **restaurer la base à un instant passé** (durée selon l’offre) : cela complète, sans les remplacer, les sauvegardes du disque `/var/data` et la copie hors site.
5. Reprise d’une base existante : copie intégrale téléchargée depuis l’ancienne production, puis `--restaurer-complet` avec `DATABASE_URL` pointant vers Neon (`docs/SAUVEGARDE_RESTAURATION.md`).

## 4. Mettre à jour la production avec la nouvelle version — après validation de la recette

Avant :
1. Recette validée (cahier de `docs/RECETTE.md` entièrement coché, ou écarts acceptés par écrit par le DCM).
2. DCM de production → Paramètres → Sauvegardes : télécharger la **copie intégrale de la base** (`.db`) et la **sauvegarde des données** (JSON).
3. Noter le dernier déploiement réussi (Render → **Events**) : il sert au retour arrière.

Publication et déploiement :
4. 🔐 Publier la branche `main` sur GitHub (commande au § 7). Le déploiement automatique étant désactivé, rien ne part en production à ce moment-là.
5. 🔐 Render → service `bbl-energy` → **Manual Deploy → Deploy latest commit**.
6. Dans **Logs**, vérifier :
   - `Migration des données vers le schéma 72 effectuée (sauvegarde préalable : …-avant-migration-schema72.json.gz)` (seulement si une base existait déjà) ;
   - puis `serveur démarré … environnement PRODUCTION`.
7. Contrôles (5 minutes) :
   - connexion du DCM, d’un commercial, de la Responsable Communication et d’un gestionnaire ;
   - ouvrir Visibilité, Horaires, Rapports IA ;
   - Paramètres → Général : contrôle d’intégrité à 0 incohérence ;
   - Paramètres → Sauvegardes : une copie intégrale du jour est présente.

## 5. Retour à la version précédente

1. Render → **Events** → déploiement précédent → **Rollback**. L’ancienne version redémarre sur la **même base** : la migration n’ayant fait qu’ajouter des informations, elle continue de fonctionner.
2. Pour remettre les données dans l’état d’avant la mise à jour : Paramètres → Sauvegardes → point de restauration « **Avant migration des données (schéma 72)** » → Restaurer. L’état courant reste lui-même récupérable.
3. En dernier recours : restaurer la copie intégrale `.db` téléchargée à l’étape 4.2 (`docs/SAUVEGARDE_RESTAURATION.md`, § 4).

## 6. Stockage, photos et sauvegardes sur le disque (vérifié le 28/11/2026)

| Élément | Emplacement sur le disque | Vérification |
|---|---|---|
| Base PostgreSQL (v7.1) | projet **Neon** `bbl-production` (adresse dans `DATABASE_URL`) | conservée après redémarrage |
| Photos et preuves | dans la base (table `photos`), accès contrôlé par profil | photo relue après redémarrage (HTTP 200, image/png) |
| Sauvegardes des données | `/var/data/backups/bbl-…json.gz` (toutes les 6 h, au démarrage, à l’arrêt) | présentes |
| Copies intégrales (photos comprises) | `/var/data/backups/bbl-complet-….json.gz` (quotidiennes, 7 conservées) | présentes |
| Sauvegarde avant migration | `/var/data/backups/…-avant-migration-schema72.json.gz` | testée automatiquement |
| Sessions de connexion | dans la base | un redémarrage ne déconnecte personne |

Aucune écriture n’a lieu hors de `DATA_DIR`, sauf l’interface construite par `npm run build` (`frontend/dist`), reconstruite à chaque déploiement.

Réglages de l'interface (facultatifs) : le fichier `frontend/.env` n'est pas publié sur GitHub ; sur Render, ajouter les variables `BBL_…`
(`BBL_SYNC_SECONDS`, `BBL_APP_TITLE`…, voir `frontend/.env.exemple`) dans **Environment** : elles sont lues pendant le *Build*, donc relancer un déploiement après modification.
Ces sauvegardes sont sur le disque du service Render, séparé de la base Neon : organisez en plus une copie hors site (`docs/SAUVEGARDE_RESTAURATION.md`, § 3).

## 7. Publier sur GitHub — uniquement sur autorisation explicite

Le dépôt local de référence est le dossier `Documents\GitHub\bbl-energy` de votre profil (dans OneDrive), ouvert dans GitHub Desktop.

- **Avec GitHub Desktop** : choisir le dépôt `bbl-energy`, sélectionner la branche **`recette`** → *Publish branch* (ou *Push origin*). Ensuite, **seulement après la recette et l’étape § 3.1**, sélectionner `main` → *Push origin*.
- **En ligne de commande**, à lancer séparément (d’abord `recette`, puis `main` après validation) :

```powershell
git -C "$env:USERPROFILE\OneDrive\Documents\GitHub\bbl-energy" push -u origin recette
```

```powershell
git -C "$env:USERPROFILE\OneDrive\Documents\GitHub\bbl-energy" push origin main
```

Si `git` n’est pas reconnu, utilisez GitHub Desktop.

## 8. Reformulation des rapports par IA (facultatif, après décision du DCM)

Par défaut, les rapports sont rédigés automatiquement à partir des chiffres du système, sans service externe. Pour activer la reformulation par IA :
- 🔐 Render → Environment : `AI_PROVIDER=anthropic` et `AI_API_KEY=<clé>` (facultatif : `AI_MODEL`).
- Tout texte contenant un nombre absent des chiffres du système est rejeté.
- Une panne de l’IA n’empêche ni la génération des rapports ni les ventes.

## 9. Domaine personnalisé (facultatif)

🔐 Render → Settings → Custom Domains → `app.votre-domaine.ci`, puis enregistrement DNS chez votre registraire. Le certificat HTTPS est automatique. HTTPS est obligatoire pour le GPS et la caméra des téléphones.

## 10. Essai sur un ordinateur

Avec Node.js 24 (<https://nodejs.org>), dans le dossier du projet :

```powershell
npm run init:demo
```

```powershell
npm start
```

Ouvrir <http://localhost:8080> ; identifiants de démonstration dans `data\IDENTIFIANTS_INITIAUX.txt` (à supprimer ensuite). Tests :

```powershell
npm test
```
