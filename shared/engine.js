/* ============ BBL ENERGY — MOTEUR MÉTIER PARTAGÉ (navigateur + serveur) — v7.0 ============
   Ce fichier contient TOUTES les règles de gestion (stocks, ventes, encaissements, commissions,
   défectueux, contrats, réseaux, droits). Il est exécuté :
     - dans le navigateur en mode local (une seule machine, localStorage) ;
     - sur le serveur Node en mode serveur (source de vérité, base PostgreSQL).
   Chaque opération passe par runCommand(cmd, payload, actor) : contrôle des droits, contrôle
   des données, application atomique (le serveur enregistre les modifications et les annule en cas d'erreur).
*/
'use strict';
var ENGINE_VERSION = 7;
var DAY = 864e5, HOUR = 36e5;
var now = function () { return Date.now(); };
var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
var fmtN = function (n) { return (Math.round(n) || 0).toLocaleString('fr-FR').replace(/[  ]/g, ' '); };
var fmt = function (n) { return fmtN(n) + ' F'; };
var fmtM = function (n) { return Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' M' : fmtN(n); };
var pct = function (a, b) { return b ? Math.round(a / b * 1000) / 10 : 0; };
var rnd = function (a, b) { return a + Math.random() * (b - a); };
var ri = function (a, b) { return Math.floor(rnd(a, b + 1)); };
var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
var REFSEQ = Math.floor(Math.random() * 1296);
var ref = function (p) { REFSEQ = (REFSEQ + 1) % 1296; return p + '-' + (Date.now().toString(36).slice(-5) + REFSEQ.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 5).padEnd(3, '0')).toUpperCase(); };
var dt = function (ts) { return new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
var dd = function (ts) { return new Date(ts).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }); };
var dfull = function (ts) { return new Date(ts).toLocaleDateString('fr-FR'); };
var ini = function (n) { return (n || '?').split(' ').map(function (x) { return x[0]; }).join('').slice(0, 2).toUpperCase(); };
var clone = function (o) { return JSON.parse(JSON.stringify(o)); };

/* ---------- Erreur métier : message affiché tel quel à l'utilisateur ---------- */
function BizError(msg) { this.name = 'BizError'; this.message = msg; this.biz = true; }
BizError.prototype = Object.create(Error.prototype);
function fail(msg) { throw new BizError(msg); }
function must(cond, msg) { if (!cond) fail(msg); }

/* ---------- Géographie ---------- */
var CITIES = { 'Abidjan': [262, 300], 'Bouaké': [238, 168], 'Yamoussoukro': [214, 205], 'San-Pédro': [118, 318], 'Daloa': [150, 205], 'Korhogo': [200, 62], 'Man': [72, 182] };
var CITY_GPS = { 'Abidjan': [5.3600, -4.0083], 'Bouaké': [7.6900, -5.0300], 'Yamoussoukro': [6.8276, -5.2893], 'San-Pédro': [4.7485, -6.6363], 'Daloa': [6.8770, -6.4503], 'Korhogo': [9.4580, -5.6296], 'Man': [7.4125, -7.5538] };
var CI_SHAPE = 'M60,95 L115,40 L190,28 L260,40 L312,70 L318,130 L300,190 L310,250 L300,300 L240,318 L170,322 L110,330 L70,318 L58,270 L40,220 L50,170 L32,130 Z';
var COMMUNES = ['Yopougon', 'Abobo', 'Cocody', 'Adjamé', 'Treichville', 'Marcory', 'Koumassi', 'Port-Bouët', 'Plateau', 'Attécoubé', 'Bingerville', 'Anyama', 'Songon'];
var PDV_TYPES = ['Boutique', 'Maquis', 'Kiosque', 'Bar', 'Supérette', 'Station', 'Grossiste'];
var FIRST = ['Tantie Rose', 'Le Baobab', 'Sainte Rita', 'Chez Ali', 'La Joie', 'Le Carrefour', 'Bon Coin', 'Chez Fanta', 'Le Palmier', 'Mama Africa', 'Le Phare', 'Belle Vue', 'Chez Moussa', 'Étoile', 'Le Rond-Point', 'Grâce Divine', 'Chez Yao', 'La Rose', 'Le Calao', 'Les Amis'];
var KA = 60; // fenêtre d'activité PDV (jours)
/* projection GPS réel → carte schématique (calée sur Abidjan, Man, Korhogo, San-Pédro) */
var gpsToMap = function (lat, lng) { return [Math.max(30, Math.min(320, 53.7 * lng + 477.3)), Math.max(25, Math.min(335, -58.05 * lat + 611.1))]; };
function haversine(a, b, c, d) { var R = 6371000, r = Math.PI / 180, x = Math.sin((c - a) * r / 2), y = Math.sin((d - b) * r / 2); return 2 * R * Math.asin(Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y)); }

/* ---------- Catalogue (prix par pack — fictifs sauf Energy 250 issu du cahier) ---------- */
var DEFAULT_PRODUCTS = [
  { sku: 'BBL-NRG-250', name: 'BBL Energy 250 ml', short: 'Energy 250', cat: 'Energy', alc: 0, upp: 24, cess: 7700, pv: 9000 },
  { sku: 'BBL-NRG-330', name: 'BBL Energy 330 ml', short: 'Energy 330', cat: 'Energy', alc: 0, upp: 24, cess: 8900, pv: 10500 },
  { sku: 'BBL-MGT-250', name: 'BBL Maga Tapé 250 ml', short: 'Maga Tapé', cat: 'Alcool', alc: 18, upp: 24, cess: 9800, pv: 11500 },
  { sku: 'BBL-TRB', name: 'BBL Turbo', short: 'Turbo', cat: 'Turbo', alc: 0, upp: 24, cess: 6200, pv: 7500 },
  { sku: 'BBL-JUS-PAS-330', name: 'BBL Jus Passion 330 ml', short: 'Jus Passion', cat: 'Jus', alc: 0, upp: 24, cess: 6800, pv: 8000 },
  { sku: 'BBL-JUS-BIS-330', name: 'BBL Jus Bissap 330 ml', short: 'Jus Bissap', cat: 'Jus', alc: 0, upp: 24, cess: 6800, pv: 8000 },
  { sku: 'BBL-JUS-GIC-330', name: 'BBL Jus Gingembre-Citron 330 ml', short: 'Jus Gingembre', cat: 'Jus', alc: 0, upp: 24, cess: 6800, pv: 8000 },
  { sku: 'BBL-JUS-MAN-330', name: 'BBL Jus Mangue 330 ml', short: 'Jus Mangue', cat: 'Jus', alc: 0, upp: 24, cess: 6800, pv: 8000 }];
var PRODUCTS = clone(DEFAULT_PRODUCTS);
var PK = 24;
var P = function (sku) { return PRODUCTS.find(function (p) { return p.sku === sku; }) || { sku: sku, name: sku, short: sku, cat: '?', alc: 0, upp: PK, cess: 0, pv: 0 }; };
var packs = function (units, sku) { var u = P(sku).upp; var k = Math.floor(units / u), r = units % u; return r ? k + ' pk + ' + r : k + ' pk'; };

/* ---------- État courant ---------- */
var S = null;             // état métier
var ACTOR = null;         // acteur de l'opération en cours {role, ref, name}
var SEEDING = false;      // génération de données de démonstration (pas de notification / journal)
var TXHOOK = null;        // serveur : { savepoint(), rollbackTo(sp) } du suivi des modifications (backend/src/tracker.js)
function setTxHook(h) { TXHOOK = h || null; }
function bindState(st) { S = st; PRODUCTS = (S && S.products && S.products.length) ? S.products : clone(DEFAULT_PRODUCTS); return S; }

/* ---------- Libellés et motifs ---------- */
var MOTIFS = ['Canette percée', 'Fuite de liquide', 'Emballage endommagé', 'Produit périmé', 'Produit déformé', 'Défaut de fabrication', 'Détérioration pendant le transport', 'Détérioration pendant le stockage', 'Autre motif'];
var DEC = { retour: 'Retour au dépôt', remplacement: 'Remplacement des produits', expertise: 'Maintien en quarantaine pour expertise', regul: 'Régularisation d’inventaire', destruction: 'Destruction ou mise au rebut' };
var MGR_NAME = 'Manager BBL — Manager national';
var T_ADJ = 'Ajustement d’inventaire', T_DEFOUT = 'Sortie de produits défectueux', T_DESTR = 'Destruction / mise au rebut', T_REGUL = 'Régularisation d’inventaire (défectueux)', T_RET = 'Retour de produits', T_ENTRY = 'Entrée en stock (usine / fournisseur)';

/* ---------- Helpers de lecture ---------- */
var org = function (id) { return (S.orgs || []).find(function (o) { return o.id === id; }); };
var user = function (id) { return (S.users || []).find(function (u) { return u.id === id; }); };
var pdv = function (id) { return (S.pdvs || []).find(function (p) { return p.id === id; }); };
var uname = function (id) { var u = user(id); return u ? u.name : (id || '—'); };
var isPdvLoc = function (l) { return typeof l === 'string' && l.indexOf('pdv') === 0; };
var kindOf = function (l) { return l === 'dir' ? 'BBL' : l === 'ext' ? 'Fournisseur' : l.indexOf('com:') === 0 ? 'Commercial' : l.indexOf('gst:') === 0 ? 'Gestionnaire' : l.indexOf('org:') === 0 ? ((org(l.slice(4)) || {}).type || 'Acteur') : 'PDV'; };
var locName = function (l) { if (l === 'dir') return 'Dépôt BBL'; if (l === 'ext') return 'Usine / fournisseur'; if (!l) return '—';
  if (l.indexOf('com:') === 0) return 'Stock ' + uname(l.slice(4)); if (l.indexOf('gst:') === 0) return 'Stock gestionnaire ' + uname(l.slice(4)); if (l.indexOf('org:') === 0) { var o = org(l.slice(4)); return o ? o.name : l.slice(4); } var p = pdv(l); return p ? p.name : l; };
var shortName = function (o) { var x = org(o); if (!x) return o || '—'; return x.name.split(' — ')[1] || x.name; };
var stockOf = function (loc) { return (S.stock || {})[loc] || {}; };
var qOf = function (key, loc, sku) { return ((S[key] || {})[loc] || {})[sku] || 0; };
var sumKey = function (key, loc) { var o = (S[key] || {})[loc] || {}; return Object.keys(o).reduce(function (a, k) { return a + o[k]; }, 0); };
var totalUnits = function (loc) { var o = stockOf(loc); return Object.keys(o).reduce(function (a, k) { return a + o[k]; }, 0); };
var stockValue = function (loc) { var o = stockOf(loc); return Object.keys(o).reduce(function (a, k) { return a + o[k] * P(k).cess / P(k).upp; }, 0); };
var ACTORS = function () { return S.orgs.filter(function (o) { return o.type !== 'BBL'; }); };
var COMS = function () { return S.users.filter(function (u) { return u.role === 'COM' && u.status !== 'inactif'; }); };
var consumes = function (m) { return !m.noStock && m.from !== 'ext' && m.type !== T_DEFOUT; };

/* stock disponible à la vente = stock physique − réservé (approuvé non expédié) − demandé (en attente) */
function pendingOut(loc, sku) { return S.moves.filter(function (m) { return m.from === loc && m.status === 'en attente' && consumes(m); })
  .reduce(function (a, m) { return a + m.lines.filter(function (l) { return l.sku === sku; }).reduce(function (b, l) { return b + l.units; }, 0); }, 0); }
function availRaw(loc, sku) { return (stockOf(loc)[sku] || 0) - qOf('res', loc, sku) - pendingOut(loc, sku); }
function avail(loc, sku) { return Math.max(0, availRaw(loc, sku)); }
var incoming = function (loc) { return S.moves.filter(function (m) { return m.to === loc && m.status === 'en transit'; }); };
var who = function () { return ACTOR ? ACTOR.name : 'Système'; };

/* ---------- Écritures de stock : jamais de négatif, chaque variation est tracée (grand livre) ---------- */
function ledger(loc, sku, delta, bucket, refId, why) {
  if (SEEDING || !delta) return;
  S.ledger = S.ledger || []; S.ledger.push({ ts: now(), loc: loc, sku: sku, d: delta, b: bucket || 'stock', ref: refId || '', why: why || '', by: who() });
  if (S.ledger.length > 40000) S.ledger.splice(0, S.ledger.length - 40000);
}
function addStock(loc, sku, u, refId, why) {
  if (!u) return;
  if (isPdvLoc(loc)) { var p = pdv(loc); if (p) { p.stock = p.stock || {}; p.stock[sku] = Math.max(0, (p.stock[sku] || 0) + u); } ledger(loc, sku, u, 'stock', refId, why); return; }
  S.stock[loc] = S.stock[loc] || {}; var v = (S.stock[loc][sku] || 0) + u;
  if (v < 0) fail('Stock insuffisant : ' + P(sku).short + ' chez ' + locName(loc) + ' (' + packs(S.stock[loc][sku] || 0, sku) + ' disponibles, ' + packs(-u, sku) + ' demandés). Opération bloquée : aucun stock négatif.');
  S.stock[loc][sku] = v; ledger(loc, sku, u, 'stock', refId, why);
}
/* compartiments : res (réservé), quar (quarantaine), defst (expertise), lit (litige) */
function bucket(key, loc, sku, u, refId, why, strict) {
  if (!u) return; S[key] = S[key] || {}; S[key][loc] = S[key][loc] || {}; var v = (S[key][loc][sku] || 0) + u;
  if (v < 0) { if (strict) fail('Quantité insuffisante en ' + ({ res: 'réservé', quar: 'quarantaine', defst: 'expertise', lit: 'litige' }[key] || key) + ' : ' + P(sku).short + ' (' + locName(loc) + ').');
    S.anomalies = S.anomalies || []; S.anomalies.push({ ts: now(), what: 'Compartiment ' + key + ' corrigé à 0 (' + loc + ' / ' + sku + ', écart ' + v + ')' }); v = 0; }
  S[key][loc][sku] = v; ledger(loc, sku, u, key, refId, why);
}
var sub = function (St, key, loc, sku, u) { bucket(key, loc, sku, u); }; // compatibilité

/* ---------- Notifications et journal ---------- */
var notifKey = function (loc) { if (!loc) return 'mgr'; if (loc === 'dir' || loc === 'ext') return 'mgr'; if (loc.indexOf('com:') === 0 || loc.indexOf('gst:') === 0) return loc.slice(4); return loc; };
function notify(to, title, body) { if (SEEDING) return; S.notifs.unshift({ id: ref('N'), to: to, ts: now(), title: title, body: body, read: false }); if (S.notifs.length > 3000) S.notifs.length = 3000; }
var unread = function (to) { return S.notifs.filter(function (n) { return n.to === to && !n.read; }).length; };
function audit(what) { if (SEEDING) return; S.audit.unshift({ ts: now(), who: who(), role: ACTOR ? ACTOR.role : 'système', what: what }); if (S.audit.length > 20000) S.audit.length = 20000; }

/* ============ Mouvements de stock ============ */
function newMove(o) {
  var t = o.ts || now();
  var m = { id: ref('MVT'), ts: t, type: o.type || (kindOf(o.from) + ' → ' + kindOf(o.to)), from: o.from, to: o.to, lines: o.lines, by: o.by || who(), urgent: !!o.urgent,
    status: 'en attente', price: o.price || null, sale: o.sale || null, def: o.def || null, order: o.order || null, noStock: !!o.noStock, note: o.note || '', docRef: o.docRef || '',
    hist: [{ ts: t, who: o.by || who(), what: 'Demande créée' }] };
  S.moves.push(m);
  // un envoi depuis le stock d'une gestionnaire est validé par elle (pas par le DCM)
  notify(o.from && o.from.indexOf('gst:') === 0 && o.type !== T_ADJ ? o.from.slice(4) : 'mgr', 'Nouveau mouvement à valider', m.type + ' · ' + m.id + (m.urgent ? ' · URGENT' : ''));
  audit('Demande de mouvement ' + m.id + ' (' + m.type + ')');
  return m;
}
function checkLines(lines, allowZero) {
  must(Array.isArray(lines) && lines.length, 'Saisissez au moins une quantité.');
  var seen = {};
  lines.forEach(function (l) {
    must(PRODUCTS.some(function (p) { return p.sku === l.sku; }), 'Produit inconnu : ' + l.sku);
    must(!seen[l.sku], 'Produit saisi deux fois : ' + P(l.sku).short); seen[l.sku] = 1;
    must(Number.isInteger(l.units) && (allowZero ? l.units >= 0 : l.units > 0), 'Quantité invalide pour ' + P(l.sku).short + '.');
    must(l.units <= 10000000, 'Quantité anormalement élevée pour ' + P(l.sku).short + '.');
  });
}
function locExists(l) { if (l === 'dir' || l === 'ext') return true; if (l.indexOf('com:') === 0) return !!user(l.slice(4)); if (l.indexOf('gst:') === 0) { var g = user(l.slice(4)); return !!g && g.role === 'GEST' && g.status !== 'inactif'; } if (l.indexOf('org:') === 0) return !!org(l.slice(4)); return !!pdv(l); }
/* demande validée par le moteur : contrôles de cohérence AVANT création */
function requestMove(o) {
  must(o.from && o.to && locExists(o.from) && locExists(o.to), 'Expéditeur ou destinataire inconnu.');
  var isAdj = o.type === T_ADJ;
  checkLines(o.lines, isAdj);
  if (!isAdj && !o.noStock) must(o.from !== o.to, 'L’expéditeur et le destinataire doivent être différents.');
  if (isPdvLoc(o.to)) { var p = pdv(o.to); o.lines.forEach(function (l) { must(!(P(l.sku).alc && !p.alc), P(l.sku).short + ' : livraison impossible, PDV sans licence alcool.'); }); }
  if (!isAdj && !o.noStock && o.from !== 'ext' && o.type !== T_DEFOUT)
    o.lines.forEach(function (l) { must(availRaw(o.from, l.sku) >= l.units, 'Stock disponible insuffisant : ' + P(l.sku).short + ' chez ' + locName(o.from) + ' (dispo ' + packs(avail(o.from, l.sku), l.sku) + ').'); });
  return newMove(o);
}
function approveMove(m, how) {
  must(m && m.status === 'en attente', 'Ce mouvement n’est plus en attente (statut : ' + (m ? m.status : '?') + '). Rafraîchissez l’écran.');
  var mg = ACTOR && (ACTOR.role === 'manager' || ACTOR.role === 'gest') ? (ACTOR.name || (ACTOR.role === 'gest' ? uname(ACTOR.ref) : MGR_NAME)) : MGR_NAME;
  if (m.type === T_ADJ) {
    m.lines.forEach(function (l) { var cur = stockOf(m.from)[l.sku] || 0, res = qOf('res', m.from, l.sku);
      must(l.counted >= res, P(l.sku).short + ' : quantité comptée (' + packs(l.counted, l.sku) + ') inférieure au stock réservé (' + packs(res, l.sku) + '). Traitez d’abord les mouvements réservés.'); l.applied = l.counted - cur; });
    m.lines.forEach(function (l) { addStock(m.from, l.sku, l.applied, m.id, 'Ajustement d’inventaire'); if (l.applied !== l.counted - l.before) m.hist.push({ ts: now(), who: 'Système', what: P(l.sku).short + ' : stock modifié depuis la demande, écart réellement appliqué ' + (l.applied > 0 ? '+' : '') + l.applied + ' u' }); });
    m.status = 'clôturé'; m.appTs = now(); m.validator = mg; m.hist.push({ ts: now(), who: mg, what: how || 'Approuvé' }, { ts: now(), who: mg, what: 'Ajustement appliqué au stock (historisé)' });
  } else if (m.type === T_DESTR || m.type === T_REGUL) {
    m.lines.forEach(function (l) { must(qOf('quar', m.from, l.sku) >= l.units, 'Quantité en quarantaine insuffisante pour ' + P(l.sku).short + '.'); });
    m.lines.forEach(function (l) { bucket('quar', m.from, l.sku, -l.units, m.id, m.type, true); });
    m.status = 'clôturé'; m.appTs = now(); m.validator = mg; m.hist.push({ ts: now(), who: mg, what: how || 'Approuvé' }, { ts: now(), who: mg, what: m.type === T_DESTR ? 'Destruction constatée (procès-verbal)' : 'Quantité sortie du stock (perte)' });
  } else if (m.from === 'ext') {
    m.status = 'en transit'; m.appTs = now(); m.shipTs = now(); m.validator = mg; m.hist.push({ ts: now(), who: mg, what: (how || 'Approuvé') + ' · en attente de réception et de comptage au dépôt' });
  } else if (m.type === T_DEFOUT) {
    m.lines.forEach(function (l) { must(qOf('quar', m.from, l.sku) >= l.units, 'Quantité en quarantaine insuffisante pour ' + P(l.sku).short + '.'); });
    m.status = 'approuvé'; m.appTs = now(); m.validator = mg; m.hist.push({ ts: now(), who: mg, what: how || 'Approuvé' });
  } else {
    // contrôle au moment de l'approbation : physique − déjà réservé ≥ quantité
    m.lines.forEach(function (l) { var free = (stockOf(m.from)[l.sku] || 0) - qOf('res', m.from, l.sku);
      must(free >= l.units, 'Approbation impossible : stock libre insuffisant pour ' + P(l.sku).short + ' chez ' + locName(m.from) + ' (' + packs(Math.max(0, free), l.sku) + ' libres).'); });
    m.lines.forEach(function (l) { bucket('res', m.from, l.sku, l.units, m.id, 'Réservation (approbation)'); });
    m.status = 'approuvé'; m.appTs = now(); m.validator = mg; m.hist.push({ ts: now(), who: mg, what: how || 'Approuvé' });
  }
  if (m.sale) { var s = saleById(m.sale); if (s) s.deliv = m.status === 'approuvé' ? 'approuvée, à expédier' : s.deliv; }
  notify(notifKey(m.from), 'Mouvement approuvé', m.id + ' · ' + m.type);
  audit('Mouvement ' + m.id + ' approuvé');
}
function refuseMove(m, reason, cancelled) {
  must(m && m.status === 'en attente', 'Ce mouvement n’est plus en attente (statut : ' + (m ? m.status : '?') + ').');
  must(reason && String(reason).trim(), 'Le motif est obligatoire.');
  m.status = cancelled ? 'annulé' : 'refusé'; m.reason = String(reason).slice(0, 300); m.hist.push({ ts: now(), who: who(), what: (cancelled ? 'Annulé : ' : 'Refusé : ') + m.reason });
  if (m.sale) { var s = saleById(m.sale); if (s) cancelSale(s, 'Livraison ' + (cancelled ? 'annulée' : 'refusée') + ' (' + m.id + ') : ' + m.reason); }
  if (m.order) { var od = S.orders.find(function (x) { return x.id === m.order; }); if (od) { od.status = 'livraison refusée'; notify(od.pdv, 'Livraison refusée', od.id + ' · ' + m.reason); } }
  if (m.def) { var d = S.defects.find(function (x) { return x.id === m.def; }); if (d) d.hist.push({ ts: now(), what: 'Mouvement ' + m.id + ' refusé' }); }
  notify(notifKey(m.from), cancelled ? 'Mouvement annulé' : 'Mouvement refusé', m.id + ' · motif : ' + m.reason);
  audit('Mouvement ' + m.id + (cancelled ? ' annulé : ' : ' refusé : ') + m.reason);
}
function shipMove(m) {
  must(m && m.status === 'approuvé', 'Expédition impossible : le mouvement doit être approuvé et non encore expédié (statut : ' + (m ? m.status : '?') + ').');
  var fromQ = m.type === T_DEFOUT;
  m.lines.forEach(function (l) { if (fromQ) must(qOf('quar', m.from, l.sku) >= l.units, 'Quarantaine insuffisante : ' + P(l.sku).short);
    else must((stockOf(m.from)[l.sku] || 0) >= l.units, 'Stock physique insuffisant pour expédier ' + P(l.sku).short + '.'); });
  m.lines.forEach(function (l) { if (fromQ) bucket('quar', m.from, l.sku, -l.units, m.id, 'Expédition défectueux', true);
    else { addStock(m.from, l.sku, -l.units, m.id, 'Expédition'); bucket('res', m.from, l.sku, -l.units, m.id, 'Fin de réservation'); } });
  m.status = 'en transit'; m.shipTs = now(); m.hist.push({ ts: now(), who: who(), what: 'Expédié : stock expéditeur débité, mise en transit' });
  if (m.sale) { var s = saleById(m.sale); if (s) s.deliv = 'en transit'; }
  notify(notifKey(m.to), 'Livraison en attente de réception', m.id + ' · ' + m.type);
  audit('Expédition ' + m.id);
}
function receiveMove(m, got) {
  must(m && m.status === 'en transit', 'Réception impossible : ce mouvement n’est pas en transit (statut : ' + (m ? m.status : '?') + '). Il a peut-être déjà été réceptionné.');
  must(Array.isArray(got) && got.length === m.lines.length, 'Quantités reçues incomplètes.');
  got.forEach(function (g) { must(Number.isInteger(g) && g >= 0, 'Quantité reçue invalide.'); });
  var gap = 0, over = 0;
  m.lines.forEach(function (l, i) { var u = Math.min(l.units, got[i]); over += Math.max(0, got[i] - l.units); l.received = u; gap += l.units - u;
    if (m.type === T_DEFOUT) bucket('quar', m.to, l.sku, u, m.id, 'Réception défectueux');
    else addStock(m.to, l.sku, u, m.id, 'Réception'); });
  m.recTs = now(); m.hist.push({ ts: now(), who: who(), what: 'Réception constatée' + (gap ? ' — écart de ' + fmtN(gap / PK) + ' pack(s)' : '') + (over ? ' — excédent de ' + over + ' u signalé (non crédité)' : '') });
  if (m.price && m.to.indexOf('org:') === 0) S.supplies.push({ id: m.id, ts: now(), org: m.to.slice(4), lines: m.lines.map(function (l) { return { sku: l.sku, units: l.received, price: m.price[l.sku] }; }) });
  if (m.sale) { var s = saleById(m.sale); if (s) s.deliv = gap ? 'livrée avec écart' : 'livrée'; }
  if (gap) { m.status = 'litige'; m.gap = gap; m.lines.forEach(function (l) { if (l.units > l.received) bucket('lit', m.to, l.sku, l.units - l.received, m.id, 'Écart de réception'); });
    m.hist.push({ ts: now(), who: 'Système', what: 'Dossier de litige ouvert automatiquement' }); notify('mgr', 'Écart de quantité', m.id + ' · ' + locName(m.to)); }
  else { m.status = 'clôturé'; m.hist.push({ ts: now(), who: 'Système', what: 'Stock destinataire mis à jour — opération archivée' }); }
  if (over) notify('mgr', 'Excédent signalé à la réception', m.id + ' · ' + over + ' unité(s) non créditée(s)');
  if (m.def) defMoveDone(m);
  audit('Réception ' + m.id + (gap ? ' avec écart' : ''));
  return gap;
}
function resolveLitige(m, how) {
  must(m && m.status === 'litige', 'Ce litige est déjà régularisé.');
  must(how === 'perte' || how === 'retrouvé', 'Décision de litige invalide.');
  var missing = {};
  m.lines.forEach(function (l) { var miss = l.units - (l.received || 0); if (!miss) return; bucket('lit', m.to, l.sku, -miss, m.id, 'Régularisation litige');
    if (how === 'retrouvé') { if (m.type === T_DEFOUT) bucket('quar', m.to, l.sku, miss, m.id, 'Litige : quantité retrouvée'); else addStock(m.to, l.sku, miss, m.id, 'Litige : quantité retrouvée'); l.received = l.units; }
    else { missing[l.sku] = miss; S.losses.push({ ts: now(), sku: l.sku, units: miss, loc: m.to, origin: 'Écart ' + m.id, value: Math.round(miss / PK * P(l.sku).cess) }); } });
  m.status = 'clôturé'; m.hist.push({ ts: now(), who: who(), what: how === 'retrouvé' ? 'Régularisation : quantité retrouvée créditée' : 'Régularisation : écart constaté en perte' });
  if (how === 'perte' && m.sale) { var s = saleById(m.sale); if (s) adjustSale(s, missing, 'Écart de livraison ' + m.id); }
  if (m.def) defMoveDone(m);
  audit('Litige ' + m.id + ' régularisé (' + how + ')');
}

/* ============ Produits défectueux ============ */
function declareDefect(o) {
  must(o.loc && locExists(o.loc) && !isPdvLoc(o.loc), 'Détenteur invalide.');
  must(PRODUCTS.some(function (p) { return p.sku === o.sku; }), 'Produit inconnu.');
  must(Number.isInteger(o.units) && o.units > 0, 'Quantité obligatoire.');
  must(MOTIFS.indexOf(o.motif) >= 0, 'Motif invalide.');
  if (!SEEDING) must(o.photo, 'Photo justificative obligatoire.');
  if (!SEEDING) must(availRaw(o.loc, o.sku) >= o.units, 'Quantité supérieure au stock disponible (' + packs(avail(o.loc, o.sku), o.sku) + ' : le stock réservé ou demandé ne peut pas être déclaré).');
  var t = o.ts || now();
  var d = { id: ref('DEF'), ts: t, sku: o.sku, units: o.units, lot: String(o.lot || '').slice(0, 40), seen: o.seen || t, loc: o.loc, place: String(o.place || 'Stock principal').slice(0, 80), origin: String(o.origin || '—').slice(0, 80), motif: o.motif,
    photo: !!o.photo, photoId: o.photoId || null, obs: String(o.obs || '').slice(0, 300), by: who(), status: 'en quarantaine', decision: null, hist: [{ ts: t, what: 'Déclaration · ' + o.motif }], replaced: 0, lost: 0 };
  // mise en quarantaine immédiate (sécurité) — ne vaut pas autorisation de transfert ou de destruction
  addStock(o.loc, o.sku, -o.units, d.id, 'Mise en quarantaine'); bucket('quar', o.loc, o.sku, o.units, d.id, 'Mise en quarantaine');
  d.hist.push({ ts: t, what: 'Retrait du stock disponible → quarantaine' });
  S.defects.push(d);
  notify('mgr', 'Déclaration de produit défectueux', P(o.sku).short + ' · ' + fmtN(o.units / PK) + ' pk · ' + locName(o.loc)); audit('Déclaration ' + d.id + ' (' + o.motif + ')');
  return d;
}
var defValue = function (d) { return Math.round(d.units / PK * (d.loc.indexOf('org:') === 0 ? cessPrice(d.loc.slice(4), d.sku) : P(d.sku).cess)); };
function decideDefect(d, dec, avoir) {
  must(d && ['en quarantaine', 'expertise'].indexOf(d.status) >= 0, 'Cette déclaration a déjà été traitée.');
  must(DEC[dec], 'Décision invalide.');
  must(!(d.status === 'expertise' && dec === 'expertise'), 'Déjà en expertise.');
  if (d.loc === 'dir') must(['expertise', 'regul', 'destruction'].indexOf(dec) >= 0, 'Au dépôt BBL, les décisions possibles sont : expertise, régularisation ou destruction.');
  if (d.status === 'expertise') { bucket('defst', d.loc, d.sku, -d.units, d.id, 'Fin d’expertise', true); bucket('quar', d.loc, d.sku, d.units, d.id, 'Fin d’expertise'); d.hist.push({ ts: now(), what: 'Fin d’expertise' }); }
  d.decision = dec; d.decTs = now(); d.avoir = avoir && d.loc.indexOf('org:') === 0 ? defValue(d) : 0;
  d.hist.push({ ts: now(), what: 'Décision du manager : ' + DEC[dec] + (d.avoir ? ' · avoir ' + fmt(d.avoir) + ' sur la créance' : ' · aucun impact automatique sur la créance') });
  var lines = [{ sku: d.sku, units: d.units }];
  if (dec === 'expertise') { d.status = 'expertise'; bucket('quar', d.loc, d.sku, -d.units, d.id, 'Expertise', true); bucket('defst', d.loc, d.sku, d.units, d.id, 'Expertise'); }
  if (dec === 'retour' || dec === 'remplacement') { var m = newMove({ type: T_DEFOUT, from: d.loc, to: 'dir', lines: lines, def: d.id, by: who() }); approveMove(m, 'Approuvé par décision sur ' + d.id); d.moves = [m.id]; d.status = 'retour en cours'; }
  if (dec === 'remplacement') { must((stockOf('dir')[d.sku] || 0) - qOf('res', 'dir', d.sku) >= d.units, 'Stock dépôt insuffisant pour le remplacement de ' + P(d.sku).short + '.');
    var m2 = newMove({ type: 'BBL → ' + kindOf(d.loc) + ' (remplacement)', from: 'dir', to: d.loc, lines: clone(lines), def: d.id, by: who() }); approveMove(m2, 'Remplacement approuvé (' + d.id + ')'); d.moves.push(m2.id); d.status = 'remplacement en cours'; }
  if (dec === 'regul' || dec === 'destruction') { var m3 = newMove({ type: dec === 'destruction' ? T_DESTR : T_REGUL, from: d.loc, to: d.loc, lines: lines, def: d.id, by: who(), noStock: true });
    approveMove(m3, 'Approuvé par décision sur ' + d.id); d.moves = [m3.id]; d.lost = d.units; d.status = 'clôturé'; d.closeTs = now();
    S.losses.push({ ts: now(), sku: d.sku, units: d.units, loc: d.loc, origin: d.id, value: defValue(d), lot: d.lot }); }
  if (d.avoir) { S.avoirs.push({ ts: now(), org: d.loc.slice(4), amount: d.avoir, ref: d.id }); creditNote(d.loc.slice(4), d.avoir, 'Avoir ' + d.id); }
  notify(notifKey(d.loc), 'Décision sur produits défectueux', d.id + ' · ' + DEC[dec]); audit('Défectueux ' + d.id + ' : ' + DEC[dec]);
}
function defMoveDone(m) {
  var d = S.defects.find(function (x) { return x.id === m.def; }); if (!d) return;
  if (m.type === T_DEFOUT) { d.returned = true; d.hist.push({ ts: now(), what: 'Produits défectueux reçus au dépôt (quarantaine dépôt)' }); }
  else { d.replaced = m.lines[0].received; d.hist.push({ ts: now(), what: 'Produits de remplacement réceptionnés' }); }
  var done = d.decision === 'retour' ? d.returned : d.returned && d.replaced;
  if (done && m.status === 'clôturé') { d.status = 'clôturé'; d.closeTs = now(); }
}
function defStats(f) {
  var L = S.defects.filter(f || function () { return true; }); var qty = L.reduce(function (a, d) { return a + d.units; }, 0);
  var ref_ = S.supplies.filter(function (s) { return now() - s.ts < 90 * DAY; }).reduce(function (a, s) { return a + s.lines.reduce(function (b, l) { return b + l.units; }, 0); }, 0) + S.sales.filter(function (s) { return now() - s.ts < 90 * DAY; }).reduce(function (a, s) { return a + s.packs * PK; }, 0);
  var ids = {}; L.forEach(function (d) { ids[d.id] = 1; });
  var lost = S.losses.filter(function (l) { return ids[l.origin]; }).reduce(function (a, l) { return a + l.value; }, 0);
  var closed = L.filter(function (d) { return d.closeTs; }); var delay = closed.length ? closed.reduce(function (a, d) { return a + (d.closeTs - d.ts); }, 0) / closed.length / DAY : null;
  return { n: L.length, qty: qty, value: L.reduce(function (a, d) { return a + defValue(d); }, 0), lost: lost, taux: ref_ ? Math.round(qty / ref_ * 10000) / 100 : 0, pending: L.filter(function (d) { return d.status === 'en quarantaine'; }).length,
    delay: delay, replaced: L.reduce(function (a, d) { return a + (d.replaced || 0); }, 0), replacedV: L.reduce(function (a, d) { return a + Math.round((d.replaced || 0) / PK * P(d.sku).cess); }, 0), avoirs: L.reduce(function (a, d) { return a + (d.avoir || 0); }, 0) };
}

/* ============ Moteur financier ============ */
function contractOf(o) { return S.contracts.filter(function (c) { return c.org === o; }).sort(function (a, b) { return b.start - a.start; })[0]; }
function cessPrice(o, sku, St, ts) { var c = contractOf(o); if (!c) return P(sku).cess;
  var av = (c.avenants || []).filter(function (a) { return a.from <= (ts || now()) && a.sku === sku; }).sort(function (a, b) { return b.from - a.from; })[0];
  return av ? av.price : (c.prices[sku] != null ? c.prices[sku] : P(sku).cess); }
var saleById = function (id) { return S.sales.find(function (s) { return s.id === id; }); };
function computeSale(s) {
  var o = s.seller.indexOf('org:') === 0 ? s.seller.slice(4) : null;
  s.amount = 0; s.cost = 0; s.packs = 0;
  s.lines.forEach(function (l) { var pp = P(l.sku); l.price = l.price || pp.pv; l.cost = l.cost != null ? l.cost : (o ? cessPrice(o, l.sku, null, s.ts) : pp.cess); var k = l.units / pp.upp;
    l.total = Math.round(k * l.price); s.amount += l.total; s.cost += Math.round(k * l.cost); s.packs += k; l.discount = (pp.pv - l.price) * k; });
  s.discount = s.lines.reduce(function (a, l) { return a + l.discount; }, 0);
}
/* Vente : commission directe = versements affectés − coût de cession ; commission indirecte = packs × taux contractuel (une seule fois par vente) */
function addSale(s) {
  s.id = s.id || ref('VTE');
  var o = s.seller.indexOf('org:') === 0 ? s.seller.slice(4) : null;
  s.kind = o ? 'secondaire' : 'directe';
  computeSale(s);
  s.encaisse = s.encaisse == null ? s.amount : s.encaisse; s.reversed = o ? 0 : s.amount; s.status = o ? 'à reverser' : 'soldée';
  S.sales.push(s);
  var p = pdv(s.buyer); if (p) { if (!p.firstSale) p.firstSale = s.ts; if (p.inactiveSince) { p.reactivated = s.ts; p.inactiveSince = null; } p.lastSale = Math.max(p.lastSale || 0, s.ts); }
  if (o) {
    var org_ = org(o), ctr = contractOf(o);
    var ind = ctr && ctr.indirect && org_.partner ? Math.round(s.packs * ctr.indirect.rate) : 0;
    var marge = S.params.funding === 'marge' ? ind : 0;
    S.comm.push({ id: ref('COM'), ts: s.ts, ben: o, type: 'directe', sale: s.id, amount: s.amount - s.cost - marge, theo: Math.round(s.lines.reduce(function (a, l) { return a + l.units / P(l.sku).upp * (P(l.sku).pv - l.cost); }, 0)) - marge, state: 'provisoire' });
    if (ind) S.comm.push({ id: ref('CIN'), ts: s.ts, ben: org_.partner, from: o, type: 'indirecte', sale: s.id, packs: s.packs, rate: ctr.indirect.rate, amount: ind, state: 'provisoire' });
  }
  return s;
}
/* commission directe recalculée après modification d'une vente ; si déjà réglée → régularisation tracée */
function settleComm(s, why) {
  var dir = S.comm.find(function (c) { return c.sale === s.id && c.type === 'directe'; });
  var ind = S.comm.find(function (c) { return c.sale === s.id && c.type === 'indirecte'; });
  var ctr = s.seller.indexOf('org:') === 0 ? contractOf(s.seller.slice(4)) : null;
  if (ind) { var ni = Math.round(s.packs * ind.rate); regul(ind, ni, why); }
  if (dir) { var marge = S.params.funding === 'marge' && ind ? ind.amount : 0; var nd = (s.status === 'soldée' ? s.reversed : s.amount) - s.cost - marge; regul(dir, nd, why); }
  void ctr;
}
function regul(c, newAmt, why) {
  if (c.amount === newAmt) return;
  if (c.state === 'provisoire' || c.state === 'acquise') { c.amount = newAmt; return; }
  S.comm.push({ id: ref('REG'), ts: now(), ben: c.ben, from: c.from, type: c.type, sale: c.sale, amount: newAmt - c.amount, state: 'acquise', acqTs: now(), regul: why || 'Régularisation' });
  // l'historique réglé n'est jamais réécrit : l'écart est porté par une ligne de régularisation
}
/* annule une vente dont la livraison est refusée : sortie des statistiques, versements libérés, commissions annulées ou régularisées */
function cancelSale(s, why) {
  var i = S.sales.indexOf(s); if (i < 0) return;
  S.sales.splice(i, 1);
  var freed = 0;
  S.versements.forEach(function (v) { (v.alloc || []).forEach(function (a) { if (a.sale === s.id) { v.unallocated = (v.unallocated || 0) + a.x; freed += a.x; a.cancelled = true; } });
    v.alloc = (v.alloc || []).filter(function (a) { return !a.cancelled; }); if (v.unallocated > 0 && v.status === 'rapproché') v.status = 'excédent non affecté'; });
  var cm = S.comm.filter(function (c) { return c.sale === s.id; });
  cm.forEach(function (c) { if (c.state === 'provisoire' || c.state === 'acquise') { S.comm.splice(S.comm.indexOf(c), 1); }
    else S.comm.push({ id: ref('REG'), ts: now(), ben: c.ben, from: c.from, type: c.type, sale: c.sale, amount: -c.amount, state: 'acquise', acqTs: now(), regul: 'Annulation ' + s.id }); });
  S.cancelled = S.cancelled || []; S.cancelled.push({ ts: now(), sale: s, why: why, freed: freed, by: who() });
  audit('Vente ' + s.id + ' annulée (' + fmt(s.amount) + ') : ' + why + (freed ? ' · ' + fmt(freed) + ' de versements libérés' : ''));
  if (s.seller.indexOf('org:') === 0) { notify(s.seller, 'Vente annulée', s.id + ' · ' + why); applyCredits(s.seller.slice(4)); }
}
/* réduit une vente (quantités non livrées et constatées en perte) */
function adjustSale(s, missing, why) {
  s.lines.forEach(function (l) { if (missing[l.sku]) l.units = Math.max(0, l.units - missing[l.sku]); });
  s.lines = s.lines.filter(function (l) { return l.units > 0; });
  if (!s.lines.length) return cancelSale(s, why);
  var before = s.amount; computeSale(s);
  if (s.reversed > s.amount) { var extra = s.reversed - s.amount; s.reversed = s.amount;
    S.versements.slice().reverse().forEach(function (v) { (v.alloc || []).forEach(function (a) { if (a.sale === s.id && extra > 0) { var x = Math.min(a.x, extra); a.x -= x; extra -= x; v.unallocated = (v.unallocated || 0) + x; v.status = 'excédent non affecté'; } }); }); }
  if (s.seller.indexOf('org:') === 0) { s.status = s.reversed >= s.amount ? 'soldée' : s.reversed > 0 ? 'partiellement reversée' : 'à reverser'; }
  else { s.reversed = s.amount; }
  settleComm(s, why);
  if (s.status === 'soldée') S.comm.filter(function (c) { return c.sale === s.id && c.state === 'provisoire'; }).forEach(function (c) { c.state = 'acquise'; c.acqTs = now(); });
  audit('Vente ' + s.id + ' ajustée : ' + fmt(before) + ' → ' + fmt(s.amount) + ' (' + why + ')');
  if (s.seller.indexOf('org:') === 0) applyCredits(s.seller.slice(4));
}
/* affectation FIFO d'un montant disponible (versement confirmé ou avoir) aux ventes non soldées les plus anciennes */
function allocate(v, maxTs) {
  var rest = v.unallocated;
  S.sales.filter(function (s) { return s.seller === 'org:' + v.org && s.status !== 'soldée' && (!maxTs || s.ts <= maxTs); }).sort(function (a, b) { return a.ts - b.ts; }).forEach(function (s) {
    if (rest <= 0) return; var x = Math.min(rest, s.amount - s.reversed); if (x <= 0) return; s.reversed += x; rest -= x; v.alloc.push({ sale: s.id, x: x });
    s.status = s.reversed >= s.amount ? 'soldée' : 'partiellement reversée';
    if (s.status === 'soldée') S.comm.filter(function (c) { return c.sale === s.id && c.state === 'provisoire'; }).forEach(function (c) {
      if (c.type === 'directe') c.amount = s.reversed - s.cost - (S.params.funding === 'marge' ? (S.comm.find(function (z) { return z.sale === s.id && z.type === 'indirecte'; }) || { amount: 0 }).amount : 0);
      c.state = 'acquise'; c.acqTs = SEEDING ? v.ts : now(); });
  });
  v.unallocated = rest; v.status = v.kind === 'avoir' ? (rest > 0 ? 'avoir partiellement affecté' : 'avoir affecté') : (rest > 0 ? 'excédent non affecté' : 'rapproché');
}
function applyCredits(o) { S.versements.filter(function (v) { return v.org === o && v.unallocated > 0 && ['rapproché', 'excédent non affecté', 'avoir partiellement affecté', 'avoir affecté'].indexOf(v.status) >= 0; })
  .sort(function (a, b) { return a.ts - b.ts; }).forEach(function (v) { allocate(v); }); }
/* versement : en mode contrôlé, il reste « à confirmer » jusqu'à la confirmation de réception des fonds par le manager */
function addVersement(v, opts) {
  v.id = v.id || ref('VER'); v.alloc = []; v.unallocated = v.amount; v.kind = v.kind || 'versement';
  if (opts && opts.pending) { v.status = 'à confirmer'; S.versements.push(v); return v; }
  v.confTs = v.confTs || v.ts; allocate(v, opts && opts.seed ? v.ts : null);
  S.versements.push(v); return v;
}
function creditNote(o, amount, label) { var v = { id: ref('AVR'), ts: now(), org: o, amount: amount, mode: label, kind: 'avoir' }; addVersement(v); return v; }
var cashVers = function () { return S.versements.filter(function (v) { return v.kind !== 'avoir' && v.status !== 'à confirmer' && v.status !== 'rejeté'; }); };
var dueOf = function (o) { return S.sales.filter(function (s) { return s.seller === 'org:' + o && s.status !== 'soldée'; }).reduce(function (a, s) { return a + s.amount - s.reversed; }, 0); };
var overdueOf = function (o) { return S.sales.filter(function (s) { return s.seller === 'org:' + o && s.status !== 'soldée' && now() - s.ts > S.params.retardDays * DAY; }).reduce(function (a, s) { return a + s.amount - s.reversed; }, 0); };
var pendingVersOf = function (o) { return S.versements.filter(function (v) { return v.org === o && v.status === 'à confirmer'; }).reduce(function (a, v) { return a + v.amount; }, 0); };
var confiedOf = function (o) { var st = stockOf('org:' + o); return Object.keys(st).reduce(function (a, k) { return a + st[k] / P(k).upp * cessPrice(o, k); }, 0); };
var commSum = function (b, filt) { return S.comm.filter(function (c) { return c.ben === b && (!filt || filt(c)); }).reduce(function (a, c) { return a + c.amount; }, 0); };
function recoveryRate(o, days) { days = days || 30; var t = now(); var sold = S.sales.filter(function (s) { return (!o || s.seller === 'org:' + o) && s.seller.indexOf('org:') === 0 && t - s.ts < days * DAY && t - s.ts > 3 * DAY; });
  var a = sold.reduce(function (x, s) { return x + s.amount; }, 0), r = sold.reduce(function (x, s) { return x + s.reversed; }, 0); return pct(r, a); }

/* ---------- Fenêtres de comparaison : glissantes (7 / 28 jours) ou calendaires (semaine ISO / mois à date) ---------- */
function startOfWeek(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); var wd = (d.getDay() + 6) % 7; return d.getTime() - wd * DAY; }
function weekWindow(k, mode) { var t = now(); if (mode === 'cal') { var s0 = startOfWeek(t), el = t - s0; var a = s0 - k * 7 * DAY; return [a, Math.min(a + el, a + 7 * DAY) + (k ? 0 : 1)]; } return [t - (k + 1) * 7 * DAY, t - k * 7 * DAY]; }
/* mois calendaire : M = 1er du mois → maintenant ; M-1 = même nombre de jours dans le mois précédent (comparaison à date équivalente) */
function monthWindow(k, mode) { var t = now(); if (mode === 'cal') { var d = new Date(t); var a = new Date(d.getFullYear(), d.getMonth() - k, 1).getTime(); var nextM = new Date(d.getFullYear(), d.getMonth() - k + 1, 1).getTime(); var el = t - new Date(d.getFullYear(), d.getMonth(), 1).getTime(); return [a, Math.min(a + el + (k ? 0 : 1), nextM)]; }
  return [t - (k + 1) * 28 * DAY, t - k * 28 * DAY]; }
function prodStats(sku, w, filt) {
  var a = w[0], b = w[1]; var S_ = S.sales.filter(function (s) { return s.ts >= a && s.ts < b && (!filt || filt(s)); });
  var commBySale = {}; S.comm.forEach(function (c) { commBySale[c.sale] = (commBySale[c.sale] || 0) + c.amount; });
  var vol = 0, ca = 0, enc = 0, buyers = {}, comm = 0;
  S_.forEach(function (s) { s.lines.filter(function (l) { return !sku || l.sku === sku; }).forEach(function (l) { vol += l.units / P(l.sku).upp; ca += l.total; enc += s.amount ? l.total * s.reversed / s.amount : 0; buyers[s.buyer] = 1;
    comm += (commBySale[s.id] || 0) * (s.amount ? l.total / s.amount : 0); }); });
  return { vol: vol, ca: ca, enc: enc, buyers: Object.keys(buyers).length, comm: comm };
}
var evo = function (a, b) { return b ? Math.round((a - b) / b * 1000) / 10 : null; };

/* ---------- PDV et capillarité ---------- */
function pdvStatus(p) { if (!p.firstSale) return 'Créé'; var t = now(); if (p.reactivated && t - p.reactivated < 30 * DAY) return 'Réactivé';
  if (t - p.firstSale < 30 * DAY) return 'Nouveau actif'; return t - (p.lastSale || 0) <= KA * DAY ? 'Actif' : 'Inactif'; }
var isActive = function (p) { return ['Actif', 'Nouveau actif', 'Réactivé'].indexOf(pdvStatus(p)) >= 0; };
function vmj(loc, sku) { var t = now(); return S.sales.filter(function (s) { return s.seller === loc && t - s.ts < 28 * DAY; }).reduce(function (a, s) { return a + s.lines.filter(function (l) { return l.sku === sku; }).reduce(function (b, l) { return b + l.units; }, 0); }, 0) / 28; }
function coverage(loc, sku) { var v = vmj(loc, sku); return v ? Math.round((stockOf(loc)[sku] || 0) / v) : null; }
function kpis(filter, days) {
  days = days || 30; var t = now(), from = t - days * DAY;
  var V = S.visits.filter(function (v) { return v.ts >= from && v.status !== 'contestée' && filter(v); }); var U = {}; V.forEach(function (v) { U[v.pdv] = (U[v.pdv] || 0) + 1; }); var uk = Object.keys(U);
  var pdvs = S.pdvs.filter(function (p) { return filter({ by: p.com, pdv: p.id, org: p.org }); });
  var activated = pdvs.filter(function (p) { return p.firstSale && p.firstSale >= from; }).length, reactivated = pdvs.filter(function (p) { return p.reactivated && p.reactivated >= from; }).length;
  var transfo = V.filter(function (v) { return ['Vente réalisée', 'Commande prise'].indexOf(v.result) >= 0; }).length;
  return { visits: V.length, uniques: uk.length, created: pdvs.filter(function (p) { return p.created >= from; }).length, activated: activated, reactivated: reactivated,
    revisited: uk.filter(function (id) { return U[id] >= 2; }).length, inactive: pdvs.filter(function (p) { return pdvStatus(p) === 'Inactif'; }).length, actives: pdvs.filter(isActive).length,
    revisite: pct(V.length - uk.length, V.length), conquete: pct(activated + reactivated, uk.length), transfo: pct(transfo, V.length), freq: uk.length ? Math.round(V.length / uk.length * 10) / 10 : 0,
    nouveaux: pdvs.filter(function (p) { return p.firstSale && p.firstSale >= from && p.created >= from - 30 * DAY; }).length };
}
function caOf(filter, days) { days = days || 30; var t = now(); return S.sales.filter(function (s) { return t - s.ts < days * DAY && filter(s); }).reduce(function (a, s) { return a + s.amount; }, 0); }
function resolveAlerts(target, skus, how) { S.alerts.filter(function (a) { return a.target === target && a.status !== 'résolue' && skus.indexOf(a.sku) >= 0; }).forEach(function (a) { a.status = 'résolue'; a.resolvedAt = now(); a.note += ' · résolue (' + how + ') en ' + Math.max(1, Math.round((now() - a.ts) / HOUR)) + ' h'; }); }

/* ============ Alertes automatiques ============ */
function computeAlerts() {
  var out = [], t = now();
  var pend = S.moves.filter(function (m) { return m.status === 'en attente'; }); if (pend.length) out.push({ kind: 'Mouvements à valider', who: pend.length + ' demande(s)' + (pend.some(function (m) { return m.urgent; }) ? ' dont urgente(s)' : ''), notify: 'Manager', prio: pend.some(function (m) { return m.urgent; }) ? 'P1' : 'P2', go: 'mgr:val' });
  var pv = S.versements.filter(function (v) { return v.status === 'à confirmer'; }); if (pv.length) out.push({ kind: 'Versements à confirmer', who: pv.length + ' versement(s) · ' + fmt(pv.reduce(function (a, v) { return a + v.amount; }, 0)), notify: 'Manager', prio: 'P2', go: 'mgr:fin' });
  S.moves.filter(function (m) { return m.status === 'litige'; }).forEach(function (m) { out.push({ kind: 'Écart de quantité', who: m.id + ' · ' + locName(m.to), notify: 'Manager', prio: 'P1', go: 'mgr:val' }); });
  S.moves.filter(function (m) { return m.status === 'en transit' && t - m.shipTs > 24 * HOUR; }).forEach(function (m) { out.push({ kind: 'Livraison en attente de réception', who: m.id + ' · ' + locName(m.to), notify: 'Destinataire', prio: 'P2', go: 'mgr:val' }); });
  S.moves.filter(function (m) { return m.status === 'refusé' && t - m.ts < 3 * DAY; }).forEach(function (m) { out.push({ kind: 'Mouvement refusé', who: m.id + ' · ' + m.reason, notify: 'Demandeur', prio: 'P3' }); });
  S.defects.filter(function (d) { return d.status === 'en quarantaine'; }).forEach(function (d) { out.push({ kind: 'Déclaration de produit défectueux', who: P(d.sku).short + ' · ' + locName(d.loc), notify: 'Manager', prio: 'P2', go: 'mgr:def' }); });
  S.alerts.filter(function (a) { return a.status !== 'résolue'; }).forEach(function (a) { out.push({ kind: a.kind, who: locName(a.target) + ' · ' + P(a.sku).short + ' · ' + dt(a.ts), notify: 'Commercial + fournisseur', prio: a.prio, alertId: a.id }); });
  ACTORS().forEach(function (o) { var loc = 'org:' + o.id; var n = shortName(o.id);
    PRODUCTS.forEach(function (p) { if (avail(loc, p.sku) === 0) out.push({ kind: 'Rupture critique', who: n + ' · ' + p.short, notify: 'Acteur + manager', prio: 'P1' }); });
    var od = overdueOf(o.id); if (od > 0) out.push({ kind: 'Retard de versement', who: n + ' · ' + fmt(od), notify: 'Acteur + manager', prio: 'P2' });
    var c = contractOf(o.id); if (c) { if (confiedOf(o.id) + dueOf(o.id) > c.credit) out.push({ kind: 'Crédit dépassé', who: n, notify: 'Manager', prio: 'P1' });
      if ((c.end - t) / DAY < 30) out.push({ kind: c.end < t ? 'Contrat expiré' : 'Contrat expirant', who: n + ' · ' + dfull(c.end), notify: 'Manager', prio: c.end < t ? 'P1' : 'P3', go: 'mgr:ctr' }); }
    var w0 = prodStats(null, weekWindow(0), function (s) { return s.seller === loc; }), w1 = prodStats(null, weekWindow(1), function (s) { return s.seller === loc; }); var e = evo(w0.ca, w1.ca);
    if (e !== null && e < -(S.params.wowDrop || 20)) out.push({ kind: 'Baisse WoW', who: n + ' · ' + e + ' %', notify: 'Manager', prio: 'P2' });
    if (S.comm.some(function (x) { return x.ben === o.id && x.amount < 0 && x.state !== 'réglée'; })) out.push({ kind: 'Commission négative', who: n, notify: 'Manager', prio: 'P2' });
  });
  PRODUCTS.forEach(function (p) { var a = prodStats(p.sku, monthWindow(0)), b = prodStats(p.sku, monthWindow(1)); var e = evo(a.ca, b.ca); if (e !== null && e < -(S.params.momDrop || 10)) out.push({ kind: 'Baisse MoM', who: p.short + ' · ' + e + ' %', notify: 'Manager', prio: 'P2' }); });
  var ina = S.pdvs.filter(function (p) { return pdvStatus(p) === 'Inactif'; }).length; if (ina) out.push({ kind: 'PDV inactifs', who: ina + ' PDV', notify: 'Commercial', prio: 'P3', go: 'mgr:cap' });
  if ((S.anomalies || []).length) out.push({ kind: 'Anomalies de données corrigées', who: S.anomalies.length + ' correction(s) automatique(s) — voir Paramètres', notify: 'Manager', prio: 'P3' });
  return out.sort(function (a, b) { return a.prio.localeCompare(b.prio); });
}

/* ============ État initial, migration ============ */
function blankState(demo) { return upgrade71(blankState70(demo)); }
function blankState70(demo) {
  return { v: ENGINE_VERSION, demo: !!demo, created: now(), role: 'manager', session: { com: null, org: null, partner: null, pdv: null, cdi: null },
    params: { lowPacks: 10, stagnationConquete: 5, funding: 'BBL', retardDays: 10, versementValidation: true, wowDrop: 20, momDrop: 10, gpsMaxDist: 100 },
    products: clone(DEFAULT_PRODUCTS),
    orgs: [{ id: 'dir', type: 'BBL', name: 'BBL Energy — Dépôt Yopougon', city: 'Abidjan' }],
    contracts: [], attachHist: [], users: [{ id: 'mgr1', name: 'Manager national', role: 'MGR', org: 'dir' }],
    stock: { dir: {} }, transit: [], supplies: [], pdvs: [], visits: [], sales: [], versements: [], comm: [], payments: [], alerts: [], returns: [], audit: [], notifs: [], targets: {},
    moves: [], res: {}, quar: {}, defst: {}, lit: {}, defects: [], losses: [], avoirs: [], orders: [], ledger: [], cancelled: [], anomalies: [] };
}
function migrate(st) {
  if (!st || typeof st !== 'object') return null;
  if (st.v === ENGINE_VERSION) return upgrade71(st);
  var r = migrate6(st); return r ? upgrade71(r) : r;
}
function migrate6(st) {
  if (st.v !== 6) return null;
  var b = blankState(true);
  Object.keys(b).forEach(function (k) { if (st[k] === undefined) st[k] = b[k]; });
  Object.keys(b.params).forEach(function (k) { if (st.params[k] === undefined) st.params[k] = b.params[k]; });
  st.params.versementValidation = true;
  st.versements.forEach(function (v) { v.kind = v.kind || 'versement'; if (v.unallocated == null) v.unallocated = 0; });
  st.notifs.forEach(function (n) { n.id = n.id || ref('N'); });
  st.session = st.session || {}; if (!st.session.cdi) { var c = (st.users || []).find(function (u) { return u.role === 'CDI'; }); st.session.cdi = c ? c.id : null; }
  st.demo = true; st.v = ENGINE_VERSION; st.migratedFrom = 6; return st;
}

/* ============ Données de démonstration (fictives) ============ */
function seed() {
  var prev = S, prevP = PRODUCTS; SEEDING = true;
  try {
    bindState(blankState(true)); var t = now(); var St = S;
    St.session = { com: 'com1', org: 'd1', partner: 'p1', pdv: null, cdi: 'ci1' };
    St.orgs = [{ id: 'dir', type: 'BBL', name: 'BBL Energy — Dépôt Yopougon', city: 'Abidjan' },
      { id: 'p1', type: 'Partenaire', name: 'Partenaire A — Réseau Ivoire Boissons', city: 'Abidjan', com: 'com1', mgr: 'mgr1', partner: null, since: t - 400 * DAY },
      { id: 'd1', type: 'Distributeur', name: 'Distributeur A — Dépôt Adjamé Plus', city: 'Abidjan', com: 'com1', mgr: 'mgr1', partner: 'p1', since: t - 300 * DAY },
      { id: 'd3', type: 'Distributeur', name: 'Distributeur B — Sassandra Boissons', city: 'San-Pédro', com: 'com2', mgr: 'mgr1', partner: 'p1', since: t - 200 * DAY },
      { id: 'p2', type: 'Partenaire', name: 'Partenaire B — Lacs Yamoussoukro', city: 'Yamoussoukro', com: 'com2', mgr: 'mgr1', partner: null, since: t - 250 * DAY },
      { id: 'd2', type: 'Distributeur', name: 'Distributeur C — Gbêkê Distribution', city: 'Bouaké', com: 'com2', mgr: 'mgr1', partner: null, since: t - 350 * DAY }];
    St.users = [{ id: 'mgr1', name: 'Manager national', role: 'MGR', org: 'dir' },
      { id: 'com1', name: 'Koffi N’Guessan', role: 'COM', org: 'dir', city: 'Abidjan' }, { id: 'com2', name: 'Awa Traoré', role: 'COM', org: 'dir', city: 'Bouaké' },
      { id: 'ci1', name: 'Serge Kouadio', role: 'CDI', org: 'd1', target: 0 }, { id: 'ci2', name: 'Fatou Sangaré', role: 'CDI', org: 'd1', target: 0 },
      { id: 'ci3', name: 'Didier Konan', role: 'CDI', org: 'p1', target: 0 }, { id: 'ci4', name: 'Rokia Cissé', role: 'CDI', org: 'd2', target: 0 },
      { id: 'dg1', name: 'Directeur Général', role: 'DG', org: 'dir' }, { id: 'daf1', name: 'Directeur Administratif et Financier', role: 'DAF', org: 'dir' }, { id: 'rcom1', name: 'Directrice Communication', role: 'RCOM', org: 'dir' },
      { id: 'gs1', name: 'Gestionnaire Senior', role: 'GSEN', org: 'dir', pf: null, status: 'actif' }, { id: 'g1', name: 'Gestionnaire Abidjan', role: 'GEST', org: 'dir', pf: 'PF1', status: 'actif' }, { id: 'g2', name: 'Gestionnaire Intérieur', role: 'GEST', org: 'dir', pf: 'PF2', status: 'actif' }];
    St.portfolios = [{ id: 'PF1', name: 'Abidjan', created: t }, { id: 'PF2', name: 'Intérieur et Sud', created: t }];
    St.orgs.forEach(function (o) { if (o.type !== 'BBL') o.pf = o.city === 'Abidjan' ? 'PF1' : 'PF2'; });
    var adj = { p1: 0, d1: 200, d3: 300, p2: 100, d2: 200 }, indirect = { d1: 100, d3: 200 };
    St.orgs.filter(function (o) { return o.type !== 'BBL'; }).forEach(function (o) { St.contracts.push({ id: 'CTR-' + o.id.toUpperCase() + '-01', org: o.id, start: o.since, end: t + (o.id === 'p2' ? 20 : 200) * DAY,
      prices: Object.fromEntries(PRODUCTS.map(function (p) { return [p.sku, p.cess + adj[o.id]]; })), credit: o.type === 'Partenaire' ? 12e6 : 8e6, delay: 7, period: o.id === 'd2' || o.id === 'p2' ? 'mensuelle' : 'hebdomadaire',
      indirect: indirect[o.id] ? { partner: o.partner, rate: indirect[o.id], products: 'tous' } : null, returns: 'Invendus repris sous 30 jours', avenants: [], history: [], status: 'actif' }); });
    St.orgs.filter(function (o) { return o.type !== 'BBL'; }).forEach(function (o) { St.attachHist.push({ org: o.id, partner: o.partner, com: o.com, mgr: o.mgr, from: o.since, to: null }); });
    var put = function (loc, sku, u) { St.stock[loc] = St.stock[loc] || {}; St.stock[loc][sku] = (St.stock[loc][sku] || 0) + u; };
    PRODUCTS.forEach(function (p, i) { put('dir', p.sku, PK * ri(400, 900)); put('com:com1', p.sku, PK * ri(5, 20)); put('com:com2', p.sku, PK * ri(5, 20));
      ['p1', 'd1', 'd3', 'p2', 'd2'].forEach(function (o) { put('org:' + o, p.sku, PK * (o === 'd1' && i === 2 ? 0 : o === 'd3' && i === 0 ? 4 : ri(25, 120))); });
      put('gst:g1', p.sku, PK * (60 + 10 * i)); put('gst:g2', p.sku, PK * (40 + 10 * i)); }); // stock de départ des gestionnaires (valeurs fixes : n'altère pas le tirage aléatoire de la démo)
    var n = 1;
    var mk = function (city, o, com, k) { for (var i = 0; i < k; i++) { var c = CITIES[city];
      St.pdvs.push({ id: 'pdv' + n, code: 'PDV-CI-' + city.slice(0, 3).toUpperCase() + '-' + String(n).padStart(5, '0'), name: pick(['Maquis ', 'Boutique ', 'Kiosque ', 'Bar ', 'Supérette ']) + pick(FIRST),
        type: pick(PDV_TYPES), city: city, commune: city === 'Abidjan' ? pick(COMMUNES.slice(0, 10)) : city, org: o, com: com, x: c[0] + rnd(-16, 16), y: c[1] + rnd(-12, 12), classe: pick(['A', 'B', 'B', 'C', 'C']),
        created: t - ri(5, 300) * DAY, firstSale: null, lastSale: null, lastVisit: null, phone: '07 •• •• ' + ri(10, 99) + ' ' + ri(10, 99), stock: {}, stockAt: null, alc: Math.random() < .6, demoPos: true }); n++; } };
    mk('Abidjan', 'd1', 'com1', 24); mk('Abidjan', 'p1', 'com1', 16); mk('San-Pédro', 'd3', 'com2', 10); mk('Yamoussoukro', 'p2', 'com2', 12); mk('Bouaké', 'd2', 'com2', 18); mk('Korhogo', 'd2', 'com2', 4); mk('Daloa', 'p2', 'com2', 4);
    St.pdvs.filter(function (p, i) { return i % 4 === 0 && p.created < t - 150 * DAY; }).forEach(function (p) { p.firstSale = p.created + 5 * DAY; p.lastSale = t - ri(70, 140) * DAY; p.inactiveSince = p.lastSale + KA * DAY; });
    var speed = { p1: 1, d1: 1.3, d3: .7, p2: .9, d2: 1.1 };
    for (var d = 70; d >= 1; d--) Object.keys(speed).forEach(function (o) {
      var k = Math.round(rnd(1, 4) * speed[o] * (1 + (70 - d) / 140) * (o === 'd3' && d < 14 ? .5 : 1));
      for (var j = 0; j < k; j++) {
        var cand = St.pdvs.filter(function (x) { return x.org === o && x.created < t - d * DAY; }); if (!cand.length) continue; var p = pick(cand);
        var lines = [pick(PRODUCTS), pick(PRODUCTS)].filter(function (x, i, a) { return a.indexOf(x) === i && (!x.alc || p.alc); }).map(function (pp) { var r = Math.random(); var disc = r < .7 ? 0 : r < .85 ? 200 : r < .95 ? 500 : 1000;
          return { sku: pp.sku, units: PK * ri(1, 5), price: pp.pv - disc }; });
        if (lines.length) addSale({ ts: t - d * DAY + rnd(8, 18) * HOUR, seller: 'org:' + o, buyer: p.id, lines: lines, by: p.com, encaisse: null, deliv: 'livrée' });
      }
    });
    var rate = { p1: .97, d1: .95, d3: .72, p2: .9, d2: .98 };
    for (var w = 9; w >= 1; w--) Object.keys(rate).forEach(function (o) {
      var due = St.sales.filter(function (s) { return s.seller === 'org:' + o && s.ts < t - w * 7 * DAY; }).reduce(function (a, s) { return a + s.amount - s.reversed; }, 0);
      var amt = Math.round(due * rate[o] / 1000) * 1000; if (amt > 0) addVersement({ ts: t - w * 7 * DAY + 2 * DAY, org: o, amount: amt, mode: pick(['Virement', 'Orange Money', 'Wave', 'Espèces déposées']) }, { seed: true });
    });
    St.comm.filter(function (c) { return c.state === 'acquise'; }).forEach(function (c) { if (t - c.acqTs > 8 * DAY) c.state = 'validée'; });
    ['p1', 'd1', 'd3', 'p2', 'd2'].forEach(function (b) { var L = St.comm.filter(function (c) { return c.ben === b && c.state === 'validée' && t - c.acqTs > 14 * DAY; });
      if (L.length) { var amt = L.reduce(function (a, c) { return a + c.amount; }, 0); var r = ref('RGL'); L.forEach(function (c) { c.state = 'réglée'; c.pay = r; });
        St.payments.push({ ref: r, ts: t - 9 * DAY, ben: b, amount: amt, mode: 'Virement', proof: 'Ordre de virement ' + r }); } });
    ['com1', 'com2'].forEach(function (c) { var list = St.pdvs.filter(function (p) { return p.com === c; }); var core = list.slice(0, c === 'com2' ? 14 : 30);
      for (var d = 45; d >= 1; d--) for (var k = 0; k < (c === 'com1' ? ri(5, 9) : ri(7, 11)); k++) {
        var p = c === 'com2' ? pick(core) : pick(Math.random() < .7 ? core : list); if (p.created > t - d * DAY) continue;
        var b0 = t - d * DAY; var ts = b0 - b0 % DAY + rnd(7.5, 17.5) * HOUR; var sold = Math.random() < (c === 'com1' ? .55 : .38);
        St.visits.push({ id: ref('VIS'), pdv: p.id, by: c, ts: ts, startTs: ts, endTs: ts + ri(8, 25) * 60000, gps: { acc: ri(4, 40), dist: ri(3, 70), demo: true }, photo: true, result: sold ? 'Vente réalisée' : pick(['Stock suffisant', 'Refus d’achat', 'PDV fermé']), status: 'valide', avail: {} });
        p.lastVisit = Math.max(p.lastVisit || 0, ts);
      } });
    St.pdvs.filter(function (p) { return t - p.created < 30 * DAY; }).forEach(function (p) { if (Math.random() < .7 && !p.firstSale) { var pr = pick(PRODUCTS.filter(function (x) { return !x.alc || p.alc; })); addSale({ ts: p.created + DAY, seller: 'org:' + p.org, buyer: p.id, lines: [{ sku: pr.sku, units: PK * 2 }], by: p.com, deliv: 'livrée' }); } });
    St.alerts.push({ id: ref('ALT'), ts: t - 3 * HOUR, prio: 'P1', kind: 'Rupture critique', target: 'org:d1', sku: 'BBL-MGT-250', status: 'ouverte', note: 'Stock à 0 constaté à l’inventaire' });
    St.targets = { com1: { visites: 220, uniques: 70, nouveaux: 8, ca: 12000000 }, com2: { visites: 220, uniques: 60, nouveaux: 8, ca: 10000000 },
      p1: { volume: 600, ca: 5e6 }, d1: { volume: 700, ca: 6e6 }, d3: { volume: 400, ca: 3.5e6 }, p2: { volume: 450, ca: 4e6 }, d2: { volume: 600, ca: 5e6 } };
    seedV5(t); seedVis(t);
    // grand livre : point de départ
    St.ledger = []; Object.keys(St.stock).forEach(function (loc) { Object.keys(St.stock[loc]).forEach(function (sku) { St.ledger.push({ ts: t - 71 * DAY, loc: loc, sku: sku, d: St.stock[loc][sku], b: 'stock', ref: 'INIT', why: 'Stock de départ (démo)', by: 'Système' }); }); });
    St.notifs = []; St.audit = [{ ts: t, who: 'Système', role: 'système', what: 'Jeu de données de démonstration généré (données fictives)' }];
    return St;
  } finally { SEEDING = false; S = prev; PRODUCTS = prevP; }
}
/* démonstration du module visibilité (données fictives, mode démo uniquement) — passe par les commandes réelles */
function seedVis(t) {
  var M = { role: 'manager', ref: 'mgr1' }, R = { role: 'rcom', ref: 'rcom1' }, C1 = { role: 'commercial', ref: 'com1' }, D1 = { role: 'distributeur', ref: 'd1' };
  [['Affiche BBL Energy 60×80', 'Affiche', 'BBL Energy'], ['Kakémono Turbo', 'Kakémono', 'Turbo'], ['Présentoir comptoir BBL Jus', 'Présentoir', 'BBL Jus'], ['Parasol Maga Tapé', 'Parasol', 'Maga Tapé'], ['Autocollant vitrine multimarque', 'Autocollant', 'Multimarque']]
    .forEach(function (x) { runCommand('visCatalogSave', { name: x[0], type: x[1], gamme: x[2], unit: 'pièce' }, M); });
  [['SUP-0001', 400], ['SUP-0002', 60], ['SUP-0003', 80], ['SUP-0004', 30], ['SUP-0005', 500]].forEach(function (x) { runCommand('visEntry', { ref: x[0], qty: x[1], docRef: 'BL-DEMO-' + x[0] }, R); });
  var dot = function (actor, to, r, q, approve) { var id = runCommand('visDotCreate', { to: to, ref: r, qty: q }, actor).id; if (approve) runCommand('visDotDecide', { id: id, decision: 'approve' }, approve); return id; };
  dot(R, 'com:com1', 'SUP-0001', 60, C1); dot(R, 'com:com1', 'SUP-0002', 10, C1); dot(R, 'org:d1', 'SUP-0001', 40, D1); dot(R, 'org:p1', 'SUP-0005', 80, { role: 'partenaire', ref: 'p1' });
  dot(C1, 'org:d1', 'SUP-0002', 4, D1); dot(D1, 'cdi:ci1', 'SUP-0001', 10, { role: 'cdi', ref: 'ci1' });
  var late = dot(R, 'org:d2', 'SUP-0003', 12, null); S.vis.dotations.find(function (d) { return d.id === late; }).ts = t - 9 * DAY;
  dot(R, 'com:com2', 'SUP-0004', 6, null);
  // constats et déploiements sur les PDV visités
  var byPdv = {}; S.visits.forEach(function (v) { if (!byPdv[v.pdv] || v.ts > byPdv[v.pdv].ts) byPdv[v.pdv] = v; });
  Object.keys(byPdv).forEach(function (pid, i) { var v = byPdv[pid]; if (i % 5 === 4) return; var has = Math.random() < .62 ? 'oui' : 'non';
    S.vis.obs.push({ id: ref('OBS'), visit: v.id, pdv: pid, by: v.by, ts: v.ts, has: has, state: has === 'oui' ? pick(['bon', 'bon', 'moyen', 'dégradé']) : NA, gps: v.gps, photoId: null, status: 'valide' });
    v.vis = { has: has, state: has === 'oui' ? 'bon' : NA, deployed: 'non', dep: [] };
    if (has === 'non' && i % 3 === 0) { var p = pdv(pid); S.vis.needs.push({ id: ref('BES'), pdv: pid, zone: p.city, commune: p.commune, type: pick(['Affiche', 'Kakémono', 'Présentoir']), gamme: pick(['BBL Energy', 'Turbo', 'BBL Jus']), qtyNeed: ri(1, 3), qtyReplace: 0, by: v.by, resp: p.com, status: 'ouvert', ts: v.ts, upd: v.ts, hist: [{ ts: v.ts, by: 'Démo', what: 'Besoin créé en visite' }] }); } });
  var com1Pdvs = S.pdvs.filter(function (p) { return p.com === 'com1' && byPdv[p.id]; }).slice(0, 6);
  com1Pdvs.forEach(function (p) { var v = byPdv[p.id]; var q = ri(1, 3); vsAdd('com:com1', 'SUP-0001', 'avail', -q, 'Déploiement démo', 'DEMO'); vsAdd('com:com1', 'SUP-0001', 'dep', q, 'Déploiement démo', 'DEMO');
    var dp = { id: ref('DEP'), visit: v.id, pdv: p.id, loc: 'com:com1', ref: 'SUP-0001', gamme: 'BBL Energy', type: 'Affiche', qty: q, photoId: null, ts: v.ts, by: 'com1', gps: v.gps, status: 'validé', dot: S.vis.dotations[0].id };
    S.vis.deployments.push(dp); S.vis.obs.push({ id: ref('OBS'), visit: v.id, pdv: p.id, by: 'com1', ts: v.ts + 1, has: 'oui', state: 'bon', gps: v.gps, photoId: null, depPhotoId: null, status: 'valide' }); });
}
function seedV5(t) {
  var St = S;
  var mkm = function (o, st) { var m = newMove(o); m.hist[0].who = o.by; m.hist[0].ts = o.ts;
    if (st === 'en attente') return m;
    m.status = 'approuvé'; m.validator = MGR_NAME; m.hist.push({ ts: o.ts + HOUR, who: MGR_NAME, what: 'Approuvé' });
    if (st === 'approuvé') { m.lines.forEach(function (l) { bucket('res', m.from, l.sku, l.units); }); return m; }
    m.lines.forEach(function (l) { St.stock[m.from][l.sku] = Math.max(0, St.stock[m.from][l.sku] - l.units); }); m.status = 'en transit'; m.shipTs = o.ts + 2 * HOUR; m.hist.push({ ts: m.shipTs, who: o.by, what: 'Expédié : stock expéditeur débité, mise en transit' });
    if (st === 'litige') { m.lines.forEach(function (l) { l.received = l.units - PK * 2; St.stock[m.to][l.sku] += l.received; bucket('lit', m.to, l.sku, PK * 2); }); m.status = 'litige'; m.gap = PK * 2;
      m.hist.push({ ts: o.ts + 20 * HOUR, who: locName(m.to), what: 'Réception constatée — écart de 2 pack(s)' }, { ts: o.ts + 20 * HOUR, who: 'Système', what: 'Dossier de litige ouvert automatiquement' }); }
    return m; };
  var pr = function (o, sku) { var r = {}; r[sku] = St.contracts.find(function (c) { return c.org === o; }).prices[sku]; return r; };
  mkm({ ts: t - 3 * HOUR, type: 'BBL → Distributeur', from: 'dir', to: 'org:d1', lines: [{ sku: 'BBL-MGT-250', units: PK * 40 }], price: pr('d1', 'BBL-MGT-250'), urgent: true, by: 'Dépôt Adjamé Plus (demande de réappro.)' }, 'en attente');
  mkm({ ts: t - 5 * HOUR, type: 'BBL → Commercial', from: 'dir', to: 'com:com2', lines: [{ sku: 'BBL-NRG-250', units: PK * 25 }, { sku: 'BBL-TRB', units: PK * 10 }], by: 'Awa Traoré' }, 'en attente');
  mkm({ ts: t - 7 * HOUR, type: 'Partenaire → Distributeur', from: 'org:p1', to: 'org:d3', lines: [{ sku: 'BBL-NRG-250', units: PK * 15 }], by: 'Réseau Ivoire Boissons' }, 'en attente');
  mkm({ ts: t - 2 * HOUR, type: 'Commercial → Distributeur', from: 'com:com1', to: 'org:d1', lines: [{ sku: 'BBL-NRG-330', units: PK * 6 }], price: pr('d1', 'BBL-NRG-330'), by: 'Koffi N’Guessan' }, 'en attente');
  mkm({ ts: t - 9 * HOUR, type: T_RET, from: 'org:d2', to: 'dir', lines: [{ sku: 'BBL-JUS-MAN-330', units: PK * 2 }], by: 'Gbêkê Distribution', note: 'Invendus' }, 'en attente');
  var adj = mkm({ ts: t - 4 * HOUR, type: T_ADJ, from: 'org:p2', to: 'org:p2', noStock: true, lines: [{ sku: 'BBL-TRB', units: 0 }], by: 'Lacs Yamoussoukro', note: 'Inventaire physique' }, 'en attente');
  adj.lines[0].before = St.stock['org:p2']['BBL-TRB']; adj.lines[0].counted = adj.lines[0].before - PK; adj.lines[0].units = PK;
  mkm({ ts: t - 30 * HOUR, type: 'BBL → Commercial', from: 'dir', to: 'com:com1', lines: [{ sku: 'BBL-NRG-250', units: PK * 30 }, { sku: 'BBL-MGT-250', units: PK * 15 }], by: 'Koffi N’Guessan' }, 'en transit');
  mkm({ ts: t - 50 * HOUR, type: 'BBL → Partenaire', from: 'dir', to: 'org:p1', lines: [{ sku: 'BBL-NRG-330', units: PK * 30 }], price: pr('p1', 'BBL-NRG-330'), by: 'Réseau Ivoire Boissons' }, 'en transit');
  mkm({ ts: t - 3 * DAY, type: 'BBL → Distributeur', from: 'dir', to: 'org:d2', lines: [{ sku: 'BBL-JUS-BIS-330', units: PK * 20 }], price: pr('d2', 'BBL-JUS-BIS-330'), by: 'Gbêkê Distribution' }, 'litige');
  mkm({ ts: t - 6 * HOUR, type: 'BBL → Distributeur', from: 'dir', to: 'org:d3', lines: [{ sku: 'BBL-NRG-250', units: PK * 20 }], price: pr('d3', 'BBL-NRG-250'), by: 'Sassandra Boissons' }, 'approuvé');
  for (var k = 0; k < 6; k++) { var m = newMove({ ts: t - (4 + k * 3) * DAY, type: 'BBL → Distributeur', from: 'dir', to: 'org:' + pick(['d1', 'd2', 'd3']), lines: [{ sku: pick(PRODUCTS).sku, units: PK * ri(10, 30) }], by: 'Demande acteur' });
    m.lines.forEach(function (l) { l.received = l.units; }); m.status = 'clôturé'; m.hist.push({ ts: m.ts + HOUR, who: MGR_NAME, what: 'Approuvé' }, { ts: m.ts + 3 * HOUR, who: 'Dépôt', what: 'Expédié' }, { ts: m.ts + DAY, who: 'Destinataire', what: 'Réception constatée' }); }
  var r2 = newMove({ ts: t - 2 * DAY, type: 'Commercial → PDV', from: 'com:com2', to: St.pdvs[60].id, lines: [{ sku: 'BBL-MGT-250', units: PK * 3 }], by: 'Awa Traoré' });
  r2.status = 'refusé'; r2.reason = 'PDV sans licence alcool'; r2.hist.push({ ts: t - 2 * DAY + HOUR, who: MGR_NAME, what: 'Refusé : PDV sans licence alcool' });
  var D = function (o, dec) { var d = declareDefect(o); if (dec) { d.decision = dec; d.decTs = o.ts + 20 * HOUR; d.hist.push({ ts: d.decTs, what: 'Décision du manager : ' + DEC[dec] });
    if (dec === 'destruction') { d.status = 'clôturé'; d.closeTs = d.decTs; d.lost = d.units; bucket('quar', d.loc, d.sku, -d.units); St.losses.push({ ts: d.decTs, sku: d.sku, units: d.units, loc: d.loc, origin: d.id, value: Math.round(d.units / PK * P(d.sku).cess), lot: d.lot }); }
    if (dec === 'remplacement') { d.status = 'clôturé'; d.closeTs = d.ts + 3 * DAY; d.replaced = d.units; d.returned = true; bucket('quar', d.loc, d.sku, -d.units); } } return d; };
  D({ ts: t - 6 * HOUR, sku: 'BBL-NRG-250', units: PK * 3, lot: 'L2610-A14', loc: 'org:d1', motif: 'Canette percée', photo: true, origin: 'BL Dépôt BBL', obs: 'Constaté au déballage' });
  D({ ts: t - 26 * HOUR, sku: 'BBL-JUS-PAS-330', units: PK * 2, lot: 'L2609-J03', loc: 'org:d3', motif: 'Produit périmé', photo: true, origin: 'Réseau Ivoire Boissons' });
  D({ ts: t - 9 * DAY, sku: 'BBL-JUS-PAS-330', units: PK * 4, lot: 'L2609-J03', loc: 'org:p2', motif: 'Fuite de liquide', photo: true, origin: 'BL Dépôt BBL' }, 'destruction');
  D({ ts: t - 14 * DAY, sku: 'BBL-MGT-250', units: PK * 2, lot: 'L2608-M21', loc: 'com:com1', motif: 'Détérioration pendant le transport', photo: true, origin: 'BL Dépôt BBL' }, 'remplacement');
  D({ ts: t - 20 * DAY, sku: 'BBL-NRG-330', units: PK, lot: '', loc: 'org:d2', motif: 'Emballage endommagé', photo: true, origin: 'BL Dépôt BBL' }, 'destruction');
  var cp = St.pdvs.filter(function (p) { return p.org === 'd1' && p.alc; }).slice(0, 2); cp.forEach(function (p) { p.connected = true; }); St.session.pdv = cp[0].id;
  St.orders = [{ id: ref('CMD'), ts: t - 2 * HOUR, pdv: cp[1].id, org: 'd1', lines: [{ sku: 'BBL-NRG-250', units: PK * 3 }, { sku: 'BBL-JUS-BIS-330', units: PK }], status: 'transmise' }];
  mkm({ ts: t - 8 * HOUR, type: 'Distributeur → PDV', from: 'org:d1', to: cp[0].id, lines: [{ sku: 'BBL-NRG-330', units: PK * 2 }], by: 'Dépôt Adjamé Plus' }, 'en transit');
}

/* ============ Droits par profil ============ */
/* acteur : { role: manager | commercial | distributeur | partenaire | pdv | cdi, ref: identifiant métier, name } */
function actorLoc(a) { if (!a) return null; if (a.role === 'manager') return 'dir'; if (a.role === 'commercial') return 'com:' + a.ref; if (a.role === 'gest') return 'gst:' + a.ref; if (a.role === 'distributeur' || a.role === 'partenaire') return 'org:' + a.ref;
  if (a.role === 'cdi') { var u = user(a.ref); return u ? 'org:' + u.org : null; } if (a.role === 'pdv') return a.ref; return null; }
var NATIONAL_NAMES = { dg: 'Directeur Général', daf: 'DAF', rcom: 'Directrice Communication', gsenior: 'Gestionnaire Senior', gest: 'Gestionnaire', system: 'Système (planificateur)' };
function actorName(a) { if (!a) return 'Système'; if (a.role === 'manager') return a.name || MGR_NAME; if (NATIONAL_NAMES[a.role]) return (user(a.ref) || {}).name || NATIONAL_NAMES[a.role]; if (a.role === 'commercial' || a.role === 'cdi') return uname(a.ref) + (a.role === 'cdi' ? ' (commercial interne)' : '');
  if (a.role === 'pdv') return ((pdv(a.ref) || {}).name || a.ref) + ' (PDV)'; return (org(a.ref) || {}).name || a.ref; }
function needRole(a, roles) { must(a && roles.indexOf(a.role) >= 0, 'Action non autorisée pour votre profil.'); }
var isMgr = function (a) { return a && a.role === 'manager'; };
/* un acteur peut agir sur un emplacement de stock s'il en est le détenteur (le manager agit pour le dépôt) */
function ownsLoc(a, loc) { return actorLoc(a) === loc && a.role !== 'cdi'; }
function orgOfActor(a) { if (a.role === 'distributeur' || a.role === 'partenaire') return org(a.ref); if (a.role === 'cdi') { var u = user(a.ref); return u ? org(u.org) : null; } return null; }

/* ============ Commandes (seul point d'entrée des modifications) ============ */
var intOf = function (v) { var n = Math.round(Number(String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.'))); return isFinite(n) ? n : NaN; };
var str = function (v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); };
var mv = function (id) { var m = S.moves.find(function (x) { return x.id === id; }); must(m, 'Mouvement introuvable (il a peut-être été modifié par un autre utilisateur).'); return m; };

var CMD = {
  /* ----- mouvements ----- */
  mvRequest: function (p, a) {
    var from = p.from, to = p.to, type = p.type;
    if (type === T_ENTRY) { needRole(a, ['manager']); from = 'ext'; to = 'dir'; must(str(p.docRef), 'Référence du bon de livraison / bon de production obligatoire.'); }
    else if (type === 'Approvisionnement') { /* avant le contrôle « depuis le dépôt » : l'expéditeur est fixé ici par le moteur, jamais par l'écran */
      must(ownsLoc(a, to) || isMgr(a), 'Vous ne pouvez demander un approvisionnement que pour votre propre stock.');
      // circuit : Dépôt BBL → gestionnaire → commerciaux, distributeurs et partenaires de son portefeuille
      var sup = suppliersOf(to); if (!sup.length) from = 'dir'; else { if (sup.indexOf(from) < 0) from = sup[0]; } type = null; }
    else if (from === 'dir') needRole(a, ['manager']);
    else must(ownsLoc(a, from) || (isMgr(a) && type === T_ADJ), 'Vous ne pouvez demander un mouvement que depuis votre propre stock.');
    if (type === T_ADJ) { to = from; }
    if (type !== T_ADJ && from && from.indexOf('gst:') === 0 && to !== 'dir') must(clientsOf(from).indexOf(to) >= 0, 'Ce destinataire n’est pas dans votre portefeuille.');
    if (type !== T_ADJ && from && from.indexOf('com:') === 0 && to && to.indexOf('org:') === 0) must((org(to.slice(4)) || {}).com === from.slice(4), 'Ce destinataire n’est pas rattaché à votre portefeuille.');
    if (type !== T_ADJ && from && from.indexOf('org:') === 0 && to && to.indexOf('org:') === 0) must((org(to.slice(4)) || {}).partner === from.slice(4), 'Transfert autorisé uniquement vers un distributeur rattaché à votre réseau.');
    if (type === T_RET) must(to === 'dir', 'Les retours se font vers le dépôt BBL.');
    var lines;
    if (type === T_ADJ) {
      lines = (p.lines || []).map(function (l) { var c = intOf(l.counted); must(Number.isInteger(c) && c >= 0, 'Quantité comptée invalide.'); var before = stockOf(from)[l.sku] || 0; return c === before ? null : { sku: l.sku, units: Math.abs(before - c), before: before, counted: c }; }).filter(Boolean);
      must(lines.length, 'Aucun écart avec le stock système : rien à ajuster.');
      must(str(p.note), 'Le motif de l’ajustement est obligatoire.');
    } else lines = (p.lines || []).map(function (l) { return { sku: l.sku, units: intOf(l.units) }; }).filter(function (l) { return l.units; });
    var o = to && to.indexOf('org:') === 0 ? to.slice(4) : null;
    var m = requestMove({ type: type || (kindOf(from) + ' → ' + kindOf(to)), from: from, to: to, lines: lines, urgent: !!p.urgent, note: str(p.note, 300), docRef: str(p.docRef, 80), noStock: type === T_ADJ,
      price: o && type !== T_ADJ && type !== T_RET ? Object.fromEntries(lines.map(function (l) { return [l.sku, cessPrice(o, l.sku)]; })) : null });
    // la gestionnaire qui envoie depuis son propre stock décide elle-même : réservation immédiate, il lui reste à expédier
    if (a.role === 'gest' && from === actorLoc(a) && type !== T_ADJ) { approveMove(m, 'Envoi décidé par la gestionnaire'); return { id: m.id, msg: 'Envoi ' + m.id + ' enregistré : stock réservé, il reste à l’expédier' }; }
    return { id: m.id, msg: 'Demande ' + m.id + ' envoyée — en attente de validation ' + (from.indexOf('gst:') === 0 ? 'de votre gestionnaire (' + uname(from.slice(4)) + ')' : 'du manager BBL') };
  },
  mvCancel: function (p, a) { var m = mv(p.id); must(isMgr(a) || ownsLoc(a, m.from) || ownsLoc(a, m.to), 'Seul le demandeur peut annuler sa demande.'); refuseMove(m, str(p.reason) || 'Annulée par le demandeur', true); return { msg: 'Demande ' + m.id + ' annulée' }; },
  mvApprove: function (p, a) { needRole(a, ['manager', 'gest']); var m = mv(p.id); if (a.role === 'gest') must(m.from === actorLoc(a) && m.type !== T_ADJ, 'Vous ne validez que les envois depuis votre propre stock.'); approveMove(m); return { msg: m.id + ' approuvé' + (m.status === 'approuvé' ? ' : stock réservé, l’expéditeur peut préparer l’envoi' : m.status === 'en transit' ? ' : à réceptionner au dépôt' : ' et appliqué') }; },
  mvRefuse: function (p, a) { needRole(a, ['manager', 'gest']); var m = mv(p.id); if (a.role === 'gest') must(m.from === actorLoc(a) && m.type !== T_ADJ, 'Vous ne traitez que les demandes adressées à votre stock.'); refuseMove(m, str(p.reason, 300)); return { msg: 'Mouvement refusé — le demandeur est notifié' }; },
  mvBatch: function (p, a) { needRole(a, ['manager']); var ok = 0, ko = [];
    (p.ids || []).forEach(function (id) { var m = S.moves.find(function (x) { return x.id === id; }); if (!m) return;
      // retour arrière d'un mouvement bloqué : point de reprise du serveur (sans copie de l'état) ou, dans le navigateur, copie JSON
      var sp = TXHOOK ? TXHOOK.savepoint() : null, snap = TXHOOK ? null : JSON.stringify(S);
      try { approveMove(m, 'Approuvé (validation groupée)'); ok++; } catch (e) { if (!e.biz) throw e;
        if (TXHOOK) TXHOOK.rollbackTo(sp); else { var keep = JSON.parse(snap); Object.keys(keep).forEach(function (k) { S[k] = keep[k]; }); bindState(S); } ko.push(id + ' : ' + e.message); } });
    return { msg: ok + ' mouvement(s) approuvé(s)' + (ko.length ? ' · ' + ko.length + ' bloqué(s) : ' + ko.join(' | ') : ''), ko: ko }; },
  mvShip: function (p, a) { var m = mv(p.id); must(ownsLoc(a, m.from) || (isMgr(a) && m.from === 'dir'), 'Seul le détenteur du stock expéditeur peut expédier.'); shipMove(m); return { msg: m.id + ' expédié : stock débité, marchandise en transit' }; },
  mvReceive: function (p, a) { var m = mv(p.id);
    var okRole = ownsLoc(a, m.to) || (isMgr(a) && m.to === 'dir') || (isPdvLoc(m.to) && !(pdv(m.to) || {}).connected && ownsLoc(a, m.from));
    must(okRole, 'Seul le destinataire peut confirmer la réception.');
    var got = (p.got || []).map(intOf); var gap = receiveMove(m, got); resolveAlerts(m.to, m.lines.map(function (l) { return l.sku; }), 'réception');
    return { msg: gap ? 'Écart constaté : dossier de litige ouvert chez le manager' : 'Réception confirmée : stock mis à jour, mouvement clôturé' }; },
  litResolve: function (p, a) { needRole(a, ['manager']); var m = mv(p.id); resolveLitige(m, p.how); return { msg: p.how === 'perte' ? 'Écart constaté en perte — litige clôturé' : 'Quantité retrouvée créditée — litige clôturé' }; },
  /* ----- défectueux ----- */
  defDeclare: function (p, a) { must(ownsLoc(a, p.loc) || (isMgr(a) && p.loc === 'dir'), 'Vous ne pouvez déclarer que des produits de votre propre stock.');
    var d = declareDefect({ sku: p.sku, units: intOf(p.packs) * P(p.sku).upp, lot: p.lot, loc: p.loc, motif: p.motif, photo: !!(p.photo || p.photoId), photoId: p.photoId, obs: p.obs, place: p.place, origin: p.origin });
    return { id: d.id, msg: d.id + ' : ' + fmtN(d.units / PK) + ' pk placés en quarantaine — manager notifié' }; },
  defDecide: function (p, a) { needRole(a, ['manager']); var d = S.defects.find(function (x) { return x.id === p.id; }); must(d, 'Déclaration introuvable.'); decideDefect(d, p.dec, !!p.avoir); return { msg: 'Décision enregistrée : ' + DEC[p.dec] }; },
  /* ----- ventes ----- */
  sale: function (p, a) {
    needRole(a, ['distributeur', 'partenaire', 'cdi']); var o = orgOfActor(a); must(o, 'Organisation introuvable.'); var buyer = pdv(p.pdv);
    must(buyer && buyer.org === o.id, 'Ce PDV n’est pas rattaché à votre structure.');
    var lines = (p.lines || []).map(function (l) { return { sku: l.sku, units: intOf(l.packs) * P(l.sku).upp, price: intOf(l.price) || P(l.sku).pv }; }).filter(function (l) { return l.units > 0; });
    lines.forEach(function (l) { must(l.price > 0 && l.price < 1e7, 'Prix invalide pour ' + P(l.sku).short + '.'); });
    var r = saleWithDelivery({ seller: 'org:' + o.id, buyer: buyer.id, lines: lines, by: o.com, agent: a.role === 'cdi' ? a.ref : null, pay: str(p.pay, 40), encaisse: p.encaisse === '' || p.encaisse == null ? null : intOf(p.encaisse) });
    var ind = S.comm.find(function (c) { return c.sale === r.s.id && c.type === 'indirecte'; }); if (ind) notify('org:' + ind.ben, 'Commission indirecte', shortName(o.id) + ' · ' + Math.round(ind.packs) + ' pk · ' + fmt(ind.amount));
    return { id: r.s.id, msg: 'Vente ' + fmt(r.s.amount) + ' enregistrée · livraison ' + r.mv.id + ' soumise au manager BBL' }; },
  versementDeclare: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var o = orgOfActor(a); var amt = intOf(p.amount);
    must(Number.isInteger(amt) && amt > 0 && amt < 1e10, 'Montant obligatoire.');
    var v = addVersement({ ts: now(), org: o.id, amount: amt, mode: str(p.mode, 40) || 'Virement', docRef: str(p.docRef, 80), by: who() }, { pending: !!S.params.versementValidation });
    notify('mgr', S.params.versementValidation ? 'Versement à confirmer' : 'Versement déclaré', shortName(o.id) + ' · ' + fmt(amt)); audit('Versement ' + v.id + ' déclaré par ' + o.name + ' : ' + fmt(amt));
    if (v.status === 'à confirmer') return { msg: 'Versement de ' + fmt(amt) + ' transmis : il sera rapproché dès que BBL aura confirmé la réception des fonds' };
    return { msg: 'Versement rapproché sur ' + v.alloc.length + ' vente(s)' + (v.unallocated ? ' · excédent ' + fmt(v.unallocated) : '') }; },
  versementConfirm: function (p, a) { needRole(a, ['manager']); var v = S.versements.find(function (x) { return x.id === p.id; }); must(v && v.status === 'à confirmer', 'Versement déjà traité.');
    v.confTs = now(); v.confBy = who(); allocate(v); var n = S.comm.filter(function (c) { return c.acqTs === v.confTs; }).length;
    notify('org:' + v.org, 'Versement confirmé', fmt(v.amount) + ' · rapproché sur ' + v.alloc.length + ' vente(s)'); audit('Versement ' + v.id + ' confirmé (' + fmt(v.amount) + ')');
    return { msg: 'Fonds confirmés : ' + v.alloc.length + ' vente(s) soldée(s) ou réduite(s)' + (n ? ' · ' + n + ' commission(s) acquise(s)' : '') + (v.unallocated ? ' · excédent ' + fmt(v.unallocated) : '') }; },
  versementReject: function (p, a) { needRole(a, ['manager']); var v = S.versements.find(function (x) { return x.id === p.id; }); must(v && v.status === 'à confirmer', 'Versement déjà traité.'); must(str(p.reason), 'Motif obligatoire.');
    v.status = 'rejeté'; v.reason = str(p.reason, 300); v.unallocated = 0; notify('org:' + v.org, 'Versement rejeté', fmt(v.amount) + ' · ' + v.reason); audit('Versement ' + v.id + ' rejeté : ' + v.reason); return { msg: 'Versement rejeté — l’acteur est notifié' }; },
  /* ----- commissions ----- */
  commValidate: function (p, a) { needRole(a, ['manager']); var L = S.comm.filter(function (c) { return c.ben === p.org && c.state === 'acquise'; }); must(L.length, 'Aucune commission acquise à valider.');
    L.forEach(function (c) { c.state = 'validée'; c.valTs = now(); }); var amt = L.reduce(function (x, c) { return x + c.amount; }, 0); audit('Validation de ' + L.length + ' commission(s) de ' + org(p.org).name + ' : ' + fmt(amt)); notify('org:' + p.org, 'Commissions validées', fmt(amt)); return { msg: 'Commissions validées : ' + fmt(amt) }; },
  commPay: function (p, a) { needRole(a, ['manager']); var L = S.comm.filter(function (c) { return c.ben === p.org && c.state === 'validée'; }); var amt = L.reduce(function (x, c) { return x + c.amount; }, 0);
    must(L.length && amt > 0, 'Rien à régler (total validé nul ou négatif : la commission négative sera imputée sur les prochaines).');
    must(str(p.proof), 'Référence du justificatif de paiement obligatoire.');
    var r = ref('RGL'); L.forEach(function (c) { c.state = 'réglée'; c.pay = r; }); S.payments.push({ ref: r, ts: now(), ben: p.org, amount: amt, mode: str(p.mode, 40) || 'Virement', proof: str(p.proof, 120), by: who() });
    notify('org:' + p.org, 'Commissions réglées', fmt(amt) + ' · référence ' + r); audit('Règlement des commissions ' + org(p.org).name + ' : ' + fmt(amt) + ' (' + r + ')'); return { msg: 'Règlement enregistré : ' + fmt(amt) }; },
  /* ----- contrats et réseau ----- */
  avenant: function (p, a) { needRole(a, ['manager']); var c = S.contracts.find(function (z) { return z.id === p.ctr; }); must(c, 'Contrat introuvable.'); var price = intOf(p.price);
    must(price > 0 && price < 1e7, 'Prix obligatoire.'); must(PRODUCTS.some(function (x) { return x.sku === p.sku; }), 'Produit inconnu.');
    var from = p.from ? Math.max(now(), +p.from) : now();
    c.avenants.push({ id: c.id + '-AV' + (c.avenants.length + 1), ts: now(), from: from, sku: p.sku, price: price, old: cessPrice(c.org, p.sku), by: who() }); audit('Avenant ' + c.id + ' : ' + P(p.sku).short + ' à ' + fmt(price) + ' à partir du ' + dfull(from));
    notify('org:' + c.org, 'Avenant au contrat', P(p.sku).short + ' : ' + fmt(price) + '/pack'); return { msg: 'Avenant enregistré' }; },
  contractUpdate: function (p, a) { needRole(a, ['manager']); var c = S.contracts.find(function (z) { return z.id === p.ctr; }); must(c, 'Contrat introuvable.');
    var end = +p.end, credit = intOf(p.credit), delay = intOf(p.delay); must(end && end > c.start, 'Date de fin invalide.'); must(credit >= 0, 'Plafond de crédit invalide.'); must(delay >= 1 && delay <= 120, 'Délai de versement invalide (1 à 120 j).');
    must(['hebdomadaire', 'mensuelle'].indexOf(p.period) >= 0, 'Périodicité invalide.');
    var old = { end: c.end, credit: c.credit, delay: c.delay, period: c.period, rate: c.indirect ? c.indirect.rate : null };
    c.history = c.history || []; c.history.push({ ts: now(), by: who(), old: old });
    c.end = end; c.credit = credit; c.delay = delay; c.period = p.period; c.status = end < now() ? 'expiré' : 'actif';
    if (c.indirect && p.rate !== undefined && p.rate !== '') { var r = intOf(p.rate); must(r >= 0 && r < 100000, 'Taux indirect invalide.'); c.indirect.rate = r; }
    audit('Contrat ' + c.id + ' modifié (fin ' + dfull(end) + ', crédit ' + fmt(credit) + ', délai ' + delay + ' j, ' + p.period + ')'); notify('org:' + c.org, 'Contrat mis à jour', c.id); return { msg: 'Contrat mis à jour (historique conservé)' }; },
  transfer: function (p, a) { needRole(a, ['manager']); var d = org(p.org); must(d && d.type === 'Distributeur', 'Distributeur introuvable.'); var pt = p.partner || null;
    if (pt) must((org(pt) || {}).type === 'Partenaire', 'Partenaire introuvable.'); must(d.partner !== pt, 'Rattachement inchangé.');
    var h = S.attachHist.find(function (z) { return z.org === d.id && !z.to; }); if (h) h.to = now(); S.attachHist.push({ org: d.id, partner: pt, com: d.com, mgr: d.mgr, from: now(), to: null });
    d.partner = pt; var c = contractOf(d.id); var rate = intOf(p.rate); c.indirect = pt ? { partner: pt, rate: rate >= 0 && !isNaN(rate) ? rate : ((c.indirect && c.indirect.rate) || 100), products: 'tous' } : null;
    audit(d.name + (pt ? ' rattaché à ' + org(pt).name + ' (taux ' + c.indirect.rate + ' F/pk)' : ' devient distributeur direct BBL')); return { msg: pt ? 'Distributeur rattaché au partenaire' : 'Distributeur détaché : direct BBL' }; },
  reassign: function (p, a) { needRole(a, ['manager']); var o = org(p.org); must(o && user(p.com) && user(p.com).role === 'COM', 'Commercial introuvable.'); if (o.com === p.com) return { msg: 'Inchangé' };
    var old = uname(o.com); o.com = p.com; var h = S.attachHist.find(function (z) { return z.org === o.id && !z.to; }); if (h) h.to = now(); S.attachHist.push({ org: o.id, partner: o.partner, com: p.com, mgr: o.mgr, from: now(), to: null });
    if (p.withPdv) S.pdvs.filter(function (x) { return x.org === o.id; }).forEach(function (x) { x.com = p.com; });
    audit('Rattachement de ' + o.name + ' transféré de ' + old + ' à ' + uname(p.com)); return { msg: 'Rattachement transféré' }; },
  orgCreate: function (p, a) { needRole(a, ['manager']); var name = str(p.name, 80); must(name, 'Raison sociale obligatoire.'); must(!S.orgs.some(function (o) { return o.name.toLowerCase() === name.toLowerCase(); }), 'Une organisation porte déjà ce nom.');
    must(['Distributeur', 'Partenaire'].indexOf(p.type) >= 0, 'Type invalide.'); must(CITIES[p.city], 'Ville invalide.'); must(user(p.com) && user(p.com).role === 'COM' && user(p.com).status !== 'inactif', 'Commercial BBL de rattachement obligatoire.');
    var g = gestForLink(p.gest); // le gestionnaire (qui fournit le stock) est obligatoire : la structure rejoint son portefeuille
    var pt = p.type === 'Distributeur' && p.partner ? org(p.partner) : null; if (p.type === 'Distributeur' && p.partner) must(pt && pt.type === 'Partenaire', 'Partenaire introuvable.');
    var credit = intOf(p.credit); if (isNaN(credit) || credit <= 0) credit = 3e6; var adj = intOf(p.adj); if (isNaN(adj)) adj = 200;
    var id = 'o' + Math.random().toString(36).slice(2, 7);
    S.orgs.push({ id: id, type: p.type, name: name, city: p.city, com: p.com, mgr: 'mgr1', partner: pt ? pt.id : null, pf: g.pf, since: now(), phone: str(p.phone, 30), zone: str(p.zone, 80) });
    S.contracts.push({ id: 'CTR-' + id.toUpperCase() + '-01', org: id, start: now(), end: now() + 365 * DAY, prices: Object.fromEntries(PRODUCTS.map(function (x) { return [x.sku, x.cess + adj]; })), credit: credit, delay: 7, period: 'hebdomadaire', indirect: pt ? { partner: pt.id, rate: 100, products: 'tous' } : null, returns: 'Invendus repris sous 30 jours', avenants: [], history: [], status: 'actif' });
    S.attachHist.push({ org: id, partner: pt ? pt.id : null, com: p.com, mgr: 'mgr1', from: now(), to: null }); S.stock['org:' + id] = {}; S.targets[id] = { volume: intOf(p.volume) || 300, ca: intOf(p.ca) || 2000000 };
    audit('Création de ' + p.type.toLowerCase() + ' « ' + name + ' » : commercial BBL ' + uname(p.com) + ', gestionnaire ' + g.name + ' (portefeuille ' + pfById(g.pf).name + ')' + (pt ? ', sous le partenaire ' + pt.name : ''));
    gestsOf(g.pf).forEach(function (u) { notify(u.id, 'Nouvelle structure dans votre portefeuille', name); }); notify(p.com, 'Nouvelle structure rattachée', name);
    return { id: id, msg: 'Organisation créée avec son contrat' }; },
  commercialCreate: function (p, a) { needRole(a, ['manager']); var name = str(p.name, 60); must(name, 'Nom obligatoire.'); must(CITIES[p.city], 'Ville invalide.');
    var n = 1; while (user('com' + n)) n++; var id = 'com' + n; S.users.push({ id: id, name: name, role: 'COM', org: 'dir', city: p.city, zone: str(p.zone, 80), phone: str(p.phone, 30), status: 'actif' }); S.stock['com:' + id] = {};
    S.targets[id] = { visites: intOf(p.visites) || 220, uniques: intOf(p.uniques) || 60, nouveaux: intOf(p.nouveaux) || 8, ca: intOf(p.ca) || 10000000 };
    audit('Commercial BBL « ' + name + ' » créé'); return { id: id, msg: 'Commercial créé (' + id + ')' }; },
  targetsSet: function (p, a) { needRole(a, ['manager']); var t = S.targets[p.id] = S.targets[p.id] || {};
    ['visites', 'uniques', 'nouveaux', 'ca', 'volume'].forEach(function (k) { if (p[k] !== undefined && p[k] !== '') { var v = intOf(p[k]); must(v >= 0, 'Objectif invalide.'); t[k] = v; } });
    audit('Objectifs de ' + (user(p.id) ? uname(p.id) : shortName(p.id)) + ' mis à jour'); return { msg: 'Objectifs enregistrés' }; },
  productUpdate: function (p, a) { needRole(a, ['manager']); var x = PRODUCTS.find(function (z) { return z.sku === p.sku; }); must(x, 'Produit inconnu.'); var c = intOf(p.cess), v = intOf(p.pv);
    must(c > 0 && v > 0, 'Prix invalides.'); var old = x.cess + ' / ' + x.pv; x.cess = c; x.pv = v; audit('Catalogue ' + x.sku + ' : cession/PV ' + old + ' → ' + c + ' / ' + v + ' (les contrats existants ne sont pas modifiés)'); return { msg: 'Catalogue mis à jour' }; },
  paramsSave: function (p, a) { needRole(a, ['manager']); var pr = S.params; var low = intOf(p.lowPacks), ret = intOf(p.retardDays), wd = intOf(p.wowDrop), md = intOf(p.momDrop), gd = intOf(p.gpsMaxDist), sc = intOf(p.stagnationConquete);
    must(low >= 0 && low <= 10000, 'Seuil de stock invalide.'); must(ret >= 1 && ret <= 365, 'Retard de versement invalide.'); must(wd >= 1 && wd <= 100 && md >= 1 && md <= 100, 'Seuils de baisse invalides (1 à 100 %).'); must(gd >= 20 && gd <= 5000, 'Distance GPS invalide (20 à 5000 m).');
    pr.lowPacks = low; pr.retardDays = ret; pr.wowDrop = wd; pr.momDrop = md; pr.gpsMaxDist = gd; if (!isNaN(sc)) pr.stagnationConquete = sc; pr.versementValidation = !!p.versementValidation;
    audit('Paramètres modifiés (stock faible ' + low + ' pk, retard ' + ret + ' j, WoW −' + wd + ' %, MoM −' + md + ' %, GPS ' + gd + ' m, confirmation des versements ' + (pr.versementValidation ? 'oui' : 'non') + ')'); return { msg: 'Paramètres enregistrés' }; },
  funding: function (p, a) { needRole(a, ['manager']); S.params.funding = S.params.funding === 'BBL' ? 'marge' : 'BBL'; audit('Mode de financement de la commission indirecte : ' + S.params.funding);
    return { msg: S.params.funding === 'BBL' ? 'Indirecte supportée par BBL (nouvelles ventes)' : 'Indirecte prélevée sur la marge du distributeur (nouvelles ventes)' }; },
  alertResolve: function (p, a) { needRole(a, ['manager', 'commercial']); var al = S.alerts.find(function (x) { return x.id === p.id; }); must(al && al.status !== 'résolue', 'Alerte déjà traitée.');
    if (a.role === 'commercial') { var pp = pdv(al.target); must(pp && pp.com === a.ref, 'Alerte hors de votre portefeuille.'); }
    al.status = 'résolue'; al.resolvedAt = now(); al.note += ' · traitée par ' + who() + (str(p.note) ? ' : ' + str(p.note, 200) : ''); audit('Alerte ' + al.id + ' traitée'); return { msg: 'Alerte marquée comme traitée' }; },
  /* ----- commercial terrain ----- */
  /* création d'un PDV : par le commercial BBL (visite, fiche) ou, depuis le formulaire de vente (arbitrage du 20/12/2026), par la structure
     elle-même (distributeur, partenaire, commercial externe) : le PDV est alors rattaché à SA structure, suivi par le commercial BBL de la
     structure, qui est notifié pour le vérifier à sa prochaine visite ; l'anti-doublon s'applique dans tous les cas. */
  pdvCreate: function (p, a) { needRole(a, ['commercial', 'distributeur', 'partenaire', 'cdi']); var name = str(p.name, 80); must(name, 'Nom obligatoire.');
    var bySt = a.role !== 'commercial', o;
    if (bySt) { o = orgOfActor(a); must(o, 'Organisation introuvable.'); must(o.com, 'Votre structure n’a pas de commercial BBL rattaché : contactez le DCM.'); }
    else { must(S.orgs.some(function (z) { return z.com === a.ref; }), 'Aucun distributeur ni partenaire ne vous est rattaché : le DCM doit d’abord vous en rattacher un (Paramètres › Comptes).');
      o = org(p.org); must(o && o.com === a.ref, 'Choisissez le distributeur ou le partenaire qui livrera ce PDV.'); }
    // garde-fou anti-doublon côté serveur : un PDV quasi certainement identique n'est jamais recréé sans confirmation explicite du commercial
    var dup = pdvMatch({ name: name, tel: p.tel, lat: p.lat, lng: p.lng, phash: p.phash }).filter(function (c) { return c.level === 'sûr'; })[0];
    if (dup && bySt && dup.org !== o.id) fail('Ce point de vente semble déjà enregistré par une autre structure (' + dup.reasons.join(', ') + ') : contactez votre commercial BBL avant de le créer.');
    if (dup && !p.confirmNew) fail('Ce point de vente existe déjà : ' + dup.name + ' (' + dup.code + ', ' + dup.reasons.join(', ') + ').' + (bySt ? ' Choisissez-le dans la liste de la vente.' : ' Faites la visite sur ce PDV.'));
    var city = CITIES[p.city] ? p.city : 'Abidjan'; must(str(p.commune), 'Commune / quartier obligatoire.');
    var lat = p.lat != null ? +p.lat : null, lng = p.lng != null ? +p.lng : null; if (lat != null) must(lat > 3 && lat < 12 && lng > -10 && lng < -1.5, 'Coordonnées GPS hors Côte d’Ivoire.');
    var xy = lat != null ? gpsToMap(lat, lng) : [CITIES[city][0] + rnd(-10, 10), CITIES[city][1] + rnd(-8, 8)];
    var n = S.pdvs.length + 1; while (pdv('pdv' + n + 'n')) n++;
    var x = { id: 'pdv' + n + 'n', code: 'PDV-CI-' + city.slice(0, 3).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '') + '-' + String(n).padStart(5, '0'), name: name, type: PDV_TYPES.indexOf(p.type) >= 0 ? p.type : 'Boutique', city: city, commune: str(p.commune, 60), org: o.id, com: bySt ? o.com : a.ref, createdBy: bySt ? actorKey(a) : null,
      x: xy[0], y: xy[1], lat: lat, lng: lng, gpsAcc: p.acc != null ? intOf(p.acc) : null, classe: ['A', 'B', 'C'].indexOf(p.classe) >= 0 ? p.classe : 'C', created: now(), firstSale: null, lastSale: null, lastVisit: null, phone: str(p.tel, 30) || '—', stock: {}, stockAt: null, alc: !!p.alc, photoId: p.photoId || null, phash: /^[0-9a-f]{16}$/.test(p.phash || '') ? [p.phash] : [] };
    S.pdvs.push(x); audit('Création du PDV « ' + name + ' » par ' + who() + (bySt ? ' depuis une vente' : '') + (dup ? ' (ressemblance avec ' + dup.name + ' écartée par ' + (bySt ? 'la structure' : 'le commercial') + ')' : ''));
    if (bySt) notify(o.com, 'Nouveau PDV créé par ' + shortName(o.id), name + ' · ' + x.commune + ' · ' + x.code + ' : à vérifier lors de votre prochaine visite'); return { id: x.id, msg: 'PDV créé' + (lat == null ? ' (sans position GPS : à compléter lors de la prochaine visite)' : '') + ' — la première vente l’activera' }; },
  visitFinish: function (p, a) { needRole(a, ['commercial', 'distributeur', 'partenaire', 'cdi']); var key = actorKey(a); var me = a.role === 'commercial' ? user(a.ref) : null; var x = pdv(p.pdv);
    must(pdvAllowed(a, x), 'PDV hors de votre portefeuille.'); if (a.role === 'commercial') must(me, 'Commercial introuvable.');
    must(p.result, 'Résultat de la visite obligatoire.'); must(p.photo || p.photoId || p.photoHash, 'Photo du point de vente obligatoire.');
    // horaires réels (section 20) : début = « Démarrer la visite », fin = « Terminer la visite » ; heures du téléphone conservées hors connexion
    var open = p.vid ? S.visits.find(function (z) { return z.id === p.vid; }) : null;
    if (open) { must(open.open && open.by === key && open.pdv === x.id, 'Cette visite est déjà terminée ou ne vous appartient pas.'); }
    var st = realTs(p.startTs != null ? p.startTs : p.ts), en = realTs(p.endTs != null ? p.endTs : now());
    var ts = open ? open.startTs : st.ts; var endTs = Math.max(ts, en.ts);
    var gps = p.gps || null, flags = open ? (open.flags || []).slice() : (st.flag ? [st.flag] : []); if (en.flag && p.endTs != null) flags.push(en.flag);
    if (!gps || gps.err) flags.push('GPS indisponible');
    else if (x.lat != null && gps.lat != null) { gps.dist = Math.round(haversine(x.lat, x.lng, gps.lat, gps.lng)); }
    if (gps && gps.dist != null && gps.dist > (S.params.gpsMaxDist || 100)) flags.push('position éloignée');
    if (gps && gps.acc != null && gps.acc > 150) flags.push('précision GPS faible');
    S.photoHashes = S.photoHashes || []; var h = p.photoHash || ''; if (h && S.photoHashes.indexOf(h) >= 0) flags.push('photo réutilisée'); if (h) { S.photoHashes.push(h); if (S.photoHashes.length > 5000) S.photoHashes.splice(0, 1000); }
    var lines = (p.lines || []).map(function (l) { return { sku: l.sku, units: intOf(l.packs) * P(l.sku).upp }; }).filter(function (l) { return l.units > 0; });
    var recent = S.visits.find(function (v) { return v !== open && v.pdv === x.id && v.by === key && ts - v.ts < 2 * HOUR && ts >= v.ts; }); if (recent && !lines.length) flags.push('revisite rapprochée');
    var vid = open ? open.id : (p.vid && /^VIS-[A-Z0-9-]{4,40}$/.test(p.vid) ? p.vid : ref('VIS')); must(open || !S.visits.some(function (z) { return z.id === vid; }), 'Visite déjà enregistrée.');
    var v = open || { id: vid }; Object.assign(v, { pdv: x.id, by: key, ts: ts, startTs: ts, endTs: endTs, open: false, gps: gps || v.gps || null, photo: true, photoId: p.photoId || null, result: str(p.result, 60), status: flags.length ? 'à vérifier' : 'valide', flags: flags, avail: p.avail || {}, comment: str(p.comment, 300), offline: !!p.offline || !!v.offline });
    // position de référence du PDV : enregistrée à la première visite géolocalisée fiable
    if (/^[0-9a-f]{16}$/.test(p.phash || '')) { x.phash = (x.phash || []).filter(function (z) { return z !== p.phash; }).concat([p.phash]).slice(-4); } // empreintes visuelles récentes (détection des doublons)
    if (x.lat == null && gps && gps.lat != null && gps.acc != null && gps.acc <= 50) { x.lat = gps.lat; x.lng = gps.lng; var xy = gpsToMap(x.lat, x.lng); x.x = xy[0]; x.y = xy[1]; x.demoPos = false; v.setRef = true; }
    var msg = 'Visite enregistrée (' + hhmm(minOfDay(ts)) + ' → ' + hhmm(minOfDay(endTs)) + ')';
    if (lines.length) { var seller = a.role === 'commercial' ? (p.mode === 'direct' ? 'com:' + me.id : 'org:' + x.org) : 'org:' + x.org;
      var r = saleWithDelivery({ ts: ts, seller: seller, buyer: x.id, lines: lines, by: a.role === 'commercial' ? me.id : (org(x.org) || {}).com, agent: a.role === 'cdi' ? a.ref : null, visit: v.id, pay: str(p.pay, 40) || 'Espèces' });
      v.sale = r.s.id; resolveAlerts(x.id, lines.map(function (l) { return l.sku; }), 'vente');
      if (r.s.kind === 'secondaire' && a.role === 'commercial') notify('org:' + x.org, 'Commande à livrer', x.name + ' · ' + fmt(r.s.amount) + ' (commission provisoire)');
      msg = 'Visite et vente de ' + fmt(r.s.amount) + ' enregistrées · livraison ' + r.mv.id + ' en attente de validation'; }
    var vr = visitVisibility(p, a, x, v, ts, gps);
    if (vr && vr.dep.length) msg += ' · ' + vr.dep.reduce(function (s0, d) { return s0 + d.qty; }, 0) + ' support(s) de visibilité ' + (vr.pending ? 'en attente de régularisation (stock insuffisant)' : 'déployé(s)');
    if (!open) S.visits.push(v); delete v.legacy; x.lastVisit = Math.max(x.lastVisit || 0, ts);
    var meName = a.role === 'commercial' ? me.name : actorKeyName(key);
    x.stock = {}; Object.keys(v.avail).forEach(function (k) { var s = v.avail[k]; if (s) x.stock[k] = s === 'present' ? 1 : 0; }); x.stockAt = ts;
    Object.keys(v.avail).filter(function (k) { return v.avail[k] === 'absent'; }).forEach(function (k) { if (!S.alerts.some(function (al) { return al.target === x.id && al.sku === k && al.status !== 'résolue'; })) {
      S.alerts.push({ id: ref('ALT'), ts: ts, prio: x.classe === 'A' ? 'P1' : 'P2', kind: 'Rupture confirmée', target: x.id, sku: k, status: 'ouverte', note: 'Constatée en visite par ' + meName });
      ['mgr', x.com, 'org:' + x.org].concat(a.role === 'cdi' ? [a.ref] : []).forEach(function (t) { notify(t, 'Rupture ' + (x.classe === 'A' ? 'P1' : 'P2') + ' — ' + P(k).short, x.name); }); } });
    audit('Visite ' + v.id + ' chez ' + x.name + (flags.length ? ' (à vérifier : ' + flags.join(', ') + ')' : ''));
    if (flags.length) msg += ' · à vérifier : ' + flags.join(', ');
    return { id: v.id, msg: msg }; },
  /* ----- espace point de vente ----- */
  orderCreate: function (p, a) { needRole(a, ['pdv']); var x = pdv(a.ref); must(x, 'PDV introuvable.');
    var lines = (p.lines || []).map(function (l) { return { sku: l.sku, units: intOf(l.packs) * P(l.sku).upp }; }).filter(function (l) { return l.units > 0; }); checkLines(lines);
    lines.forEach(function (l) { must(!(P(l.sku).alc && !x.alc), P(l.sku).short + ' : non disponible sans licence alcool.'); });
    var o = { id: ref('CMD'), ts: now(), pdv: x.id, org: x.org, lines: lines, status: 'transmise' }; S.orders.push(o);
    notify('org:' + x.org, 'Nouvelle commande PDV', x.name + ' · ' + o.id); notify(x.com, 'Commande PDV', x.name + ' · ' + o.id); audit('Commande ' + o.id + ' passée par ' + x.name); return { msg: 'Commande ' + o.id + ' transmise à ' + shortName(x.org) }; },
  orderAccept: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var o = S.orders.find(function (z) { return z.id === p.id; }); must(o && o.status === 'transmise', 'Commande déjà traitée.'); must(o.org === a.ref, 'Commande d’un autre fournisseur.');
    var ok = o.lines.filter(function (l) { return availRaw('org:' + o.org, l.sku) >= l.units; }), ko = o.lines.filter(function (l) { return ok.indexOf(l) < 0; });
    must(ok.length, 'Stock disponible insuffisant pour toutes les lignes de la commande.');
    var r = saleWithDelivery({ seller: 'org:' + o.org, buyer: o.pdv, lines: ok.map(function (l) { return { sku: l.sku, units: l.units, price: P(l.sku).pv }; }), by: org(o.org).com, pay: 'Crédit PDV', encaisse: 0, order: o.id });
    o.status = ko.length ? 'partiellement acceptée' : 'acceptée'; o.sale = r.s.id; o.missing = ko;
    notify(o.pdv, o.status === 'acceptée' ? 'Commande acceptée' : 'Commande partiellement acceptée', o.id + ' · livraison ' + r.mv.id + (ko.length ? ' · indisponible : ' + ko.map(function (l) { return P(l.sku).short; }).join(', ') : ''));
    return { msg: 'Commande acceptée : vente ' + fmt(r.s.amount) + ' · livraison ' + r.mv.id + ' soumise au manager' + (ko.length ? ' · lignes non servies (stock) : ' + ko.map(function (l) { return P(l.sku).short; }).join(', ') : '') }; },
  orderRefuse: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var o = S.orders.find(function (z) { return z.id === p.id; }); must(o && o.status === 'transmise', 'Commande déjà traitée.'); must(o.org === a.ref, 'Commande d’un autre fournisseur.');
    o.status = 'refusée'; o.reason = str(p.reason, 200); notify(o.pdv, 'Commande refusée', o.id + (o.reason ? ' · ' + o.reason : '')); audit('Commande ' + o.id + ' refusée'); return { msg: 'Commande refusée — le PDV est notifié' }; },
  ruptureReport: function (p, a) { needRole(a, ['pdv']); var x = pdv(a.ref); must(PRODUCTS.some(function (z) { return z.sku === p.sku; }), 'Produit inconnu.');
    must(!S.alerts.some(function (al) { return al.target === x.id && al.sku === p.sku && al.status !== 'résolue'; }), 'Rupture déjà signalée et en cours de traitement.');
    S.alerts.push({ id: ref('ALT'), ts: now(), prio: 'P2', kind: 'Rupture signalée par le PDV', target: x.id, sku: p.sku, status: 'ouverte', note: 'Signalée depuis l’espace PDV' });
    ['mgr', x.com, 'org:' + x.org].forEach(function (t) { notify(t, 'Rupture signalée — ' + P(p.sku).short, x.name); }); return { msg: 'Rupture signalée au commercial, au fournisseur et au manager' }; },
  /* ----- équipe interne d'un distributeur / partenaire ----- */
  cdiCreate: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var n = str(p.name, 60); must(n, 'Nom obligatoire.'); var id = 'ci' + Math.random().toString(36).slice(2, 7);
    S.users.push({ id: id, name: n, role: 'CDI', org: a.ref, status: 'actif', target: 0, phone: str(p.phone, 30) }); audit('Commercial interne « ' + n + ' » créé par ' + org(a.ref).name); return { id: id, msg: 'Commercial interne créé' }; },
  cdiToggle: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var u = user(p.id); must(u && u.role === 'CDI' && u.org === a.ref, 'Commercial introuvable.'); u.status = u.status === 'inactif' ? 'actif' : 'inactif'; audit('Commercial interne ' + u.name + ' : ' + u.status); return { msg: u.name + ' : ' + u.status }; },
  targetsSave: function (p, a) { needRole(a, ['distributeur', 'partenaire']); var o = org(a.ref); var team = S.users.filter(function (u) { return u.role === 'CDI' && u.org === o.id && u.status !== 'inactif'; });
    must(team.length, 'Aucun commercial interne actif.'); var vals = team.map(function (u) { return intOf((p.values || {})[u.id]) || 0; }); var sum = vals.reduce(function (x, y) { return x + y; }, 0); var T = (S.targets[o.id] || { volume: 500 }).volume;
    must(sum >= T, 'Refusé : la somme (' + sum + ') est inférieure à l’objectif BBL (' + T + ' packs).'); must(sum <= T * 1.5, 'Refusé : la somme dépasse 150 % de l’objectif BBL.');
    team.forEach(function (u, i) { u.target = vals[i]; }); audit('Objectifs internes de ' + o.name + ' enregistrés (' + sum + ' packs)'); return { msg: 'Répartition enregistrée' }; },
  quarDispose: function (p, a) { needRole(a, ['manager']); var loc = p.loc || 'dir'; var units = intOf(p.packs) * P(p.sku).upp; must(units > 0, 'Quantité obligatoire.');
    must(qOf('quar', loc, p.sku) >= units, 'Quantité en quarantaine insuffisante (' + packs(qOf('quar', loc, p.sku), p.sku) + ').'); must(p.mode === 'destruction' || p.mode === 'regul', 'Décision invalide.');
    var m = newMove({ type: p.mode === 'destruction' ? T_DESTR : T_REGUL, from: loc, to: loc, lines: [{ sku: p.sku, units: units }], noStock: true, note: str(p.note, 200) || 'Quarantaine du dépôt', by: who() });
    approveMove(m, 'Décision du manager sur la quarantaine'); S.losses.push({ ts: now(), sku: p.sku, units: units, loc: loc, origin: m.id, value: Math.round(units / PK * P(p.sku).cess) });
    return { msg: packs(units, p.sku) + ' ' + (p.mode === 'destruction' ? 'détruits (procès-verbal ' + m.id + ')' : 'sortis en perte (' + m.id + ')') }; },
  pdvConnect: function (p, a) { needRole(a, ['manager']); var x = pdv(p.pdv); must(x, 'PDV introuvable.'); x.connected = !!p.on; audit('Espace PDV ' + (x.connected ? 'activé' : 'désactivé') + ' pour ' + x.name); return { quiet: true }; },
  /* ----- notifications ----- */
  notifRead: function (p, a) { var keys = notifKeysOf(a); must(keys.indexOf(p.to) >= 0, 'Notifications d’un autre utilisateur.'); S.notifs.forEach(function (n) { if (n.to === p.to) n.read = true; }); return { quiet: true }; }
};
function notifKeysOf(a) { if (a.role === 'manager') return ['mgr']; if (a.role === 'dg' || a.role === 'daf' || a.role === 'rcom' || a.role === 'gsenior') return [a.role]; if (a.role === 'gest') return [a.ref]; if (a.role === 'commercial' || a.role === 'cdi') return [a.ref]; if (a.role === 'pdv') return [a.ref]; return ['org:' + a.ref]; }
/* vente + mouvement de livraison : créés ensemble ou pas du tout */
function saleWithDelivery(o) {
  var lines = (o.lines || []).filter(function (l) { return l.units > 0; }); checkLines(lines);
  var buyer = pdv(o.buyer); must(buyer, 'PDV introuvable.');
  lines.forEach(function (l) { must(!(P(l.sku).alc && !buyer.alc), P(l.sku).short + ' : vente impossible, PDV sans licence alcool.');
    must(availRaw(o.seller, l.sku) >= l.units, 'Stock disponible insuffisant : ' + P(l.sku).short + ' (dispo ' + packs(avail(o.seller, l.sku), l.sku) + ').'); });
  var s = addSale({ ts: o.ts || now(), seller: o.seller, buyer: buyer.id, lines: lines.map(function (l) { return { sku: l.sku, units: l.units, price: l.price }; }), by: o.by, agent: o.agent || null, visit: o.visit || null, pay: o.pay, encaisse: o.encaisse, deliv: 'en attente de validation' });
  var m = requestMove({ from: o.seller, to: buyer.id, lines: lines.map(function (l) { return { sku: l.sku, units: l.units }; }), sale: s.id, order: o.order || null });
  if (s.kind === 'secondaire') applyCredits(o.seller.slice(4));
  audit('Vente ' + s.id + ' (' + fmt(s.amount) + ') à ' + buyer.name);
  return { s: s, mv: m };
}
/* exécution d'une commande : droits + règles ; l'appelant gère la persistance (et le retour arrière côté serveur) */
function runCommand(cmd, payload, actor) {
  var f = CMD[cmd]; must(f, 'Opération inconnue : ' + cmd);
  // profils en consultation (gestionnaires) : refus par défaut, quelle que soit la commande
  if (actor && READ_ONLY_ROLES[actor.role] && !READ_ONLY_ROLES[actor.role][cmd]) fail('Action non autorisée pour votre profil (consultation uniquement).');
  payload = payload || {};
  // idempotence : une opération retransmise (hors connexion, réponse perdue) n'est appliquée qu'une seule fois
  var op = payload.opId ? String(payload.opId).slice(0, 60) : null; S.opLog = S.opLog || [];
  // journal anti-doublon : une ligne { op } par opération (le serveur n'enregistre ainsi que la ligne ajoutée, pas les 20 000 précédentes)
  if (S.opLog.length && typeof S.opLog[0] !== 'object') S.opLog = S.opLog.map(function (x) { return { op: x }; });
  if (op && S.opLog.some(function (x) { return x.op === op; })) return { dup: true, quiet: false, msg: 'Opération déjà synchronisée (aucun doublon créé)' };
  var prev = ACTOR; ACTOR = { role: actor.role, ref: actor.ref, name: actor.name || null };
  try { ACTOR.name = actorName(ACTOR) + (actor.login ? ' [' + actor.login + ']' : ''); var r = f(payload, ACTOR) || {};
    if (op) { S.opLog.push({ op: op }); if (S.opLog.length > 20000) S.opLog.splice(0, S.opLog.length - 20000); } return r; }
  finally { ACTOR = prev; }
}

/* ============ Vue filtrée par profil (le serveur n'envoie que les données autorisées) ============
   Chaque profil est décrit par :
   - des RÈGLES par grande collection (R.colls[clé] = { f: filtre ligne par ligne, m: transformation, tail: n dernières lignes }),
     utilisées ici pour la vue complète ET par le serveur pour n'envoyer que les lignes modifiées (synchronisation par différences) ;
   - R.pass : les collections sans règle sont transmises telles quelles (profils à vue nationale) ;
   - le reste de la vue (petites collections et documents), calculé directement ;
   - R.sig : résumé du périmètre (si le périmètre change, le serveur renvoie la vue complète).
   viewParts(st, a, true) calcule la vue SANS appliquer les règles (collections à règle laissées vides) : c'est le serveur qui les applique. */
var NONE = { f: function () { return false; } };
var setOf = function (arr) { var o = {}; arr.forEach(function (x) { o[x] = 1; }); return function (k) { return !!o[k]; }; };
function ruleSrc(rule, arr) { var rows = (arr || []).filter(rule.f); if (rule.tail && rows.length > rule.tail) rows = rows.slice(rows.length - rule.tail); return rows; }
function ruleRows(rule, arr) { var rows = ruleSrc(rule, arr); return rule.m ? rows.map(rule.m) : rows; }
function viewFor(st, a) { return viewParts(st, a, false).v; }
function viewRules(st, a) { return viewParts(st, a, true).R; }
function viewParts(st, a, light) {
  if (a.role === 'manager') return { v: st, R: null }; // DCM : vue nationale à 360° (administration)
  var prev = S; bindState(st);
  try {
    var R = { pass: false, colls: {}, sig: [a.role, a.ref] }, v;
    var fill = function () { Object.keys(R.colls).forEach(function (k) { v[k] = light ? [] : ruleRows(R.colls[k], st[k]); }); };
    // vue construite à partir d'un état vierge : date de mise à niveau de l'état réel (et non l'heure du calcul de la vue, qui changerait à chaque appel)
    var done = function () { fill(); if (!R.pass) v.upgradedAt = st.upgradedAt; R.sig = JSON.stringify(R.sig); return { v: v, R: R }; };
    var toIs = function (k) { return { f: function (n) { return n.to === k; } }; };
    if (a.role === 'dg') { R.pass = true; R.colls.notifs = toIs('dg'); R.colls.opLog = NONE; v = Object.assign({}, st); v.role = 'dg'; return done(); } // DG : 360°, ses seules notifications
    if (a.role === 'gsenior') { R.pass = true; R.colls.notifs = toIs('gsenior'); R.colls.opLog = NONE; v = Object.assign({}, st); v.vis = emptyVis(st); v.role = 'gsenior'; return done(); }
    if (a.role === 'gest') return gestParts(st, a, R, done, function (x) { v = x; });
    if (a.role === 'daf') { // DAF : vue nationale financière, logistique et visibilité en consultation ; pas d'horaires terrain (annexe), pas de journal hors finance
      R.pass = true; R.colls.visits = { f: function () { return true; }, m: function (x) { return { id: x.id, pdv: x.pdv, by: x.by, ts: x.ts, result: x.result, status: x.status, sale: x.sale, vis: x.vis }; } };
      R.colls.audit = NONE; R.colls.notifs = toIs('daf'); v = Object.assign({}, st); v.role = 'daf'; return done(); }
    if (a.role === 'rcom') { // Directrice Communication : module visibilité national uniquement, aucun droit commercial ou financier
      v = blankState(st.demo); v.v = st.v; v.created = st.created; v.vis = st.vis; v.role = 'rcom'; v.params = { gpsMaxDist: st.params.gpsMaxDist };
      var all = function () { return true; };
      R.colls.pdvs = { f: all, m: function (p) { return { id: p.id, code: p.code, name: p.name, type: p.type, city: p.city, commune: p.commune, org: p.org, com: p.com, x: p.x, y: p.y, lat: p.lat, lng: p.lng, classe: p.classe, created: p.created, demoPos: p.demoPos }; } };
      R.colls.orgs = { f: all, m: function (o) { return { id: o.id, type: o.type, name: o.name, city: o.city, com: o.com, partner: o.partner }; } };
      R.colls.users = { f: all, m: function (u) { return { id: u.id, name: u.name, role: u.role, org: u.org, city: u.city, status: u.status }; } };
      R.colls.visits = { f: function (x) { return x.vis; }, m: function (x) { return { id: x.id, pdv: x.pdv, by: x.by, ts: x.ts, vis: x.vis, photoId: x.photoId }; } };
      R.colls.notifs = toIs('rcom'); R.colls.audit = NONE; return done(); }
    v = blankState(st.demo); v.v = st.v; v.params = st.params; v.products = st.products; v.created = st.created;
    var locs = [], orgIds = [], pdvIds = [], userIds = ['mgr1'];
    if (a.role === 'commercial') { var mine = st.orgs.filter(function (o) { return o.com === a.ref; }).map(function (o) { return o.id; }); orgIds = mine; locs = ['com:' + a.ref].concat(mine.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.com === a.ref || mine.indexOf(p.org) >= 0; }).map(function (p) { return p.id; }); userIds.push(a.ref); }
    else if (a.role === 'distributeur' || a.role === 'partenaire' || a.role === 'cdi') {
      var oid = a.role === 'cdi' ? (user(a.ref) || {}).org : a.ref; var me = org(oid) || {}; var kids = st.orgs.filter(function (o) { return o.partner === oid; }).map(function (o) { return o.id; });
      orgIds = [oid].concat(a.role === 'cdi' ? [] : kids).concat(me.partner ? [me.partner] : []); locs = ['org:' + oid].concat(a.role === 'cdi' ? [] : kids.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.org === oid || (a.role !== 'cdi' && kids.indexOf(p.org) >= 0); }).map(function (p) { return p.id; });
      st.users.forEach(function (u) { if (u.org === oid || u.id === me.com || (u.role === 'GEST' && me.pf && u.pf === me.pf && u.status !== 'inactif')) userIds.push(u.id); }); } // + sa gestionnaire (qui l'approvisionne)
    else if (a.role === 'pdv') { var x = pdv(a.ref) || {}; orgIds = [x.org]; locs = ['org:' + x.org]; pdvIds = [a.ref]; userIds.push(x.com); }
    var L = setOf(locs), O = setOf(orgIds), PV = setOf(pdvIds), U = setOf(userIds);
    var myLoc = actorLoc(a), myPartner = (org(a.ref) || {}).partner;
    var sk = a.role === 'pdv' ? [] : scopeKeys(a) || []; var SK = setOf(sk);
    var NK = setOf(notifKeysOf(a));
    R.sig.push(locs, orgIds, pdvIds, userIds, myLoc, myPartner || null, sk, notifKeysOf(a));
    v.orgs = st.orgs.filter(function (o) { return o.id === 'dir' || O(o.id); });
    v.users = st.users.filter(function (u) { return U(u.id); });
    R.colls.pdvs = { f: function (p) { return PV(p.id); } }; // fiche PDV mise à jour à chaque vente : ligne par ligne
    v.contracts = st.contracts.filter(function (c) { return O(c.org) && (a.role !== 'pdv') && c.org !== myPartner; });
    v.attachHist = []; v.stock = {}; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { v[k] = {}; });
    locs.forEach(function (l) { if (st.stock[l]) v.stock[l] = st.stock[l]; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { if (st[k] && st[k][l]) v[k][l] = st[k][l]; }); });
    R.colls.moves = { f: function (m) { return L(m.from) || L(m.to) || PV(m.to); }, m: function (m) {
      if (a.role === 'pdv' && m.to !== a.ref) return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: '—', status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: '—' };
      if (a.role === 'cdi') return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: m.to, status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: m.by, sale: m.sale };
      return m; } };
    if (a.role === 'pdv') R.colls.sales = { f: function (s) { return s.buyer === a.ref; }, m: function (s) { return { id: s.id, ts: s.ts, seller: s.seller, buyer: s.buyer, lines: s.lines.map(function (l) { return { sku: l.sku, units: l.units, price: l.price, total: l.total }; }), amount: s.amount, packs: s.packs, deliv: s.deliv, status: '', reversed: 0, kind: s.kind }; } };
    else if (a.role === 'cdi') R.colls.sales = { f: function (s) { return s.seller === myLoc && s.agent === a.ref; } };
    else R.colls.sales = { f: function (s) { return L(s.seller) || PV(s.buyer) || (a.role === 'commercial' && s.by === a.ref); } };
    if (a.role === 'distributeur' || a.role === 'partenaire') {
      R.colls.comm = { f: function (c) { return c.ben === a.ref; } };
      R.colls.versements = { f: function (x) { return x.org === a.ref; } }; R.colls.payments = { f: function (x) { return x.ben === a.ref; } };
      R.colls.supplies = { f: function (x) { return O(x.org); } }; R.colls.avoirs = { f: function (x) { return x.org === a.ref; } };
      R.colls.orders = { f: function (x) { return x.org === a.ref; } }; }
    else { R.colls.comm = NONE; R.colls.versements = NONE; R.colls.payments = NONE; R.colls.supplies = NONE; R.colls.avoirs = NONE;
      R.colls.orders = a.role === 'pdv' ? { f: function (x) { return x.pdv === a.ref; } } : a.role === 'commercial' ? { f: function (x) { return O(x.org); } } : NONE; }
    // visites (horaires) : commercial = propre activité + réseau rattaché ; structure = propre + ses commerciaux ; commercial externe = individuel
    R.colls.visits = { f: function (x) { return SK(x.by); } };
    sk.forEach(function (k) { if (k.indexOf('org:') < 0 && !U(k)) { var uu = user(k); if (uu) v.users.push(uu); } });
    // module visibilité filtré (21.14) : catalogue complet ; stocks, dotations, déploiements, constats et besoins du périmètre
    var vlocs = sk.map(keyToLoc).filter(Boolean); var VL = setOf(vlocs); var V0 = st.vis || visBlank();
    var visPdv = a.role === 'commercial' ? PV : setOf(st.pdvs.filter(function (p) { return a.role === 'pdv' ? false : p.org === (a.role === 'cdi' ? (user(a.ref) || {}).org : a.ref); }).map(function (p) { return p.id; }));
    var mineOnly = a.role === 'cdi';
    v.vis = { gammes: V0.gammes, types: V0.types, catalog: V0.catalog, stock: {}, ledger: (V0.ledger || []).filter(function (e) { return VL(e.loc); }).slice(-2000),
      dotations: V0.dotations.filter(function (d) { return VL(d.from) || VL(d.to); }),
      deployments: V0.deployments.filter(function (d) { return VL(d.loc); }),
      obs: V0.obs.filter(function (o) { return mineOnly ? o.by === a.ref : visPdv(o.pdv) || SK(o.by); }),
      needs: V0.needs.filter(function (n) { return mineOnly ? n.by === a.ref : visPdv(n.pdv) || SK(n.by); }) };
    if (a.role === 'pdv') { v.vis.dotations = []; v.vis.deployments = []; v.vis.obs = []; v.vis.needs = []; v.vis.ledger = []; }
    vlocs.forEach(function (l) { if (V0.stock[l]) v.vis.stock[l] = V0.stock[l]; });
    // libellés des expéditeurs / destinataires visibles
    v.vis.dotations.forEach(function (d) { [d.from, d.to].forEach(function (l) { if (l.indexOf('com:') === 0 || l.indexOf('cdi:') === 0) { var uu = user(l.slice(4)); if (uu && !v.users.some(function (z) { return z.id === uu.id; })) v.users.push({ id: uu.id, name: uu.name, role: uu.role, org: uu.org, city: uu.city }); }
      if (l.indexOf('org:') === 0 && !v.orgs.some(function (o) { return o.id === l.slice(4); })) { var oo = org(l.slice(4)); if (oo) v.orgs.push({ id: oo.id, type: oo.type, name: oo.name, city: oo.city, com: oo.com, partner: oo.partner }); } }); });
    R.colls.defects = { f: function (d) { return L(d.loc); } };
    R.colls.losses = { f: function (l) { return L(l.loc); } };
    R.colls.alerts = { f: function (al) { return PV(al.target) || L(al.target); } };
    R.colls.notifs = { f: function (n) { return NK(n.to); } };
    v.targets = {}; Object.keys(st.targets).forEach(function (k) { if (k === a.ref || O(k) || U(k)) v.targets[k] = st.targets[k]; });
    R.colls.ledger = { f: function (e) { return L(e.loc); }, tail: 3000 };
    if (a.role === 'commercial') { // « Mes distributeurs / partenaires » (consultation) : nom du portefeuille et des gestionnaires de chaque structure supervisée
      var pfs = {}; v.orgs.forEach(function (o) { if (o.pf) pfs[o.pf] = 1; });
      v.portfolios = (st.portfolios || []).filter(function (p) { return pfs[p.id]; }).map(function (p) { return { id: p.id, name: p.name }; });
      st.users.forEach(function (u) { if (u.role === 'GEST' && u.status !== 'inactif' && pfs[u.pf] && !v.users.some(function (z) { return z.id === u.id; })) v.users.push({ id: u.id, name: u.name, role: u.role, pf: u.pf, phone: u.phone, status: u.status }); }); }
    R.colls.audit = NONE; R.colls.cancelled = NONE; R.colls.anomalies = NONE;
    v.session = {}; v.role = a.role;
    return done();
  } finally { S = prev; if (prev) bindState(prev); }
}

/* =====================================================================================================
   V7.0 — CAHIER DES CHARGES DU 26/11/2026 : sections 19 (rapports), 20 (horaires), 21 (visibilité)
   Toutes les règles ci-dessous sont exécutées par le serveur ; le navigateur n'envoie que des intentions.
   ===================================================================================================== */
var SCHEMA = 74; // sous-version des données (migration additive, sans perte) — 71 : visibilité/horaires ; 72 : portefeuilles des gestionnaires ; 73 : « Directrice Communication », zones de travail, empreintes photo des PDV ; 74 : stock des gestionnaires
var VIS_PHOTO_MSG = "Veuillez prendre une photo du support de visibilité déployé avant de passer à l'étape suivante.";
var VIS_STATES = ['bon', 'moyen', 'dégradé'];
var VF = ['recv', 'avail', 'res', 'out', 'dep', 'lost', 'dmg'];
var VLBL = { recv: 'reçu', avail: 'disponible', res: 'réservé', out: 'affecté', dep: 'déployé', lost: 'perdu', dmg: 'endommagé' };
var NA = 'Non applicable';
function visBlank() {
  return { gammes: ['BBL Energy', 'Turbo', 'BBL Jus', 'Maga Tapé', 'Multimarque'], types: ['Affiche', 'Banderole', 'Kakémono', 'Présentoir', 'Réfrigérateur', 'Parasol', 'Enseigne', 'Autocollant', 'Autre'],
    catalog: [], stock: {}, dotations: [], deployments: [], obs: [], needs: [], ledger: [] };
}
/* migration additive V7.0 → V7.0 détaillée (schéma 71) : ajoute les nouvelles structures, ne modifie ni ne supprime aucune donnée */
function upgrade71(st) {
  if (!st || (st.schema || 0) >= SCHEMA) return st;
  var from = st.schema || 0;
  // schéma 72 : portefeuilles (ajout d'une liste et d'un champ « pf » sur les structures, valeur nulle = non attribué)
  st.portfolios = st.portfolios || []; (st.orgs || []).forEach(function (o) { if (o.type !== 'BBL' && o.pf === undefined) o.pf = null; });
  // schéma 73 : libellé du profil communication (seul le nom de la fiche d'origine est renommé, jamais un nom saisi à la main)
  (st.users || []).forEach(function (u) { if (u.role === 'RCOM' && u.name === 'Responsable Communication') u.name = 'Directrice Communication'; });
  // schéma 74 : chaque gestionnaire a son propre stock (vide au départ : le DCM l'alimente depuis le Dépôt BBL)
  st.stock = st.stock || {}; (st.users || []).forEach(function (u) { if (u.role === 'GEST' && !st.stock['gst:' + u.id]) st.stock['gst:' + u.id] = {}; });
  if (from >= 71) { st.schema = SCHEMA; st.upgradedAt = now(); return st; }
  st.vis = st.vis || visBlank(); var b = visBlank(); Object.keys(b).forEach(function (k) { if (st.vis[k] === undefined) st.vis[k] = b[k]; });
  st.opLog = st.opLog || [];
  st.users = st.users || [];
  [['dg1', 'Directeur Général', 'DG'], ['daf1', 'Directeur Administratif et Financier', 'DAF'], ['rcom1', 'Directrice Communication', 'RCOM']].forEach(function (x) { if (!st.users.some(function (u) { return u.id === x[0]; })) st.users.push({ id: x[0], name: x[1], role: x[2], org: 'dir' }); });
  (st.visits || []).forEach(function (v) { if (v.startTs == null && v.endTs == null && !v.open) v.legacy = true; });
  st.schema = SCHEMA; st.upgradedAt = now();
  return st;
}
var vis = function () { if (!S.vis) S.vis = visBlank(); return S.vis; };
var supItem = function (r) { return vis().catalog.find(function (c) { return c.ref === r; }); };
var supName = function (r) { var c = supItem(r); return c ? c.ref + ' · ' + c.type + ' ' + c.gamme : r; };
function zeroCell() { return { recv: 0, avail: 0, res: 0, out: 0, dep: 0, lost: 0, dmg: 0 }; }
function vsGet(loc, r) { var c = ((vis().stock || {})[loc] || {})[r]; return c || zeroCell(); }
function vsAdd(loc, r, field, d, why, refId) {
  if (!d) return; var V = vis(); V.stock[loc] = V.stock[loc] || {}; var c = V.stock[loc][r] = V.stock[loc][r] || zeroCell();
  c[field] += d; if (c[field] < 0) fail('Quantité insuffisante (' + VLBL[field] + ') : ' + supName(r) + ' chez ' + vlocName(loc) + '. Opération bloquée.');
  V.ledger.push({ ts: now(), loc: loc, ref: r, f: field, d: d, why: why, id: refId, by: who() }); if (V.ledger.length > 40000) V.ledger.splice(0, V.ledger.length - 40000);
}
/* emplacements de supports : central (Directrice Communication), com:<commercial BBL>, org:<partenaire|distributeur>, cdi:<commercial externe> */
function visLocOf(a) { if (!a) return null; if (a.role === 'rcom') return 'central'; if (a.role === 'commercial') return 'com:' + a.ref; if (a.role === 'distributeur' || a.role === 'partenaire') return 'org:' + a.ref; if (a.role === 'cdi') return 'cdi:' + a.ref; return null; }
function vlocName(l) { if (!l) return '—'; if (l === 'central') return 'Stock central (Communication)';
  if (l.indexOf('cdi:') === 0) { var u = user(l.slice(4)); return u ? u.name + ' (commercial · ' + shortName(u.org) + ')' : l; }
  if (l.indexOf('com:') === 0) return uname(l.slice(4)) + ' (commercial BBL)'; if (l.indexOf('org:') === 0) { var o = org(l.slice(4)); return o ? o.name : l; } return l; }
function vlocCity(l) { if (l.indexOf('com:') === 0) return (user(l.slice(4)) || {}).city || null; if (l.indexOf('org:') === 0) return (org(l.slice(4)) || {}).city || null; if (l.indexOf('cdi:') === 0) return (org((user(l.slice(4)) || {}).org) || {}).city || null; return null; }
function visNotifKey(l) { if (l === 'central') return 'rcom'; if (l.indexOf('com:') === 0 || l.indexOf('cdi:') === 0) return l.slice(4); return l; }
function visCanSend(from, to) {
  if (!from || !to || from === to) return false;
  if (from === 'central') { if (to.indexOf('com:') === 0) { var u = user(to.slice(4)); return !!u && u.role === 'COM'; } if (to.indexOf('org:') === 0) { var o = org(to.slice(4)); return !!o && o.type !== 'BBL'; } return false; }
  if (from.indexOf('com:') === 0) return to.indexOf('org:') === 0 && (org(to.slice(4)) || {}).com === from.slice(4);
  if (from.indexOf('org:') === 0) { if (to.indexOf('cdi:') !== 0) return false; var c = user(to.slice(4)); return !!c && c.role === 'CDI' && c.org === from.slice(4); }
  return false;
}
/* identifiant d'acteur terrain (visites, constats) : commercial BBL / externe = identifiant utilisateur ; structure = org:<id> */
function actorKey(a) { return a.role === 'distributeur' || a.role === 'partenaire' ? 'org:' + a.ref : a.ref; }
var actorKeyName = function (k) { if (!k) return '—'; if (k.indexOf('org:') === 0) return shortName(k.slice(4)); var u = user(k); return u ? u.name + (u.role === 'CDI' ? ' (' + shortName(u.org) + ')' : '') : k; };
/* ---------- Reconnaissance d'un PDV déjà enregistré (visite : nouveau ou ancien point de vente ?) ----------
   Quatre indices combinés : téléphone (le plus fiable), position GPS, nom (même avec une faute de frappe), ressemblance de la photo
   (empreinte visuelle 64 bits calculée sur le téléphone, sans service extérieur). « sûr » : rattachement automatique ; « possible » :
   le commercial confirme ; en dessous : nouveau PDV. Le calcul porte sur tous les PDV (y compris ceux d'un autre commercial). */
var PDV_STOP = ['boutique', 'maquis', 'kiosque', 'bar', 'superette', 'station', 'grossiste', 'chez', 'le', 'la', 'les', 'du', 'de', 'des', 'l', 'd', 'et', 'au', 'aux', 'pdv', 'cave', 'depot'];
var normName = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) { return w && PDV_STOP.indexOf(w) < 0; }).join(' '); };
var PDV_KIND = ['boutique', 'maquis', 'kiosque', 'bar', 'superette', 'station', 'grossiste', 'cave', 'depot'];
var typeWord = function (s) { var w = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/); for (var i = 0; i < w.length; i++) if (PDV_KIND.indexOf(w[i]) >= 0) return w[i]; return ''; };
var normTel = function (s) { /* moins de 8 chiffres (numéro masqué ou incomplet) : jamais comparé */ var d = String(s || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-8) : ''; };
function nameSim(a, b) { a = normName(a).replace(/ /g, ''); b = normName(b).replace(/ /g, ''); if (!a || !b) return 0; if (a === b) return 1; if (a.length < 2 || b.length < 2) return 0;
  var bg = function (s) { var m = {}; for (var i = 0; i < s.length - 1; i++) { var k = s.substr(i, 2); m[k] = (m[k] || 0) + 1; } return m; }; var A = bg(a), B = bg(b), inter = 0;
  Object.keys(A).forEach(function (k) { if (B[k]) inter += Math.min(A[k], B[k]); }); return 2 * inter / (a.length - 1 + b.length - 1); }
function hamming16(h1, h2) { if (!/^[0-9a-f]{16}$/.test(h1 || '') || !/^[0-9a-f]{16}$/.test(h2 || '')) return 99; var d = 0;
  for (var i = 0; i < 16; i++) { var x = parseInt(h1[i], 16) ^ parseInt(h2[i], 16); while (x) { d += x & 1; x >>= 1; } } return d; }
function pdvMatch(q) {
  q = q || {}; var tel = normTel(q.tel), lat = q.lat != null && q.lat !== '' ? +q.lat : null, lng = q.lng != null && q.lng !== '' ? +q.lng : null; var hasName = !!normName(q.name);
  return (S.pdvs || []).map(function (p) { var score = 0, why = [], d = null;
    if (tel && normTel(p.phone) === tel) { score += 80; why.push('même téléphone'); }
    if (lat != null && p.lat != null && !p.demoPos) { d = Math.round(haversine(lat, lng, p.lat, p.lng)); if (d <= 30) { score += 35; why.push('à ' + d + ' m'); } else if (d <= 80) { score += 20; why.push('à ' + d + ' m'); } else if (d <= 150) { score += 8; why.push('à ' + d + ' m'); } }
    if (hasName) { var s = nameSim(q.name, p.name); var ta = typeWord(q.name), tb = typeWord(p.name); if (s >= 0.85 && ta && tb && ta !== tb) s = 0.6; // « Bar Le Palmier » ≠ « Maquis Le Palmier »
      if (s >= 0.85) { score += 45; why.push(s === 1 ? 'même nom' : 'nom presque identique'); } else if (s >= 0.6) { score += 20; why.push('nom proche'); } }
    if (q.phash) { var hm = Math.min.apply(null, [99].concat((p.phash || []).map(function (h) { return hamming16(q.phash, h); }))); if (hm <= 6) { score += 30; why.push('photo très ressemblante'); } else if (hm <= 12) { score += 15; why.push('photo ressemblante'); } }
    return { id: p.id, code: p.code, name: p.name, commune: p.commune, city: p.city, com: p.com, org: p.org, d: d, score: score, reasons: why, level: score >= 80 ? 'sûr' : score >= 35 ? 'possible' : null }; })
    .filter(function (c) { return c.level; }).sort(function (x, y) { return y.score - x.score; }).slice(0, 5);
}
function pdvAllowed(a, p) { if (!p) return false; if (a.role === 'commercial') return p.com === a.ref; if (a.role === 'distributeur' || a.role === 'partenaire') return p.org === a.ref; if (a.role === 'cdi') return p.org === (user(a.ref) || {}).org; return false; }
/* périmètre (acteurs terrain visibles) selon la matrice des droits : section 20.06 et 21.14 */
function scopeKeys(a) {
  if (!a) return []; var r = a.role;
  if (r === 'commercial') { var mine = S.orgs.filter(function (o) { return o.com === a.ref; }).map(function (o) { return o.id; });
    return [a.ref].concat(mine.map(function (x) { return 'org:' + x; })).concat(S.users.filter(function (u) { return u.role === 'CDI' && mine.indexOf(u.org) >= 0; }).map(function (u) { return u.id; })); }
  if (r === 'distributeur' || r === 'partenaire') return ['org:' + a.ref].concat(S.users.filter(function (u) { return u.role === 'CDI' && u.org === a.ref; }).map(function (u) { return u.id; }));
  if (r === 'cdi') return [a.ref];
  if (r === 'gest') { var po = pfOrgIds(pfOf(a)); return po.map(function (x) { return 'org:' + x; }).concat(S.users.filter(function (u) { return u.role === 'CDI' && po.indexOf(u.org) >= 0; }).map(function (u) { return u.id; })); }
  if (r === 'manager' || r === 'dg' || r === 'gsenior') return null; // null = national
  return []; // refus par défaut (DAF, Communication, PDV : aucun droit sur les horaires)
}
var keyToLoc = function (k) { if (k.indexOf('org:') === 0) return k; var u = user(k); return u ? (u.role === 'COM' ? 'com:' + k : u.role === 'CDI' ? 'cdi:' + k : null) : null; };
var locToKey = function (l) { return l.indexOf('org:') === 0 ? l : l.indexOf(':') > 0 ? l.slice(l.indexOf(':') + 1) : l; };

/* ---------- constats et besoins ---------- */
function pdvVisState(pid) {
  var L = vis().obs.filter(function (o) { return o.pdv === pid && o.status !== 'annulé'; }); if (!L.length) return { code: 'ne', label: 'Non évalué' };
  var o = L.reduce(function (a, b) { return b.ts > a.ts ? b : a; }); // dernier constat selon la date réelle de visite (pas l'ordre de synchronisation)
  return o.has === 'non' ? { code: 'non', label: 'Aucune visibilité', ts: o.ts, obs: o } : { code: o.state, label: 'Visibilité ' + o.state, ts: o.ts, obs: o };
}
var VIS_COLOR = { bon: '#2e7d32', moyen: '#E5C112', 'dégradé': '#E07B12', non: '#B83227', ne: '#9a9a9a' };
function needOpenQty(n) { return n.status === 'ouvert' || n.status === 'en cours' ? (n.qtyNeed || 0) + (n.qtyReplace || 0) : 0; }
function upsertNeed(pdvRec, need, key, ts) {
  var V = vis(); var type = str(need.type, 40), gamme = str(need.gamme, 40) || '';
  must(V.types.indexOf(type) >= 0, 'Type de support inconnu : ' + type); if (gamme) must(V.gammes.indexOf(gamme) >= 0, 'Gamme inconnue : ' + gamme);
  var qn = intOf(need.qtyNeed || 0), qr = intOf(need.qtyReplace || 0); must(qn >= 0 && qr >= 0 && qn + qr > 0 && qn + qr < 10000, 'Quantités de besoin invalides.');
  var ex = V.needs.find(function (n) { return n.pdv === pdvRec.id && n.type === type && (n.gamme || '') === gamme && (n.status === 'ouvert' || n.status === 'en cours'); });
  if (ex) { // un constat répété met à jour le besoin, il ne s'additionne pas
    ex.hist.push({ ts: now(), by: who(), what: 'Mise à jour terrain : ' + ex.qtyNeed + '+' + ex.qtyReplace + ' → ' + qn + '+' + qr }); ex.qtyNeed = qn; ex.qtyReplace = qr; ex.upd = ts; return ex; }
  var n = { id: ref('BES'), pdv: pdvRec.id, zone: pdvRec.city, commune: pdvRec.commune, type: type, gamme: gamme, qtyNeed: qn, qtyReplace: qr, by: key, resp: pdvRec.com, status: 'ouvert', ts: ts, upd: ts, hist: [{ ts: now(), by: who(), what: 'Besoin créé en visite' }] };
  V.needs.push(n); notify('rcom', 'Besoin terrain en supports', pdvRec.name + ' · ' + type + (gamme ? ' ' + gamme : '') + ' · ' + (qn + qr)); return n;
}
function reduceNeeds(pid, item, qty) {
  vis().needs.filter(function (n) { return n.pdv === pid && n.type === item.type && (!n.gamme || n.gamme === item.gamme) && needOpenQty(n) > 0; }).forEach(function (n) {
    if (qty <= 0) return; var a = Math.min(qty, n.qtyNeed); n.qtyNeed -= a; qty -= a; var b = Math.min(qty, n.qtyReplace); n.qtyReplace -= b; qty -= b;
    n.hist.push({ ts: now(), by: who(), what: 'Installation de ' + (a + b) + ' ' + item.type }); if (needOpenQty(n) === 0) { n.status = 'satisfait'; n.doneTs = now(); } });
}
/* traitement visibilité d'une visite (constat obligatoire, déploiement conditionnel, besoins) */
function visitVisibility(p, a, x, v, ts, gps) {
  var vv = p.vis; if (!vv) return null; var V = vis(); var key = actorKey(a); var out = { obs: null, dep: [], needs: 0, pending: false };
  must(vv.has === 'oui' || vv.has === 'non', 'Indiquez si le PDV dispose de supports de visibilité BBL.');
  var state = vv.has === 'oui' ? vv.state : NA; if (vv.has === 'oui') must(VIS_STATES.indexOf(state) >= 0, 'Indiquez l’état de la visibilité (Bon, Moyen ou Dégradé).');
  must(vv.deployed === 'oui' || vv.deployed === 'non', 'Indiquez si des supports de visibilité ont été déployés lors de cette visite.');
  var items = [];
  if (vv.deployed === 'oui') {
    must(p.depPhotoId || p.depPhoto, VIS_PHOTO_MSG);
    items = (vv.items || []).map(function (it) { var c = supItem(it.ref); must(c, 'Support inconnu : ' + it.ref); var q = intOf(it.qty); must(Number.isInteger(q) && q > 0 && q < 1000, 'Quantité installée invalide.'); return { c: c, q: q }; });
    must(items.length, 'Sélectionnez le support déployé et la quantité installée.');
    must(vv.has === 'oui', 'Après une installation, le constat doit indiquer la présence de visibilité (état après installation).');
  }
  var loc = visLocOf(a);
  items.forEach(function (it) {
    var dep = { id: ref('DEP'), visit: v.id, pdv: x.id, loc: loc, ref: it.c.ref, gamme: it.c.gamme, type: it.c.type, qty: it.q, photoId: p.depPhotoId || null, photoHash: p.depPhotoHash || null, ts: ts, by: key, gps: gps, status: 'validé' };
    if (vsGet(loc, it.c.ref).avail >= it.q) {
      vsAdd(loc, it.c.ref, 'avail', -it.q, 'Déploiement au PDV ' + x.name, dep.id); vsAdd(loc, it.c.ref, 'dep', it.q, 'Déploiement au PDV ' + x.name, dep.id);
      var src = V.dotations.filter(function (d) { return d.to === loc && d.ref === it.c.ref && d.status === 'approuvée'; }).sort(function (m, n) { return m.decTs - n.decTs; })[0]; dep.dot = src ? src.id : null;
      reduceNeeds(x.id, it.c, it.q);
      if (vsGet(loc, it.c.ref).avail === 0) ['rcom', 'dg', 'mgr'].forEach(function (k) { notify(k, 'Rupture de supports', supName(it.c.ref) + ' · ' + vlocName(loc)); });
    } else {
      must(p.offline, 'Stock de supports insuffisant : ' + supName(it.c.ref) + ' (disponible ' + vsGet(loc, it.c.ref).avail + ').');
      dep.status = 'en attente de régularisation'; out.pending = true; // saisie hors connexion conservée, aucun déstockage avant régularisation DCM
      notify('mgr', 'Déploiement à régulariser (stock insuffisant)', x.name + ' · ' + supName(it.c.ref) + ' × ' + it.q); notify('rcom', 'Déploiement à régulariser (stock insuffisant)', x.name + ' · ' + supName(it.c.ref) + ' × ' + it.q);
    }
    V.deployments.push(dep); out.dep.push(dep);
    ['dg', 'mgr', 'rcom'].forEach(function (k) { notify(k, 'Déploiement de supports de visibilité', x.name + ' · ' + it.c.type + ' ' + it.c.gamme + ' × ' + it.q + ' · ' + actorKeyName(key)); });
  });
  var o = { id: ref('OBS'), visit: v.id, pdv: x.id, by: key, ts: ts, has: vv.has, state: state, gps: gps, photoId: p.photoId || null, depPhotoId: items.length ? (p.depPhotoId || null) : null, status: 'valide' };
  V.obs.push(o); out.obs = o;
  (vv.needs || []).filter(function (n) { return n && (intOf(n.qtyNeed || 0) + intOf(n.qtyReplace || 0)) > 0; }).forEach(function (n) { upsertNeed(x, n, key, ts); out.needs++; });
  v.vis = { has: vv.has, state: state, deployed: vv.deployed, dep: out.dep.map(function (d) { return d.id; }) };
  return out;
}

/* ---------- horaires d'activité (section 20) — heure de Côte d'Ivoire = UTC+0 ---------- */
var dayKeyUTC = function (ts) { return new Date(ts).toISOString().slice(0, 10); };
var minOfDay = function (ts) { var d = new Date(ts); return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60; };
function hhmm(min) { if (min == null || isNaN(min)) return '—'; var t = Math.round(min); return String(Math.floor(t / 60)).padStart(2, '0') + 'h' + String(t % 60).padStart(2, '0'); }
var visitStart = function (v) { return v.startTs != null ? v.startTs : v.ts; };
function periodRange(kind, refTs, from, to) {
  var d = new Date(refTs == null ? now() : refTs); var y = d.getUTCFullYear(), m = d.getUTCMonth(), day0 = Date.UTC(y, m, d.getUTCDate());
  if (kind === 'jour') return [day0, day0 + DAY];
  if (kind === 'semaine') { var wd = (d.getUTCDay() + 6) % 7; return [day0 - wd * DAY, day0 + (7 - wd) * DAY]; }
  if (kind === 'mois') return [Date.UTC(y, m, 1), Date.UTC(y, m + 1, 1)];
  if (kind === 'trimestre') { var q = Math.floor(m / 3) * 3; return [Date.UTC(y, q, 1), Date.UTC(y, q + 3, 1)]; }
  if (kind === 'annee') return [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)];
  must(from && to && +to >= +from, 'Période personnalisée invalide.'); var f = new Date(+from), t2 = new Date(+to);
  return [Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()), Date.UTC(t2.getUTCFullYear(), t2.getUTCMonth(), t2.getUTCDate()) + DAY];
}
/* calcul pur : liste de visites → indicateurs journaliers et moyennes (aucune heure fictive, amplitude ≠ temps de travail) */
function hoursOf(visits, from, to) {
  var days = {};
  visits.forEach(function (v) { var s = visitStart(v); if (s == null || s < from || s >= to) return; var k = dayKeyUTC(s);
    var d = days[k] = days[k] || { day: k, n: 0, start: null, end: null, open: 0, legacy: 0, ids: {} }; if (d.ids[v.id]) return; d.ids[v.id] = 1; // pas de double comptage
    d.n++; if (d.start == null || s < d.start) d.start = s;
    if (v.endTs != null) { if (d.end == null || v.endTs > d.end) d.end = v.endTs; } else if (v.legacy) d.legacy++; else d.open++; });
  var list = Object.keys(days).sort().map(function (k) { var d = days[k]; delete d.ids;
    d.missingEnd = d.open > 0; d.amp = d.end != null && !d.open && !d.legacy && d.end >= d.start ? (d.end - d.start) / 60000 : null;
    d.prod = d.amp ? Math.round(d.n / (d.amp / 60) * 100) / 100 : null; d.startMin = minOfDay(d.start); d.endMin = d.end != null ? minOfDay(d.end) : null; return d; });
  var avg = function (arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : null; };
  var withEnd = list.filter(function (d) { return d.endMin != null; }), withAmp = list.filter(function (d) { return d.amp != null; });
  var ampH = withAmp.reduce(function (a, d) { return a + d.amp / 60; }, 0), nAmp = withAmp.reduce(function (a, d) { return a + d.n; }, 0);
  return { days: list, nDays: list.length, visits: list.reduce(function (a, d) { return a + d.n; }, 0),
    firstStart: list.length ? Math.min.apply(null, list.map(function (d) { return d.startMin; })) : null, lastEnd: withEnd.length ? Math.max.apply(null, withEnd.map(function (d) { return d.endMin; })) : null,
    avgStart: avg(list.map(function (d) { return d.startMin; })), avgEnd: avg(withEnd.map(function (d) { return d.endMin; })), avgAmp: avg(withAmp.map(function (d) { return d.amp; })),
    prod: ampH > 0 ? Math.round(nAmp / ampH * 100) / 100 : null, missingDays: list.filter(function (d) { return d.missingEnd; }).length, legacyDays: list.filter(function (d) { return d.legacy; }).length, ampDays: withAmp.length,
    empty: !list.length, emptyLabel: 'Aucune activité terrain enregistrée' };
}
/* tableau par acteur : activité personnelle distincte, consolidation de structure sans doublon */
function hoursTable(keys, from, to) {
  var byKey = {}; S.visits.forEach(function (v) { (byKey[v.by] = byKey[v.by] || []).push(v); });
  var rows = keys.map(function (k) { return { key: k, name: actorKeyName(k), h: hoursOf(byKey[k] || [], from, to) }; });
  var orgRows = keys.filter(function (k) { return k.indexOf('org:') === 0; }).map(function (k) { var oid = k.slice(4); var team = S.users.filter(function (u) { return u.role === 'CDI' && u.org === oid; }).map(function (u) { return u.id; });
    var all = (byKey[k] || []).slice(); team.forEach(function (t2) { all = all.concat(byKey[t2] || []); });
    return { key: k + '+', name: shortName(oid) + ' — structure + équipe (consolidé)', h: hoursOf(all, from, to), consolidated: true }; });
  return rows.concat(orgRows);
}

/* ---------- indicateurs de visibilité (section 21.13) ---------- */
function visKpis(o) {
  o = o || {}; var V = vis(); var pdvs = o.pdvs || S.pdvs; var pset = {}; pdvs.forEach(function (p) { pset[p.id] = 1; });
  var from = o.from || 0, to = o.to || now() + DAY; var locs = o.locs; var inLoc = function (l) { return !locs || locs.indexOf(l) >= 0; };
  var st = { bon: 0, moyen: 0, 'dégradé': 0, non: 0, ne: 0 }; pdvs.forEach(function (p) { st[pdvVisState(p.id).code]++; });
  var evaluated = pdvs.length - st.ne, withVis = st.bon + st.moyen + st['dégradé'];
  var deps = V.deployments.filter(function (d) { return d.status === 'validé' && pset[d.pdv] && d.ts >= from && d.ts < to && (!o.gamme || d.gamme === o.gamme) && (!o.type || d.type === o.type); });
  var firstDep = {}; V.deployments.filter(function (d) { return d.status === 'validé'; }).forEach(function (d) { if (!firstDep[d.pdv] || d.ts < firstDep[d.pdv]) firstDep[d.pdv] = d.ts; });
  var priorYes = function (pid) { return V.obs.some(function (ob) { return ob.pdv === pid && ob.has === 'oui' && ob.ts < from && !(ob.depPhotoId); }); };
  var branded = Object.keys(firstDep).filter(function (pid) { return pset[pid] && firstDep[pid] >= from && firstDep[pid] < to && !priorYes(pid); }).length;
  var needs = V.needs.filter(function (n) { return pset[n.pdv] && needOpenQty(n) > 0 && (!o.type || n.type === o.type) && (!o.gamme || !n.gamme || n.gamme === o.gamme); });
  var refOk = function (r) { var c = supItem(r); return c && (!o.gamme || c.gamme === o.gamme) && (!o.type || c.type === o.type); };
  // quantités reçues : dotations approuvées entrant dans le périmètre depuis l'extérieur (pas de double comptage des affectations internes)
  var recvQ = V.dotations.filter(function (d) { return d.status === 'approuvée' && inLoc(d.to) && (locs ? locs.indexOf(d.from) < 0 : d.from === 'central') && refOk(d.ref) && d.decTs >= from && d.decTs < to; }).reduce(function (a, d) { return a + d.qty; }, 0);
  var depQ = V.deployments.filter(function (d) { return d.status === 'validé' && d.dot && inLoc(d.loc) && refOk(d.ref) && d.ts >= from && d.ts < to; }).reduce(function (a, d) { return a + d.qty; }, 0);
  var stockLocs = Object.keys(V.stock).filter(function (l) { return l !== 'central' && inLoc(l); }); var avail = 0, rupt = [];
  stockLocs.forEach(function (l) { Object.keys(V.stock[l]).forEach(function (r) { if (!refOk(r)) return; var c = V.stock[l][r]; avail += c.avail; if (c.recv > 0 && c.avail === 0) rupt.push({ loc: l, ref: r }); }); });
  var central = !locs ? Object.keys(V.stock.central || {}).filter(refOk).reduce(function (a, r) { var c = V.stock.central[r]; if (c.recv > 0 && c.avail === 0) rupt.push({ loc: 'central', ref: r }); return a + c.avail; }, 0) : 0;
  var pend = V.dotations.filter(function (d) { return d.status === 'en attente' && (inLoc(d.to) || inLoc(d.from)) && refOk(d.ref); });
  return { pdvs: pdvs.length, evaluated: evaluated, withVis: withVis, noVis: st.non, byState: st, notEvaluated: st.ne, branded: branded, needsOpen: needs.length, needsQty: needs.reduce(function (a, n) { return a + needOpenQty(n); }, 0),
    received: recvQ, deployed: deps.reduce(function (a, d) { return a + d.qty; }, 0), deployedImputed: depQ, available: avail, central: central, ruptures: rupt, pending: pend.length, pendingLate: pend.filter(function (d) { return now() - d.ts >= 7 * DAY; }).length,
    coverage: evaluated ? Math.round(withVis / evaluated * 1000) / 10 : null, evaluatedShare: pdvs.length ? Math.round(evaluated / pdvs.length * 1000) / 10 : null,
    deployRate: recvQ ? Math.round(depQ / recvQ * 1000) / 10 : null };
}
/* proposition de commande (21.11) : besoins ouverts − stocks mobilisables − dotations en cours, par zone/gamme/type ; jamais de commande automatique */
function visOrderProposal() {
  var V = vis(); var rows = {}; var keyOf = function (z, g, t) { return z + '|' + g + '|' + t; };
  var row = function (z, g, t) { var k = keyOf(z, g, t); return rows[k] = rows[k] || { zone: z, gamme: g, type: t, need: 0, field: 0, pending: 0 }; };
  V.needs.forEach(function (n) { var q = needOpenQty(n); if (q > 0) row(n.zone || '—', n.gamme || 'Toutes gammes', n.type).need += q; });
  Object.keys(V.stock).forEach(function (l) { if (l === 'central') return; var z = vlocCity(l) || '—'; Object.keys(V.stock[l]).forEach(function (r) { var c = supItem(r); if (!c || !V.stock[l][r].avail) return;
    var k1 = rows[keyOf(z, c.gamme, c.type)] ? row(z, c.gamme, c.type) : rows[keyOf(z, 'Toutes gammes', c.type)] ? row(z, 'Toutes gammes', c.type) : null; if (k1) k1.field += V.stock[l][r].avail; }); });
  V.dotations.filter(function (d) { return d.status === 'en attente'; }).forEach(function (d) { var z = vlocCity(d.to) || '—'; var k1 = rows[keyOf(z, d.gamme, d.type)] || rows[keyOf(z, 'Toutes gammes', d.type)]; if (k1) k1.pending += d.qty; });
  var list = Object.keys(rows).map(function (k) { var r = rows[k]; r.toCover = Math.max(0, r.need - r.field - r.pending); return r; }).sort(function (a, b) { return (a.zone + a.gamme + a.type).localeCompare(b.zone + b.gamme + b.type); });
  var nat = {}; list.forEach(function (r) { var k = r.gamme + '|' + r.type; nat[k] = nat[k] || { gamme: r.gamme, type: r.type, toCover: 0, central: 0 }; nat[k].toCover += r.toCover; });
  Object.keys(V.stock.central || {}).forEach(function (r) { var c = supItem(r); if (!c) return; [c.gamme + '|' + c.type, 'Toutes gammes|' + c.type].forEach(function (k) { if (nat[k]) nat[k].central += V.stock.central[r].avail; }); });
  var natList = Object.keys(nat).map(function (k) { var n = nat[k]; n.toOrder = Math.max(0, n.toCover - n.central); return n; });
  return { rows: list, national: natList };
}

/* ---------- commandes V7.0 (ajoutées au registre des commandes) ---------- */
function needVisLoc(a) { var l = visLocOf(a); must(l, 'Action non autorisée pour votre profil.'); return l; }
var dotById = function (id) { var d = vis().dotations.find(function (x) { return x.id === id; }); must(d, 'Dotation introuvable (elle a peut-être été traitée par un autre utilisateur).'); return d; };
function dotNotify(d, title, extra, alsoSender) {
  var keys = ['dg', 'mgr', 'rcom', visNotifKey(d.to)]; if (alsoSender) keys.push(visNotifKey(d.from));
  keys.filter(function (k, i, arr) { return arr.indexOf(k) === i; }).forEach(function (k) { notify(k, title, d.id + ' · ' + supName(d.ref) + ' × ' + d.qty + ' · ' + vlocName(d.from) + ' → ' + vlocName(d.to) + (extra ? ' · ' + extra : '')); });
}
Object.assign(CMD, {
  /* catalogue des supports : administration DCM (21.05) */
  visCatalogSave: function (p, a) { needRole(a, ['manager']); var V = vis(); var name = str(p.name, 80); must(name, 'Désignation obligatoire.'); must(V.types.indexOf(p.type) >= 0, 'Type de support invalide.'); must(V.gammes.indexOf(p.gamme) >= 0, 'Gamme invalide.');
    var unit = str(p.unit, 20) || 'pièce'; var status = p.status === 'inactif' ? 'inactif' : 'actif';
    if (p.ref) { var c = supItem(p.ref); must(c, 'Référence inconnue.'); var used = V.dotations.some(function (d) { return d.ref === c.ref; }); if (used) must(c.gamme === p.gamme && c.type === p.type, 'Gamme et type non modifiables : la référence a déjà été dotée (créez une nouvelle référence).');
      c.name = name; c.unit = unit; c.status = status; c.type = p.type; c.gamme = p.gamme; audit('Support ' + c.ref + ' modifié'); return { id: c.ref, msg: 'Référence ' + c.ref + ' mise à jour' }; }
    var n = V.catalog.length + 1; var r = 'SUP-' + String(n).padStart(4, '0'); while (supItem(r)) { n++; r = 'SUP-' + String(n).padStart(4, '0'); }
    V.catalog.push({ ref: r, name: name, type: p.type, unit: unit, gamme: p.gamme, status: status, created: now() }); audit('Support ' + r + ' créé (' + p.type + ' · ' + p.gamme + ')'); return { id: r, msg: 'Référence ' + r + ' créée' }; },
  visParamAdd: function (p, a) { needRole(a, ['manager']); var V = vis(); var kind = p.kind === 'type' ? 'types' : 'gammes'; var v = str(p.value, 40); must(v, 'Libellé obligatoire.'); must(V[kind].indexOf(v) < 0, 'Déjà présent.'); V[kind].push(v); audit((kind === 'types' ? 'Type de support' : 'Gamme') + ' ajouté : ' + v); return { msg: v + ' ajouté' }; },
  /* entrée au stock central (Directrice Communication) */
  visEntry: function (p, a) { needRole(a, ['rcom']); var c = supItem(p.ref); must(c && c.status === 'actif', 'Référence inconnue ou inactive.'); var q = intOf(p.qty); must(Number.isInteger(q) && q > 0 && q < 1e6, 'Quantité invalide.'); must(str(p.docRef), 'Référence du bon de réception obligatoire.');
    var id = ref('ENT'); vsAdd('central', c.ref, 'recv', q, 'Réception fournisseur ' + str(p.docRef, 60), id); vsAdd('central', c.ref, 'avail', q, 'Réception fournisseur ' + str(p.docRef, 60), id);
    audit('Entrée de supports ' + id + ' : ' + supName(c.ref) + ' × ' + q + ' (BL ' + str(p.docRef, 60) + ')'); return { id: id, msg: q + ' ' + c.unit + '(s) reçus au stock central' }; },
  /* dotation / affectation : réservée chez l'expéditeur, aucun crédit avant approbation du bénéficiaire */
  visDotCreate: function (p, a) { needRole(a, ['rcom', 'commercial', 'distributeur', 'partenaire']); var from = needVisLoc(a); var to = String(p.to || '');
    must(visCanSend(from, to), 'Transfert hors périmètre : ce bénéficiaire n’est pas rattaché à votre circuit de dotation.');
    var c = supItem(p.ref); must(c && c.status === 'actif', 'Support inconnu ou inactif.'); var q = intOf(p.qty); must(Number.isInteger(q) && q > 0 && q < 1e6, 'Quantité invalide.');
    must(vsGet(from, c.ref).avail >= q, 'Stock de supports insuffisant : ' + supName(c.ref) + ' (disponible ' + vsGet(from, c.ref).avail + ').');
    var parent = vis().dotations.filter(function (d) { return d.to === from && d.ref === c.ref && d.status === 'approuvée'; }).sort(function (x, y) { return y.decTs - x.decTs; })[0];
    var d = { id: ref('DOT'), ref: c.ref, gamme: c.gamme, type: c.type, qty: q, from: from, to: to, ts: now(), by: who(), status: 'en attente', shipped: !!p.shipped, note: str(p.note, 200), parent: parent ? parent.id : null };
    vsAdd(from, c.ref, 'avail', -q, 'Réservation dotation ' + d.id, d.id); vsAdd(from, c.ref, 'res', q, 'Réservation dotation ' + d.id, d.id);
    vis().dotations.push(d); dotNotify(d, from === 'central' ? 'Nouvelle dotation de supports' : 'Nouvelle affectation de supports', 'à approuver par le bénéficiaire');
    audit('Dotation ' + d.id + ' : ' + supName(c.ref) + ' × ' + q + ' → ' + vlocName(to)); return { id: d.id, msg: 'Dotation ' + d.id + ' envoyée : en attente d’approbation du bénéficiaire (quantité réservée)' }; },
  visDotShip: function (p, a) { var d = dotById(p.id); must(visLocOf(a) === d.from, 'Seul l’expéditeur peut déclarer l’expédition.'); must(d.status === 'en attente' && !d.shipped, 'Expédition déjà déclarée ou dotation traitée.'); d.shipped = true; d.shipTs = now(); audit('Dotation ' + d.id + ' expédiée physiquement'); return { msg: 'Expédition physique enregistrée' }; },
  visDotDecide: function (p, a) { var d = dotById(p.id); must(visLocOf(a) === d.to, 'Seul le bénéficiaire peut approuver ou rejeter cette dotation.');
    must(d.status === 'en attente', 'Cette dotation a déjà été traitée (statut : ' + d.status + ').');
    if (p.decision === 'approve') { vsAdd(d.from, d.ref, 'res', -d.qty, 'Dotation approuvée ' + d.id, d.id); vsAdd(d.from, d.ref, 'out', d.qty, 'Dotation approuvée ' + d.id, d.id);
      vsAdd(d.to, d.ref, 'recv', d.qty, 'Dotation approuvée ' + d.id, d.id); vsAdd(d.to, d.ref, 'avail', d.qty, 'Dotation approuvée ' + d.id, d.id);
      d.status = 'approuvée'; d.decTs = now(); d.decBy = who(); dotNotify(d, 'Dotation approuvée', null, true); audit('Dotation ' + d.id + ' approuvée par ' + who()); return { msg: 'Réception approuvée : ' + d.qty + ' support(s) crédité(s) à votre stock' }; }
    must(p.decision === 'reject', 'Décision invalide.'); var why = str(p.reason, 300); must(why, 'Le motif du rejet est obligatoire.');
    d.reason = why; d.decTs = now(); d.decBy = who();
    if (d.shipped) { d.status = 'rejetée — retour à régulariser'; } // les supports expédiés restent réservés jusqu'au retour physique
    else { vsAdd(d.from, d.ref, 'res', -d.qty, 'Dotation rejetée ' + d.id, d.id); vsAdd(d.from, d.ref, 'avail', d.qty, 'Dotation rejetée ' + d.id, d.id); d.status = 'rejetée'; }
    dotNotify(d, 'Dotation rejetée', 'motif : ' + why, true); audit('Dotation ' + d.id + ' rejetée : ' + why); return { msg: 'Dotation rejetée — expéditeur et Directrice Communication informés' + (d.shipped ? ' (retour physique à régulariser)' : '') }; },
  visDotReturn: function (p, a) { var d = dotById(p.id); must(visLocOf(a) === d.from || a.role === 'rcom', 'Seul l’expéditeur ou la Directrice Communication peut régulariser le retour.');
    must(d.status === 'rejetée — retour à régulariser', 'Aucun retour à régulariser pour cette dotation.'); var got = intOf(p.received); must(Number.isInteger(got) && got >= 0 && got <= d.qty, 'Quantité retournée invalide (0 à ' + d.qty + ').');
    vsAdd(d.from, d.ref, 'res', -d.qty, 'Retour régularisé ' + d.id, d.id); if (got) vsAdd(d.from, d.ref, 'avail', got, 'Retour régularisé ' + d.id, d.id); if (d.qty - got) vsAdd(d.from, d.ref, 'lost', d.qty - got, 'Retour incomplet ' + d.id, d.id);
    d.status = 'rejetée — retour régularisé'; d.returned = got; d.retTs = now(); dotNotify(d, 'Retour de supports régularisé', got + ' retourné(s)', true); audit('Retour ' + d.id + ' régularisé : ' + got + '/' + d.qty); return { msg: 'Retour régularisé : ' + got + ' remis en disponible' + (d.qty - got ? ', ' + (d.qty - got) + ' en perte' : '') }; },
  visDotCancel: function (p, a) { var d = dotById(p.id); must(visLocOf(a) === d.from, 'Seul l’expéditeur peut annuler.'); must(d.status === 'en attente' && !d.shipped, 'Annulation impossible (dotation traitée ou déjà expédiée).');
    vsAdd(d.from, d.ref, 'res', -d.qty, 'Dotation annulée ' + d.id, d.id); vsAdd(d.from, d.ref, 'avail', d.qty, 'Dotation annulée ' + d.id, d.id); d.status = 'annulée'; d.decTs = now(); dotNotify(d, 'Dotation annulée', null, false); audit('Dotation ' + d.id + ' annulée'); return { msg: 'Dotation annulée, réservation libérée' }; },
  visLoss: function (p, a) { var loc = needVisLoc(a); var c = supItem(p.ref); must(c, 'Support inconnu.'); var q = intOf(p.qty); must(Number.isInteger(q) && q > 0, 'Quantité invalide.'); must(p.kind === 'lost' || p.kind === 'dmg', 'Nature invalide.'); var why = str(p.reason, 200); must(why, 'Motif obligatoire.');
    var id = ref('PER'); vsAdd(loc, c.ref, 'avail', -q, (p.kind === 'lost' ? 'Perte' : 'Dommage') + ' : ' + why, id); vsAdd(loc, c.ref, p.kind, q, (p.kind === 'lost' ? 'Perte' : 'Dommage') + ' : ' + why, id);
    notify('rcom', p.kind === 'lost' ? 'Supports perdus' : 'Supports endommagés', supName(c.ref) + ' × ' + q + ' · ' + vlocName(loc)); audit((p.kind === 'lost' ? 'Perte' : 'Dommage') + ' de supports ' + id + ' : ' + supName(c.ref) + ' × ' + q); return { msg: 'Déclaration enregistrée' }; },
  visNeedUpdate: function (p, a) { needRole(a, ['rcom', 'manager']); var n = vis().needs.find(function (x) { return x.id === p.id; }); must(n, 'Besoin introuvable.'); var why = str(p.reason, 200); must(why, 'Motif de la correction obligatoire.');
    must(['ouvert', 'en cours', 'satisfait', 'annulé'].indexOf(p.status) >= 0, 'Statut invalide.'); var old = n.status + ' ' + n.qtyNeed + '+' + n.qtyReplace;
    if (p.qtyNeed !== undefined && p.qtyNeed !== '') { var qn = intOf(p.qtyNeed); must(qn >= 0, 'Quantité invalide.'); n.qtyNeed = qn; } if (p.qtyReplace !== undefined && p.qtyReplace !== '') { var qr = intOf(p.qtyReplace); must(qr >= 0, 'Quantité invalide.'); n.qtyReplace = qr; }
    n.status = p.status; n.upd = now(); n.hist.push({ ts: now(), by: who(), what: 'Correction : ' + old + ' → ' + n.status + ' ' + n.qtyNeed + '+' + n.qtyReplace + ' (' + why + ')' }); audit('Besoin ' + n.id + ' corrigé : ' + why); return { msg: 'Besoin mis à jour' }; },
  /* régularisation DCM d'un déploiement saisi hors connexion sans stock suffisant (21.16) */
  visDepResolve: function (p, a) { needRole(a, ['manager']); var d = vis().deployments.find(function (x) { return x.id === p.id; }); must(d && d.status === 'en attente de régularisation', 'Déploiement déjà régularisé.');
    if (p.decision === 'valider') { must(vsGet(d.loc, d.ref).avail >= d.qty, 'Stock toujours insuffisant chez ' + vlocName(d.loc) + ' : approvisionnez d’abord ce détenteur.');
      vsAdd(d.loc, d.ref, 'avail', -d.qty, 'Déploiement régularisé ' + d.id, d.id); vsAdd(d.loc, d.ref, 'dep', d.qty, 'Déploiement régularisé ' + d.id, d.id);
      var src = vis().dotations.filter(function (x) { return x.to === d.loc && x.ref === d.ref && x.status === 'approuvée'; })[0]; d.dot = src ? src.id : null; d.status = 'validé'; reduceNeeds(d.pdv, supItem(d.ref) || d, d.qty); }
    else { must(str(p.reason), 'Motif obligatoire.'); d.status = 'rejeté'; d.reason = str(p.reason, 200); }
    d.resTs = now(); d.resBy = who(); ['rcom', visNotifKey(d.loc)].forEach(function (k) { notify(k, 'Déploiement ' + (d.status === 'validé' ? 'régularisé' : 'rejeté'), d.id + ' · ' + supName(d.ref) + ' × ' + d.qty); }); audit('Déploiement ' + d.id + ' : ' + d.status); return { msg: 'Déploiement ' + d.status }; },
  /* tâche planifiée : dotations sans réponse depuis 7 jours calendaires → alerte, jamais d'accord automatique */
  visReminders: function (p, a) { needRole(a, ['system', 'manager']); var n = 0;
    vis().dotations.filter(function (d) { return d.status === 'en attente' && now() - d.ts >= 7 * DAY && !d.alert7; }).forEach(function (d) { d.alert7 = now(); n++;
      ['rcom', 'dg', 'mgr', visNotifKey(d.to)].forEach(function (k) { notify(k, 'Dotation sans réponse depuis 7 jours', d.id + ' · ' + vlocName(d.to) + ' · ' + supName(d.ref) + ' × ' + d.qty + ' · ancienneté ' + Math.floor((now() - d.ts) / DAY) + ' j'); }); });
    return { quiet: true, alerts: n }; },
  /* notification interne émise par le serveur (diffusion des rapports) */
  sysNotify: function (p, a) { needRole(a, ['system']); (p.to || []).filter(function (k, i, arr) { return k && arr.indexOf(k) === i; }).forEach(function (k) { notify(k, str(p.title, 120), str(p.body, 300)); }); return { quiet: true }; },
  /* début de visite (section 20.02) : heure réelle conservée, même hors connexion */
  visitStart: function (p, a) { needRole(a, ['commercial', 'distributeur', 'partenaire', 'cdi']); var x = pdv(p.pdv); must(pdvAllowed(a, x), 'PDV hors de votre portefeuille.');
    var vid = String(p.vid || ''); must(/^VIS-[A-Z0-9-]{4,40}$/.test(vid), 'Identifiant de visite invalide.');
    var ex = S.visits.find(function (v) { return v.id === vid; }); if (ex) return { id: vid, msg: 'Visite déjà démarrée', dup: true };
    var ts = realTs(p.startTs); var v = { id: vid, pdv: x.id, by: actorKey(a), ts: ts.ts, startTs: ts.ts, endTs: null, open: true, status: 'en cours', flags: ts.flag ? [ts.flag] : [], gps: p.gps || null, offline: !!p.offline, result: 'Visite non terminée', avail: {} };
    S.visits.push(v); x.lastVisit = Math.max(x.lastVisit || 0, ts.ts); return { id: vid, msg: 'Visite démarrée à ' + hhmm(minOfDay(ts.ts)) }; }
});
/* horodatage réel transmis par le téléphone : conservé s'il est plausible (≤ 30 jours, pas dans le futur) */
function realTs(v) { var t = +v; if (t && t <= now() + 5 * 60000 && t >= now() - 30 * DAY) return { ts: t }; return { ts: now(), flag: v ? 'horodatage incohérent (heure du serveur utilisée)' : null }; }

/* ---------- données des rapports intelligents (section 19) : agrégats vérifiés, jamais inventés ---------- */
function rptScope(scope) {
  var k = scope.kind, id = scope.id; var pdvs, orgIds, keys, label;
  if (k === 'zone') { pdvs = S.pdvs.filter(function (p) { return p.city === id; }); orgIds = S.orgs.filter(function (o) { return o.type !== 'BBL' && o.city === id; }).map(function (o) { return o.id; }); label = 'Zone ' + id;
    keys = S.users.filter(function (u) { return u.role === 'COM' && u.city === id; }).map(function (u) { return u.id; }).concat(orgIds.map(function (x) { return 'org:' + x; })).concat(S.users.filter(function (u) { return u.role === 'CDI' && orgIds.indexOf(u.org) >= 0; }).map(function (u) { return u.id; })); }
  else if (k === 'portfolio') { var pfo = pfById(id) || { name: id }; orgIds = pfOrgIds(id); pdvs = S.pdvs.filter(function (p) { return orgIds.indexOf(p.org) >= 0; }); label = 'Portefeuille ' + pfo.name;
    keys = orgIds.map(function (x) { return 'org:' + x; }).concat(S.users.filter(function (u) { return u.role === 'CDI' && orgIds.indexOf(u.org) >= 0; }).map(function (u) { return u.id; })); }
  else if (k === 'partner' || k === 'distributor') { var o = org(id) || { name: id }; pdvs = S.pdvs.filter(function (p) { return p.org === id; }); orgIds = [id]; label = (k === 'partner' ? 'Partenaire ' : 'Distributeur ') + o.name;
    keys = ['org:' + id].concat(S.users.filter(function (u) { return u.role === 'CDI' && u.org === id; }).map(function (u) { return u.id; })); }
  else { pdvs = S.pdvs; orgIds = ACTORS().map(function (o) { return o.id; }); label = k === 'rcom' ? 'Visibilité commerciale — national' : 'National';
    keys = COMS().map(function (u) { return u.id; }).concat(orgIds.map(function (x) { return 'org:' + x; })).concat(S.users.filter(function (u) { return u.role === 'CDI'; }).map(function (u) { return u.id; })); }
  var pset = {}; pdvs.forEach(function (p) { pset[p.id] = 1; }); var kset = {}; keys.forEach(function (x) { kset[x] = 1; });
  var locs = keys.map(keyToLoc).filter(Boolean);
  return { label: label, pdvs: pdvs, pset: pset, orgIds: orgIds, keys: keys, kset: kset, locs: locs,
    sale: function (s) { return k === 'national' || k === 'rcom' ? true : k === 'zone' ? !!pset[s.buyer] : k === 'portfolio' ? orgIds.indexOf(s.seller.slice(4)) >= 0 || !!pset[s.buyer] : s.seller === 'org:' + id; },
    visit: function (v) { return k === 'national' || k === 'rcom' ? true : (k === 'zone' ? !!pset[v.pdv] : !!kset[v.by] || !!pset[v.pdv]); } };
}
var rnd1 = function (x) { return Math.round(x * 10) / 10; };
var pcf = function (x) { return String(x).replace('.', ','); }; // décimales à la française
function reportData(spec, ctx) {
  ctx = ctx || {}; var t = ctx.now || now(); var from = spec.from, to = spec.to, len = to - from; var sc = rptScope(spec.scope); var kind = spec.scope.kind;
  var inP = function (ts, a, b) { return ts >= a && ts < b; };
  var salesP = function (a, b) { return S.sales.filter(function (s) { return inP(s.ts, a, b) && sc.sale(s); }); };
  var cur = salesP(from, to), prev = salesP(from - len, from);
  var sum = function (L, f) { return L.reduce(function (x, s) { return x + f(s); }, 0); };
  var validated = function (s) { return s.deliv === 'livrée' || s.deliv === 'livrée avec écart'; };
  var caDecl = sum(cur, function (s) { return s.amount; }), caVal = sum(cur.filter(validated), function (s) { return s.amount; }), caPrev = sum(prev.filter(validated), function (s) { return s.amount; });
  var vol = {}; cur.forEach(function (s) { s.lines.forEach(function (l) { vol[l.sku] = (vol[l.sku] || 0) + l.units / P(l.sku).upp; }); });
  var orgSet = {}; sc.orgIds.forEach(function (x) { orgSet[x] = 1; });
  var enc = cashVers().filter(function (v) { return inP(v.confTs || v.ts, from, to) && (kind === 'national' || orgSet[v.org]); }).reduce(function (a, v) { return a + v.amount; }, 0);
  var due = sc.orgIds.reduce(function (a, o) { return a + dueOf(o); }, 0), overdue = sc.orgIds.reduce(function (a, o) { return a + overdueOf(o); }, 0);
  var stale = S.sales.filter(function (s) { return sc.sale(s) && s.deliv === 'en attente de validation' && t - s.ts > 10 * DAY; });
  var commGen = S.comm.filter(function (c) { return inP(c.ts, from, to) && orgSet[c.ben]; }).reduce(function (a, c) { return a + c.amount; }, 0);
  var commUnpaid = S.comm.filter(function (c) { return orgSet[c.ben] && c.state !== 'réglée'; }).reduce(function (a, c) { return a + c.amount; }, 0);
  // objectif prorata de la période (objectifs CA : 30 jours pour les structures, mensuel pour les commerciaux)
  var days = len / DAY; var tgt = null;
  if (kind === 'partner' || kind === 'distributor') { var tt = S.targets[spec.scope.id]; if (tt && tt.ca) tgt = tt.ca * days / 30; }
  else if (kind === 'portfolio') { var s1 = sc.orgIds.reduce(function (a, o) { return a + ((S.targets[o] || {}).ca || 0); }, 0); if (s1) tgt = s1 * days / 30; }
  else if (kind === 'national' || kind === 'zone') { var cs = kind === 'zone' ? S.users.filter(function (u) { return u.role === 'COM' && u.city === spec.scope.id; }) : COMS(); var s0 = cs.reduce(function (a, u) { return a + ((S.targets[u.id] || {}).ca || 0); }, 0); if (s0) tgt = s0 * days / 30; }
  var visits = S.visits.filter(function (v) { return inP(visitStart(v), from, to) && sc.visit(v); });
  var vSale = visits.filter(function (v) { return v.sale || ['Vente réalisée', 'Commande prise'].indexOf(v.result) >= 0; }).length;
  var uniq = {}; visits.forEach(function (v) { uniq[v.pdv] = 1; });
  var newPdv = sc.pdvs.filter(function (p) { return inP(p.created, from, to); }).length, firstBuy = sc.pdvs.filter(function (p) { return p.firstSale && inP(p.firstSale, from, to); }).length;
  var rupt = S.alerts.filter(function (al) { return al.status !== 'résolue' && (sc.pset[al.target] || (al.target.indexOf('org:') === 0 && orgSet[al.target.slice(4)])); });
  var toCheck = visits.filter(function (v) { return v.status === 'à vérifier'; }).length;
  var hrs = hoursOf(visits, from, to);
  var vk = visKpis({ pdvs: sc.pdvs, from: from, to: to, locs: kind === 'national' || kind === 'rcom' ? null : sc.locs });
  // couverture des données : dernière synchronisation par acteur (fournie par le serveur)
  var sync = ctx.sync || {}; var lastData = ctx.lastData || null;
  var missing = sc.keys.map(function (k2) { var nv = visits.filter(function (v) { return v.by === k2; }).length; var ls = sync[k2]; var info = [];
    if (!nv && (k2.indexOf('org:') !== 0 || S.visits.some(function (v) { return v.by === k2; }))) info.push('aucune visite enregistrée sur la période');
    if (ctx.sync && (!ls || t - ls > 48 * HOUR)) info.push(ls ? 'pas de synchronisation depuis ' + Math.floor((t - ls) / HOUR) + ' h' : 'aucune connexion enregistrée');
    return info.length ? { who: actorKeyName(k2), what: info.join(' · ') } : null; }).filter(Boolean);
  var R = { spec: spec, scopeLabel: sc.label, generated: t, lastData: lastData,
    k: { caDecl: caDecl, caVal: caVal, caPrev: caPrev, evo: caPrev ? rnd1((caVal - caPrev) / caPrev * 100) : null, target: tgt ? Math.round(tgt) : null, ro: tgt ? rnd1(caVal / tgt * 100) : null, gap: tgt ? Math.round(caVal - tgt) : null,
      vol: Object.keys(vol).map(function (s) { return { sku: s, name: P(s).short, packs: rnd1(vol[s]) }; }), sales: cur.length, enc: enc, due: due, overdue: overdue, stale: stale.length, staleAmt: sum(stale, function (s) { return s.amount; }),
      commGen: commGen, commUnpaid: commUnpaid, visits: visits.length, visitsSale: vSale, conversion: visits.length ? rnd1(vSale / visits.length * 100) : null, uniques: Object.keys(uniq).length, newPdv: newPdv, firstBuy: firstBuy,
      ruptures: rupt.length, toCheck: toCheck },
    hours: { firstStart: hhmm(hrs.firstStart), lastEnd: hhmm(hrs.lastEnd), avgStart: hhmm(hrs.avgStart), avgEnd: hhmm(hrs.avgEnd), avgAmp: hhmm(hrs.avgAmp), prod: hrs.prod, days: hrs.nDays, missingDays: hrs.missingDays, legacyDays: hrs.legacyDays, empty: hrs.empty },
    vis: vk, missing: missing };
  if (kind === 'rcom') R.orders = visOrderProposal().national.filter(function (n) { return n.toOrder > 0; });
  R.findings = rptFindings(R); R.actions = rptActions(R, sc); return R;
}
function rptFindings(R) {
  var k = R.k, f = [], warn = [];
  if (R.spec.scope.kind !== 'rcom') {
    f.push('CA validé ' + fmt(k.caVal) + ' (CA déclaré ' + fmt(k.caDecl) + ')' + (k.ro != null ? ' pour un objectif proratisé de ' + fmt(k.target) + ', soit un R/O de ' + pcf(k.ro) + ' % et un écart de ' + fmt(k.gap) : ' — R/O non calculable (objectif absent ou nul)') + '.');
    f.push(k.visits + ' visite(s) réalisée(s), dont ' + k.visitsSale + ' avec vente' + (k.conversion != null ? ' (conversion ' + pcf(k.conversion) + ' %)' : '') + ' ; ' + k.uniques + ' PDV unique(s) visité(s).');
    if (k.evo != null) f.push('Évolution du CA validé par rapport à la période comparable précédente : ' + (k.evo >= 0 ? '+' : '') + pcf(k.evo) + ' %.'); else warn.push('Évolution non applicable : aucune vente validée sur la période précédente comparable.');
    f.push('Encaissements confirmés : ' + fmt(k.enc) + ' ; créances en cours : ' + fmt(k.due) + (k.overdue ? ' dont ' + fmt(k.overdue) + ' échues' : '') + '.');
    if (k.stale) warn.push(k.stale + ' vente(s) non validée(s) depuis plus de 10 jours (' + fmt(k.staleAmt) + ').');
    if (k.ruptures) warn.push(k.ruptures + ' rupture(s) ouverte(s) dans le périmètre.');
    if (k.toCheck) warn.push(k.toCheck + ' visite(s) marquée(s) « à vérifier » (GPS, photo ou horodatage) — sans présumer d’une faute.');
    f.push(R.hours.empty ? 'Horaires : aucune activité terrain enregistrée.' : 'Horaires terrain : début moyen ' + R.hours.avgStart + ', fin moyenne ' + R.hours.avgEnd + ', amplitude moyenne ' + R.hours.avgAmp + (R.hours.prod != null ? ', productivité ' + String(R.hours.prod).replace('.', ',') + ' visite(s)/h' : '') + ' (amplitude ≠ temps de travail effectif).');
    if (R.hours.missingDays) warn.push(R.hours.missingDays + ' journée(s) avec une fin de visite manquante (amplitude non définitive).');
  }
  var v = R.vis; f.push('Visibilité : ' + v.evaluated + ' PDV évalué(s) sur ' + v.pdvs + ', couverture ' + (v.coverage == null ? NA : pcf(v.coverage) + ' %') + ', ' + v.noVis + ' sans visibilité, ' + v.notEvaluated + ' non évalué(s) ; ' + v.deployed + ' support(s) déployé(s), taux de déploiement ' + (v.deployRate == null ? NA : pcf(v.deployRate) + ' %') + '.');
  if (v.needsOpen) warn.push(v.needsOpen + ' besoin(s) ouvert(s) en supports (' + v.needsQty + ' unité(s)).');
  if (v.pending) warn.push(v.pending + ' dotation(s) en attente d’approbation' + (v.pendingLate ? ', dont ' + v.pendingLate + ' depuis 7 jours ou plus' : '') + '.');
  if (v.ruptures.length) warn.push(v.ruptures.length + ' rupture(s) de supports chez des détenteurs.');
  if (R.missing.length) warn.push('Données manquantes ou non synchronisées pour ' + R.missing.length + ' acteur(s).');
  return { facts: f, attention: warn };
}
function rptActions(R, sc) {
  var A = [], k = R.k, due = function (d) { return dfull(R.generated + d * DAY); }; var kind = R.spec.scope.kind;
  var owner = kind === 'partner' || kind === 'distributor' ? sc.label + ' et son commercial BBL référent' : kind === 'zone' ? 'Commerciaux BBL de la ' + sc.label.toLowerCase() : kind === 'rcom' ? 'Directrice Communication' : 'DCM';
  if (kind !== 'rcom') {
    if (k.stale) A.push({ action: 'Faire valider ou régulariser les ' + k.stale + ' vente(s) en attente depuis plus de 10 jours', owner: 'DCM / commerciaux BBL concernés', due: due(2), kpi: 'Ventes non validées > 10 j' });
    if (k.ruptures) A.push({ action: 'Réapprovisionner les PDV et acteurs en rupture (' + k.ruptures + ')', owner: owner, due: due(2), kpi: 'Ruptures ouvertes' });
    if (k.ro != null && k.ro < 90) A.push({ action: 'Renforcer les visites et la conversion pour combler l’écart de ' + fmt(Math.abs(k.gap)), owner: owner, due: due(7), kpi: 'R/O CA validé' });
    if (k.overdue) A.push({ action: 'Relancer le recouvrement des créances échues (' + fmt(k.overdue) + ')', owner: owner, due: due(5), kpi: 'Créances échues' });
    if (R.hours.missingDays) A.push({ action: 'Rappeler la clôture des visites (bouton « Terminer la visite »)', owner: owner, due: due(3), kpi: 'Jours avec fin manquante' });
  }
  if (R.vis.pendingLate) A.push({ action: 'Relancer les bénéficiaires des dotations en attente depuis 7 jours ou plus', owner: 'Directrice Communication', due: due(2), kpi: 'Dotations en attente ≥ 7 j' });
  if (R.vis.needsOpen) A.push({ action: 'Traiter les besoins ouverts en supports (' + R.vis.needsQty + ' unité(s))', owner: 'Directrice Communication', due: due(7), kpi: 'Besoins ouverts' });
  if (R.vis.notEvaluated && R.vis.pdvs) A.push({ action: 'Évaluer la visibilité des ' + R.vis.notEvaluated + ' PDV non évalués lors des prochaines visites', owner: kind === 'rcom' ? 'Acteurs terrain' : owner, due: due(14), kpi: 'Part évaluée' });
  if (R.missing.length) A.push({ action: 'Vérifier la synchronisation des acteurs sans données récentes (' + R.missing.length + ')', owner: kind === 'rcom' ? 'Directrice Communication' : 'DCM', due: due(1), kpi: 'Couverture des données' });
  return A.slice(0, 5);
}
var TYPE_LBL = { daily: 'journalier', weekly: 'hebdomadaire', monthly: 'mensuel' };
/* rédaction automatique à partir des seuls agrégats (aucun chiffre n'est créé par le texte) */
function reportText(R) {
  var s = R.spec, L = [];
  L.push('RAPPORT ' + TYPE_LBL[s.type].toUpperCase() + ' — ' + R.scopeLabel.toUpperCase());
  L.push('Période : ' + dfull(s.from) + ' au ' + dfull(s.to - 1) + ' · généré le ' + new Date(R.generated).toLocaleString('fr-FR', { timeZone: 'UTC' }) + ' (heure de Côte d’Ivoire)' + (R.lastData ? ' · dernière donnée reçue : ' + new Date(R.lastData).toLocaleString('fr-FR', { timeZone: 'UTC' }) : ''));
  if (R.missing.length) L.push('⚠ RAPPORT PROVISOIRE : données incomplètes pour ' + R.missing.length + ' acteur(s) (voir « Données manquantes »).');
  L.push('', 'SYNTHÈSE — CONSTATS (chiffres issus du SI)'); R.findings.facts.slice(0, 5).forEach(function (x) { L.push('• ' + x); });
  if (R.findings.attention.length) { L.push('', 'POINTS D’ATTENTION (constats à examiner — aucune cause n’est présumée)'); R.findings.attention.forEach(function (x) { L.push('• ' + x); }); }
  if (s.scope.kind !== 'rcom') { L.push('', 'VOLUMES PAR PRODUIT'); if (R.k.vol.length) R.k.vol.forEach(function (v) { L.push('• ' + v.name + ' : ' + pcf(v.packs) + ' pk'); }); else L.push('• Aucune vente sur la période.'); }
  if (R.orders && R.orders.length) { L.push('', 'PROPOSITION DE COMMANDE DE SUPPORTS (aucune commande automatique)'); R.orders.forEach(function (o) { L.push('• ' + o.type + ' · ' + o.gamme + ' : ' + o.toOrder + ' à commander (besoin non couvert ' + o.toCover + ', stock central ' + o.central + ')'); }); }
  L.push('', 'PLAN D’ACTION PROPOSÉ (recommandations — à valider par le DCM)'); if (R.actions.length) R.actions.forEach(function (a, i) { L.push((i + 1) + '. ' + a.action + ' — responsable : ' + a.owner + ' — échéance proposée : ' + a.due + ' — indicateur : ' + a.kpi); }); else L.push('Aucune action prioritaire identifiée par les règles de calcul.');
  if (R.missing.length) { L.push('', 'DONNÉES MANQUANTES'); R.missing.slice(0, 15).forEach(function (m) { L.push('• ' + m.who + ' : ' + m.what); }); }
  L.push('', 'Les chiffres proviennent exclusivement des agrégats du SI. Ce rapport ne déclenche aucune action sur les stocks, ventes, commissions ou encaissements.');
  return L.join('\n');
}

/* =====================================================================================================
   GESTIONNAIRES (arbitrage du propriétaire, 27/11/2026)
   - Gestionnaire Senior (rôle « gsenior », fiche utilisateur GSEN) : consultation nationale, finance en lecture seule.
   - Gestionnaire (rôle « gest », fiche GEST rattachée à UN portefeuille « pf ») : consultation de son seul portefeuille, finance en lecture seule.
   - Portefeuille = ensemble de partenaires / distributeurs (champ org.pf) ; en découlent leurs PDV, commerciaux externes,
     ventes, livraisons, stocks, versements, commissions et règlements.
   - Le portefeuille d'un gestionnaire est lu dans les données du serveur (jamais dans la requête du navigateur).
   - Seul le DCM attribue les portefeuilles (02.03 « DCM seul réaffecte les portefeuilles »).
   ===================================================================================================== */
/* politique centrale des profils en consultation : REFUS PAR DÉFAUT de toute commande, sauf liste explicite */
/* Gestionnaire Senior : consultation seule. Gestionnaire : consultation, sauf son propre stock (remarque du 12/12/2026 : c'est elle qui approvisionne
   les commerciaux, distributeurs et partenaires de son portefeuille). Finance, contrats et validations nationales restent fermés. */
var READ_ONLY_ROLES = { gsenior: { notifRead: 1 }, gest: { notifRead: 1, mvRequest: 1, mvApprove: 1, mvRefuse: 1, mvShip: 1, mvReceive: 1, mvCancel: 1 } };
/* qui approvisionne qui : la ou les gestionnaires du portefeuille de la structure ; pour un commercial, celles des structures qu'il supervise */
function suppliersOf(loc) {
  if (!loc) return []; var pfs = [];
  if (loc.indexOf('org:') === 0) { var o = org(loc.slice(4)); if (o && o.pf) pfs = [o.pf]; }
  else if (loc.indexOf('com:') === 0) S.orgs.forEach(function (o) { if (o.com === loc.slice(4) && o.pf && pfs.indexOf(o.pf) < 0) pfs.push(o.pf); });
  return S.users.filter(function (u) { return u.role === 'GEST' && u.status !== 'inactif' && u.pf && pfs.indexOf(u.pf) >= 0; }).map(function (u) { return 'gst:' + u.id; });
}
/* destinataires d'une gestionnaire : structures de son portefeuille et commerciaux BBL qui les supervisent */
function clientsOf(gloc) {
  var g = user(String(gloc || '').slice(4)); if (!g || g.role !== 'GEST' || !g.pf) return [];
  var os = S.orgs.filter(function (o) { return o.type !== 'BBL' && o.pf === g.pf; }); var out = os.map(function (o) { return 'org:' + o.id; });
  os.forEach(function (o) { var c = user(o.com); if (c && c.role === 'COM' && c.status !== 'inactif' && out.indexOf('com:' + c.id) < 0) out.push('com:' + c.id); }); return out;
}
function pfOf(a) { if (!a || a.role !== 'gest') return null; var u = user(a.ref); return u && u.role === 'GEST' && u.status !== 'inactif' && u.pf && (S.portfolios || []).some(function (p) { return p.id === u.pf; }) ? u.pf : null; }
var pfOrgIds = function (pf) { return pf ? S.orgs.filter(function (o) { return o.type !== 'BBL' && o.pf === pf; }).map(function (o) { return o.id; }) : []; };
var pfById = function (id) { return (S.portfolios || []).find(function (p) { return p.id === id; }); };
/* autorisation centrale de consultation d'un portefeuille (utilisée par le serveur pour les API, exports et rapports) */
function portfolioAllowed(a, pfId) { if (!a || !pfById(pfId)) return false; if (a.role === 'manager' || a.role === 'dg' || a.role === 'gsenior') return true; if (a.role === 'gest') return pfOf(a) === pfId; return false; }
/* consultation nationale (exports nationaux) */
var nationalAllowed = function (a) { return !!a && ['manager', 'dg', 'gsenior', 'daf'].indexOf(a.role) >= 0; };
var gestsOf = function (pf) { return S.users.filter(function (u) { return u.role === 'GEST' && u.pf === pf && u.status !== 'inactif'; }); };
/* synthèse d'un portefeuille (ou nationale si pf = null) : uniquement des agrégats calculés, aucune écriture */
function portfolioSummary(pf) {
  var t = now(); var orgs = pf === null ? ACTORS() : S.orgs.filter(function (o) { return o.type !== 'BBL' && o.pf === pf; });
  var rows = orgs.map(function (o) { var loc = 'org:' + o.id; var sales30 = S.sales.filter(function (s) { return s.seller === loc && t - s.ts < 30 * DAY; });
    return { id: o.id, name: o.name, type: o.type, city: o.city, pf: o.pf || null, com: uname(o.com), pdvs: S.pdvs.filter(function (p) { return p.org === o.id; }).length,
      ca30: sales30.reduce(function (a, s) { return a + s.amount; }, 0), packs30: Math.round(sales30.reduce(function (a, s) { return a + s.packs; }, 0)),
      enc30: cashVers().filter(function (v) { return v.org === o.id && t - (v.confTs || v.ts) < 30 * DAY; }).reduce(function (a, v) { return a + v.amount; }, 0),
      due: dueOf(o.id), overdue: overdueOf(o.id), commDue: S.comm.filter(function (c) { return c.ben === o.id && c.state !== 'réglée'; }).reduce(function (a, c) { return a + c.amount; }, 0),
      commPaid: S.payments.filter(function (p) { return p.ben === o.id; }).reduce(function (a, p) { return a + p.amount; }, 0), stockPacks: Math.round(totalUnits(loc) / PK) }; });
  var tot = {}; ['pdvs', 'ca30', 'packs30', 'enc30', 'due', 'overdue', 'commDue', 'commPaid', 'stockPacks'].forEach(function (k) { tot[k] = rows.reduce(function (a, r) { return a + r[k]; }, 0); });
  var p = pf ? pfById(pf) : null;
  return { pf: pf, name: p ? p.name : 'National', gest: pf ? gestsOf(pf).map(function (u) { return u.name; }) : [], orgs: rows, totals: tot, generated: t };
}
Object.assign(CMD, {
  /* administration des portefeuilles : DCM uniquement, chaque changement est journalisé avec l'ancienne et la nouvelle valeur */
  pfSave: function (p, a) { needRole(a, ['manager']); var name = str(p.name, 60); must(name, 'Nom du portefeuille obligatoire.'); S.portfolios = S.portfolios || [];
    if (p.id) { var x = pfById(p.id); must(x, 'Portefeuille introuvable.'); var old = x.name; x.name = name; audit('Portefeuille ' + x.id + ' renommé : ' + old + ' → ' + name); return { id: x.id, msg: 'Portefeuille renommé' }; }
    must(!S.portfolios.some(function (z) { return z.name.toLowerCase() === name.toLowerCase(); }), 'Un portefeuille porte déjà ce nom.');
    var n = S.portfolios.length + 1; var id = 'PF' + n; while (pfById(id)) { n++; id = 'PF' + n; } S.portfolios.push({ id: id, name: name, created: now() }); audit('Portefeuille ' + id + ' « ' + name + ' » créé'); return { id: id, msg: 'Portefeuille créé' }; },
  pfAssignOrg: function (p, a) { needRole(a, ['manager']); var o = org(p.org); must(o && o.type !== 'BBL', 'Structure introuvable.'); var pf = p.pf || null; if (pf) must(pfById(pf), 'Portefeuille introuvable.');
    if ((o.pf || null) === pf) return { msg: 'Inchangé' }; var old = o.pf || null; o.pf = pf; audit('Habilitation : ' + o.name + ' rattaché au portefeuille ' + (pf || 'aucun') + ' (ancien : ' + (old || 'aucun') + ')');
    (old ? gestsOf(old) : []).concat(pf ? gestsOf(pf) : []).forEach(function (u) { notify(u.id, 'Portefeuille modifié', o.name + (pf ? ' → ' + pfById(pf).name : ' retiré')); }); return { msg: 'Rattachement enregistré (droits appliqués immédiatement)' }; },
  staffCreate: function (p, a) { needRole(a, ['manager']); must(p.kind === 'GEST' || p.kind === 'GSEN', 'Profil invalide.'); var name = str(p.name, 60); must(name, 'Nom obligatoire.');
    var pf = p.kind === 'GEST' ? (p.pf || null) : null; if (pf) must(pfById(pf), 'Portefeuille introuvable.'); var pre = p.kind === 'GEST' ? 'g' : 'gs'; var n = 1; while (user(pre + n)) n++;
    S.users.push({ id: pre + n, name: name, role: p.kind, org: 'dir', pf: pf, status: 'actif', phone: str(p.phone, 30), zone: str(p.zone, 80) }); if (p.kind === 'GEST') S.stock['gst:' + pre + n] = {};
    audit('Habilitation : ' + (p.kind === 'GEST' ? 'gestionnaire' : 'gestionnaire senior') + ' « ' + name + ' » (' + pre + n + ') créé' + (pf ? ', portefeuille ' + pf : '')); return { id: pre + n, msg: 'Fiche créée (' + pre + n + ') : créez ensuite son compte de connexion' }; },
  pfAssignGest: function (p, a) { needRole(a, ['manager']); var u = user(p.user); must(u && u.role === 'GEST', 'Gestionnaire introuvable.'); var pf = p.pf || null; if (pf) must(pfById(pf), 'Portefeuille introuvable.');
    if ((u.pf || null) === pf) return { msg: 'Inchangé' }; var old = u.pf || 'aucun'; u.pf = pf; audit('Habilitation : portefeuille de ' + u.name + ' : ' + old + ' → ' + (pf || 'aucun'));
    notify(u.id, 'Portefeuille attribué', pf ? pfById(pf).name : 'aucun portefeuille'); return { msg: 'Portefeuille attribué (droits appliqués immédiatement, y compris aux sessions ouvertes)' }; },
  staffToggle: function (p, a) { needRole(a, ['manager']); var u = user(p.user); must(u && (u.role === 'GEST' || u.role === 'GSEN'), 'Gestionnaire introuvable.'); u.status = u.status === 'inactif' ? 'actif' : 'inactif';
    audit('Habilitation : ' + u.name + ' ' + u.status); return { msg: u.name + ' : ' + u.status }; },
  /* rattachements d'une structure : commercial BBL (supervision commerciale) ET gestionnaire (fourniture du stock), tous deux obligatoires */
  orgLinks: function (p, a) { needRole(a, ['manager']); var o = org(p.org); must(o && o.type !== 'BBL', 'Structure introuvable.');
    var c = user(p.com); must(c && c.role === 'COM' && c.status !== 'inactif', 'Commercial BBL de rattachement obligatoire.'); var g = gestForLink(p.gest); var ch = [];
    if (o.com !== c.id) { var oldC = uname(o.com); o.com = c.id; var h = S.attachHist.find(function (z) { return z.org === o.id && !z.to; }); if (h) h.to = now(); S.attachHist.push({ org: o.id, partner: o.partner, com: c.id, mgr: o.mgr, from: now(), to: null });
      if (p.withPdv) S.pdvs.filter(function (x) { return x.org === o.id; }).forEach(function (x) { x.com = c.id; }); ch.push('commercial BBL ' + oldC + ' → ' + c.name); notify(c.id, 'Nouvelle structure rattachée', o.name); }
    if ((o.pf || null) !== g.pf) { var oldP = o.pf || null; o.pf = g.pf; ch.push('portefeuille ' + (oldP ? (pfById(oldP) || {}).name || oldP : 'aucun') + ' → ' + pfById(g.pf).name + ' (gestionnaire ' + g.name + ')');
      (oldP ? gestsOf(oldP) : []).concat(gestsOf(g.pf)).forEach(function (u) { notify(u.id, 'Portefeuille modifié', o.name + ' → ' + pfById(g.pf).name); }); }
    if (!ch.length) return { msg: 'Rattachements inchangés' };
    audit('Habilitation : rattachements de ' + o.name + ' : ' + ch.join(' ; ')); return { msg: 'Rattachements enregistrés (appliqués immédiatement)' }; },
  /* informations d'une fiche (personne ou structure) : nom, zone de travail saisie à la main, téléphone, ville */
  ficheUpdate: function (p, a) { needRole(a, ['manager']); var u = user(p.id), o = u ? null : org(p.id); must((u && u.role !== 'MGR') || (o && o.type !== 'BBL'), 'Fiche introuvable.'); var x = u || o; var ch = [];
    var name = p.name != null ? str(p.name, o ? 80 : 60) : x.name; must(name, 'Nom obligatoire.');
    if (o && name.toLowerCase() !== o.name.toLowerCase()) must(!S.orgs.some(function (z) { return z !== o && z.name.toLowerCase() === name.toLowerCase(); }), 'Une organisation porte déjà ce nom.');
    if (name !== x.name) { ch.push('nom ' + x.name + ' → ' + name); x.name = name; }
    if (p.zone != null && str(p.zone, 80) !== (x.zone || '')) { ch.push('zone de travail « ' + (x.zone || '') + ' » → « ' + str(p.zone, 80) + ' »'); x.zone = str(p.zone, 80); }
    if (p.phone != null && str(p.phone, 30) !== (x.phone || '')) { ch.push('téléphone modifié'); x.phone = str(p.phone, 30); }
    if (p.city != null && p.city !== x.city && (o || u.role === 'COM')) { must(CITIES[p.city], 'Ville invalide.'); ch.push('ville ' + (x.city || '—') + ' → ' + p.city); x.city = p.city; }
    if (!ch.length) return { msg: 'Aucune modification' };
    audit('Fiche ' + x.id + ' : ' + ch.join(' ; ')); return { msg: 'Fiche mise à jour' }; },
  /* suppression d'un compte : la fiche de la personne est archivée (historique des ventes, visites et stocks conservé) */
  ficheArchive: function (p, a) { needRole(a, ['manager']); var u = user(p.id); must(u && ['COM', 'GEST', 'GSEN'].indexOf(u.role) >= 0, 'Fiche introuvable.');
    if (u.status === 'inactif') return { quiet: true, orgs: [] };
    var orgs = u.role === 'COM' ? S.orgs.filter(function (o) { return o.com === u.id; }).map(function (o) { return o.name; }) : [];
    if (u.role === 'COM') must(!orgs.length || p.force, 'Ce commercial supervise encore ' + orgs.length + ' structure(s) : ' + orgs.join(', ') + '. Rattachez-les d’abord à un autre commercial BBL.');
    u.status = 'inactif'; audit('Habilitation : fiche ' + u.name + ' (' + u.id + ') archivée à la suppression de son compte'); return { quiet: true, orgs: orgs }; }
});
/* gestionnaire choisi pour une structure : actif, avec un portefeuille (la structure rejoint ce portefeuille) */
function gestForLink(id) { var g = user(id); must(g && g.role === 'GEST' && g.status !== 'inactif', 'Gestionnaire de rattachement obligatoire (c’est lui qui fournit le stock).');
  must(g.pf && pfById(g.pf), 'Ce gestionnaire n’a pas de portefeuille : attribuez-lui d’abord un portefeuille (Paramètres › Comptes).'); return g; }
var emptyVis = function (st) { var V = st.vis || visBlank(); return { gammes: V.gammes, types: V.types, catalog: [], stock: {}, dotations: [], deployments: [], obs: [], needs: [], ledger: [] }; };
/* vues des gestionnaires (le module visibilité n'est pas ouvert aux gestionnaires : 21.14 « aucun accès spécifique à ce stade ») */
function gestParts(st, a, R, done, setV) {
  var pf = pfOf(a); var oids = pfOrgIds(pf);
  var O = setOf(oids), locs = oids.map(function (x) { return 'org:' + x; }).concat(pf ? ['gst:' + a.ref] : []), L = setOf(locs); // + son propre stock
  var pdvIds = st.pdvs.filter(function (p) { return O(p.org); }).map(function (p) { return p.id; }), PV = setOf(pdvIds);
  var cdis = st.users.filter(function (u) { return u.role === 'CDI' && O(u.org); }).map(function (u) { return u.id; }), K = setOf(locs.concat(cdis));
  var v = blankState(st.demo); setV(v); v.v = st.v; v.params = st.params; v.products = st.products; v.created = st.created; v.role = 'gest';
  v.portfolios = (st.portfolios || []).filter(function (p) { return p.id === pf; });
  v.orgs = st.orgs.filter(function (o) { return o.id === 'dir' || O(o.id); });
  var refs = {}; v.orgs.forEach(function (o) { if (o.com) refs[o.com] = 1; });
  v.users = st.users.filter(function (u) { return u.id === 'mgr1' || u.id === a.ref || refs[u.id] || cdis.indexOf(u.id) >= 0 || (u.role === 'GEST' && pf && u.pf === pf); });
  R.colls.pdvs = { f: function (p) { return PV(p.id); } }; R.colls.contracts = { f: function (c) { return O(c.org); } }; R.colls.attachHist = { f: function (h) { return O(h.org); } };
  v.stock = {}; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { v[k] = {}; });
  // stocks visibles : ses structures + les commerciaux BBL qui les supervisent (consultation seule)
  locs.concat(Object.keys(refs).map(function (id) { return 'com:' + id; })).forEach(function (l) { if (st.stock[l]) v.stock[l] = st.stock[l]; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { if (st[k] && st[k][l]) v[k][l] = st[k][l]; }); });
  R.colls.moves = { f: function (m) { return L(m.from) || L(m.to) || PV(m.to); } };
  R.colls.sales = { f: function (s) { return L(s.seller) || PV(s.buyer); } };
  R.colls.versements = { f: function (x) { return O(x.org); } }; R.colls.comm = { f: function (c) { return O(c.ben); } }; R.colls.payments = { f: function (x) { return O(x.ben); } };
  R.colls.supplies = { f: function (x) { return O(x.org); } }; R.colls.avoirs = { f: function (x) { return O(x.org); } }; R.colls.orders = { f: function (x) { return O(x.org); } };
  R.colls.cancelled = { f: function (c) { return c.sale && (L(c.sale.seller) || PV(c.sale.buyer)); } };
  R.colls.visits = { f: function (x) { return PV(x.pdv) || K(x.by); } };
  R.colls.defects = { f: function (d) { return L(d.loc); } }; R.colls.losses = { f: function (l) { return L(l.loc); } };
  R.colls.alerts = { f: function (al) { return PV(al.target) || L(al.target); } }; R.colls.notifs = { f: function (n) { return n.to === a.ref; } };
  v.targets = {}; oids.forEach(function (k) { if (st.targets[k]) v.targets[k] = st.targets[k]; });
  R.colls.ledger = { f: function (e) { return L(e.loc); }, tail: 3000 };
  R.colls.audit = NONE; R.colls.anomalies = NONE; v.vis = emptyVis(st); v.session = {};
  R.sig.push(pf, oids, locs, pdvIds, cdis, Object.keys(refs));
  return done();
}

/* Application d'une différence envoyée par le serveur (navigateur ; partagé avec les tests).
   st : état du navigateur ; idx : { collection: [[clé, rang], …] } aligné sur st ; lim : { collection: nb max de lignes gardées (les plus récentes) }.
   d.colls : lignes ajoutées / modifiées / supprimées, ou collection entière ; d.docs : valeurs entières (documents et petites collections). */
function applyDelta(st, idx, lim, d) {
  Object.keys(d.colls || {}).forEach(function (c) {
    var x = d.colls[c], arr, ix;
    if (x.all) { st[c] = x.all.map(function (r) { return r[2]; }); idx[c] = x.all.map(function (r) { return [r[0], r[1]]; }); }
    else {
      arr = st[c] || []; ix = idx[c] || [];
      var pos = new Map(); ix.forEach(function (e, i) { pos.set(e[0], i); });
      var drop = new Set(), ins = [];
      x.del.forEach(function (k) { if (pos.has(k)) drop.add(pos.get(k)); });
      x.up.forEach(function (r) { var i = pos.get(r[0]); if (i !== undefined && ix[i][1] === r[1]) arr[i] = r[2]; else { if (i !== undefined) drop.add(i); ins.push(r); } });
      if (drop.size) { var na = [], ni = []; for (var i = 0; i < arr.length; i++) if (!drop.has(i)) { na.push(arr[i]); ni.push(ix[i]); } arr = na; ix = ni; }
      ins.forEach(function (r) { var lo = 0, hi = ix.length; while (lo < hi) { var mid = (lo + hi) >> 1; if (ix[mid][1] < r[1]) lo = mid + 1; else hi = mid; } arr.splice(lo, 0, r[2]); ix.splice(lo, 0, [r[0], r[1]]); });
      st[c] = arr; idx[c] = ix;
    }
    var t = lim && lim[c]; if (t && st[c].length > t) { st[c] = st[c].slice(st[c].length - t); idx[c] = idx[c].slice(idx[c].length - t); }
  });
  Object.keys(d.docs || {}).forEach(function (k) { st[k] = d.docs[k]; if (idx[k]) delete idx[k]; });
  (d.gone || []).forEach(function (k) { delete st[k]; delete idx[k]; }); // clés retirées de la vue
  return st;
}

/* ============ Contrôle d'intégrité (utilisé par les tests et l'écran Paramètres) ============ */
function integrityCheck() {
  var issues = [];
  Object.keys(S.stock).forEach(function (l) { Object.keys(S.stock[l]).forEach(function (k) { if (S.stock[l][k] < 0) issues.push('Stock négatif ' + l + ' ' + k); if (!Number.isInteger(S.stock[l][k])) issues.push('Stock non entier ' + l + ' ' + k); }); });
  ['res', 'quar', 'defst', 'lit'].forEach(function (key) { Object.keys(S[key] || {}).forEach(function (l) { Object.keys(S[key][l]).forEach(function (k) { if (S[key][l][k] < 0) issues.push(key + ' négatif ' + l + ' ' + k); }); }); });
  // réservé = somme des mouvements approuvés non expédiés (hors défectueux)
  var resExp = {}; S.moves.filter(function (m) { return m.status === 'approuvé' && consumes(m); }).forEach(function (m) { m.lines.forEach(function (l) { var k = m.from + '|' + l.sku; resExp[k] = (resExp[k] || 0) + l.units; }); });
  Object.keys(S.res || {}).forEach(function (l) { Object.keys(S.res[l]).forEach(function (k) { var e = resExp[l + '|' + k] || 0; if (S.res[l][k] !== e) issues.push('Réservé incohérent ' + l + ' ' + k + ' : ' + S.res[l][k] + ' ≠ ' + e); }); });
  Object.keys(resExp).forEach(function (key) { var p = key.split('|'); if (qOf('res', p[0], p[1]) !== resExp[key]) issues.push('Réservation manquante ' + key); });
  Object.keys(S.stock).forEach(function (l) { PRODUCTS.forEach(function (p) { if ((S.stock[l][p.sku] || 0) < qOf('res', l, p.sku)) issues.push('Réservé > physique ' + l + ' ' + p.sku); }); });
  var ids = {}; S.sales.forEach(function (s) { if (ids[s.id]) issues.push('Vente en double ' + s.id); ids[s.id] = 1; if (s.reversed > s.amount + 0.5) issues.push('Sur-reversement ' + s.id); });
  S.versements.forEach(function (v) { var al = (v.alloc || []).reduce(function (a, x) { return a + x.x; }, 0); if (v.status !== 'à confirmer' && v.status !== 'rejeté' && Math.abs(al + (v.unallocated || 0) - v.amount) > 0.5) issues.push('Versement non équilibré ' + v.id); });
  // supports de visibilité : aucune quantité négative ; reçu = disponible + réservé + affecté + déployé + perdu + endommagé ; réservé = dotations en attente / retours à régulariser
  if (S.vis) { var V = S.vis, resE = {};
    V.dotations.forEach(function (d) { if (d.status === 'en attente' || d.status === 'rejetée — retour à régulariser') { var k = d.from + '|' + d.ref; resE[k] = (resE[k] || 0) + d.qty; } });
    Object.keys(V.stock).forEach(function (l) { Object.keys(V.stock[l]).forEach(function (r) { var c = V.stock[l][r];
      VF.forEach(function (f) { if (c[f] < 0 || !Number.isInteger(c[f])) issues.push('Supports ' + f + ' invalide ' + l + ' ' + r); });
      if (c.avail + c.res + c.out + c.dep + c.lost + c.dmg !== c.recv) issues.push('Supports non équilibrés ' + l + ' ' + r);
      if (c.res !== (resE[l + '|' + r] || 0)) issues.push('Réservation de supports incohérente ' + l + ' ' + r + ' : ' + c.res + ' ≠ ' + (resE[l + '|' + r] || 0)); }); });
    var dids = {}; V.deployments.forEach(function (d) { if (dids[d.id]) issues.push('Déploiement en double ' + d.id); dids[d.id] = 1; }); }
  var vids = {}; S.visits.forEach(function (v) { if (vids[v.id]) issues.push('Visite en double ' + v.id); vids[v.id] = 1; });
  return issues;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { runCommand: runCommand, setTxHook: setTxHook, viewParts: viewParts, viewRules: viewRules, ruleSrc: ruleSrc, applyDelta: applyDelta, seed: seed, blankState: blankState, migrate: migrate, viewFor: viewFor, bindState: bindState, integrityCheck: integrityCheck,
  getState: function () { return S; }, pdvMatch: pdvMatch, nameSim: nameSim, hamming16: hamming16, avail: avail, availRaw: availRaw, dueOf: dueOf, overdueOf: overdueOf, qOf: qOf, stockOf: stockOf, computeAlerts: computeAlerts, commSum: commSum, P: P, PK: PK, ENGINE_VERSION: ENGINE_VERSION,
  T: { ADJ: T_ADJ, RET: T_RET, ENTRY: T_ENTRY, DEFOUT: T_DEFOUT }, actorLoc: actorLoc, notifKeysOf: notifKeysOf, pdvStatus: pdvStatus, cessPrice: cessPrice,
  // V7.0 détaillée
  upgrade71: upgrade71, SCHEMA: SCHEMA, VIS_PHOTO_MSG: VIS_PHOTO_MSG, vsGet: vsGet, visKpis: visKpis, visOrderProposal: visOrderProposal, pdvVisState: pdvVisState, hoursOf: hoursOf, hoursTable: hoursTable, periodRange: periodRange, hhmm: hhmm,
  scopeKeys: scopeKeys, portfolioAllowed: portfolioAllowed, nationalAllowed: nationalAllowed, portfolioSummary: portfolioSummary, pfOf: pfOf, READ_ONLY_ROLES: READ_ONLY_ROLES, suppliersOf: suppliersOf, clientsOf: clientsOf, reportData: reportData, reportText: reportText, rptScope: rptScope, visLocOf: visLocOf, actorKeyName: actorKeyName, dfull: dfull, DAY: DAY, HOUR: HOUR };
