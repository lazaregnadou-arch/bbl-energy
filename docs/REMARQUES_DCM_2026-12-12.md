# Remarques du DCM du 12/12/2026 — modifications apportées

Branche locale `evolution/remarques-dcm` (copie de travail `BBL_Energy_remarques`). Rien n'est poussé ni déployé.

## 1. Comptes : tout se règle dans le compte (remarques 1, 2, 5, 6)
- **Création** : le compte crée lui-même la fiche de la personne ou de la structure. Il n'y a plus de fiche commercial ni de fiche gestionnaire à créer ailleurs, donc plus de doublon.
  - Commercial BBL : ville, zone de travail (saisie libre), téléphone. Il apparaît automatiquement dans « Équipe & catalogue » avec ses objectifs.
  - Gestionnaire : portefeuille obligatoire, zone, téléphone.
  - Distributeur / Partenaire : raison sociale, ville, zone, téléphone, **commercial BBL et gestionnaire obligatoires**.
  - Profils nationaux (DG, DAF, Directrice Communication, DCM) : périmètre « national », sans choix à faire.
- **« Gérer »** (fiche détaillée d'un compte) : voir et modifier le nom, la zone, le téléphone et la ville, le portefeuille (gestionnaire), les rattachements (structures), avec transfert facultatif des PDV, et les objectifs (commercial). Les boutons « Changer le profil », « Nouveau mot de passe », « Désactiver » et « Supprimer » y sont regroupés.
- **Suppression** (DCM uniquement) :
  - les sessions sont fermées et la connexion devient impossible ;
  - la fiche de la personne est archivée et l'historique est conservé ;
  - une structure n'est jamais supprimée : seul son accès est retiré ;
  - refus si le commercial supervise encore des structures (il faut d'abord les rattacher à un autre) ;
  - refus pour son propre compte et pour le dernier DCM.
- Le « Périmètre » affiche désormais la zone de travail, les structures supervisées, le commercial BBL et le gestionnaire. Plus de « Ouattara » incompréhensible.

## 2. « Directrice Communication » (remarque 3)
Libellé renommé partout. Les bases existantes sont mises à jour au démarrage (schéma 73) : seul le nom d'origine est renommé, jamais un nom saisi à la main.

## 3. Rattachements obligatoires (remarque 4)
Un distributeur ou un partenaire a toujours :
- un **commercial BBL**, qui supervise son activité ;
- un **gestionnaire**, qui lui fournit le stock. La structure rejoint le portefeuille de ce gestionnaire.

Le serveur refuse toute création ou modification sans les deux.

## 4. Points de vente : créés pendant la visite, sans doublon (remarque 7)
- « Démarrer une visite » commence par **identifier le point de vente** : photo de la façade, position GPS, nom, téléphone.
- Le serveur compare avec **tous** les PDV enregistrés :
  - même téléphone : +80 ;
  - distance ≤ 30 m : +35 ; ≤ 80 m : +20 ; ≤ 150 m : +8 ;
  - nom identique ou presque : +45, nom proche : +20 ;
  - photo très ressemblante : +30, ressemblante : +15 (empreinte visuelle de 64 bits calculée sur le téléphone).
- Selon le score :
  - **≥ 80 : reconnu**, la visite continue sur ce PDV ;
  - **35–79 : « Est-ce l'un de ces points de vente ? »** ;
  - sinon, création sur place et la visite continue.
- Un PDV d'un autre commercial est signalé (« suivi par un autre commercial BBL ») sans être dévoilé.
- Garde-fou serveur : un PDV quasi certainement identique n'est jamais recréé sans confirmation explicite, et ce choix est journalisé.
- Un nom courant seul (« Bar Le Palmier ») ne suffit jamais. Un type différent (bar / maquis) abaisse la ressemblance. Les numéros masqués ou incomplets (< 8 chiffres) ne sont pas comparés.

## 5. Commercial BBL : onglet « Réseau » (remarque 8)
Consultation uniquement. Pour chaque distributeur ou partenaire rattaché :
- gestionnaire et portefeuille ;
- stock, ruptures et stock faible ;
- CA du mois et objectif ;
- PDV servis ;
- alertes et dernières visites.

## 6. Gestionnaire : stock élargi (remarque 9)
L'onglet Stock montre :
- ses distributeurs et partenaires ;
- **les commerciaux BBL qui les suivent**.

Les ruptures sont en rouge et le stock faible en orange. Rien en dehors de son portefeuille.

## 7. Circuit du stock : c'est la gestionnaire qui approvisionne (décision du 12/12/2026)
**Dépôt BBL → gestionnaire → commerciaux BBL, distributeurs et partenaires de son portefeuille.**

- **Son propre stock.** Chaque gestionnaire a son propre stock (« Stock gestionnaire … »). Elle le demande au Dépôt BBL. Le DCM valide et expédie, puis elle réceptionne.
- **Les demandes.** Un commercial, un distributeur ou un partenaire qui demande du stock s'adresse automatiquement à **sa gestionnaire** :
  - pour une structure : la gestionnaire de son portefeuille ;
  - pour un commercial : celle des structures qu'il supervise.

  C'est le serveur qui fixe l'expéditeur, jamais l'écran. Le Dépôt BBL ne sert que si aucune gestionnaire n'est rattachée.
- **Qui valide.** C'est **elle** qui approuve ou refuse ces demandes, sans validation du DCM. Elle expédie, puis le destinataire confirme la réception. Elle peut aussi approvisionner de sa propre initiative : le stock est réservé tout de suite, il reste à l'expédier.
- **Les limites.**
  - Jamais en dehors de son portefeuille.
  - Jamais au-delà de son stock disponible.
  - Une autre gestionnaire ne peut pas valider à sa place.
  - Ses ajustements d'inventaire et les litiges restent validés par le DCM.
  - Finances, contrats et commissions restent en consultation.
  - La Gestionnaire Senior reste en consultation seule.
- **Écran de la gestionnaire.** L'onglet Stocks montre :
  - « Mon stock » ;
  - les boutons « Approvisionner un commercial », « Approvisionner une structure », « Demander au Dépôt BBL » ;
  - les « Demandes à traiter », signalées par une pastille sur l'onglet ;
  - les envois à expédier et les réceptions.
- **Écrans du DCM.** Le DCM voit le stock des gestionnaires dans « Stocks » et dans l'export, et dispose d'un mouvement « BBL → Gestionnaire ». Il peut toujours approvisionner directement une structure.
- **Données.** Schéma 74 : un stock vide est créé pour chaque gestionnaire existante. En démonstration, les deux gestionnaires fictives ont un stock de départ.

## Écrans simplifiés (en mode serveur)
- **Équipe & catalogue** : plus de formulaire « Nouveau commercial », remplacé par un renvoi vers Comptes.
- **Portefeuilles** : création et liste en lecture (gestionnaires, structures, structures sans gestionnaire). Les fiches gestionnaire en double sont retirées.
- **« Nouvelle organisation »** : ouvre directement Comptes avec le profil Distributeur.

## Tests
- `tests/remarques_dcm.test.js` (moteur, 9 tests).
- `tests/comptes_dcm.test.js` (serveur HTTP réel, 2 scénarios).
- `tests/gestionnaires.test.js` adapté : la gestionnaire voit le stock des commerciaux de ses structures, et seulement eux.
