# BBL Energy — Installation et lancement

Deux façons d'utiliser l'application, avec **le même fichier d'interface** :

| | Mode local (démo) | Mode serveur (production) |
|---|---|---|
| Lancement | Ouvrir `dist/BBL_Energy.html` dans Chrome / Edge | `node server/server.js` puis ouvrir l'adresse du serveur |
| Données | Navigateur de **cet appareil uniquement** | Base SQLite centralisée, partagée par tous |
| Connexion | Bouton de profil (démonstration, **aucune sécurité**) | Identifiant + mot de passe, droits contrôlés par le serveur |
| Plusieurs appareils | Non | Oui (synchronisation toutes les 20 s et à chaque opération) |
| Sauvegarde | Export / import manuel d'un fichier JSON | Automatique + manuelle + points de restauration |

---

## 1. Prérequis (mode serveur)

- **Node.js 22.13 ou plus récent** (recommandé : Node.js 24 LTS) — <https://nodejs.org>. Aucune autre dépendance : pas de `npm install`.
- Un ordinateur ou serveur allumé en permanence (Windows, Linux ou macOS).
- **Pour une utilisation sur téléphone : une adresse HTTPS** (nom de domaine + certificat). Sans HTTPS, les navigateurs mobiles **bloquent le GPS et la caméra**. Voir § 4.

Vérifier : `node --version` doit afficher `v22.13` ou plus.

## 2. Essai rapide sur un PC Windows

1. Décompresser le dossier, par exemple dans `C:\BBL-Energy`.
2. Double-cliquer **`INITIALISER_DEMO.bat`** (base de démonstration, données fictives) — ou **`INITIALISER_PRODUCTION.bat`** (base vide).
   Les identifiants provisoires s'affichent et sont écrits dans `data\IDENTIFIANTS_INITIAUX.txt`.
3. Double-cliquer **`DEMARRER_SERVEUR.bat`**.
4. Ouvrir <http://localhost:8080> dans Chrome ou Edge, se connecter avec `admin` et le mot de passe provisoire, puis choisir un nouveau mot de passe.
5. **Supprimer `data\IDENTIFIANTS_INITIAUX.txt`** après avoir distribué les accès.

Depuis un autre appareil du même réseau Wi-Fi : `http://<adresse-IP-du-PC>:8080` (autoriser le port 8080 dans le pare-feu Windows). GPS et caméra resteront bloqués sur téléphone tant que l'accès n'est pas en HTTPS.

## 3. Commandes

```bash
node build.js                                  # régénère dist/BBL_Energy.html après modification de app/*.js
node server/server.js --init --demo            # base de démonstration (+ comptes de test pour chaque profil)
node server/server.js --init --admin dg.bbl    # base de production vide, compte manager « dg.bbl »
node server/server.js                          # démarrage
node server/server.js --reset-password koffi   # nouveau mot de passe provisoire (compte oublié ou bloqué)
npm test                                       # 72 tests automatisés (règles de gestion, V7.0 détaillée, serveur)
```

Hébergement Render : voir `docs/DEPLOIEMENT_RENDER.md`. Sauvegardes : `docs/SAUVEGARDE_RESTAURATION.md`.

Variables d'environnement : `PORT` (8080), `HOST` (0.0.0.0), `DATA_DIR` (./data), `SESSION_HOURS` (12),
`BACKUP_HOURS` (6), `BACKUP_KEEP` (30), `DB_BACKUP_KEEP` (7 copies intégrales), `TRUST_PROXY=1` (derrière un proxy HTTPS), `FORCE_SECURE_COOKIE=1`,
`REPORT_HOUR` (8, heure UTC = heure d'Abidjan), `AI_PROVIDER` / `AI_API_KEY` / `AI_MODEL` (reformulation IA facultative, après validation du DCM).

## 4. Mise en production (accès par téléphone, HTTPS)

Recommandé : un petit serveur Linux (VPS) avec un nom de domaine, par exemple `app.bbl-energy.ci`.

1. Copier le projet dans `/opt/bbl-energy`, installer Node.js 24.
2. `cd /opt/bbl-energy && node server/server.js --init --admin <identifiant>`
3. Installer le service : `deploy/bbl-energy.service` (redémarrage automatique).
4. Installer **Caddy** (<https://caddyserver.com>) avec `deploy/Caddyfile` : le certificat HTTPS est obtenu et renouvelé automatiquement.
5. Ouvrir `https://app.bbl-energy.ci` sur les téléphones → menu du navigateur → « Ajouter à l'écran d'accueil ».
6. Programmer `deploy/sauvegarde_externe.sh` (copie quotidienne des sauvegardes hors du serveur).

Alternative conteneur : `deploy/Dockerfile`.

## 5. Premiers pas en production

1. **Paramètres → Équipe & catalogue** : vérifier les prix du catalogue, créer les commerciaux BBL et leurs objectifs.
2. **Réseaux → Créer un partenaire ou un distributeur** (le contrat est créé avec l'organisation), puis **Contrats** pour ajuster prix, crédit, échéances.
3. **Stocks → Entrée usine / fournisseur** pour le stock initial du dépôt (approbation puis comptage à la réception).
4. **Paramètres → Comptes** : créer un compte par personne (profil + périmètre). Le mot de passe provisoire est affiché une seule fois.
5. Les commerciaux créent les PDV sur le terrain (position GPS capturée devant le point de vente).

## 6. Sauvegarde et restauration

- **Automatique** : fichier compressé toutes les 6 h dans `data/backups/` (30 conservés) + au démarrage et à l'arrêt.
- **Points de restauration** : toutes les 25 opérations, au démarrage, avant chaque restauration (60 conservés).
- **Manuelle** : Paramètres → Sauvegardes → « Télécharger une sauvegarde complète ».
- **Restauration** : Paramètres → Sauvegardes (point de restauration ou fichier). L'état précédent est conservé.
- La base complète est le fichier `data/bbl.db` : le copier serveur arrêté = sauvegarde intégrale (comptes compris).
- Indispensable : conserver une copie **hors du serveur** (§ 4, étape 6).

## 7. Mode local (démo sur un seul appareil)

Ouvrir `dist/BBL_Energy.html`. Les données restent dans le navigateur ; le menu `⋯` permet d'exporter / importer une sauvegarde et de réinitialiser la démo.
Ce mode ne doit pas être utilisé pour des données réelles partagées.
