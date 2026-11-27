# BBL Energy — Installation et déploiement sur Render (V7.0 détaillée)

Procédure écrite pour une personne non développeuse. Les étapes marquées 🔐 demandent **vos** identifiants : personne d’autre ne doit les saisir.

## 1. Ce qu’il faut savoir avant de commencer

- L’application est un seul service web Node.js. La base de données **SQLite** (comptes, ventes, stocks, visites, **photos**, rapports) et les sauvegardes sont écrites dans le dossier `DATA_DIR`.
- Sur Render, ce dossier doit être un **disque persistant** (`/var/data`), sinon **tout est perdu au redémarrage**. Le fichier `render.yaml` le configure déjà (offre *Starter* + disque de 1 Go).
- **N’utilisez pas l’offre gratuite** : pas de disque (perte des données) et mise en veille (les rapports de 08h00 ne partiraient pas).
- Avec un disque, Render n’autorise qu’**une seule instance** et un redéploiement entraîne une interruption de quelques secondes : déployez de préférence en dehors des heures de terrain.
- Le serveur n’utilise aucune bibliothèque externe (pas de `npm install`) : Node.js 24 suffit.

## 2. Vérifications déjà faites dans le projet

| Point | État |
|---|---|
| Démarrage | `node server/server.js --auto-init` ; une base de production vide est créée **uniquement** si aucune base n’existe |
| Contrôle de santé | `/api/health` (Render redémarre le service s’il ne répond plus) |
| Variables d’environnement | `DATA_DIR=/var/data`, `TRUST_PROXY=1`, `FORCE_SECURE_COOKIE=1`, `ADMIN_PASSWORD` (demandé à la création, jamais écrit dans le code) |
| Persistance | base `/var/data/bbl.db` (mode WAL) + photos dans la base + sauvegardes `/var/data/backups/` |
| Migration V7.0 détaillée | automatique au premier démarrage de la nouvelle version : **copie intégrale préalable** (`backups/...-avant-migration-v7.1.json.gz`) + point de restauration ; ajouts uniquement, aucune donnée modifiée ni supprimée |
| Sessions | cookie sécurisé HttpOnly, 12 h glissantes ; sessions conservées en base (un redémarrage ne déconnecte personne) |
| Tâches planifiées | rapports IA à 08h00 heure de Côte d’Ivoire (= 08h00 UTC, heure du serveur Render) ; alertes J+7 des dotations toutes les 15 min ; sauvegardes toutes les 6 h ; copie intégrale quotidienne |
| Journaux | onglet **Logs** de Render ; aucun mot de passe ni clé n’y est écrit (seul le mot de passe provisoire de premier démarrage apparaît si `ADMIN_PASSWORD` est vide — à éviter) |
| Secrets | aucun secret dans le code ; clé IA éventuelle uniquement dans les variables Render |

## 3. Première installation (nouveau service)

1. 🔐 Créer un dépôt **privé** GitHub et y déposer le dossier du projet (sans le dossier `data/`, déjà exclu par `.gitignore`).
2. 🔐 Sur <https://dashboard.render.com> : **New → Blueprint**, choisir le dépôt. Render lit `render.yaml`.
3. 🔐 Saisir `ADMIN_PASSWORD` (10 caractères minimum). Valider : le service, le disque et le certificat HTTPS sont créés.
4. Ouvrir l’adresse `https://bbl-energy.onrender.com` (ou votre domaine), se connecter avec `admin` et ce mot de passe.
5. DCM → **Paramètres → Comptes** : créer les comptes (DG, DAF, **Responsable Communication**, commerciaux, structures…). Chaque mot de passe provisoire est affiché une seule fois.
6. DCM → **Visibilité → Catalogue** : créer les références de supports. Puis la Responsable Communication enregistre les **entrées au stock central**.

## 4. Mise à jour d’un service existant (production) — à faire seulement après votre validation

Avant :
1. DCM → Paramètres → Sauvegardes → **Télécharger la copie intégrale de la base** (fichier `.db`, photos comprises) et **la sauvegarde des données (JSON)**. Conservez-les sur votre ordinateur.
2. Noter le numéro du déploiement actuel dans Render (onglet **Events**) : il sert au retour arrière.
3. Faire d’abord l’essai sur le **service de recette** : Blueprint `render-recette.yaml`, procédure et cahier de recette dans `docs/RECETTE.md`.

Déploiement :
4. 🔐 Pousser la nouvelle version sur la branche reliée à Render (ou *Manual Deploy → Deploy latest commit*).
5. Dans **Logs**, vérifier les lignes : `Migration des données vers le schéma 71 effectuée (sauvegarde préalable : …)` puis `serveur démarré`.
6. Contrôles (5 minutes) : connexion DCM, un commercial, la Responsable Communication ; ouvrir Visibilité, Horaires, Rapports IA ; vérifier que les anciennes ventes et stocks sont présents.

## 5. Retour à la version précédente (si quelque chose ne va pas)

1. Render → **Events** → déploiement précédent → **Rollback**. L’ancien code redémarre sur la **même base** : la migration n’ayant fait qu’ajouter des informations, l’ancienne version les ignore et continue de fonctionner.
2. Si des données devaient être remises dans l’état d’avant la mise à jour : DCM → Paramètres → Sauvegardes → point de restauration « **Avant migration V7.0 détaillée** » → Restaurer (l’état courant est lui-même conservé).
3. En dernier recours : restaurer la copie intégrale `.db` téléchargée à l’étape 4.1 (voir `SAUVEGARDE_RESTAURATION.md`, § 4).

## 6. Activer la reformulation des rapports par IA (facultatif, après décision du DCM)

Par défaut, les rapports sont rédigés automatiquement à partir des chiffres du SI, sans service externe. Pour activer une reformulation par IA :
1. Le DCM valide le fournisseur, le coût et la conservation des données (section 19.13).
2. 🔐 Render → Environment : ajouter `AI_PROVIDER=anthropic` et `AI_API_KEY=<clé>` (facultatif : `AI_MODEL`). Enregistrer (redémarrage automatique).
3. La reformulation ne peut ajouter aucun chiffre : si un nombre absent des agrégats apparaît, le texte IA est rejeté et la rédaction automatique est conservée. Une panne IA n’empêche ni la génération ni les ventes.

## 7. Domaine personnalisé (facultatif)

🔐 Render → Settings → Custom Domains → ajouter `app.votre-domaine.ci`, puis créer chez votre registraire l’enregistrement DNS indiqué. Le certificat HTTPS est automatique. HTTPS est **obligatoire** pour le GPS et la caméra des téléphones.

## 8. Installation sur un ordinateur (essai local)

Node.js 24 (<https://nodejs.org>) puis, dans le dossier du projet :

```powershell
node server/server.js --init --demo
```

```powershell
node server/server.js
```

Ouvrir <http://localhost:8080>. Les identifiants de démonstration sont dans `data\IDENTIFIANTS_INITIAUX.txt` (à supprimer ensuite). Tests automatisés :

```powershell
npm test
```
