# BBL Energy — Environnement de recette et cahier de recette

L’environnement de **recette** est une copie séparée de l’application, réservée aux essais avant la mise en production. Il a son propre service Render, son propre disque et sa propre adresse : il ne lit ni ne modifie jamais la production.
On le reconnaît au bandeau rouge **RECETTE**, affiché sur l’écran de connexion et en haut de chaque écran. Le titre de l’onglet du navigateur commence aussi par « RECETTE ».

Les étapes marquées 🔐 demandent **vos** identifiants : vous seul les réalisez.

---

## A. Créer l’environnement (environ 20 minutes)

1. 🔐 **Publier le dépôt sur GitHub (privé)** — le dépôt Git est déjà préparé sur ce PC (dossier `BBL_Energy`, branche `main`) :
   1. Ouvrir **GitHub Desktop** → menu *File* → *Add local repository…* → choisir le dossier `BBL_Energy` → *Add repository*.
   2. Cliquer **Publish repository**. Laisser la case **« Keep this code private »** cochée, nom proposé : `bbl-energy` → *Publish repository*.
   3. Vérifier sur github.com que le dépôt est bien marqué **Private** et qu’il ne contient ni dossier `data`, ni fichier `.db`.2. 🔐 Sur <https://dashboard.render.com> : **New → Blueprint** → choisir le dépôt → dans **Blueprint path**, saisir `render-recette.yaml`.
3. 🔐 Saisir `ADMIN_PASSWORD` : un mot de passe **différent** de celui de la production, 10 caractères minimum.
4. Valider. Render crée le service `bbl-energy-recette` (offre *Starter* et disque de 1 Go, environ 7,25 USD par mois). Au premier démarrage, l’application se remplit automatiquement de **données fictives** de démonstration : 6 structures, 88 PDV, 2 portefeuilles, des ventes, des supports de visibilité…
5. Dans **Logs**, vérifier la ligne `Base de RECETTE (données fictives) créée`, puis `… environnement RECETTE`.
6. Ouvrir l’adresse `https://bbl-energy-recette.onrender.com` : le bandeau rouge RECETTE doit apparaître. Se connecter avec `admin` et le mot de passe de l’étape 3.

> Garde-fou : la variable `AUTO_INIT_DEMO` n’a d’effet que si `APP_ENV=recette`. La production ne peut donc jamais recevoir de données fictives (vérifié par un test automatisé).

## B. Créer les comptes des testeurs

DCM → **Paramètres → Comptes** → *Nouveau compte* : un compte par profil à tester. Les périmètres existent déjà dans les données fictives.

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

## C. (Facultatif) Tester la migration sur une copie de la production

1. Production : DCM → Paramètres → Sauvegardes → **Télécharger une sauvegarde des données (JSON)**.
2. Recette : DCM → Paramètres → Sauvegardes → **Restaurer depuis un fichier…** → choisir ce fichier.
   Les données métier de production sont alors migrées automatiquement dans la recette. Les comptes et les photos de production ne sont **pas** copiés.
3. Vérifier : chiffres d’affaires, stocks, créances et commissions identiques à la production ; contrôle d’intégrité à 0 incohérence (Paramètres → Général).

Après cette restauration, les périmètres des comptes de test (créés sur les données fictives) peuvent ne plus exister : recréez les comptes de test sur les structures réelles.

⚠️ La recette contient alors de **vraies données** : limitez les comptes aux personnes autorisées et supprimez le service à la fin de la recette.

---

## D. Cahier de recette

Cochez chaque ligne. Notez tout écart (capture d’écran, heure, compte utilisé).

### D1. Appareils et réseau

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| A1 | Ouvrir la recette sur un **téléphone Android** (Chrome) | Écran lisible, menu du bas utilisable | ☐ |
| A2 | Ouvrir la recette sur un **iPhone** (Safari) | Idem | ☐ |
| A3 | « Ajouter à l’écran d’accueil » sur les deux téléphones | L’icône BBL ouvre l’application | ☐ |
| A4 | Visite : photo avec l’appareil photo et capture du GPS | Photo horodatée, précision GPS affichée | ☐ |
| A5 | Mode avion → démarrer, faire et terminer une visite → réseau rétabli | Compteur « en attente », puis envoi automatique ; une seule visite, heures réelles conservées | ☐ |
| A6 | Ordinateur (Chrome ou Edge) | Tous les onglets s’affichent | ☐ |

### D2. Visites, horaires (section 20)

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| H1 | Commercial : visite complète avec **Démarrer / Terminer** | Heures de début et de fin enregistrées | ☐ |
| H2 | Démarrer une visite puis la quitter sans la terminer | Horaires : « fin manquante », pas d’amplitude définitive | ☐ |
| H3 | Horaires : filtres jour, semaine, mois, trimestre, année, période personnalisée | Chiffres cohérents, aucune heure « 00h00 » inventée | ☐ |
| H4 | Partenaire : horaires de sa structure et de ses commerciaux | Lignes distinctes et ligne consolidée sans doublon | ☐ |
| H5 | Export Excel et PDF des horaires | Fichiers lisibles, limités au périmètre | ☐ |
| H6 | Visite d’un distributeur sans aucune vente | La visite est comptée | ☐ |

### D3. Visibilité et dotations (section 21)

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

### D4. Rapports IA (section 19)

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

### D5. Droits et sécurité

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

### D6. Données, sauvegardes, redémarrage

| # | Test | Résultat attendu | OK |
|---|---|---|---|
| D1 | 🔐 Render → *Manual Deploy → Restart service*, puis reconnexion | Toutes les données (et les photos) toujours présentes | ☐ |
| D2 | Télécharger la copie intégrale de la base (.db) | Fichier téléchargé | ☐ |
| D3 | Restaurer un point de restauration ancien, puis revenir au plus récent | Données conformes ; état précédent récupérable | ☐ |
| D4 | Paramètres → Général → Contrôle d’intégrité | 0 incohérence | ☐ |
| D5 | Non-régression : validation d’un mouvement, versement, commission (DCM) | Fonctionnent comme avant | ☐ |

---

## E. Fin de recette

- **Critères de passage en production** : toutes les lignes cochées, ou chaque écart accepté par écrit par le DCM ; essais A1 à A5 réussis sur de vrais téléphones.
- Ensuite, et seulement sur votre autorisation explicite : mise à jour de la production selon `DEPLOIEMENT_RENDER.md` § 4.
- 🔐 **Supprimer le service de recette** sur Render (et son disque) dès qu’il n’est plus utile, surtout si des données de production y ont été copiées.
