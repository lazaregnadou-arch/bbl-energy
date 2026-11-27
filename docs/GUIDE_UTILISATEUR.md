# BBL Energy — Guide d’utilisation par profil (V7.0 détaillée)

Chaque personne se connecte avec son propre identifiant. Le menu n’affiche que ce que le profil a le droit de faire, et le serveur refuse toute opération non autorisée (même si quelqu’un contourne l’écran).

## La visite terrain (commercial BBL, partenaire, distributeur, commercial externe)

1. **Démarrer une visite** → choisir le PDV → bouton **« Démarrer la visite »** : l’heure réelle est enregistrée (même sans réseau).
2. **Photo + GPS** du point de vente (obligatoires).
3. **Disponibilité** des produits (présent / absent).
4. **Visibilité** :
   - « Le PDV dispose-t-il de supports de visibilité BBL ? » **Oui / Non** (obligatoire). Si **Oui** : « Quel est l’état de la visibilité ? » **Bon / Moyen / Dégradé** (obligatoire). Si **Non** : rien d’autre à saisir.
   - « Avez-vous déployé des supports de visibilité lors de cette visite ? » Si **Non** : on continue, aucun stock n’est touché. Si **Oui** : choisir le support parmi **vos dotations** (la référence et la gamme s’affichent seules), indiquer la quantité, prendre la **photo du support installé**. Sans photo, l’application bloque avec le message : *« Veuillez prendre une photo du support de visibilité déployé avant de passer à l’étape suivante. »*
   - Si des supports manquent : **+ Ajouter un besoin** (type, quantité nécessaire, quantité à remplacer).
5. **Vente** (facultative : une visite sans vente compte).
6. **Résultat** → bouton **« Terminer la visite »** : l’heure réelle de fin est enregistrée.

Sans réseau, la visite reste sur le téléphone (compteur « en attente » en haut) et part automatiquement au retour du réseau, avec ses vraies heures, sans doublon. Si vous quittez une visite démarrée sans la terminer, elle apparaît comme « visite non terminée (fin manquante) ».

## DCM (Manager BBL)

- Tous les modules existants (validations, stocks, encaissements, commissions, contrats, réseaux…).
- **Visibilité** : indicateurs nationaux, stocks de supports, **Catalogue** (créer les références, gammes et types), dotations, besoins (corriger avec motif), cartographie, proposition de commandes, photos. Valider ou rejeter les déploiements saisis hors connexion sans stock suffisant (« en attente de régularisation »).
- **Horaires** : tous les acteurs, filtres jour → année ou période personnalisée, détail jour par jour, exports Excel et PDF.
- **Rapports IA** : chaque matin à 08h00 les rapports apparaissent (cloche). Ouvrir → modifier le texte, le plan d’action, le commentaire → *Enregistrer le brouillon* → *Prévisualiser* → *Valider* → cocher les destinataires → *Valider le partage*. Les responsables hiérarchiques sont ajoutés automatiquement. Les statuts « lu / non lu » s’affichent par personne. *Régénérer* un rapport déjà partagé crée une nouvelle version sans toucher à l’ancienne.
- **Paramètres → Comptes** : créer les comptes DG, DAF, Responsable Communication, etc. **Paramètres → Sauvegardes** : copies et restaurations.

## Directeur Général (DG)

Vue nationale en consultation : tableau de bord, WoW/MoM, encaissements, stocks, carte, visibilité, horaires, rapports reçus. Notifications automatiques des dotations, déploiements, approbations, rejets, ruptures et retards (aucune validation demandée).

## DAF

Consultation nationale : tableau de bord, encaissements, commissions, stocks, visibilité, rapports reçus. Aucun droit de modification ou de validation dans le module visibilité, aucun accès aux horaires terrain.

## Responsable Communication

- **Visibilité → Stocks** : *Entrée au stock central* (avec n° de bon de réception), *Doter un acteur*, perte / dommage.
- **Dotations** : suivre les dotations (ancienneté, statut, motif de rejet). Une dotation sans réponse depuis 7 jours déclenche une alerte (aucune approbation automatique). Pour une dotation rejetée déjà expédiée : *Régulariser le retour*.
- **Besoins** : besoins remontés du terrain, à corriger avec motif. **Commandes** : quantités complémentaires proposées par zone, gamme et type (aucune commande n’est passée automatiquement), exports.
- **Cartographie** (vert bon, jaune moyen, orange dégradé, rouge aucune visibilité, gris non évalué) et **Photos**.
- **Rapports IA** : votre rapport visibilité arrive chaque matin à 08h00.

## Commercial BBL

Accueil, PDV, Stock, **Visibilité** (vos supports : approuver ou rejeter les dotations reçues avec motif, affecter à vos partenaires et distributeurs), **Résultats** (avec vos horaires et ceux de votre réseau), **Rapports** reçus.

## Partenaire / Distributeur

Accueil (bouton *Démarrer une visite*), Stock, Ventes, **Visibilité** (approuver les dotations, affecter à vos propres commerciaux), Versements, Commissions, **Équipe/Réseau** (avec les horaires de votre structure et de vos commerciaux, et les rapports reçus).

## Commercial externe (commercial d’un partenaire ou d’un distributeur)

Ventes, **Visites** (démarrer une visite, vos supports à approuver, vos constats), Stock, **Résultats** (vos horaires). Vous ne voyez que votre propre activité.

## Point de vente

Inchangé : consultation, historique, signalement de rupture, confirmation de réception.

## Règles importantes

- Une dotation reçue n’entre dans votre stock **qu’après votre approbation** ; un rejet exige un motif.
- Aucun transfert de support n’est une vente ni ne génère de commission.
- Les horaires ne sont pas des horaires imposés : aucune alerte de retard, aucune sanction automatique ; l’amplitude n’est pas un temps de travail effectif.
- Les exports (Excel/PDF) contiennent uniquement les données que votre profil a le droit de voir.
