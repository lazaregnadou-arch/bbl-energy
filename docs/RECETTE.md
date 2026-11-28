# BBL Energy — Environnement de recette et cahier de recette

La **recette** est une copie séparée de l’application, réservée aux essais avant la mise en production.
- Elle a son propre service Render (`bbl-energy-recette`), son propre disque, sa propre adresse et son propre mot de passe administrateur.
- Elle suit sa propre branche Git (`recette`). Elle ne lit ni ne modifie jamais la production.
- On la reconnaît au bandeau rouge **RECETTE**, affiché sur l’écran de connexion et en haut de chaque écran ; le titre de l’onglet commence par « RECETTE ».

Les étapes marquées 🔐 demandent **vos** identifiants (GitHub, Render) : vous seul les réalisez. Rien n’est publié ni déployé sans votre décision.

---

## A. Branches et circuit de mise à jour

| Branche | Service Render | Déploiement | Contenu |
|---|---|---|---|
| `recette` | `bbl-energy-recette` (à créer) | **automatique** à chaque envoi sur `recette` | version à tester |
| `main` | `bbl-energy` (production existante) | **manuel uniquement** (Auto-Deploy à désactiver, voir `DEPLOIEMENT_RENDER.md` § 3) | version validée |

Circuit : modification → envoi sur `recette` → essais → validation du DCM → même version envoyée sur `main` → déploiement manuel de la production.
Au 28/11/2026, les deux branches locales pointent sur le **même commit** : la version à tester est celle qui sera mise en production.

## B. Créer le service de recette, indépendant de la production (environ 20 minutes)

### B1. Prérequis
1. 🔐 **Désactiver l’Auto-Deploy de la production** (`DEPLOIEMENT_RENDER.md`, § 3, étape 1). C’est une précaution, même si la recette n’utilise pas `main`.
2. 🔐 **Publier uniquement la branche `recette`** sur GitHub : GitHub Desktop → branche `recette` → *Publish branch* (commande exacte : `DEPLOIEMENT_RENDER.md`, § 7). Ne publiez pas encore `main`.

### B2. Méthode recommandée : Blueprint
1. 🔐 <https://dashboard.render.com> → **New → Blueprint**.
2. Choisir votre dépôt privé `bbl-energy`, branche **`recette`**.
3. **Blueprint Path** : `render-recette.yaml` (et non `render.yaml`, qui décrit la production).
4. Render affiche le service à créer : vérifier
   - le nom `bbl-energy-recette` ;
   - l’offre *Starter* ;
   - le disque `bbl-data-recette` de 1 Go sur `/var/data` ;
   - la branche `recette`.
   Il ne doit proposer **aucune** modification du service `bbl-energy`.
5. Saisir `ADMIN_PASSWORD` : **différent** de celui de la production, 10 caractères minimum, conservé dans un endroit sûr.
6. Relire le coût affiché (offre Starter + disque, environ 7,25 USD par mois), puis *Apply*.

### B3. Méthode manuelle (si vous préférez ne pas utiliser de Blueprint)
🔐 **New → Web Service** → votre dépôt privé `bbl-energy`, puis saisir exactement :

| Champ | Valeur |
|---|---|
| Name | `bbl-energy-recette` |
| Region | Frankfurt |
| Branch | `recette` |
| Runtime | Node |
| Build Command | `node build.js` |
| Start Command | `node server/server.js --auto-init` |
| Instance Type | Starter |
| Health Check Path | `/api/health` |
| Auto-Deploy | On Commit |
| Disk | Name `bbl-data-recette`, Mount Path `/var/data`, Size 1 Go |
| Variables | `NODE_VERSION=24`, `NODE_NO_WARNINGS=1`, `APP_ENV=recette`, `AUTO_INIT_DEMO=1`, `DATA_DIR=/var/data`, `TRUST_PROXY=1`, `FORCE_SECURE_COOKIE=1`, `ADMIN_LOGIN=admin`, `ADMIN_PASSWORD=<mot de passe de recette>`, `REPORT_TEST_CLOCK=1` |

### B4. Contrôle d’indépendance (à cocher)
- ☐ Le service s’appelle `bbl-energy-recette` ; son adresse est différente de `bbl-energy.onrender.com`.
- ☐ Il suit la branche **`recette`**, pas `main`.
- ☐ Il a **son propre disque** (`bbl-data-recette`). Un disque Render n’est jamais partagé entre deux services.
- ☐ `APP_ENV=recette` est présent ; aucun groupe de variables n’est partagé avec la production.
- ☐ Son `ADMIN_PASSWORD` est différent de celui de la production.
- ☐ Le service `bbl-energy` (production) n’a pas été modifié.

### B5. Premier démarrage
1. **Logs** : la ligne `Base de RECETTE (données fictives) créée` doit apparaître, puis `serveur démarré … environnement RECETTE`.
2. Ouvrir `https://bbl-energy-recette.onrender.com` : le bandeau rouge **RECETTE** doit s’afficher. Se connecter avec `admin` et le mot de passe de l’étape B2.5.
3. Les données sont **fictives** : 6 structures, 88 PDV, 2 portefeuilles, des ventes et des supports de visibilité.

> Garde-fous vérifiés par les tests automatisés :
> - `AUTO_INIT_DEMO` n’a d’effet que si `APP_ENV=recette` : la production ne peut jamais recevoir de données fictives ;
> - sans `ADMIN_PASSWORD`, le premier démarrage est refusé ;
> - en production sur Render, l’application refuse de démarrer sans disque (`DATA_DIR`).

## C. Créer les comptes des testeurs

DCM → **Paramètres → Comptes** → *Nouveau compte* : un compte par profil. Les périmètres existent déjà dans les données fictives.

| Profil | Périmètre à choisir | Ce qu’il permet de tester |
|---|---|---|
| Directeur Général | Directeur Général | Vue nationale, notifications |
| DAF | Directeur Administratif et Financier | Consultation finance |
| Responsable Communication | Responsable Communication | Stock central, dotations, carte |
| Gestionnaire Senior | Gestionnaire Senior | Consultation nationale |
| Gestionnaire | Gestionnaire Abidjan · Abidjan (et un second sur Intérieur) | Isolation des portefeuilles |
| Commercial BBL | Koffi N’Guessan | Visites, dotations, horaires |
| Distributeur | Distributeur A — Dépôt Adjamé Plus | Visites de structure, affectation |
| Partenaire | Partenaire A — Réseau Ivoire Boissons | Réseau, rapports reçus |
| Commercial externe | Serge Kouadio · Dépôt Adjamé Plus | Activité individuelle |

Le mot de passe provisoire s’affiche une seule fois : transmettez-le au testeur par un canal sûr.

## D. (Plus tard, facultatif) Tester la migration sur une copie de la production

Sans objet aujourd’hui (aucune donnée réelle en production). Quand la production contiendra des données :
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
| D1 | Créer une visite avec photo, puis 🔐 Render → *Manual Deploy → Restart service*, puis reconnexion | Visite **et photo** toujours présentes | ☐ |
| D2 | Paramètres → Sauvegardes | Copie intégrale du jour listée ; téléchargement du fichier `.db` possible | ☐ |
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
- 🔐 **Supprimer le service de recette** sur Render, avec son disque, dès qu’il n’est plus utile, surtout si des données de production y ont été copiées.
