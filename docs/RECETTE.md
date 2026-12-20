# BBL Energy — Environnement de recette et cahier de recette

La **recette** est une copie séparée de l’application, réservée aux essais avant la mise en production.
- Elle a son propre service Render (`bbl-energy-recette`), sa propre adresse, sa propre base et son propre mot de passe administrateur.
- Elle suit sa propre branche Git (`recette`).
- Elle ne contient que des **données fictives**. Elle ne peut ni lire ni modifier la base de production : chaque service Render a ses propres fichiers, et il n’existe aucune base réseau partagée.
- On la reconnaît au bandeau rouge **RECETTE · TEMPORAIRE**, affiché sur l’écran de connexion et en haut de chaque écran ; le titre de l’onglet commence par « RECETTE ».

**Phase 1 (actuelle) : recette entièrement gratuite** (offre *Free* de Render, sans carte bancaire), décrite au § B.
La phase 2, payante, pour les tests de persistance et de sauvegardes, est décrite au § G.

Les étapes marquées 🔐 demandent **vos** identifiants (GitHub, Render) : vous seul les réalisez. Rien n’est publié ni déployé sans votre décision.

---

## A. Branches et circuit de mise à jour

| Branche | Service Render | Déploiement | Contenu |
|---|---|---|---|
| `recette` | `bbl-energy-recette` (à créer, offre gratuite) | **automatique** à chaque envoi sur `recette` | version à tester |
| `main` | `bbl-energy` (production existante) | **manuel uniquement** (Auto-Deploy à désactiver, voir `DEPLOIEMENT_RENDER.md` § 3) | version validée |

Circuit : modification → envoi sur `recette` → essais → validation du DCM → même version envoyée sur `main` → déploiement manuel de la production.

## B. Phase 1 : créer la recette GRATUITE (environ 15 minutes)

### B0. Limites de l’offre gratuite (à connaître avant de tester)
| Limite | Conséquence pour la recette |
|---|---|
| **Base PostgreSQL gratuite** (depuis la v7.1) | Les saisies (visites, photos, dotations, comptes, rapports) sont dans la base `bbl-db-recette` : elles **survivent** aux mises en veille, redémarrages et déploiements. La base gratuite **expire 30 jours** après sa création : la recréer (B2, étape 0) pour une nouvelle campagne, ce qui remet les données fictives à zéro. Pas de disque : les fichiers de sauvegarde (`/tmp/bbl-recette`) sont effacés au redémarrage. |
| **Mise en veille** après environ 15 minutes sans visite | La première ouverture ensuite prend environ une minute. Les données de recette sont conservées (base PostgreSQL). |
| Rapports planifiés de 08h00 | Ne partent pas si le service dort à 08h00. Pour tester les rapports, utilisez le bouton « Recette : simuler la génération » (DCM → Rapports IA). |
| Quota mensuel d’heures gratuites | Partagé entre les services gratuits du compte ; le service s’arrête si le quota est épuisé. |
| Tests de persistance et de sauvegardes | **Impossibles** en phase 1 (tests D1 et D2 du cahier) : à faire en phase 2 (§ G). |

Conseil : faites chaque scénario de test **d’une traite** (sans pause de plus de 15 minutes), et notez les résultats au fur et à mesure.

### B1. Prérequis
1. La branche `recette` est publiée sur GitHub (fait le 28/11/2026 ; la version gratuite sera envoyée sur cette branche après votre autorisation).
2. 🔐 Recommandé avant tout autre envoi : **désactiver l’Auto-Deploy de la production** (`DEPLOIEMENT_RENDER.md`, § 3, étape 1).

### B2. Méthode recommandée : création manuelle (garantie sans moyen de paiement)
**Étape 0 — base de données** : 🔐 **New → PostgreSQL** : Name `bbl-db-recette`, Database `bbl_recette`, Region **Frankfurt** (la même que le service), Instance Type **Free**. Une fois créée, copier son **Internal Database URL** (page de la base, *Connections*).

🔐 <https://dashboard.render.com> → **New → Web Service** → votre dépôt privé `bbl-energy`, puis saisir exactement :

| Champ | Valeur |
|---|---|
| Name | `bbl-energy-recette` |
| Region | Frankfurt |
| Branch | `recette` |
| Runtime | Node |
| Build Command | `npm ci --omit=dev && npm run build` |
| Start Command | `node backend/src/server.js --auto-init` |
| Instance Type | **Free** |
| Health Check Path | `/api/health` (section *Advanced*) |
| Auto-Deploy | On Commit |
| Disk | **aucun** (ne rien ajouter) |

Variables d’environnement (*Environment Variables*) :

| Clé | Valeur |
|---|---|
| `NODE_VERSION` | `24` |
| `NODE_NO_WARNINGS` | `1` |
| `DATABASE_URL` | l’**Internal Database URL** de `bbl-db-recette` (étape 0) — jamais celle de la production |
| `APP_ENV` | `recette` |
| `AUTO_INIT_DEMO` | `1` |
| `DATA_DIR` | `/tmp/bbl-recette` |
| `STORAGE_MODE` | `temporaire` |
| `TRUST_PROXY` | `1` |
| `FORCE_SECURE_COOKIE` | `1` |
| `ADMIN_LOGIN` | `admin` |
| `ADMIN_PASSWORD` | mot de passe du DCM de recette, 10 caractères minimum, **différent** de la production |
| `RECETTE_TEST_PASSWORD` | mot de passe commun des comptes de test, 10 caractères minimum, différent des deux autres |
| `REPORT_TEST_CLOCK` | `1` |

Enfin, cliquer **Deploy Web Service**. Si Render demande une carte bancaire, vérifiez que *Instance Type* est bien **Free** et qu’aucun disque n’est ajouté.

### B3. Variante : Blueprint
**New → Blueprint** → dépôt `bbl-energy`, branche **`recette`**, *Blueprint Path* : `render-recette.yaml` (service et base PostgreSQL `free`, aucun disque) → saisir `ADMIN_PASSWORD` et `RECETTE_TEST_PASSWORD` → vérifier qu’aucun coût n’est affiché et qu’aucune modification du service `bbl-energy` n’est proposée → *Apply*.
Si Render réclame un moyen de paiement pour un Blueprint, utilisez la méthode B2.

### B4. Contrôle d’indépendance (à cocher)
- ☐ Le service s’appelle `bbl-energy-recette` ; son adresse est différente de `bbl-energy.onrender.com`.
- ☐ Il suit la branche **`recette`**, pas `main`.
- ☐ Offre **Free**, aucun disque ; `DATA_DIR` vaut `/tmp/bbl-recette`.
- ☐ `DATABASE_URL` désigne la base `bbl-db-recette` (Free), jamais la base de production.
- ☐ `APP_ENV=recette` et `STORAGE_MODE=temporaire` sont présents ; aucun groupe de variables n’est partagé avec la production.
- ☐ Ses mots de passe sont différents de ceux de la production.
- ☐ Le service `bbl-energy` (production) n’a pas été modifié.

### B5. Premier démarrage et vérification
1. **Logs** : vérifier les lignes `Base de RECETTE (données fictives) créée`, `Comptes de test de RECETTE créés`, puis `serveur démarré … environnement RECETTE`. Aucun mot de passe n’y figure.
2. Ouvrir `https://bbl-energy-recette.onrender.com` : le bandeau **RECETTE · TEMPORAIRE** et l’avertissement « Stockage temporaire » doivent s’afficher.
3. Se connecter avec `admin` et `ADMIN_PASSWORD`.

> Garde-fous vérifiés par les tests automatisés :
> - les données fictives et le stockage temporaire ne sont acceptés que si `APP_ENV=recette` ; en production, le démarrage est refusé ;
> - sans `ADMIN_PASSWORD`, le premier démarrage est refusé ;
> - en production sur Render, l’application refuse de démarrer sans disque pour les sauvegardes (`DATA_DIR`) ;
> - sur Render, sans `DATABASE_URL`, le démarrage est refusé (aucune base n’est créée ailleurs).

## C. Comptes des testeurs (recréés automatiquement à chaque démarrage)

Tous ces comptes se connectent avec le mot de passe `RECETTE_TEST_PASSWORD`. Aucun changement de mot de passe n’est demandé : ce sont des comptes de test, effacés à chaque mise en veille.

| Identifiant | Profil | Ce qu’il permet de tester |
|---|---|---|
| `admin` (mot de passe `ADMIN_PASSWORD`) | DCM | Administration, validations, rapports IA |
| `directeur` | Directeur Général | Vue nationale, notifications |
| `daf.bbl` | DAF | Consultation finance |
| `communication` | Responsable Communication | Stock central, dotations, carte |
| `gest.senior` | Gestionnaire Senior | Consultation nationale |
| `gest.abidjan`, `gest.interieur` | Gestionnaires | Isolation des portefeuilles |
| `koffi`, `awa` | Commerciaux BBL | Visites, dotations, horaires |
| `adjame`, `gbeke` | Distributeurs | Visites de structure, affectation |
| `ivoireboissons` | Partenaire | Réseau, rapports reçus |
| `serge` | Commercial externe | Activité individuelle |

Ne communiquez `RECETTE_TEST_PASSWORD` qu’aux testeurs. Pour le changer : Render → Environment, puis redémarrage du service.
## D. (Phase 2 uniquement, facultatif) Tester la migration sur une copie de la production

Sans objet aujourd’hui (aucune donnée réelle en production) et **interdit en phase 1** : la recette gratuite doit rester exclusivement fictive. Quand la production contiendra des données :
1. Production : DCM → Paramètres → Sauvegardes → **Télécharger une sauvegarde des données (JSON)**.
2. Recette : DCM → Paramètres → Sauvegardes → **Restaurer depuis un fichier…**. Les données sont migrées automatiquement ; les comptes et les photos de production ne sont **pas** copiés.
3. Vérifier que les chiffres sont identiques à ceux de la production, et que le contrôle d’intégrité affiche 0 incohérence.
4. Recréer les comptes de test sur les structures réelles.

⚠️ La recette contient alors de vraies données : limitez les accès et supprimez le service à la fin de la recette.

---

## E. Cahier de recette

Cochez chaque ligne. Notez tout écart (capture d’écran, heure, compte utilisé).

### E1. Appareils et réseau

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| A1 | Ouvrir la recette sur un **téléphone Android** (Chrome) | Écran lisible, menu du bas utilisable | ☐ |
| A2 | Ouvrir la recette sur un **iPhone** (Safari) | Idem | ☐ |
| A3 | « Ajouter à l’écran d’accueil » sur les deux téléphones | L’icône BBL ouvre l’application | ☐ |
| A4 | Visite : photo avec l’appareil photo et capture du GPS | Photo horodatée, précision GPS affichée | ☐ |
| A5 | Mode avion → démarrer, faire et terminer une visite → réseau rétabli | Compteur « en attente », puis envoi automatique ; une seule visite, heures réelles conservées | ☐ |
| A6 | Ordinateur (Chrome ou Edge) | Tous les onglets s’affichent | ☐ |

### E2. Visites, horaires (section 20)

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| H1 | Commercial : visite complète avec **Démarrer / Terminer** | Heures de début et de fin enregistrées | ☐ |
| H2 | Démarrer une visite puis la quitter sans la terminer | Horaires : « fin manquante », pas d’amplitude définitive | ☐ |
| H3 | Horaires : filtres jour, semaine, mois, trimestre, année, période personnalisée | Chiffres cohérents, aucune heure « 00h00 » inventée | ☐ |
| H4 | Partenaire : horaires de sa structure et de ses commerciaux | Lignes distinctes et ligne consolidée sans doublon | ☐ |
| H5 | Export Excel et PDF des horaires | Fichiers lisibles, limités au périmètre | ☐ |
| H6 | Visite d’un distributeur sans aucune vente | La visite est comptée | ☐ |

### E3. Visibilité et dotations (section 21)

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| V1 | Visite : « Oui » à la visibilité | La question sur l’état devient obligatoire | ☐ |
| V2 | Visite : « Non » | L’état est masqué, enregistré « Non applicable » | ☐ |
| V3 | Déploiement « Oui » sans photo | Blocage et message exact sur la photo du support | ☐ |
| V4 | Déploiement « Non » | Passage autorisé, stock inchangé | ☐ |
| V5 | Communication : entrée de 20 supports, dotation de 20 au commercial ; le commercial approuve | Le commercial dispose de 20 supports | ☐ |
| V6 | Commercial : affecte 10 au distributeur, qui approuve ; le distributeur en installe 3 | 17 supports disponibles dans le réseau | ☐ |
| V7 | Rejet d’une dotation sans motif, puis avec motif | Refusé sans motif ; avec motif, rien n’est crédité et l’expéditeur est informé | ☐ |
| V8 | Commercial : affectation à un distributeur qui ne lui est pas rattaché | Refusé (hors périmètre) | ☐ |
| V9 | DG et DCM : cloche après une dotation et un déploiement | Notifications reçues, aucune validation demandée | ☐ |
| V10 | Dotation de démonstration de plus de 7 jours | Alerte « 7 jours » visible, dotation toujours en attente | ☐ |
| V11 | Cartographie : filtres et clic sur un PDV | Couleurs vert, jaune, orange, rouge, gris ; fiche avec historique | ☐ |
| V12 | Commandes : proposition et exports | Aucune commande passée automatiquement | ☐ |

### E4. Rapports IA (section 19)

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| R1 | DCM → Rapports IA → « Recette : simuler la génération » au **30/11/2026** (lundi), puis au **01/12/2026** (1er du mois) | Lundi : journaliers + hebdomadaires ; 1er : journaliers + mensuels (novembre). Pour chaque édition : national, zones, partenaires, distributeurs, portefeuilles, visibilité | ☐ |
| R2 | Relancer la même date | Aucun doublon | ☐ |
| R3 | Ouvrir un rapport partenaire, modifier le texte, enregistrer, revoir le « texte initial IA » | Les deux versions sont conservées | ☐ |
| R4 | Partager avant validation | Refusé | ☐ |
| R5 | Valider, puis partager au partenaire | Partenaire, commercial BBL et gestionnaire du portefeuille notifiés | ☐ |
| R6 | Se connecter en partenaire, puis en gestionnaire d’un autre portefeuille | Le premier lit le rapport ; le second ne le voit pas | ☐ |
| R7 | DCM : statuts de lecture | Lu / non lu affiché pour chaque personne | ☐ |
| R8 | Communication : rapport visibilité | Reçu sans validation du DCM | ☐ |

### E5. Droits et sécurité

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| S1 | Gestionnaire Abidjan : Acteurs | Seulement Partenaire A et Distributeur A | ☐ |
| S2 | Gestionnaire : saisir `…/api/portfolios/PF2` puis `…/api/export/national.csv` dans la barre d’adresse | Refusé | ☐ |
| S3 | Gestionnaire, Senior, DAF : aucun bouton de validation ou de paiement | Absents | ☐ |
| S4 | DCM : déplacer une structure d’un portefeuille à l’autre | Le gestionnaire voit le changement à la synchronisation suivante, sans se reconnecter | ☐ |
| S5 | DCM : désactiver un compte connecté | Session coupée, reconnexion refusée | ☐ |
| S6 | Commercial A : ouvrir une photo d’un autre portefeuille (lien copié par le DCM) | Refusé | ☐ |
| S7 | Huit mots de passe faux de suite sur un même compte | Compte bloqué 15 minutes | ☐ |
| S8 | Paramètres → Sauvegardes → Journal technique | Lignes `HABILITATION` et `ACCES REFUSE` présentes | ☐ |

### E6. Données, sauvegardes, redémarrage (disque persistant)

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| D1 | **Phase 2 uniquement** : créer une visite avec photo, puis 🔐 Render → *Manual Deploy → Restart service*, puis reconnexion | Visite **et photo** toujours présentes (en phase 1 : tout est recréé à zéro, comportement attendu) | ☐ |
| D2 | **Phase 2 uniquement** : Paramètres → Sauvegardes | Copie intégrale du jour listée ; téléchargement du fichier `.db` possible | ☐ |
| D3 | Restaurer un point de restauration ancien, puis revenir au plus récent | Données conformes ; état précédent récupérable | ☐ |
| D4 | Paramètres → Général → Contrôle d’intégrité | 0 incohérence | ☐ |
| D5 | Non-régression : validation d’un mouvement, versement, commission (DCM) | Fonctionnent comme avant | ☐ |
| D6 | Barre de navigation sur un petit téléphone (largeur ≤ 420 px) | Libellés lisibles, sans chevauchement | ☐ |

---

## F. Fin de recette

- **Critères de passage en production** : toutes les lignes cochées, ou chaque écart accepté par écrit par le DCM ; essais A1 à A5 réussis sur de vrais téléphones.
- Ensuite, et seulement sur votre autorisation explicite :
  1. mise en conformité du service de production (`DEPLOIEMENT_RENDER.md`, § 3) ;
  2. publication de `main` et déploiement manuel (§ 4 et § 7).
- 🔐 **Supprimer le service de recette** sur Render dès qu’il n’est plus utile (en phase 2, avec son disque), surtout si des données de production y ont été copiées.

## G. Phase 2 (payante) : persistance et sauvegardes

Quand vous souhaitez tester les redémarrages et les sauvegardes (tests D1 et D2), passez la recette en offre payante :
1. 🔐 Render → `bbl-energy-recette` → *Settings → Instance Type* : **Starter** (environ 7 USD par mois).
2. *Disks → Add Disk* : nom `bbl-data-recette`, montage `/var/data`, 1 Go.
3. *Environment* : remplacer `DATA_DIR` par `/var/data` et **supprimer** `STORAGE_MODE`.
4. Pour un Blueprint : dans `render-recette.yaml`, `plan: starter`, bloc `disk` et `DATA_DIR=/var/data` (indiqué en tête du fichier).

La base repart alors une dernière fois de données fictives, puis elle est conservée.
