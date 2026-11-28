# BBL Energy — Sauvegarde et restauration

## 1. Ce qui est sauvegardé automatiquement (dans `DATA_DIR/backups`, sur le disque persistant)

| Type | Contenu | Fréquence | Conservation |
|---|---|---|---|
| Sauvegarde des données `bbl-AAAAMMJJHHMM-vN.json.gz` | état métier complet + liste des comptes (sans mots de passe) | toutes les 6 h, au démarrage, à l’arrêt, avant toute restauration | 30 fichiers (`BACKUP_KEEP`) |
| **Copie intégrale** `bbl-complet-AAAAMMJJHHMM-quotidienne.db` | **toute la base** : données, comptes, **photos et preuves**, rapports IA et statuts de lecture, journal technique | 1 fois par jour (et à la demande) | 7 fichiers (`DB_BACKUP_KEEP`) |
| Points de restauration | état métier versionné | toutes les 25 opérations, au démarrage, avant migration, avant restauration | 60 |
| Avant migration des données | état d’origine complet | une fois, au premier démarrage d’une version qui fait évoluer le schéma | permanent (fichier `…-avant-migration-schema72.json.gz`) |

⚠️ Ces fichiers sont sur **le même disque** que la base. Il faut obligatoirement une copie **hors du serveur** (§ 3).
⚠️ Les sauvegardes ne sont pas chiffrées par l’application : conservez-les dans un espace protégé (exigence 16.04 « chiffrée » : partiellement satisfaite).

## 2. Sauvegarde manuelle (DCM)

Paramètres → Sauvegardes :
- **Télécharger la copie intégrale de la base** → fichier `.db` (photos comprises). À faire avant chaque mise à jour.
- **Télécharger une sauvegarde des données (JSON)** → fichier lisible, sans les photos.

## 3. Copie hors site (à mettre en place)

Une fois par semaine au minimum : télécharger la copie intégrale (§ 2) et la ranger sur un stockage externe sécurisé (disque chiffré, espace cloud de l’entreprise). Sur un serveur Linux, le script `deploy/sauvegarde_externe.sh` peut être programmé. Vérifiez aussi dans Render (onglet *Disks*) les instantanés automatiques proposés par l’hébergeur.

## 4. Restaurer

**a) Revenir à un état métier antérieur (le plus courant)** — Paramètres → Sauvegardes → *Points de restauration* → *Restaurer*, ou *Restaurer depuis un fichier* (JSON). L’état actuel est conservé comme point de restauration : l’opération est réversible. Les comptes et les photos ne sont pas touchés.

**b) Restauration intégrale (base perdue ou corrompue)** — avec une copie `.db` :
1. 🔐 Render → arrêter le service (*Suspend*) ou, sur un ordinateur, arrêter le serveur.
2. Remplacer `/var/data/bbl.db` par la copie (renommée `bbl.db`) et supprimer `bbl.db-wal` et `bbl.db-shm` s’ils existent. Sur Render, utiliser l’onglet **Shell** du service (ou demander l’assistance Render) pour copier le fichier sur le disque.
3. Redémarrer. Vérifier la connexion du DCM et quelques données récentes.

**c) Tester une restauration** (recommandé avant la production, exigence 16.04) : sur un ordinateur, copier un fichier `.db` dans un dossier vide nommé `data`, renommé `bbl.db`, puis lancer `node server/server.js` et vérifier les données. Cela ne touche jamais la production.

## 5. Règles impératives

- Ne jamais lancer `--init --force` sur la production (l’ancienne base serait mise de côté et une base vide créée).
- Ne jamais supprimer le disque Render `bbl-data`.
- Après chaque restauration, vérifier : Paramètres → Général → *Contrôle d’intégrité* (doit indiquer 0 incohérence).
