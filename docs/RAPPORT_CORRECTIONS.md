# BBL Energy — Rapport d'audit, de corrections et de finalisation (v6 → v7)

Date : 25/11/2026 · Fichier audité : `BBL Energy – Application commerciale (démo)` (v6, 1 373 lignes, 288 Ko) — conservé intact dans `original/`.

## 1. Synthèse

- L'identité visuelle, les 13 modules manager, les espaces Commercial, Distributeur, Partenaire et PDV, ainsi que les règles de calcul (commission directe = reversé − coût de cession ; indirecte = packs × taux, une fois par vente ; FIFO des versements ; prix de cession par contrat et avenants non rétroactifs ; fenêtre d'activité PDV 60 j) sont **conservés**.
- **30 anomalies** relevées, dont 8 critiques sur les stocks et la finance, **toutes corrigées**. Les anomalies critiques ont été **reproduites sur le fichier d'origine** avant correction (§ 2).
- Toute la logique métier est regroupée dans un **moteur unique** (`app/engine.js`) exécuté par le serveur en production : le navigateur n'envoie que des intentions, le serveur contrôle les droits et les quantités.
- Un **backend réel** a été ajouté : base SQLite centralisée, comptes et mots de passe, droits par profil côté serveur, filtrage des données, journal, sauvegardes, synchronisation multi-appareils, mode hors connexion pour le terrain.
- **24 tests automatisés** (dont un test aléatoire de 1 500 opérations mélangées) + tests navigateur de bout en bout : 0 échec, 0 erreur console.

## 2. Anomalies relevées et corrections

Les cas marqués **[reproduit]** ont été exécutés sur le fichier d'origine dans un navigateur.

### Stocks (critiques)

| # | Anomalie | Correction |
|---|---|---|
| 1 | **Double comptage** : aucun contrôle de statut. Un double clic sur « Expédier » débitait deux fois le dépôt **[reproduit : 17 448 → 16 488 u, soit 2 × 480]** ; une double réception créditait deux fois **[reproduit : 648 → 1 128 u]** ; idem approbation. | Chaque étape vérifie le statut attendu (en attente → approuvé → en transit → clôturé/litige). Boutons bloqués pendant l'envoi. Côté serveur, les opérations sont exécutées l'une après l'autre : test de deux expéditions simultanées → une seule acceptée. |
| 2 | **Expédition sans stock** : le stock était ramené à 0 en silence et le destinataire crédité de marchandise inexistante **[reproduit : 240 u créditées pour 24 détenues]**. | Aucun stock négatif possible : l'opération est refusée avec un message explicite. |
| 3 | Approbation sans recontrôle du stock réellement libre. | À l'approbation : physique − déjà réservé ≥ quantité, sinon blocage. |
| 4 | Ajustement d'inventaire appliqué sans tenir compte du stock réservé ; écart réel non tracé si le stock avait bougé. | Refus si compté < réservé ; écart réellement appliqué historisé. |
| 5 | Défectueux : décision après « expertise » laissait les unités bloquées en expertise **[reproduit : 48 u bloquées]** ; déclaration possible sur du stock réservé. | Retour de l'expertise vers la quarantaine avant décision ; déclaration limitée au stock disponible ; photo obligatoire contrôlée par le moteur. |
| 6 | Litige « quantité retrouvée » sur une livraison PDV : **plantage JavaScript [reproduit]**. | Corrigé ; « perte » sur une livraison liée à une vente réduit la vente (le PDV n'est plus facturé pour ce qu'il n'a pas reçu). |
| 7 | Retour/remplacement de défectueux déclarés au dépôt : mouvement dépôt → dépôt ; les défectueux retournés au dépôt restaient en quarantaine sans aucune sortie possible. | Au dépôt : expertise, régularisation ou destruction ; sortie de quarantaine (destruction avec procès-verbal ou perte) depuis la fiche stock. |
| 8 | Pas d'entrée de stock usine/fournisseur. | Nouveau mouvement « Entrée en stock » : demande avec n° de BL → approbation → **crédit uniquement à la réception comptée**. |

### Finances

| # | Anomalie | Correction |
|---|---|---|
| 9 | **Livraison refusée → vente maintenue** dans le CA, la créance et les commissions **[reproduit : créance +9 000 F, 2 commissions]**. | La vente est annulée automatiquement, les versements affectés sont libérés et réaffectés, les commissions annulées (ou régularisées si déjà réglées). Archive consultable. |
| 10 | **Avoir sans effet** sur la créance **[reproduit]**. | L'avoir est imputé sur les ventes non soldées (FIFO). Il n'est pas compté comme encaissement. |
| 11 | Versement déclaré par l'acteur immédiatement rapproché → commissions acquises sur simple déclaration. | Versement « à confirmer » ; le manager confirme la réception des fonds (ou rejette avec motif). Paramétrable (Paramètres). |
| 12 | Excédent de versement jamais réutilisé. | Réaffecté automatiquement aux ventes suivantes. |
| 13 | Règlement de commissions possible pour un total nul ou négatif, sans justificatif. | Refusé ; référence du justificatif obligatoire. |
| 14 | Ventes d'un distributeur attribuées au **premier commercial interne trouvé**. | Vente rattachée au commercial interne réellement connecté (ou à la structure). |
| 15 | Références (VTE-, MVT-…) sur 5 caractères aléatoires : **doublons possibles** (détectés par le contrôle d'intégrité lors des tests). | Horodatage + compteur + aléa : 0 doublon sur 3 273 références générées en rafale. |

### Sécurité et données

| # | Anomalie | Correction |
|---|---|---|
| 16 | Profil choisi par un bouton : aucune protection des données. | Mode serveur : comptes individuels, mots de passe chiffrés (scrypt), sessions HttpOnly, 8 essais max par compte / 15 min, droits vérifiés par le serveur sur chaque opération, **chaque profil ne reçoit que ses données**. Le bouton de profil n'existe plus qu'en mode démo local, signalé comme tel. |
| 17 | localStorage : erreurs d'écriture ignorées ; changement de version = **réinitialisation silencieuse** ; deux onglets s'écrasent. | Alerte si la sauvegarde échoue ; migration v6 → v7 sans perte (copie de sécurité préalable) ; synchronisation entre onglets ; export/import. |
| 18 | Journal d'activité alimenté mais **jamais affiché**. | Paramètres → Journal (recherche, export) + journal technique serveur (compte, IP, refus). |

### Fonctionnalités inachevées ou incohérentes

| # | Anomalie | Correction |
|---|---|---|
| 19 | Profil « Commercial interne » sans espace ; création de commerciaux internes, objectifs internes et réaffectation présents dans le code mais **inaccessibles**. | Espace Commercial interne (ventes, stock, résultats) ; onglet Équipe chez le distributeur/partenaire ; réaffectation dans la fiche acteur. |
| 20 | Ruptures signalées par les PDV ou constatées en visite absentes de l'écran Alertes, impossibles à clôturer. | Intégrées aux alertes, bouton « Traitée ». |
| 21 | Vente en visite de Maga Tapé possible à un PDV sans licence alcool. | Bloquée à la saisie et par le moteur. |
| 22 | Création de PDV : communes d'Abidjan seulement, code toujours « ABI », licence alcool impossible à renseigner. | Ville, commune, classe, licence, GPS réel. |
| 23 | Commerciaux codés en dur (com1, com2) dans les stocks et demandes. | Liste dynamique ; création de commerciaux dans Paramètres. |
| 24 | Contrats : pas de renouvellement ni de modification d'échéance ; 4 produits sur 8 affichés. | Échéance, crédit, délai, périodicité, taux indirect modifiables avec historique ; date d'effet des avenants ; 8 produits. |
| 25 | Notifications envoyées à un destinataire inexistant (« dir ») ; PDV connectés non prévenus des livraisons. | Destinataires corrigés. |
| 26 | Mention « fonctionne hors connexion » sans fonctionnalité correspondante. | Réellement implémenté en mode serveur (§ 4). |
| 27 | MoM uniquement sur 28 jours glissants ; pas de comparaison à date équivalente. | Choix glissant / calendaire à date équivalente, tendance 8 semaines ou 8 mois. |
| 28 | Aucun export pour l'analyse. | Exports CSV compatibles Excel : ventes, mouvements, stocks, grand livre, versements, commissions, défectueux, PDV, visites, journal, comparatifs WoW/MoM. |
| 29 | Aucune traçabilité des quantités physiques. | **Grand livre des stocks** : chaque variation (emplacement, produit, quantité, référence, motif, auteur). |
| 30 | Aucun contrôle de cohérence global. | Contrôle d'intégrité (Paramètres) : stocks ≥ 0, réservé = mouvements approuvés non expédiés, pas de vente en double, versements équilibrés. |

## 3. Architecture livrée

```
app/engine.js        règles de gestion (unique, partagé navigateur + serveur)
app/ui.js            interface (13 modules manager + 5 espaces)
app/styles.css       charte BBL d'origine + adaptations tablette / ordinateur
build.js             assemble dist/BBL_Energy.html (fichier unique)
server/server.js     serveur HTTP, SQLite, comptes, droits, journal, sauvegardes, photos
tests/               24 tests automatisés
deploy/              HTTPS (Caddy), service Linux, conteneur, copie externe des sauvegardes
```

- **Base de données** : SQLite (`data/bbl.db`) : comptes, sessions, état métier versionné, journal des opérations, points de restauration, photos.
- **Atomicité** : chaque opération est appliquée sur une copie ; si une règle est violée ou en cas d'erreur, **rien n'est enregistré**.
- **Synchronisation** : réponse immédiate après chaque opération, actualisation toutes les 20 s ; une saisie en cours n'est jamais écrasée.
- **Volumes mesurés** (jeu de démo : 88 PDV, 1 000 ventes) : 116 Ko compressés pour le manager, 27 à 34 Ko pour les autres profils.

## 4. Fonctionnalités réellement opérationnelles

- Tous les modules : tableau de bord, validations (unitaires et groupées), défectueux, WoW/MoM, encaissements, commissions, contrats, réseaux, carte, conquête, stocks, alertes, paramètres.
- Cycle complet des stocks : demande → approbation (réservation) → expédition → réception comptée → litige → régularisation ; retours, ajustements, entrées usine, quarantaine, expertise, destruction, remplacement.
- Ventes distributeur / partenaire / commercial interne, ventes directes et commandes en visite, commandes PDV, annulation automatique en cas de refus.
- Versements avec confirmation, rapprochement FIFO, avoirs ; commissions provisoire → acquise → validée → réglée, régularisations.
- **GPS réel** (position et précision du téléphone, distance au PDV) ; la position de référence du PDV est fixée à la création ou à la première visite précise.
- **Photos réelles** (caméra), horodatées, stockées sur le serveur, consultables dans les fiches.
- **Hors connexion** (mode serveur) : application utilisable sans réseau avec les dernières données ; visites et créations de PDV mises en file d'attente et envoyées automatiquement.
- **Notifications internes** (cloche, compteurs) partagées entre utilisateurs ; notification du système quand l'onglet est en arrière-plan.
- Comptes, mots de passe, désactivation, réinitialisation ; journal ; sauvegardes et restauration.

### Fonctions de démonstration, clairement identifiées

Visibles **uniquement** en mode démo : photo fictive, position simulée, changement de profil, données fictives (bandeau « DÉMO LOCALE » ou « DONNÉES DE DÉMO »). Une base de production (`--init` sans `--demo`) démarre vide et ne propose aucun de ces boutons. La carte reste un **schéma** de la Côte d'Ivoire (positions GPS réelles projetées) ; le lien « Itinéraire » ouvre la vraie position dans Google Maps.

## 5. Ce qui nécessite encore une intégration externe

| Besoin | Ce qu'il faut | État actuel |
|---|---|---|
| Hébergement accessible depuis les téléphones | Serveur (VPS ou PC permanent), nom de domaine, HTTPS | Fichiers de déploiement fournis ; **aucun serveur n'a été mis en ligne** |
| SMS / WhatsApp / e-mail (alertes, rapport hebdomadaire) | Compte chez un fournisseur (Orange SMS API, WhatsApp Business, SMTP) | Notifications internes uniquement ; rapport copiable |
| Rapprochement automatique Orange Money / MTN MoMo / Wave | Accès API marchand de chaque opérateur | Confirmation manuelle par le manager |
| Paiement effectif des commissions | Banque ou API Mobile Money | L'application **enregistre** le règlement, elle ne déclenche aucun virement |
| Notifications téléphone application fermée | Web Push (clés VAPID) — limité sur iPhone | Non réalisé |
| Carte routière détaillée | Fond de carte (OpenStreetMap, Google Maps) | Carte schématique + lien Google Maps |
| Copie des sauvegardes hors site | Disque externe, NAS ou stockage cloud | Script fourni, à programmer |

## 6. Contrôle qualité réalisé

- **Tests automatisés (24/24)** : flux de stock complet, refus de stock négatif, droits par profil, annulation de vente, litiges, défectueux, versements, commissions, inventaire, entrées usine, filtrage des données, migration v6, test aléatoire de 1 500 opérations ; côté serveur : en-têtes de sécurité, connexion et limitation, mot de passe provisoire, protection CSRF, filtrage, droits, concurrence, photos, comptes, sauvegarde et restauration.
- **Tests navigateur** (Chrome, moteur Chromium) : chaque onglet de chaque espace, visite terrain complète, création de PDV avec GPS, mode hors connexion puis synchronisation, création de compte, approbation, versement ; largeurs 390, 400 et 1 280 px : **0 erreur console**.
- **Non testé faute d'appareils** : Safari sur iPhone, Chrome sur un téléphone Android réel, Edge sous Windows. Le code n'utilise que des fonctions standard prises en charge par ces navigateurs, mais une vérification sur vos appareils reste nécessaire avant le déploiement.

## 7. Limites connues

- L'état métier est un document versionné unique en base : adapté à quelques dizaines d'utilisateurs simultanés et plusieurs centaines de milliers d'enregistrements. Au-delà, prévoir une base relationnelle par entité (PostgreSQL).
- Hors connexion : seules les visites et créations de PDV sont mises en file d'attente ; les autres opérations demandent le réseau (pour garantir les contrôles de stock).
- Les quantités se saisissent en packs entiers (règle d'origine) ; un excédent à la réception est signalé mais non crédité.
- Polices Google Fonts : sans Internet, l'application utilise les polices du système (aucun impact fonctionnel).
