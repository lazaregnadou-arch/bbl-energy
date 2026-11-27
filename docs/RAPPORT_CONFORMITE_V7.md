# BBL Energy — Rapport de conformité au cahier des charges V7.0 détaillée (26/11/2026)

Date : 27/11/2026 · Référence : `BBL_ENERGY_V7_0_FINALE_VISIBILITE.pdf` (34 pages, sections 01 à 21 + annexe).
Méthode : lecture intégrale du code (moteur `app/engine.js`, interface `app/ui.js`, serveur `server/server.js`), de la base SQLite et des tests, puis comparaison exigence par exigence. **Un bouton ou un menu ne suffit jamais à classer une exigence « Conforme »** : le statut « Conforme » exige une règle exécutée par le serveur et, pour les sections 19 à 21, un test automatisé qui la vérifie.

Statuts : ✅ Conforme · 🟡 Partiellement conforme · ❌ Non développé · ⚖️ À arbitrer (décision métier du DCM nécessaire).

---

## 1. Synthèse

| Bloc | Avant cette mission | Après cette mission |
|---|---|---|
| Sections 19, 20, 21 (prioritaires) | ❌ inexistantes | ✅ développées et testées (quelques points ⚖️ listés) |
| Sections 01 à 18 (socle V6 → V7) | socle V6 fonctionnel, règles de validation V6 « manager unique » | inchangées sauf corrections ci-dessous ; nombreux écarts V7 restants (§ 4) |
| Tests automatisés | 24 | **55** (24 existants + 25 règles métier V7 + 6 serveur HTTP), 0 échec |

Le socle existant reste une **application V6 renforcée** : un profil « Manager » (aujourd’hui libellé DCM) concentre toutes les validations. Les circuits V7 à plusieurs niveaux (commercial BBL niveau 1, gestionnaire niveau 2, DG final), les gestionnaires, la messagerie, les réclamations, la double authentification, etc. ne sont **pas** développés : ils demandent des arbitrages (section 18) et un chantier dédié (§ 6).

---

## 2. Sections 19, 20, 21 — exigences et tests

### Section 19 — Rapports intelligents

| Exigence | Statut | Réalisation / preuve |
|---|---|---|
| 19.02 Journalier à 08h00 (veille + cumul du mois), hebdo le lundi, mensuel le 1er, heure d’Abidjan (UTC+0) | ✅ | Planificateur serveur (vérification chaque minute), `server/reports.js` · test T10 + test API « rapports IA » |
| 19.03 Synthèse nationale + analyses distinctes par zone, partenaire, distributeur | ✅ | Un rapport indépendant par périmètre · test T10 |
| 19.03 Vues gestionnaire | ❌ | Profil gestionnaire inexistant (⚖️) |
| 19.04 Chiffres issus des agrégats du SI, IA sans recalcul libre ; ventes déclarées / validées / encaissements / créances séparés ; visites sans vente comptées ; dernière synchro et couverture des données | ✅ | `reportData()` du moteur ; contrôle automatique : toute reformulation IA contenant un nombre absent des agrégats est rejetée |
| 19.05 Structure : en-tête, 3–5 constats, indicateurs (réalisé, objectif, R/O, écart, évolution), analyse, plan d’action (acteur, échéance, indicateur) | ✅ | `reportText()` · plan d’action modifiable par le DCM |
| 19.06 Indicateurs CA, volumes, R/O, WoW/MoM comparables, visites, conversion, PDV, ruptures, encaissements, créances, ventes non régularisées, commissions | 🟡 | Évolution sur période comparable précédente ; QoQ/YoY distincts, rotation, risques de rupture et concurrence non calculés (données absentes) |
| 19.06 complément — horaires (débuts, fins, moyennes, amplitude, productivité) | ✅ | Test H08 |
| 19.08 Fiabilité : aucun chiffre inventé, R/O « non calculable » si objectif nul, rapport « provisoire » si données incomplètes, régénération sans écraser une version partagée | ✅ | Tests H08, API (régénération → nouvelle version, version diffusée intacte) |
| 19.09 Menu Rapports IA DCM : filtres période, type, zone, partenaire, distributeur, statut ; modifier, compléter les actions, brouillon, régénérer, prévisualiser | ✅ | Onglet « Rapports IA » (DCM) |
| 19.10 Généré → Brouillon → Validé → Partagé ; aucun envoi sans validation ; périmètre contrôlé par le serveur | ✅ | Test API : partage refusé avant validation et hors périmètre |
| 19.11 / 19.16 Destinataire + hiérarchie automatique (partenaire/distributeur → commercial BBL + gestionnaire ; commercial → gestionnaire), lecture seule, statuts de lecture individuels, déduplication | 🟡 | Destinataire + commercial BBL de rattachement ✅ ; **gestionnaire** non créé → anomalie signalée au DCM, aucun accès élargi (⚖️) |
| 19.12 Texte initial IA conservé, versions, auteur, dates, destinataires, statut de lecture ; aucun droit d’écriture de l’IA | ✅ | Table `reports` + `report_reads` · test T10 (aucune modification d’état) |
| 19.13 Clé unique type/période/périmètre ; relance automatique ; état de génération ; panne IA sans effet sur ventes/stocks | ✅ | Clé `UNIQUE`, journal `report_runs`, notification DCM en cas d’échec |
| 19.13 Fournisseur IA, coûts, limites, conservation validés par le DCM | ⚖️ | Par défaut : **rédaction automatique sans IA externe**. Connecteur IA prêt (`AI_PROVIDER=anthropic`, `AI_API_KEY`), désactivé tant que le DCM n’a pas validé |
| 19.14 / 19.16 T01–T16 | 🟡 | Testés : T01–T08, T10, T11 (partenaire), T13, T15. T09 (panne IA) : repli automatique sur la rédaction sans IA, non testé avec un vrai fournisseur. T12 (distributeur) : même code que T11, non testé séparément. **T14 notification push** ❌ (notifications internes uniquement). **T16 instructions rédigées directement par le DCM** ❌ (seuls les rapports suivent le circuit) |
| 21.15 Rapport dédié Responsable Communication à 08h00 | ✅ | Transmis automatiquement à la Communication (aucun acteur terrain) · test API |

### Section 20 — Horaires d’activité commerciale

| Exigence | Statut | Réalisation / preuve |
|---|---|---|
| 20.02 Boutons « Démarrer la visite » / « Terminer la visite », date et heure réelles, acteur, PDV, GPS et photo | ✅ | Fiche de visite (commercial BBL, partenaire, distributeur, commercial externe) |
| 20.03 Premier début, dernière fin, amplitude, heures moyennes, amplitude moyenne, productivité | ✅ | `hoursOf()` · tests H01, H02 |
| 20.04 Jour, semaine, mois, trimestre, année, personnalisée ; jours retenus ; données manquantes ; UTC+0 | ✅ | Panneau « Horaires » |
| 20.05 Tableaux de bord et exports PDF/Excel, consolidation sans doublon, activité propre distincte | ✅ | Export CSV (Excel) et PDF (impression) · test H06 |
| 20.05 Filtre « gestionnaire » | ❌ | Profil absent (⚖️) |
| 20.06 Droits : DG/DCM national, commercial BBL propre + réseau, structure propre + ses commerciaux, externe individuel, DAF aucun | ✅ | Filtrage serveur · test H07 |
| 20.07 Sans visite : « Aucune activité terrain enregistrée » ; visite non terminée : fin manquante, pas d’amplitude définitive ; hors connexion : heures réelles, sans doublon | ✅ | Tests H03, H04, H05 + essai navigateur hors connexion |
| 20.09 H09 Aucun horaire imposé, aucune alerte de retard, aucune sanction | ✅ | Test H09 |
| Visites antérieures à la V7 | ✅ | Marquées « fin non enregistrée » : aucune heure inventée |

### Section 21 — Visibilité commerciale et dotations

| Exigence | Statut | Réalisation / preuve |
|---|---|---|
| 21.01 Module indépendant, supports séparés des boissons | ✅ | Structure `vis` distincte ; aucun lien avec ventes, stocks boissons ou commissions |
| 21.02 Question obligatoire Oui/Non ; état Bon/Moyen/Dégradé obligatoire si Oui ; masqué et « Non applicable » si Non ; effacé si Oui → Non | ✅ | Test T01 + essai navigateur |
| 21.03 Historique (auteur, PDV, date, GPS, photo) ; fiche PDV = dernier constat selon la date réelle ; non évalué ≠ sans visibilité | ✅ | `pdvVisState()` · tests T01, T09 |
| 21.04 Besoins (type, quantité nécessaire / à remplacer, PDV, zone, responsable, statut), consolidés sans double comptage | ✅ | Test T09 |
| 21.05 Profil Responsable Communication, vue nationale du module, aucun droit commercial/financier ; DCM garde le catalogue | ✅ | Tests « droits » et API |
| 21.06 Catalogue (référence, type, unité, statut, gamme paramétrable) ; quantités reçues, réservées, disponibles, en transit, affectées, déployées, perdues, endommagées | ✅ | Contrôle d’intégrité : reçu = somme des compartiments |
| 21.07 Circuit Communication → commerciaux/partenaires/distributeurs → leurs commerciaux → PDV ; hors périmètre interdit ; référence et gamme héritées | ✅ | Tests T08, T13 |
| 21.08 Approbation / rejet motivé ; réservé chez l’expéditeur ; débit/crédit une seule fois ; rejet → libération ; supports expédiés → retour à régulariser | ✅ | Test T04 |
| 21.09 Déploiement en visite : Oui/Non, sélection parmi les dotations, photo obligatoire, message exact, aucun déstockage sans preuve, actualisation besoin/fiche/carte/indicateurs | ✅ | Tests T11, T12, T13, T09 + contrôle serveur (l’indicateur « photo » non accompagné d’une image est ignoré) |
| 21.10 Notifications DG/DCM sans validation ; Communication ; bénéficiaire ; alerte J+7 sans accord automatique | ✅ | Tests T05, T06 (notifications internes ; push ❌) |
| 21.11 Ruptures par référence/gamme/acteur ; proposition de commande par zone/gamme/type ; exports ; jamais de commande automatique | ✅ | Onglet « Commandes » · test T10 |
| 21.11 Circuit de validation des commandes fournisseurs | ⚖️ | Non codé (à confirmer, 21.18) |
| 21.12 Cartographie, 9 filtres, 5 couleurs, fiche au clic selon droits | 🟡 | Carte schématique (pas de fond Google Maps) ; couleurs proposées à confirmer (⚖️) |
| 21.13 Indicateurs, couverture, taux de déploiement, « Non applicable », aucun objectif ni R/O | ✅ | Tests T03, T14 |
| 21.14 Droits DG/DCM/DAF (DAF consultation), Communication, commercial, structure, externe ; photos, cartes, exports | ✅ | Tests T09, droits, API photos |
| 21.14 Droits gestionnaires | ⚖️ | Aucun droit attribué, conformément au cahier des charges |
| 21.16 Hors connexion avec identifiant unique et heure réelle ; stock insuffisant → attente de régularisation DCM + information Communication | ✅ | Test T07 + essai navigateur |
| 21.17 T01 à T14 | ✅ | `tests/v7_engine.test.js`, `tests/v7_api.test.js` |

---

## 3. Annexe — matrice des accès (état réel)

| Profil | Implémenté | Écart |
|---|---|---|
| DG | ✅ compte « dg », vue nationale complète, horaires, visibilité, rapports reçus | Validations finales DG des circuits V7 ❌ |
| DCM | ✅ = profil « manager » existant (administration, validations, catalogue, rapports IA) | — |
| DAF | ✅ consultation nationale finance/stocks/visibilité, aucun horaire, aucune validation | Audit « finance » distinct ❌ |
| Responsable Communication | ✅ nouveau | — |
| Gestionnaire Senior / Gestionnaire | ✅ consultation nationale / portefeuille, finance en lecture seule (arbitrage du 27/11/2026, voir `DROITS_GESTIONNAIRES.md`) | validation logistique N2 : écartée par arbitrage du propriétaire (27/11/2026) |
| Commercial BBL / Partenaire / Distributeur / Commercial externe / PDV | ✅ (existant, étendu aux visites, visibilité et horaires) | circuits de validation V7 ❌ |

---

## 4. Sections 01 à 18 — écarts restants

| Section | Exigence V7 | Statut |
|---|---|---|
| 01.01 | Android, iOS, Web | 🟡 Application Web responsive installable (PWA) ; pas d’application publiée sur les stores ; non testée sur iPhone/Android réels |
| 01.02–01.03 | DG, DCM, DAF, gestionnaires | 🟡 DG/DAF ajoutés en consultation ; gestionnaires ❌ |
| 01.03 | Espace PDV sans commande différée | ⚖️ L’espace PDV existant permet de passer commande (fonction V6) : conservée, non supprimée sans votre validation |
| 02 | Création par le commercial BBL, validation DCM/DG, alerte 24 h, délégations, habilitations fines | ❌ (le DCM crée tout) |
| 02.03 | Réaffectation avec date d’effet, en masse | 🟡 réaffectation unitaire immédiate |
| 03 | Catalogue (cartons, photo, activation), alerte DCM vente sous prix recommandé | 🟡 |
| 04.01 | Entrées centrales DG et DCM | 🟡 DCM seulement |
| 04.03 / 07.02 | Déstockage officiel après encaissement complet | ⚖️ règle V6 conservée (déstockage à la livraison validée) |
| 05.02 | Circuit commercial N1 → gestionnaire N2 → DG | ⚖️ Niveau 2 gestionnaire écarté par le propriétaire (27/11/2026) : validation unique par le DCM maintenue. Niveau 1 commercial et validation finale DG : non retenus à ce stade |
| 05.03 | Partenaire → son commercial sans validation (stock propre du commercial) | ❌ boissons ; ✅ pour les supports de visibilité |
| 06 | Circuits inventaire/retours/défectueux à plusieurs niveaux | 🟡 |
| 07 | Visite indépendante de la vente, photo, GPS, début/fin automatiques | ✅ ; validation des ventes par le commercial BBL ❌ ; alerte 10 j 🟡 (dans les rapports) |
| 08 | Demande d’annulation soumise au DCM, récupération partielle | 🟡 |
| 09 | Gain paramétré par pack (V7) | ⚖️ règle V6 conservée (09.02 « sous réserve ») |
| 10 | Objectifs par période/produit/zone, capillarité | 🟡 |
| 11 | Réapprovisionnement prédictif, tournées | ❌ |
| 12 | Google Maps, veille concurrentielle, score qualité /100 | ❌ (carte schématique, contrôles GPS/photo existants) |
| 13 | QoQ/YoY, classements | 🟡 WoW/MoM ✅ ; 13.05 horaires ✅ |
| 14 | Alertes paramétrables, messagerie interne, réclamations | 🟡 alertes ; messagerie ❌ ; réclamations ❌ |
| 15 | Documents PDF (facture, BL, reçu…), partage WhatsApp | ❌ (exports CSV/PDF des nouveaux modules ✅) ; droits photos ✅ (corrigé) ; journal avec ancienne/nouvelle valeur 🟡 |
| 16 | Double authentification, OTP, limites d’appareils, déconnexion distante | ❌ ; hors connexion, idempotence, sauvegardes ✅/🟡 |
| 17 | Architecture recommandée (Flutter, NestJS, PostgreSQL…) | ⚖️ Node.js + SQLite (sans dépendance) conservé ; à valider |
| 18 | Arbitrages résiduels | ⚖️ non codés comme règles définitives |

---

## 5. Anomalies corrigées pendant cette mission

| # | Anomalie constatée | Correction |
|---|---|---|
| 1 | N’importe quel utilisateur connecté pouvait ouvrir n’importe quelle photo à partir de son identifiant | Le serveur vérifie que la photo appartient au périmètre du profil (403 sinon) — test API |
| 2 | Pour une visite, l’indicateur « photo : oui » envoyé par le téléphone était cru sur parole | Seule une image réellement reçue par le serveur vaut preuve (visite et déploiement) — test T11 serveur |
| 3 | Retransmission hors connexion après réponse perdue : risque de doublon | Identifiant unique d’opération, traitement idempotent — tests H05, T07, essai navigateur |
| 4 | Visite hors connexion de plus de 3 jours : heure remplacée par l’heure de transmission | Heure réelle conservée jusqu’à 30 jours ; au-delà, signalement « horodatage incohérent » |
| 5 | Les sauvegardes automatiques n’incluaient pas les photos | Copie intégrale quotidienne de la base (photos, rapports, comptes) + téléchargement manuel |
| 6 | Visites réservées aux commerciaux BBL | Ouvertes aux partenaires, distributeurs et commerciaux externes (nécessaire aux sections 20 et 21), sur leurs seuls PDV |
| 7 | Migration de données uniquement en mémoire | Sauvegarde intégrale + point de restauration **avant** toute écriture de la migration — test API |

---

## 6. Arbitrages métier en attente (décisions du DCM)

1. Création et droits des **gestionnaires Senior et simples** (rapports, horaires, visibilité, circuits N2).
2. Circuits de validation V7 à plusieurs niveaux (transferts, retours, défectueux, comptes) et validation finale DG.
3. Déstockage à l’encaissement complet (V7) ou à la livraison (V6 actuel).
4. Commission par gain fixe par pack (V7) ou différentiel de cession (V6 actuel) ; financement de l’indirecte.
5. Suppression ou maintien de la commande depuis l’espace PDV (exclue de la V7).
6. Fournisseur IA (coût, conservation des données) avant activation de la reformulation IA.
7. Circuit de validation des commandes fournisseurs de supports ; couleurs définitives de la cartographie.
8. Calendrier hebdomadaire/mensuel des rapports (proposé et implémenté, « à confirmer » selon 19.15).

## 7. Limites techniques

- L’état métier est un document unique versionné dans SQLite : adapté à quelques dizaines d’utilisateurs simultanés. Au-delà, prévoir PostgreSQL.
- Avec un disque persistant, Render n’autorise **qu’une instance** ; un redéploiement provoque une courte interruption.
- Notifications internes uniquement (cloche) : pas de notification push application fermée, pas de SMS/WhatsApp/e-mail.
- Export PDF par la fonction « Imprimer → Enregistrer au format PDF » du navigateur.
- Sauvegardes sur le même disque que la base : une copie **hors site** reste indispensable (procédure fournie).
- Non testé sur iPhone et téléphone Android réels (seulement navigateur Chromium, largeurs ordinateur et téléphone).

## 8. Étapes avant la mise en production

1. Valider les arbitrages du § 6 nécessaires au démarrage (au minimum 1, 5 et 6).
2. Tester sur 2 téléphones réels (Android et iPhone) en HTTPS : GPS, caméra, hors connexion.
3. Déployer d’abord sur un **service Render de recette** (copie, jamais la production) et y restaurer une copie de la base de production.
4. Créer le compte Responsable Communication, les comptes DG/DAF, et le catalogue des supports (DCM).
5. Mettre en place la copie hors site des sauvegardes (cf. `docs/SAUVEGARDE_RESTAURATION.md`).
6. Déployer en production après votre validation explicite (cf. `docs/DEPLOIEMENT_RENDER.md`).
