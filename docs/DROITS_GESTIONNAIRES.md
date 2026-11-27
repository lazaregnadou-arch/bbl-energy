# BBL Energy — Droits des gestionnaires (Gestionnaire Senior et Gestionnaire)

Date : 27/11/2026 · Arbitrage du propriétaire appliqué tel quel :

| Profil | Périmètre de consultation | Accès financier |
|---|---|---|
| Gestionnaire Senior | National : tous les gestionnaires et tous les portefeuilles | Consultation uniquement |
| Gestionnaire | Uniquement son portefeuille attribué | Consultation uniquement |

Sauvegarde du projet avant modification : `SAUVEGARDE_BBL_Energy_avant_gestionnaires_20261127.zip` (à côté du dossier du projet).
Rien n'a été déployé sur Render ni poussé sur GitHub.

---

## 1. Audit des droits existants (avant modification)

| Constat | Conséquence |
|---|---|
| Aucun profil gestionnaire, aucune notion de portefeuille. Le champ `mgr` des structures vaut toujours le DCM (`mgr1`) | Impossible de restreindre un gestionnaire à un périmètre sans créer une vraie relation portefeuille |
| Droits des commandes métier contrôlés commande par commande (`needRole`), sans règle centrale pour un profil en lecture seule | Risque d'oubli lors de l'ajout d'une commande |
| Vues filtrées calculées par le serveur à chaque requête depuis la session (`viewFor`) | Bonne base : réutilisée pour les gestionnaires |
| Exports Excel générés dans le navigateur à partir des données déjà filtrées par le serveur | Sûr, mais aucun export contrôlé côté serveur par portefeuille |
| Changements de comptes (création, désactivation) seulement écrits dans la console du serveur ; aucune modification de profil possible | Pas de journal exploitable des habilitations |
| Accès refusés aux photos ou aux rapports non journalisés | Pas de trace des tentatives |
| **Défaut trouvé** : la vue du DG contenait les notifications de tous les profils (introduit lors de la mission précédente) | Corrigé : le DG ne reçoit que les siennes |

## 2. Modifications effectuées

**Modèle de données (migration additive, schéma 71 → 72)**
- Nouvelle liste `portfolios` (identifiant, nom) et champ `pf` sur chaque partenaire / distributeur (valeur nulle = non attribué).
- Fiches utilisateur `GSEN` (Gestionnaire Senior) et `GEST` (Gestionnaire, avec son portefeuille `pf`).
- Un portefeuille regroupe des partenaires et distributeurs. En découlent leurs PDV, leurs commerciaux externes, leurs ventes, livraisons, stocks, versements, commissions et règlements.
- Aucune donnée existante modifiée ou supprimée. Au démarrage de la nouvelle version, le serveur fait une **sauvegarde intégrale** avant d'enregistrer la migration (fichier `…-avant-migration-schema72.json.gz`), plus un point de restauration.
- Réversibilité : l'ancienne version du code ignore ces ajouts.

**Autorisation centralisée (`app/engine.js`, exécuté par le serveur)**
- `READ_ONLY_ROLES` : **refus par défaut** de toute commande pour `gsenior` et `gest`. Seule exception : marquer ses propres notifications comme lues. La règle est appliquée avant toute commande, y compris les commandes futures.
- `portfolioAllowed(acteur, portefeuille)` et `nationalAllowed(acteur)` : une seule source de vérité pour les API, les exports et les rapports.
- `gestView()` : la vue d'un gestionnaire est construite à chaque requête à partir de la session et de **sa fiche en base** (portefeuille, statut). Aucun paramètre du navigateur n'est lu.
- Fiche gestionnaire désactivée ou sans portefeuille : **aucune donnée** (refus par défaut).
- Nouvelles commandes, **DCM uniquement** : créer / renommer un portefeuille, rattacher une structure, créer une fiche gestionnaire, attribuer un portefeuille, désactiver une fiche. Chaque changement est inscrit au journal d'activité avec l'ancienne et la nouvelle valeur.

**Serveur (`server/server.js`, `server/reports.js`)**
- Nouveaux profils de compte : `gsenior` et `gest`.
- `GET /api/portfolios` et `GET /api/portfolios/<id>` : consultation contrôlée. Le portefeuille d'un autre gestionnaire ou un identifiant inconnu renvoie 403. Toute méthode autre que la lecture renvoie 405.
- `GET /api/export/national.csv` et `GET /api/export/portefeuille-<id>.csv` : exports Excel générés et contrôlés par le serveur.
- Journal des **accès refusés** (`ACCES REFUSE`) et des **changements d'habilitation** (`HABILITATION`) dans la table `commands`, non modifiable depuis l'application. Sont journalisés :
  - accès refusés : portefeuilles, exports, photos, rapports, administration ;
  - changements d'habilitation : création, désactivation, réactivation, réinitialisation de mot de passe, changement de profil.
- Nouvelle action DCM **changement de profil / périmètre d'un compte**. Elle est interdite sur son propre compte et appliquée immédiatement : le profil est relu en base à chaque requête.
- Rapports IA :
  - nouvelle analyse **par portefeuille**, diffusée au gestionnaire du portefeuille avec information automatique du Gestionnaire Senior ;
  - les rapports partenaire / distributeur informent désormais le **gestionnaire de rattachement** (19.16 T11 : trois destinataires) ;
  - le Gestionnaire Senior peut recevoir les rapports nationaux et par zone.

**Interface (`app/ui.js`, `app/ui_v7.js`)**
- Espace **Gestionnaire Senior** : tableau de bord national, vue consolidée des portefeuilles, filtres par zone et par gestionnaire, acteurs, ventes et livraisons, stocks, finances, horaires, rapports, exports nationaux et par portefeuille.
- Espace **Gestionnaire** : mêmes écrans limités à son portefeuille, export de son portefeuille.
- **Aucun bouton d'action** dans ces deux espaces.
- DCM, Paramètres → **Portefeuilles** : créer, rattacher les structures, gérer les fiches gestionnaires.
- DCM, Paramètres → Comptes : bouton **Profil** pour changer le profil d'un compte.
- À la déconnexion, la copie hors connexion des données est effacée de l'appareil.

## 3. Matrice des droits

L = lecture · — = aucun accès · ✔ = action autorisée · ✖ = refusé par le serveur

| Domaine | DCM | DG | DAF | Gest. Senior | Gestionnaire | Communication | Commercial BBL | Partenaire / Distributeur | Com. externe |
|---|---|---|---|---|---|---|---|---|---|
| Portefeuilles (consultation) | tous | tous | — | **tous (L)** | **le sien (L)** | — | — | — | — |
| Partenaires, distributeurs, PDV | national ✔ | national L | national L | **national L** | **portefeuille L** | liste (visibilité) | son réseau | sa structure | sa structure |
| Ventes, commandes, livraisons | ✔ | L | L | **L** | **portefeuille L** | — | réseau | structure | individuel |
| Stocks | ✔ | L | L | **L** | **portefeuille L** | supports | propre + réseau | structure | — |
| Encaissements, versements, soldes | ✔ (confirme / rejette) | L | L | **L ✖ toute opération** | **portefeuille L ✖** | — | — | structure (déclare) | — |
| Commissions, règlements | ✔ (valide / règle) | L | L | **L ✖** | **portefeuille L ✖** | — | — | les siennes L | — |
| Rapports IA | génère, valide, diffuse | reçus | reçus | **national, zone, portefeuilles (reçus)** | **son portefeuille, ses structures (reçus)** | rapport visibilité | reçus | reçus | — |
| Horaires terrain | national | national | — | **national** | **portefeuille** | — | propre + réseau | propre + équipe | individuel |
| Exports serveur | national + portefeuilles | national + portefeuilles | national | **national + portefeuilles** | **son portefeuille** | — | ✖ | ✖ | ✖ |
| Photos | toutes | selon vue | selon vue | **selon vue** | **portefeuille** | visibilité | réseau | structure | individuel |
| Module visibilité | ✔ catalogue | L | L | **— (21.14)** | **— (21.14)** | ✔ | réseau | structure | individuel |
| Journal d'activité métier | ✔ | L | — | **L** (matrice CDC « Senior G ») | — | — | — | — | — |
| Journal technique serveur, sauvegardes | ✔ | — | — | — | — | — | — | — | — |
| Attribuer portefeuilles, profils, comptes | ✔ (jamais son propre profil) | — | — | **✖** | **✖** | — | — | — | — |

## 4. Fichiers modifiés

| Fichier | Nature |
|---|---|
| `app/engine.js` | schéma 72, portefeuilles, politique centrale, vues gestionnaires, commandes DCM, synthèses, périmètre « portfolio » des rapports, vue DG corrigée |
| `server/server.js` | profils, API portefeuilles, exports serveur, journal des refus et des habilitations, changement de profil, destinataires des rapports, comptes de démonstration |
| `server/reports.js` | analyses par portefeuille |
| `app/ui.js`, `app/ui_v7.js` | espaces gestionnaires, administration des portefeuilles, changement de profil, effacement des données locales à la déconnexion |
| `tests/gestionnaires.test.js` | **nouveau** — 13 tests |
| `tests/v7_api.test.js` | adapté : schéma 72, trois destinataires du rapport partenaire, contrôle d'un gestionnaire non autorisé |
| `docs/DROITS_GESTIONNAIRES.md` | ce document |

## 5. Résultats des tests (68 / 68 réussis, 0 échec)

| Scénario demandé | Test | Résultat |
|---|---|---|
| Senior consulte le portefeuille A / B | 01-03 | ✅ autorisé |
| Senior consulte les données nationales (+ export national) | 01-03 | ✅ autorisé |
| Senior modifie un encaissement (confirmer, rejeter, déclarer) | 04-05 | ✅ refusé, aucune version créée |
| Senior valide une commission (valider, régler) | 04-05 | ✅ refusé |
| Gestionnaire A consulte son portefeuille | 06-07 | ✅ autorisé (structures p1, d1 uniquement) |
| Gestionnaire A consulte le portefeuille B | 06-07 | ✅ refusé (403) |
| Gestionnaire A modifie l'identifiant dans l'URL (`PF2`, `pf2`, `PF999`, `..%2FPF2`, paramètres ajoutés) | 08-09 | ✅ refusé (403 / 404) et journalisé |
| Gestionnaire A interroge directement l'API / ajoute `role=gsenior&pf=PF2` | 08-09 | ✅ paramètres ignorés, aucune donnée de B |
| Gestionnaire A consulte ses données financières | 10-11 | ✅ lecture seule |
| Gestionnaire A modifie une opération financière (10 commandes essayées) | 10-11 | ✅ refusé et journalisé |
| Gestionnaire A exporte son portefeuille | 12-13 | ✅ autorisé, aucune donnée d'un autre portefeuille dans le fichier |
| Gestionnaire A exporte les données nationales / le portefeuille B | 12-13 | ✅ refusé |
| Gestionnaire désactivé tente de se connecter | 14 | ✅ refusé, session ouverte coupée, changement journalisé |
| Gestionnaire tente de modifier son rôle / son portefeuille | 15 | ✅ refusé (403 / 400) ; rôle envoyé par le navigateur ignoré |
| Rôle modifié pendant une session active | 16 | ✅ nouveaux droits immédiats (portefeuille changé, rôle changé puis rétabli, fiche désactivée) |
| Rapports : gestionnaire du portefeuille autorisé, autre gestionnaire refusé | rapports | ✅ |
| Refus par défaut : **toutes** les commandes du moteur (plus de 50, liste extraite du code) refusées aux deux profils | refus par défaut | ✅ |
| Non-régression des profils existants (DCM, DG, distributeur, commercial, DAF) | non-régression + 55 tests existants | ✅ |
| Migration d'un état existant sans perte | migration | ✅ |

Commande : `npm test`. Les 24 tests d'origine et les 31 tests V7 précédents passent toujours.

## 6. Points signalés (règles non définies : aucune permission inventée)

1. **Validation logistique niveau 2 du gestionnaire** (cahier des charges 01.03 et 05.02) : **tranché le 27/11/2026 par le propriétaire — pas de validation de niveau 2**. Le gestionnaire reste en consultation seule et le DCM continue d'approuver seul les mouvements de stock. Aucune modification de code.
2. **Supervision des stocks et contrôle des inventaires par le Senior** (01.03, 06.01) : lecture seulement, aucune action.
3. **Module visibilité** : fermé aux deux profils, conformément au § 21.14 (« aucun accès spécifique à ce stade »).
4. **Commerciaux BBL référents** : le gestionnaire voit leur nom et leurs visites sur les PDV de son portefeuille, mais ni leur stock personnel ni leur activité hors portefeuille. Ils ne figurent pas dans ses horaires, faute de règle de rattachement d'un commercial à un portefeuille.
5. **Journal d'activité** : le Senior le consulte, conformément à la matrice du cahier des charges (« Senior G »). Le journal technique du serveur reste réservé au DCM.
6. **DAF** : l'export national lui est ouvert, en cohérence avec sa consultation nationale existante. À confirmer.
7. **Distributeur rattaché à un partenaire d'un autre portefeuille** : les lignes de commission indirecte du partenaire restent visibles du gestionnaire du partenaire. Les autres données du distributeur ne sont visibles que de son propre gestionnaire.
8. **Structures sans portefeuille** : visibles uniquement du DCM, du DG et du Senior, qui dispose d'un filtre « Structures sans portefeuille ».

## 7. Anomalies et limites restantes

- Les exports PDF passent par l'impression du navigateur, à partir des données déjà filtrées par le serveur. Seuls les exports Excel des portefeuilles sont générés par le serveur.
- Le nom d'un portefeuille et d'un gestionnaire figure dans la liste de filtres du Senior. Le Gestionnaire, lui, ne voit que son portefeuille.
- Pas de délégation temporaire ni d'habilitation personnalisée par utilisateur (02.04).

## 8. Vérification manuelle (après `INITIALISER_DEMO.bat` puis `DEMARRER_SERVEUR.bat`)

Les identifiants sont dans `data\IDENTIFIANTS_INITIAUX.txt`.

**Gestionnaire « gest.abidjan »**
1. Le tableau de bord indique « portefeuille Abidjan ». L'écran Acteurs ne montre que Partenaire A et Distributeur A.
2. Les écrans Finances et Ventes ne comportent aucun bouton Confirmer, Valider ou Régler.
3. Dans la barre d'adresse, ouvrir `…/api/portfolios/PF2` : message « Portefeuille hors de votre périmètre ». Ouvrir `…/api/export/national.csv` : refus. Ouvrir `…/api/export/portefeuille-PF1.csv` : fichier téléchargé.
4. Se déconnecter.

**Gestionnaire Senior « gest.senior »**
1. Tableau de bord national avec la vue consolidée des deux portefeuilles. Les filtres Zone et Gestionnaire modifient les chiffres.
2. Export national et exports par portefeuille téléchargeables. Aucun bouton d'action financière.

**DCM « admin »**
1. Paramètres → Portefeuilles : déplacer « Distributeur C » vers le portefeuille Abidjan, puis OK. Sans se déconnecter, le gestionnaire d'Abidjan voit Distributeur C après actualisation (⟳).
2. Paramètres → Comptes → **Profil** sur « gest.abidjan » : le passer en Gestionnaire Senior. Son écran devient national au rafraîchissement suivant. Remettre ensuite le profil Gestionnaire.
3. Désactiver « gest.interieur » : sa session est coupée et sa connexion refusée.
4. Paramètres → Sauvegardes → Journal technique : les lignes `HABILITATION` et `ACCES REFUSE` apparaissent.

**Profils existants (non-régression)** : DCM, DG, DAF, Communication, commercial « koffi », distributeur « adjame », commercial externe « serge » se connectent et retrouvent leurs écrans habituels.
