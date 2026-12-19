/* ============ BBL ENERGY — MOTEUR MÉTIER PARTAGÉ (navigateur + serveur) — v7.0 ============
   Ce fichier contient TOUTES les règles de gestion (stocks, ventes, encaissements, commissions,
   défectueux, contrats, réseaux, droits). Il est exécuté :
     - dans le navigateur en mode local (une seule machine, localStorage) ;
     - sur le serveur Node en mode serveur (source de vérité, base PostgreSQL).
   Chaque opération passe par runCommand(cmd, payload, actor) : contrôle des droits, contrôle
   des données, application atomique (le serveur travaille sur une copie et ne valide qu'en cas de succès).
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
var TXHOOK = null;        // serveur : { savepoint(), rollbackTo(sp) } du suivi des modifications (server/tracker.js)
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
var kindOf = function (l) { return l === 'dir' ? 'BBL' : l === 'ext' ? 'Fournisseur' : l.indexOf('com:') === 0 ? 'Commercial' : l.indexOf('org:') === 0 ? ((org(l.slice(4)) || {}).type || 'Acteur') : 'PDV'; };
var locName = function (l) { if (l === 'dir') return 'Dépôt BBL'; if (l === 'ext') return 'Usine / fournisseur'; if (!l) return '—';
  if (l.indexOf('com:') === 0) return 'Stock ' + uname(l.slice(4)); if (l.indexOf('org:') === 0) { var o = org(l.slice(4)); return o ? o.name : l.slice(4); } var p = pdv(l); return p ? p.name : l; };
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
var notifKey = function (loc) { if (!loc) return 'mgr'; if (loc === 'dir' || loc === 'ext') return 'mgr'; if (loc.indexOf('com:') === 0) return loc.slice(4); return loc; };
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
  notify('mgr', 'Nouveau mouvement à valider', m.type + ' · ' + m.id + (m.urgent ? ' · URGENT' : ''));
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
function locExists(l) { if (l === 'dir' || l === 'ext') return true; if (l.indexOf('com:') === 0) return !!user(l.slice(4)); if (l.indexOf('org:') === 0) return !!org(l.slice(4)); return !!pdv(l); }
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
  var mg = ACTOR && ACTOR.role === 'manager' ? (ACTOR.name || MGR_NAME) : MGR_NAME;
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
function blankState(demo) {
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
  if (st.v === ENGINE_VERSION) return st;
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
      { id: 'ci3', name: 'Didier Konan', role: 'CDI', org: 'p1', target: 0 }, { id: 'ci4', name: 'Rokia Cissé', role: 'CDI', org: 'd2', target: 0 }];
    var adj = { p1: 0, d1: 200, d3: 300, p2: 100, d2: 200 }, indirect = { d1: 100, d3: 200 };
    St.orgs.filter(function (o) { return o.type !== 'BBL'; }).forEach(function (o) { St.contracts.push({ id: 'CTR-' + o.id.toUpperCase() + '-01', org: o.id, start: o.since, end: t + (o.id === 'p2' ? 20 : 200) * DAY,
      prices: Object.fromEntries(PRODUCTS.map(function (p) { return [p.sku, p.cess + adj[o.id]]; })), credit: o.type === 'Partenaire' ? 12e6 : 8e6, delay: 7, period: o.id === 'd2' || o.id === 'p2' ? 'mensuelle' : 'hebdomadaire',
      indirect: indirect[o.id] ? { partner: o.partner, rate: indirect[o.id], products: 'tous' } : null, returns: 'Invendus repris sous 30 jours', avenants: [], history: [], status: 'actif' }); });
    St.orgs.filter(function (o) { return o.type !== 'BBL'; }).forEach(function (o) { St.attachHist.push({ org: o.id, partner: o.partner, com: o.com, mgr: o.mgr, from: o.since, to: null }); });
    var put = function (loc, sku, u) { St.stock[loc] = St.stock[loc] || {}; St.stock[loc][sku] = (St.stock[loc][sku] || 0) + u; };
    PRODUCTS.forEach(function (p, i) { put('dir', p.sku, PK * ri(400, 900)); put('com:com1', p.sku, PK * ri(5, 20)); put('com:com2', p.sku, PK * ri(5, 20));
      ['p1', 'd1', 'd3', 'p2', 'd2'].forEach(function (o) { put('org:' + o, p.sku, PK * (o === 'd1' && i === 2 ? 0 : o === 'd3' && i === 0 ? 4 : ri(25, 120))); }); });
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
        var ts = t - d * DAY + rnd(8, 18) * HOUR; var sold = Math.random() < (c === 'com1' ? .55 : .38);
        St.visits.push({ id: ref('VIS'), pdv: p.id, by: c, ts: ts, gps: { acc: ri(4, 40), dist: ri(3, 70), demo: true }, photo: true, result: sold ? 'Vente réalisée' : pick(['Stock suffisant', 'Refus d’achat', 'PDV fermé']), status: 'valide', avail: {} });
        p.lastVisit = Math.max(p.lastVisit || 0, ts);
      } });
    St.pdvs.filter(function (p) { return t - p.created < 30 * DAY; }).forEach(function (p) { if (Math.random() < .7 && !p.firstSale) { var pr = pick(PRODUCTS.filter(function (x) { return !x.alc || p.alc; })); addSale({ ts: p.created + DAY, seller: 'org:' + p.org, buyer: p.id, lines: [{ sku: pr.sku, units: PK * 2 }], by: p.com, deliv: 'livrée' }); } });
    St.alerts.push({ id: ref('ALT'), ts: t - 3 * HOUR, prio: 'P1', kind: 'Rupture critique', target: 'org:d1', sku: 'BBL-MGT-250', status: 'ouverte', note: 'Stock à 0 constaté à l’inventaire' });
    St.targets = { com1: { visites: 220, uniques: 70, nouveaux: 8, ca: 12000000 }, com2: { visites: 220, uniques: 60, nouveaux: 8, ca: 10000000 },
      p1: { volume: 600, ca: 5e6 }, d1: { volume: 700, ca: 6e6 }, d3: { volume: 400, ca: 3.5e6 }, p2: { volume: 450, ca: 4e6 }, d2: { volume: 600, ca: 5e6 } };
    seedV5(t);
    // grand livre : point de départ
    St.ledger = []; Object.keys(St.stock).forEach(function (loc) { Object.keys(St.stock[loc]).forEach(function (sku) { St.ledger.push({ ts: t - 71 * DAY, loc: loc, sku: sku, d: St.stock[loc][sku], b: 'stock', ref: 'INIT', why: 'Stock de départ (démo)', by: 'Système' }); }); });
    St.notifs = []; St.audit = [{ ts: t, who: 'Système', role: 'système', what: 'Jeu de données de démonstration généré (données fictives)' }];
    return St;
  } finally { SEEDING = false; S = prev; PRODUCTS = prevP; }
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
function actorLoc(a) { if (!a) return null; if (a.role === 'manager') return 'dir'; if (a.role === 'commercial') return 'com:' + a.ref; if (a.role === 'distributeur' || a.role === 'partenaire') return 'org:' + a.ref;
  if (a.role === 'cdi') { var u = user(a.ref); return u ? 'org:' + u.org : null; } if (a.role === 'pdv') return a.ref; return null; }
function actorName(a) { if (!a) return 'Système'; if (a.role === 'manager') return a.name || MGR_NAME; if (a.role === 'commercial' || a.role === 'cdi') return uname(a.ref) + (a.role === 'cdi' ? ' (commercial interne)' : '');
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
    else if (from === 'dir') needRole(a, ['manager']);
    else if (type === 'Approvisionnement') { must(ownsLoc(a, to) || isMgr(a), 'Vous ne pouvez demander un approvisionnement que pour votre propre stock.'); from = 'dir'; type = null; }
    else must(ownsLoc(a, from) || (isMgr(a) && type === T_ADJ), 'Vous ne pouvez demander un mouvement que depuis votre propre stock.');
    if (type === T_ADJ) { to = from; }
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
    return { id: m.id, msg: 'Demande ' + m.id + ' envoyée — en attente de validation du manager BBL' };
  },
  mvCancel: function (p, a) { var m = mv(p.id); must(isMgr(a) || ownsLoc(a, m.from) || ownsLoc(a, m.to), 'Seul le demandeur peut annuler sa demande.'); refuseMove(m, str(p.reason) || 'Annulée par le demandeur', true); return { msg: 'Demande ' + m.id + ' annulée' }; },
  mvApprove: function (p, a) { needRole(a, ['manager']); var m = mv(p.id); approveMove(m); return { msg: m.id + ' approuvé' + (m.status === 'approuvé' ? ' : stock réservé, l’expéditeur peut préparer l’envoi' : m.status === 'en transit' ? ' : à réceptionner au dépôt' : ' et appliqué') }; },
  mvRefuse: function (p, a) { needRole(a, ['manager']); var m = mv(p.id); refuseMove(m, str(p.reason, 300)); return { msg: 'Mouvement refusé — le demandeur est notifié' }; },
  mvBatch: function (p, a) { needRole(a, ['manager']); var ok = 0, ko = [];
    (p.ids || []).forEach(function (id) { var m = S.moves.find(function (x) { return x.id === id; }); if (!m) return;
      // serveur : point de sauvegarde du suivi des modifications (sans copie de l'état) ; navigateur : copie JSON
      var sp = TXHOOK ? TXHOOK.savepoint() : null, snap = TXHOOK ? null : JSON.stringify(S);
      try { approveMove(m, 'Approuvé (validation groupée)'); ok++; } catch (e) { if (!e.biz) throw e;
        if (TXHOOK) TXHOOK.rollbackTo(sp); else { var keep = JSON.parse(snap); Object.keys(keep).forEach(function (k) { S[k] = keep[k]; }); bindState(S); }
        ko.push(id + ' : ' + e.message); } });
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
    must(['Distributeur', 'Partenaire'].indexOf(p.type) >= 0, 'Type invalide.'); must(CITIES[p.city], 'Ville invalide.'); must(user(p.com) && user(p.com).role === 'COM', 'Commercial responsable obligatoire.');
    var credit = intOf(p.credit); if (isNaN(credit) || credit <= 0) credit = 3e6; var adj = intOf(p.adj); if (isNaN(adj)) adj = 200;
    var id = 'o' + Math.random().toString(36).slice(2, 7);
    S.orgs.push({ id: id, type: p.type, name: name, city: p.city, com: p.com, mgr: 'mgr1', partner: null, since: now(), phone: str(p.phone, 30) });
    S.contracts.push({ id: 'CTR-' + id.toUpperCase() + '-01', org: id, start: now(), end: now() + 365 * DAY, prices: Object.fromEntries(PRODUCTS.map(function (x) { return [x.sku, x.cess + adj]; })), credit: credit, delay: 7, period: 'hebdomadaire', indirect: null, returns: 'Invendus repris sous 30 jours', avenants: [], history: [], status: 'actif' });
    S.attachHist.push({ org: id, partner: null, com: p.com, mgr: 'mgr1', from: now(), to: null }); S.stock['org:' + id] = {}; S.targets[id] = { volume: intOf(p.volume) || 300, ca: intOf(p.ca) || 2000000 };
    audit('Création de ' + p.type.toLowerCase() + ' « ' + name + ' »'); return { id: id, msg: 'Organisation créée avec son contrat' }; },
  commercialCreate: function (p, a) { needRole(a, ['manager']); var name = str(p.name, 60); must(name, 'Nom obligatoire.'); must(CITIES[p.city], 'Ville invalide.');
    var n = 1; while (user('com' + n)) n++; var id = 'com' + n; S.users.push({ id: id, name: name, role: 'COM', org: 'dir', city: p.city, phone: str(p.phone, 30), status: 'actif' }); S.stock['com:' + id] = {};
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
  pdvCreate: function (p, a) { needRole(a, ['commercial']); var name = str(p.name, 80); must(name, 'Nom obligatoire.'); var o = org(p.org); must(o && o.com === a.ref, 'Rattachement invalide.');
    var city = CITIES[p.city] ? p.city : 'Abidjan'; must(str(p.commune), 'Commune / quartier obligatoire.');
    var lat = p.lat != null ? +p.lat : null, lng = p.lng != null ? +p.lng : null; if (lat != null) must(lat > 3 && lat < 12 && lng > -10 && lng < -1.5, 'Coordonnées GPS hors Côte d’Ivoire.');
    var xy = lat != null ? gpsToMap(lat, lng) : [CITIES[city][0] + rnd(-10, 10), CITIES[city][1] + rnd(-8, 8)];
    var n = S.pdvs.length + 1; while (pdv('pdv' + n + 'n')) n++;
    var x = { id: 'pdv' + n + 'n', code: 'PDV-CI-' + city.slice(0, 3).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '') + '-' + String(n).padStart(5, '0'), name: name, type: PDV_TYPES.indexOf(p.type) >= 0 ? p.type : 'Boutique', city: city, commune: str(p.commune, 60), org: o.id, com: a.ref,
      x: xy[0], y: xy[1], lat: lat, lng: lng, gpsAcc: p.acc != null ? intOf(p.acc) : null, classe: ['A', 'B', 'C'].indexOf(p.classe) >= 0 ? p.classe : 'C', created: now(), firstSale: null, lastSale: null, lastVisit: null, phone: str(p.tel, 30) || '—', stock: {}, stockAt: null, alc: !!p.alc, photoId: p.photoId || null };
    S.pdvs.push(x); audit('Création du PDV « ' + name + ' » par ' + who()); return { id: x.id, msg: 'PDV créé' + (lat == null ? ' (sans position GPS : à compléter lors de la prochaine visite)' : '') + ' — la première vente l’activera' }; },
  visitFinish: function (p, a) { needRole(a, ['commercial']); var me = user(a.ref); var x = pdv(p.pdv); must(x && x.com === me.id, 'PDV hors de votre portefeuille.');
    must(p.result, 'Résultat de la visite obligatoire.'); must(p.photo || p.photoId || p.photoHash, 'Photo du point de vente obligatoire.');
    var ts = p.ts && +p.ts < now() + 5 * 60000 && +p.ts > now() - 3 * DAY ? +p.ts : now(); // visite saisie hors connexion : horodatage d'origine
    var gps = p.gps || null, flags = [];
    if (!gps || gps.err) flags.push('GPS indisponible');
    else if (x.lat != null && gps.lat != null) { gps.dist = Math.round(haversine(x.lat, x.lng, gps.lat, gps.lng)); }
    if (gps && gps.dist != null && gps.dist > (S.params.gpsMaxDist || 100)) flags.push('position éloignée');
    if (gps && gps.acc != null && gps.acc > 150) flags.push('précision GPS faible');
    S.photoHashes = S.photoHashes || []; var h = p.photoHash || ''; if (h && S.photoHashes.indexOf(h) >= 0) flags.push('photo réutilisée'); if (h) { S.photoHashes.push(h); if (S.photoHashes.length > 5000) S.photoHashes.splice(0, 1000); }
    var lines = (p.lines || []).map(function (l) { return { sku: l.sku, units: intOf(l.packs) * P(l.sku).upp }; }).filter(function (l) { return l.units > 0; });
    var recent = S.visits.find(function (v) { return v.pdv === x.id && v.by === me.id && ts - v.ts < 2 * HOUR && ts >= v.ts; }); if (recent && !lines.length) flags.push('revisite rapprochée');
    var v = { id: ref('VIS'), pdv: x.id, by: me.id, ts: ts, gps: gps, photo: true, photoId: p.photoId || null, result: str(p.result, 60), status: flags.length ? 'à vérifier' : 'valide', flags: flags, avail: p.avail || {}, comment: str(p.comment, 300), offline: !!p.offline };
    // position de référence du PDV : enregistrée à la première visite géolocalisée fiable
    if (x.lat == null && gps && gps.lat != null && gps.acc != null && gps.acc <= 50) { x.lat = gps.lat; x.lng = gps.lng; var xy = gpsToMap(x.lat, x.lng); x.x = xy[0]; x.y = xy[1]; x.demoPos = false; v.setRef = true; }
    var msg = 'Visite enregistrée';
    if (lines.length) { var seller = p.mode === 'direct' ? 'com:' + me.id : 'org:' + x.org;
      var r = saleWithDelivery({ ts: ts, seller: seller, buyer: x.id, lines: lines, by: me.id, visit: v.id, pay: str(p.pay, 40) || 'Espèces' });
      v.sale = r.s.id; resolveAlerts(x.id, lines.map(function (l) { return l.sku; }), 'vente');
      if (r.s.kind === 'secondaire') notify('org:' + x.org, 'Commande à livrer', x.name + ' · ' + fmt(r.s.amount) + ' (commission provisoire)');
      msg = 'Visite et vente de ' + fmt(r.s.amount) + ' enregistrées · livraison ' + r.mv.id + ' en attente de validation'; }
    S.visits.push(v); x.lastVisit = Math.max(x.lastVisit || 0, ts);
    x.stock = {}; Object.keys(v.avail).forEach(function (k) { var s = v.avail[k]; if (s) x.stock[k] = s === 'present' ? 1 : 0; }); x.stockAt = ts;
    Object.keys(v.avail).filter(function (k) { return v.avail[k] === 'absent'; }).forEach(function (k) { if (!S.alerts.some(function (al) { return al.target === x.id && al.sku === k && al.status !== 'résolue'; })) {
      S.alerts.push({ id: ref('ALT'), ts: ts, prio: x.classe === 'A' ? 'P1' : 'P2', kind: 'Rupture confirmée', target: x.id, sku: k, status: 'ouverte', note: 'Constatée en visite par ' + me.name });
      ['mgr', me.id, 'org:' + x.org].forEach(function (t) { notify(t, 'Rupture ' + (x.classe === 'A' ? 'P1' : 'P2') + ' — ' + P(k).short, x.name); }); } });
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
function notifKeysOf(a) { if (a.role === 'manager') return ['mgr']; if (a.role === 'commercial' || a.role === 'cdi') return [a.ref]; if (a.role === 'pdv') return [a.ref]; return ['org:' + a.ref]; }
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
  var prev = ACTOR; ACTOR = { role: actor.role, ref: actor.ref, name: actor.name || null };
  try { ACTOR.name = actorName(ACTOR) + (actor.login ? ' [' + actor.login + ']' : ''); return f(payload || {}, ACTOR) || {}; }
  finally { ACTOR = prev; }
}

/* ============ Vue filtrée par profil (le serveur n'envoie que les données autorisées) ============ */
function viewFor(st, a) {
  if (a.role === 'manager') return st;
  var prev = S; bindState(st);
  try {
    var v = blankState(st.demo); v.v = st.v; v.params = st.params; v.products = st.products; v.created = st.created;
    var inSet = function (arr) { var o = {}; arr.forEach(function (x) { o[x] = 1; }); return function (k) { return !!o[k]; }; };
    var locs = [], orgIds = [], pdvIds = [], userIds = ['mgr1'];
    if (a.role === 'commercial') { var mine = st.orgs.filter(function (o) { return o.com === a.ref; }).map(function (o) { return o.id; }); orgIds = mine; locs = ['com:' + a.ref].concat(mine.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.com === a.ref || mine.indexOf(p.org) >= 0; }).map(function (p) { return p.id; }); userIds.push(a.ref); }
    else if (a.role === 'distributeur' || a.role === 'partenaire' || a.role === 'cdi') {
      var oid = a.role === 'cdi' ? (user(a.ref) || {}).org : a.ref; var me = org(oid) || {}; var kids = st.orgs.filter(function (o) { return o.partner === oid; }).map(function (o) { return o.id; });
      orgIds = [oid].concat(a.role === 'cdi' ? [] : kids).concat(me.partner ? [me.partner] : []); locs = ['org:' + oid].concat(a.role === 'cdi' ? [] : kids.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.org === oid || (a.role !== 'cdi' && kids.indexOf(p.org) >= 0); }).map(function (p) { return p.id; });
      st.users.forEach(function (u) { if (u.org === oid || u.id === me.com) userIds.push(u.id); }); }
    else if (a.role === 'pdv') { var x = pdv(a.ref) || {}; orgIds = [x.org]; locs = ['org:' + x.org]; pdvIds = [a.ref]; userIds.push(x.com); }
    var L = inSet(locs), O = inSet(orgIds), PV = inSet(pdvIds), U = inSet(userIds);
    v.orgs = st.orgs.filter(function (o) { return o.id === 'dir' || O(o.id); });
    v.users = st.users.filter(function (u) { return U(u.id); });
    v.pdvs = st.pdvs.filter(function (p) { return PV(p.id); });
    v.contracts = st.contracts.filter(function (c) { return O(c.org) && (a.role !== 'pdv') && c.org !== (org(a.ref) || {}).partner; });
    v.attachHist = []; v.stock = {}; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { v[k] = {}; });
    locs.forEach(function (l) { if (st.stock[l]) v.stock[l] = st.stock[l]; ['res', 'quar', 'defst', 'lit'].forEach(function (k) { if (st[k] && st[k][l]) v[k][l] = st[k][l]; }); });
    var myLoc = actorLoc(a);
    v.moves = st.moves.filter(function (m) { return L(m.from) || L(m.to) || PV(m.to); }).map(function (m) {
      if (a.role === 'pdv' && m.to !== a.ref) return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: '—', status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: '—' };
      if (a.role === 'cdi') return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: m.to, status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: m.by, sale: m.sale };
      return m; });
    var sellerOk = function (s) { return L(s.seller) || PV(s.buyer) || (a.role === 'commercial' && s.by === a.ref); };
    v.sales = a.role === 'pdv' ? st.sales.filter(function (s) { return s.buyer === a.ref; }).map(function (s) { return { id: s.id, ts: s.ts, seller: s.seller, buyer: s.buyer, lines: s.lines.map(function (l) { return { sku: l.sku, units: l.units, price: l.price, total: l.total }; }), amount: s.amount, packs: s.packs, deliv: s.deliv, status: '', reversed: 0, kind: s.kind }; })
      : a.role === 'cdi' ? st.sales.filter(function (s) { return s.seller === myLoc && s.agent === a.ref; }) : st.sales.filter(sellerOk);
    var saleIds = inSet(v.sales.map(function (s) { return s.id; }));
    if (a.role === 'distributeur' || a.role === 'partenaire') { v.comm = st.comm.filter(function (c) { return c.ben === a.ref || (c.type === 'indirecte' && c.ben === a.ref); });
      v.versements = st.versements.filter(function (x) { return x.org === a.ref; }); v.payments = st.payments.filter(function (x) { return x.ben === a.ref; });
      v.supplies = st.supplies.filter(function (x) { return O(x.org); }); v.avoirs = st.avoirs.filter(function (x) { return x.org === a.ref; });
      // créances des distributeurs rattachés : agrégées (sans le détail des versements)
      v.orders = st.orders.filter(function (x) { return x.org === a.ref; }); }
    else { v.comm = []; v.versements = []; v.payments = []; v.supplies = []; v.avoirs = []; v.orders = a.role === 'pdv' ? st.orders.filter(function (x) { return x.pdv === a.ref; }) : a.role === 'commercial' ? st.orders.filter(function (x) { return O(x.org); }) : []; }
    void saleIds;
    v.visits = a.role === 'commercial' ? st.visits.filter(function (x) { return x.by === a.ref; }) : [];
    v.defects = st.defects.filter(function (d) { return L(d.loc); });
    v.losses = st.losses.filter(function (l) { return L(l.loc); });
    v.alerts = st.alerts.filter(function (al) { return PV(al.target) || L(al.target); });
    v.notifs = st.notifs.filter(function (n) { return notifKeysOf(a).indexOf(n.to) >= 0; });
    v.targets = {}; Object.keys(st.targets).forEach(function (k) { if (k === a.ref || O(k) || U(k)) v.targets[k] = st.targets[k]; });
    v.ledger = (st.ledger || []).filter(function (e) { return L(e.loc); }).slice(-3000);
    v.audit = []; v.cancelled = []; v.anomalies = [];
    v.session = {}; v.role = a.role;
    return v;
  } finally { S = prev; if (prev) bindState(prev); }
}

/* ============ Règles de visibilité par collection (serveur : envoi des seules différences) ============
   Mêmes règles que viewFor, mais ligne par ligne : le serveur peut ainsi filtrer une ligne modifiée sans recalculer
   toute la vue. « sig » résume le périmètre de l'utilisateur : s'il change (rattachement, nouveau PDV…), le serveur
   renvoie la vue complète. Les tests vérifient que les vues construites avec ces règles sont identiques à viewFor. */
function viewRules(st, a) {
  if (a.role === 'manager') return null;
  var prev = S; bindState(st);
  try {
    var inSet = function (arr) { var o = {}; arr.forEach(function (x) { o[x] = 1; }); return function (k) { return !!o[k]; }; };
    var locs = [], orgIds = [], pdvIds = [], userIds = ['mgr1'];
    if (a.role === 'commercial') { var mine = st.orgs.filter(function (o) { return o.com === a.ref; }).map(function (o) { return o.id; }); orgIds = mine; locs = ['com:' + a.ref].concat(mine.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.com === a.ref || mine.indexOf(p.org) >= 0; }).map(function (p) { return p.id; }); userIds.push(a.ref); }
    else if (a.role === 'distributeur' || a.role === 'partenaire' || a.role === 'cdi') {
      var oid = a.role === 'cdi' ? (user(a.ref) || {}).org : a.ref; var me = org(oid) || {}; var kids = st.orgs.filter(function (o) { return o.partner === oid; }).map(function (o) { return o.id; });
      orgIds = [oid].concat(a.role === 'cdi' ? [] : kids).concat(me.partner ? [me.partner] : []); locs = ['org:' + oid].concat(a.role === 'cdi' ? [] : kids.map(function (x) { return 'org:' + x; }));
      pdvIds = st.pdvs.filter(function (p) { return p.org === oid || (a.role !== 'cdi' && kids.indexOf(p.org) >= 0); }).map(function (p) { return p.id; });
      st.users.forEach(function (u) { if (u.org === oid || u.id === me.com) userIds.push(u.id); }); }
    else if (a.role === 'pdv') { var x = pdv(a.ref) || {}; orgIds = [x.org]; locs = ['org:' + x.org]; pdvIds = [a.ref]; userIds.push(x.com); }
    var L = inSet(locs), O = inSet(orgIds), PV = inSet(pdvIds), U = inSet(userIds);
    var myLoc = actorLoc(a), myPartner = (org(a.ref) || {}).partner, nk = notifKeysOf(a), NK = inSet(nk);
    var sig = JSON.stringify([a.role, a.ref, locs, orgIds, pdvIds, userIds, myLoc, myPartner || null, nk]);
    var R = {};
    R.orgs = { f: function (o) { return o.id === 'dir' || O(o.id); } };
    R.users = { f: function (u) { return U(u.id); } };
    R.pdvs = { f: function (p) { return PV(p.id); } };
    R.contracts = { f: function (c) { return O(c.org) && a.role !== 'pdv' && c.org !== myPartner; } };
    R.moves = { f: function (m) { return L(m.from) || L(m.to) || PV(m.to); }, m: function (m) {
      if (a.role === 'pdv' && m.to !== a.ref) return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: '—', status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: '—' };
      if (a.role === 'cdi') return { id: m.id, ts: m.ts, type: m.type, from: m.from, to: m.to, status: m.status, lines: m.lines, noStock: m.noStock, hist: [], by: m.by, sale: m.sale };
      return m; } };
    if (a.role === 'pdv') R.sales = { f: function (s) { return s.buyer === a.ref; }, m: function (s) { return { id: s.id, ts: s.ts, seller: s.seller, buyer: s.buyer, lines: s.lines.map(function (l) { return { sku: l.sku, units: l.units, price: l.price, total: l.total }; }), amount: s.amount, packs: s.packs, deliv: s.deliv, status: '', reversed: 0, kind: s.kind }; } };
    else if (a.role === 'cdi') R.sales = { f: function (s) { return s.seller === myLoc && s.agent === a.ref; } };
    else R.sales = { f: function (s) { return L(s.seller) || PV(s.buyer) || (a.role === 'commercial' && s.by === a.ref); } };
    if (a.role === 'distributeur' || a.role === 'partenaire') {
      R.comm = { f: function (c) { return c.ben === a.ref; } }; R.versements = { f: function (v) { return v.org === a.ref; } }; R.payments = { f: function (p) { return p.ben === a.ref; } };
      R.supplies = { f: function (x) { return O(x.org); } }; R.avoirs = { f: function (x) { return x.org === a.ref; } }; R.orders = { f: function (x) { return x.org === a.ref; } };
    } else if (a.role === 'pdv') R.orders = { f: function (x) { return x.pdv === a.ref; } };
    else if (a.role === 'commercial') R.orders = { f: function (x) { return O(x.org); } };
    if (a.role === 'commercial') R.visits = { f: function (x) { return x.by === a.ref; } };
    R.defects = { f: function (d) { return L(d.loc); } }; R.losses = { f: function (l) { return L(l.loc); } };
    R.alerts = { f: function (al) { return PV(al.target) || L(al.target); } };
    R.notifs = { f: function (n) { return NK(n.to); } };
    R.ledger = { f: function (e) { return L(e.loc); }, tail: 3000 };
    // documents : valeur filtrée recalculée à chaque changement (petits objets)
    var D = {};
    D.stock = function (s) { var o = {}; locs.forEach(function (l) { if (s.stock[l]) o[l] = s.stock[l]; }); return o; };
    ['res', 'quar', 'defst', 'lit'].forEach(function (k) { D[k] = function (s) { var o = {}; locs.forEach(function (l) { if (s[k] && s[k][l]) o[l] = s[k][l]; }); return o; }; });
    D.targets = function (s) { var o = {}; Object.keys(s.targets).forEach(function (k) { if (k === a.ref || O(k) || U(k)) o[k] = s.targets[k]; }); return o; };
    ['params', 'products', 'created', 'v'].forEach(function (k) { D[k] = function (s) { return s[k]; }; });
    D.demo = function (s) { return !!s.demo; };
    return { sig: sig, colls: R, docs: D, blank: blankState(st.demo), role: a.role };
  } finally { S = prev; if (prev) bindState(prev); }
}

/* Application d'une différence envoyée par le serveur (navigateur ; partagé avec les tests).
   st : état du navigateur ; idx : { collection: [[clé, rang], …] } aligné sur st ; lim : { collection: nb max de lignes gardées (les plus récentes) }. */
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
  Object.keys(d.docs || {}).forEach(function (k) { st[k] = d.docs[k]; });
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
  return issues;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { runCommand: runCommand, setTxHook: setTxHook, viewRules: viewRules, applyDelta: applyDelta, seed: seed, blankState: blankState, migrate: migrate, viewFor: viewFor, bindState: bindState, integrityCheck: integrityCheck,
  getState: function () { return S; }, avail: avail, availRaw: availRaw, dueOf: dueOf, overdueOf: overdueOf, qOf: qOf, stockOf: stockOf, computeAlerts: computeAlerts, commSum: commSum, P: P, PK: PK, ENGINE_VERSION: ENGINE_VERSION,
  T: { ADJ: T_ADJ, RET: T_RET, ENTRY: T_ENTRY, DEFOUT: T_DEFOUT }, actorLoc: actorLoc, notifKeysOf: notifKeysOf };
