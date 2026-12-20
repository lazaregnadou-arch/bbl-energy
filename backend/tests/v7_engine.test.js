/* Recette V7.0 détaillée — règles métier exécutées par le moteur serveur (sections 19, 20, 21)
   Chaque test passe par les vraies commandes (runCommand), comme le serveur. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const RPT = require('../src/reports.js');
const DAY = 864e5;

const M = { role: 'manager', ref: 'mgr1' }, DG = { role: 'dg', ref: 'dg1' }, DAF = { role: 'daf', ref: 'daf1' }, R = { role: 'rcom', ref: 'rcom1' };
const C1 = { role: 'commercial', ref: 'com1' }, C2 = { role: 'commercial', ref: 'com2' }, D1 = { role: 'distributeur', ref: 'd1' }, D2 = { role: 'distributeur', ref: 'd2' }, P1 = { role: 'partenaire', ref: 'p1' };
const CI1 = { role: 'cdi', ref: 'ci1' }, CI2 = { role: 'cdi', ref: 'ci2' };
const P = { has: 'non', deployed: 'non' }; // constat minimal
let S;
/* exécution atomique comme sur le serveur : en cas de refus, l'état est restauré */
function run(cmd, payload, actor) { const snap = JSON.stringify(S); try { return E.runCommand(cmd, payload, actor); } catch (e) { S = JSON.parse(snap); E.bindState(S); throw e; } }
function fixture() {
  S = E.blankState(false); E.bindState(S);
  S.orgs.push({ id: 'p1', type: 'Partenaire', name: 'Partenaire A', city: 'Abidjan', com: 'com1', partner: null }, { id: 'd1', type: 'Distributeur', name: 'Distributeur A', city: 'Abidjan', com: 'com1', partner: 'p1' }, { id: 'd2', type: 'Distributeur', name: 'Distributeur B', city: 'Bouaké', com: 'com2', partner: null });
  S.users.push({ id: 'com1', name: 'Koffi', role: 'COM', org: 'dir', city: 'Abidjan' }, { id: 'com2', name: 'Awa', role: 'COM', org: 'dir', city: 'Bouaké' }, { id: 'ci1', name: 'Serge', role: 'CDI', org: 'd1' }, { id: 'ci2', name: 'Didier', role: 'CDI', org: 'p1' });
  const mk = (id, o, c, city) => ({ id, code: 'PDV-' + id, name: 'PDV ' + id, type: 'Boutique', city: city || 'Abidjan', commune: 'Cocody', org: o, com: c, x: 100, y: 100, lat: null, lng: null, classe: 'B', created: Date.now() - 50 * DAY, firstSale: null, lastSale: null, lastVisit: null, phone: '', stock: {}, alc: false });
  S.pdvs.push(mk('pdv1', 'd1', 'com1'), mk('pdv2', 'd1', 'com1'), mk('pdv3', 'p1', 'com1'), mk('pdv4', 'd2', 'com2', 'Bouaké'));
  ['org:p1', 'org:d1', 'org:d2', 'com:com1', 'com:com2'].forEach(l => { S.stock[l] = {}; });
  run('visCatalogSave', { name: 'Affiche BBL Energy', type: 'Affiche', gamme: 'BBL Energy' }, M); // SUP-0001
  run('visCatalogSave', { name: 'Kakémono Turbo', type: 'Kakémono', gamme: 'Turbo' }, M);          // SUP-0002
  run('visEntry', { ref: 'SUP-0001', qty: 100, docRef: 'BL-1' }, R); run('visEntry', { ref: 'SUP-0002', qty: 30, docRef: 'BL-2' }, R);
}
const dot = (from, to, ref, qty, approver, extra) => { const id = run('visDotCreate', Object.assign({ to, ref, qty }, extra || {}), from).id; if (approver) run('visDotDecide', { id, decision: 'approve' }, approver); return id; };
const ymd = (daysAgo, h, m) => { const d = new Date(Date.now() - daysAgo * DAY); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m || 0); };
function visit(actor, pdvId, startTs, endTs, extra) {
  const vid = 'VIS-T' + Math.random().toString(36).slice(2, 10).toUpperCase();
  run('visitStart', { vid, pdv: pdvId, startTs }, actor);
  if (endTs == null) return vid;
  run('visitFinish', Object.assign({ vid, pdv: pdvId, photo: true, result: 'Stock suffisant', startTs, endTs, vis: P }, extra || {}), actor); return vid;
}
const notifs = (to, re) => S.notifs.filter(n => n.to === to && re.test(n.title)).length;
const stockOf = (loc, ref) => E.vsGet(loc, ref);

/* ===================== Section 20 : horaires ===================== */
test('H01 — deux visites (07h30 et 17h00, dernière fin 17h30) : début 07h30, fin 17h30, amplitude 10h00', () => {
  fixture(); visit(C1, 'pdv1', ymd(1, 7, 30), ymd(1, 8, 0)); visit(C1, 'pdv2', ymd(1, 17, 0), ymd(1, 17, 30));
  const rg = E.periodRange('jour', ymd(1, 12)); const h = E.hoursTable(['com1'], rg[0], rg[1])[0].h;
  assert.equal(E.hhmm(h.firstStart), '07h30'); assert.equal(E.hhmm(h.lastEnd), '17h30'); assert.equal(h.avgAmp, 600); assert.equal(E.hhmm(h.avgAmp), '10h00'); assert.equal(h.visits, 2);
});
test('H02 — 25 visites sur une amplitude de 10 h : productivité 2,5 visites/h', () => {
  const t0 = Date.UTC(2026, 10, 2, 7, 30); const L = Array.from({ length: 25 }, (_, i) => ({ id: 'v' + i, startTs: t0 + i * 22 * 60000, endTs: t0 + i * 22 * 60000 + 10 * 60000 }));
  L[24].endTs = t0 + 600 * 60000; const h = E.hoursOf(L, t0 - 3600e3, t0 + DAY);
  assert.equal(h.avgAmp, 600); assert.equal(h.prod, 2.5);
});
test('H03 — aucune visite : « Aucune activité terrain enregistrée », aucun 00h00 fictif', () => {
  const h = E.hoursOf([], 0, Date.now()); assert.equal(h.empty, true); assert.equal(h.emptyLabel, 'Aucune activité terrain enregistrée');
  assert.equal(h.firstStart, null); assert.equal(h.avgAmp, null); assert.equal(h.prod, null); assert.equal(E.hhmm(h.firstStart), '—'); assert.notEqual(E.hhmm(h.avgStart), '00h00');
});
test('H04 — dernière visite non terminée : fin manquante signalée, pas d’amplitude définitive', () => {
  fixture(); visit(C1, 'pdv1', ymd(1, 8, 0), ymd(1, 8, 20)); visit(C1, 'pdv2', ymd(1, 15, 0), null);
  const rg = E.periodRange('jour', ymd(1, 12)); const h = E.hoursTable(['com1'], rg[0], rg[1])[0].h;
  assert.equal(h.days[0].missingEnd, true); assert.equal(h.days[0].amp, null); assert.equal(h.avgAmp, null); assert.equal(h.prod, null); assert.equal(h.missingDays, 1);
  assert.equal(E.hhmm(h.firstStart), '08h00'); assert.equal(h.visits, 2, 'la visite non terminée reste comptée');
  assert.equal(S.visits.find(v => v.open).result, 'Visite non terminée');
});
test('H05 — visite hors connexion : heures réelles conservées après synchronisation, aucun doublon', () => {
  fixture(); const st = ymd(2, 9, 15), en = ymd(2, 9, 40);
  const p = { vid: 'VIS-OFFLINE01', pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: st, endTs: en, offline: true, vis: P, opId: 'OP-H05' };
  run('visitFinish', p, C1); const r2 = run('visitFinish', Object.assign({}, p), C1);
  assert.equal(r2.dup, true); assert.equal(S.visits.length, 1); assert.equal(S.visits[0].startTs, st); assert.equal(S.visits[0].endTs, en);
  assert.deepEqual(E.integrityCheck(), []);
});
test('H06 — partenaire et son commercial : activités personnelles distinctes, consolidation sans doublon', () => {
  fixture(); visit(P1, 'pdv3', ymd(1, 8, 0), ymd(1, 8, 30)); visit(CI2, 'pdv3', ymd(1, 10, 0), ymd(1, 10, 20)); visit(CI2, 'pdv3', ymd(1, 16, 0), ymd(1, 16, 30));
  const rg = E.periodRange('jour', ymd(1, 12)); const rows = E.hoursTable(['org:p1', 'ci2'], rg[0], rg[1]);
  const own = rows.find(r => r.key === 'org:p1'), cdi = rows.find(r => r.key === 'ci2'), cons = rows.find(r => r.consolidated);
  assert.equal(own.h.visits, 1); assert.equal(cdi.h.visits, 2); assert.equal(cons.h.visits, 3); assert.equal(E.hhmm(cons.h.firstStart), '08h00'); assert.equal(E.hhmm(cons.h.lastEnd), '16h30');
});
test('H07 — accès hors portefeuille : les visites (et donc les exports) d’un autre portefeuille ne sont pas transmises', () => {
  fixture(); visit(C1, 'pdv1', ymd(1, 8), ymd(1, 9)); visit(C2, 'pdv4', ymd(1, 8), ymd(1, 9)); visit(CI1, 'pdv1', ymd(1, 10), ymd(1, 11));
  const v2 = E.viewFor(S, C2); assert.ok(v2.visits.every(v => v.by === 'com2')); assert.equal(v2.visits.length, 1);
  const v1 = E.viewFor(S, C1); assert.equal(v1.visits.length, 2, 'commercial : propre activité + commercial externe de son réseau');
  const vc = E.viewFor(S, CI1); assert.ok(vc.visits.every(v => v.by === 'ci1'));
  const vd = E.viewFor(S, DAF); assert.ok(vd.visits.every(v => v.startTs === undefined && v.endTs === undefined), 'DAF : aucun droit sur les horaires');
  E.bindState(S);
});
test('H08 — rapport : heures, moyennes, amplitude, productivité et données manquantes présents', () => {
  fixture(); visit(C1, 'pdv1', ymd(1, 7, 30), ymd(1, 8, 0)); visit(C1, 'pdv2', ymd(1, 17, 0), ymd(1, 17, 30));
  const rg = E.periodRange('jour', ymd(1, 12)); const R0 = E.reportData({ type: 'daily', from: rg[0], to: rg[1], scope: { kind: 'national', id: 'CI' } }, { now: Date.now(), sync: {} });
  assert.equal(R0.hours.avgStart, '07h30'); assert.equal(R0.hours.avgEnd, '17h30'); assert.equal(R0.hours.avgAmp, '10h00'); assert.equal(R0.hours.prod, 0.2);
  assert.ok(R0.missing.length > 0, 'acteurs sans synchronisation signalés'); const txt = E.reportText(R0); assert.match(txt, /RAPPORT PROVISOIRE/); assert.match(txt, /début moyen 07h30/);
});
test('H09 — aucun horaire imposé : ni seuil horaire, ni alerte de retard, ni sanction', () => {
  fixture(); const n0 = S.notifs.length, a0 = S.alerts.length; visit(C1, 'pdv1', ymd(1, 11, 45), ymd(1, 12, 0), { gps: { lat: 5.36, lng: -4.0, acc: 10 } });
  assert.ok(!S.visits[0].flags.some(f => /heure|retard|horaire/i.test(f)));
  assert.equal(S.alerts.length, a0); assert.equal(S.notifs.length, n0); assert.ok(!Object.keys(S.params).some(k => /heure|hour|retardVisite|debut/i.test(k)));
  assert.ok(!E.computeAlerts().some(a => /retard de visite|horaire/i.test(a.kind))); assert.equal(S.visits[0].status, 'valide');
});

/* ===================== Section 21 : visibilité et dotations ===================== */
test('T01 — « Oui » rend l’état obligatoire ; « Non » enregistre « Non applicable »', () => {
  fixture(); const vid = 'VIS-T01AAAA';
  assert.throws(() => run('visitFinish', { vid, pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(0, 1), vis: { has: 'oui', deployed: 'non' } }, C1), /état de la visibilité/);
  assert.throws(() => run('visitFinish', { vid, pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(0, 1), vis: { deployed: 'non' } }, C1), /supports de visibilité BBL/);
  run('visitFinish', { vid, pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(0, 1), vis: { has: 'non', state: 'bon', deployed: 'non' } }, C1);
  assert.equal(S.vis.obs[0].state, 'Non applicable'); assert.equal(E.pdvVisState('pdv1').code, 'non'); assert.equal(E.pdvVisState('pdv2').code, 'ne', 'non évalué ≠ sans visibilité');
});
test('T02 — trois visites sans installation : aucun PDV ni déploiement supplémentaire', () => {
  fixture(); const pdvs0 = S.pdvs.length; for (let i = 0; i < 3; i++) visit(C1, 'pdv1', ymd(0, 1) - i * 3600e3 * 3, ymd(0, 1) - i * 3600e3 * 3 + 600e3, { vis: { has: 'oui', state: 'moyen', deployed: 'non' } });
  assert.equal(S.pdvs.length, pdvs0); assert.equal(S.vis.deployments.length, 0); assert.equal(S.vis.obs.length, 3); assert.equal(E.visKpis().evaluated, 1); assert.equal(E.visKpis().deployed, 0);
});
test('T03 — dotation 20, affectation 10, installation 3 : 17 disponibles dans le réseau après approbations', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 20, C1); dot(C1, 'org:d1', 'SUP-0001', 10, D1);
  visit(D1, 'pdv1', ymd(0, 1), ymd(0, 1) + 900e3, { vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 3 }] }, depPhoto: true });
  assert.equal(stockOf('com:com1', 'SUP-0001').avail + stockOf('org:d1', 'SUP-0001').avail, 17);
  assert.equal(E.visKpis({ locs: ['com:com1', 'org:d1'] }).available, 17); assert.equal(stockOf('central', 'SUP-0001').avail, 80);
  const k = E.visKpis(); assert.equal(k.received, 20, 'reçu national = dotations centrales, sans double comptage des affectations'); assert.equal(k.deployRate, 15);
  assert.deepEqual(E.integrityCheck(), []);
});
test('T04 — rejet motivé : aucun crédit du bénéficiaire, réservation libérée, Communication et expéditeur informés', () => {
  fixture(); const id = dot(R, 'org:d1', 'SUP-0001', 12, null);
  assert.equal(stockOf('central', 'SUP-0001').res, 12); assert.equal(stockOf('org:d1', 'SUP-0001').avail, 0, 'rien de crédité avant approbation');
  assert.throws(() => run('visDotDecide', { id, decision: 'reject', reason: '' }, D1), /motif/);
  run('visDotDecide', { id, decision: 'reject', reason: 'Quantité non conforme' }, D1);
  assert.equal(stockOf('org:d1', 'SUP-0001').recv, 0); assert.equal(stockOf('central', 'SUP-0001').res, 0); assert.equal(stockOf('central', 'SUP-0001').avail, 100);
  assert.ok(notifs('rcom', /rejetée/) >= 1); assert.throws(() => run('visDotDecide', { id, decision: 'approve' }, D1), /déjà été traitée/);
  // supports déjà expédiés : retour à régulariser avant remise en disponible
  const id2 = dot(R, 'org:d1', 'SUP-0001', 5, null, { shipped: true }); run('visDotDecide', { id: id2, decision: 'reject', reason: 'Endommagés' }, D1);
  assert.equal(stockOf('central', 'SUP-0001').avail, 95); run('visDotReturn', { id: id2, received: 4 }, R);
  assert.equal(stockOf('central', 'SUP-0001').avail, 99); assert.equal(stockOf('central', 'SUP-0001').lost, 1); assert.deepEqual(E.integrityCheck(), []);
});
test('T05 — pas de réponse à J+7 : alerte Communication, DG, DCM et bénéficiaire, sans approbation automatique', () => {
  fixture(); const id = dot(R, 'org:d2', 'SUP-0002', 6, null); const d = S.vis.dotations.find(x => x.id === id);
  run('visReminders', {}, { role: 'system', ref: 'system' }); assert.equal(notifs('rcom', /7 jours/), 0, 'pas d’alerte avant 7 jours');
  d.ts = Date.now() - 7 * DAY - 60e3; run('visReminders', {}, { role: 'system', ref: 'system' });
  ['rcom', 'dg', 'mgr', 'org:d2'].forEach(k => assert.equal(notifs(k, /7 jours/), 1, k));
  assert.equal(d.status, 'en attente'); assert.equal(stockOf('org:d2', 'SUP-0002').avail, 0);
  run('visReminders', {}, { role: 'system', ref: 'system' }); assert.equal(notifs('rcom', /7 jours/), 1, 'alerte non dupliquée');
  assert.throws(() => run('visReminders', {}, C1), /non autorisée/);
});
test('T06 — notification DG et DCM après dotation et après déploiement (sans validation de leur part)', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, null); assert.equal(notifs('dg', /dotation/i), 1); assert.equal(notifs('mgr', /dotation/i), 1);
  run('visDotDecide', { id: S.vis.dotations[0].id, decision: 'approve' }, C1); assert.ok(notifs('dg', /approuvée/) >= 1);
  visit(C1, 'pdv1', ymd(0, 1), ymd(0, 1) + 600e3, { vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 2 }] }, depPhoto: true });
  assert.equal(notifs('dg', /Déploiement/), 1); assert.equal(notifs('mgr', /Déploiement/), 1); assert.equal(notifs('rcom', /Déploiement/), 1);
  assert.equal(S.vis.deployments[0].status, 'validé', 'aucune validation DG/DCM requise');
});
test('T07 — retransmission hors connexion : aucune double déduction', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, C1);
  const p = { vid: 'VIS-T07AAAAA', pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(1, 9), endTs: ymd(1, 9, 20), offline: true, opId: 'OP-T07', depPhoto: true, vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 4 }] } };
  run('visitFinish', JSON.parse(JSON.stringify(p)), C1); run('visitFinish', JSON.parse(JSON.stringify(p)), C1); run('visitFinish', JSON.parse(JSON.stringify(p)), C1);
  assert.equal(stockOf('com:com1', 'SUP-0001').avail, 6); assert.equal(S.vis.deployments.length, 1); assert.equal(S.visits.length, 1);
  // sans identifiant d'opération, la même visite (même identifiant de visite) est aussi refusée en double
  assert.throws(() => run('visitFinish', Object.assign(JSON.parse(JSON.stringify(p)), { opId: null }), C1), /déjà/);
  // stock insuffisant à la synchronisation : saisie conservée, en attente de régularisation DCM, aucun déstockage
  run('visitFinish', Object.assign(JSON.parse(JSON.stringify(p)), { vid: 'VIS-T07BBBBB', opId: 'OP-T07B', vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 50 }] } }), C1);
  const pend = S.vis.deployments.find(d => d.status === 'en attente de régularisation'); assert.ok(pend); assert.equal(stockOf('com:com1', 'SUP-0001').avail, 6);
  assert.throws(() => run('visDepResolve', { id: pend.id, decision: 'valider' }, M), /insuffisant/); run('visDepResolve', { id: pend.id, decision: 'rejeter', reason: 'Quantité erronée' }, M);
  assert.deepEqual(E.integrityCheck(), []);
});
test('T08 — refus hors périmètre ou stock insuffisant', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, C1); dot(R, 'org:d1', 'SUP-0001', 5, D1);
  assert.throws(() => run('visDotCreate', { to: 'org:d2', ref: 'SUP-0001', qty: 1 }, C1), /hors périmètre/, 'commercial → distributeur non rattaché');
  assert.throws(() => run('visDotCreate', { to: 'cdi:ci2', ref: 'SUP-0001', qty: 1 }, D1), /hors périmètre/, 'distributeur → commercial d’une autre structure');
  assert.throws(() => run('visDotCreate', { to: 'org:p1', ref: 'SUP-0001', qty: 1 }, D1), /hors périmètre/, 'transfert horizontal');
  assert.throws(() => run('visDotCreate', { to: 'org:d1', ref: 'SUP-0001', qty: 11 }, C1), /insuffisant/);
  assert.throws(() => run('visDotCreate', { to: 'org:d1', ref: 'SUP-0001', qty: 1 }, DAF), /non autorisée/); assert.throws(() => run('visDotCreate', { to: 'org:d1', ref: 'SUP-0001', qty: 1 }, CI1), /non autorisée/);
  assert.throws(() => run('visEntry', { ref: 'SUP-0001', qty: 5, docRef: 'X' }, M), /non autorisée/); assert.throws(() => run('visCatalogSave', { name: 'X', type: 'Affiche', gamme: 'Turbo' }, R), /non autorisée/);
  assert.throws(() => run('visCatalogSave', { name: 'X', type: 'Affiche', gamme: 'Turbo' }, DG), /non autorisée/);
  const id = dot(R, 'org:d2', 'SUP-0001', 1, null); assert.throws(() => run('visDotDecide', { id, decision: 'approve' }, D1), /bénéficiaire/);
  assert.throws(() => visit(D1, 'pdv4', ymd(0, 1), ymd(0, 1) + 1e5), /portefeuille/, 'visite d’un PDV hors structure');
  assert.throws(() => run('visitFinish', { pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(0, 1), vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 99 }] }, depPhoto: true }, C1), /insuffisant/);
  assert.deepEqual(E.integrityCheck(), []);
});
test('T09 — vues par profil, cartographie et besoins actualisés après installation', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, C1); dot(R, 'com:com2', 'SUP-0002', 4, C2);
  visit(C1, 'pdv1', ymd(1, 9), ymd(1, 9, 30), { vis: { has: 'non', deployed: 'non', needs: [{ type: 'Affiche', gamme: 'BBL Energy', qtyNeed: 3, qtyReplace: 1 }] } });
  visit(C1, 'pdv1', ymd(1, 11), ymd(1, 11, 30), { vis: { has: 'non', deployed: 'non', needs: [{ type: 'Affiche', gamme: 'BBL Energy', qtyNeed: 3, qtyReplace: 1 }] } });
  assert.equal(S.vis.needs.length, 1, 'constat répété : besoin mis à jour, pas additionné'); assert.equal(E.visKpis().needsQty, 4);
  assert.equal(E.pdvVisState('pdv1').code, 'non');
  visit(C1, 'pdv1', ymd(0, 1), ymd(0, 1) + 600e3, { vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 3 }] }, depPhoto: true });
  assert.equal(E.pdvVisState('pdv1').code, 'bon', 'carte : état après installation'); assert.equal(S.vis.needs[0].qtyNeed, 0); assert.equal(S.vis.needs[0].qtyReplace, 1); assert.equal(E.visKpis().needsQty, 1);
  const v2 = E.viewFor(S, C2); assert.ok(!v2.vis.stock['com:com1'] && v2.vis.dotations.every(d => d.to === 'com:com2' || d.from === 'com:com2')); assert.ok(v2.vis.obs.every(o => o.pdv === 'pdv4'));
  const vr = E.viewFor(S, R); assert.equal(vr.sales.length, 0); assert.equal(vr.versements.length, 0); assert.equal(vr.comm.length, 0); assert.ok(vr.pdvs.every(p => p.lastSale === undefined && p.firstSale === undefined)); assert.ok(vr.vis.stock.central);
  const vc = E.viewFor(S, CI1); assert.ok(vc.vis.obs.every(o => o.by === 'ci1')); assert.deepEqual(Object.keys(vc.vis.stock).filter(l => l !== 'cdi:ci1'), []);
  const vg = E.viewFor(S, DAF); assert.equal(vg.vis.obs.length, S.vis.obs.length, 'DAF : vue nationale en consultation');
  E.bindState(S);
});
test('T10 — rapports à 08h00 (journalier, lundi, 1er du mois), sans doublon et sans aucune commande automatique', () => {
  assert.deepEqual(RPT.dueEditions(Date.UTC(2026, 10, 30, 7, 59)), []);
  const mon1st = Date.UTC(2026, 5, 1, 8, 0); assert.equal(new Date(mon1st).getUTCDay(), 1, '01/06/2026 est un lundi');
  const eds = RPT.dueEditions(mon1st); assert.deepEqual(eds.map(e => e.type), ['daily', 'weekly', 'monthly']);
  assert.equal(eds[1].from, Date.UTC(2026, 4, 25)); assert.equal(eds[2].from, Date.UTC(2026, 4, 1)); assert.equal(eds[2].to, Date.UTC(2026, 5, 1));
  assert.deepEqual(RPT.dueEditions(Date.UTC(2026, 5, 2, 9, 0)).map(e => e.type), ['daily']);
  assert.equal(new Set(RPT.dueEditions(mon1st).concat(RPT.dueEditions(mon1st + 3600e3)).map(e => e.key)).size, 3, 'mêmes clés : aucune édition en double');
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, null); const before = JSON.stringify(S);
  const t = Date.now(); const R0 = E.reportData({ type: 'daily', from: t - DAY, to: t, scope: { kind: 'rcom', id: 'CI' } }, {}); E.reportText(R0);
  assert.equal(JSON.stringify(S), before, 'la génération ne modifie ni stocks, ni dotations, ni ventes, ni commandes');
  assert.ok(Array.isArray(R0.orders)); assert.equal(S.vis.dotations.length, 1); assert.equal(S.moves.length, 0);
  assert.deepEqual(RPT.scopesOf(S).map(s => s.kind).filter((x, i, a) => a.indexOf(x) === i), ['national', 'zone', 'partner', 'distributor', 'rcom'], 'analyses distinctes par zone, partenaire et distributeur');
});
test('T11 — déploiement « Oui » sans photo : blocage avec le message exact, aucun déstockage', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, C1);
  assert.throws(() => run('visitFinish', { pdv: 'pdv1', photo: true, result: 'Stock suffisant', startTs: ymd(0, 1), offline: true, vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 2 }] } }, C1),
    e => e.message === "Veuillez prendre une photo du support de visibilité déployé avant de passer à l'étape suivante.");
  assert.equal(E.VIS_PHOTO_MSG, "Veuillez prendre une photo du support de visibilité déployé avant de passer à l'étape suivante.");
  assert.equal(stockOf('com:com1', 'SUP-0001').avail, 10); assert.equal(S.vis.deployments.length, 0); assert.equal(S.visits.length, 0);
});
test('T12 — déploiement « Non » : passage autorisé sans photo supplémentaire ni déstockage', () => {
  fixture(); dot(R, 'com:com1', 'SUP-0001', 10, C1); const led0 = S.vis.ledger.length;
  visit(C1, 'pdv1', ymd(0, 1), ymd(0, 1) + 600e3, { vis: { has: 'oui', state: 'dégradé', deployed: 'non', items: [{ ref: 'SUP-0001', qty: 5 }] } });
  assert.equal(stockOf('com:com1', 'SUP-0001').avail, 10); assert.equal(S.vis.deployments.length, 0); assert.equal(S.vis.ledger.length, led0); assert.equal(S.visits.length, 1);
});
test('T13 — gamme et référence héritées de la dotation, sans ressaisie du type ; stocks et indicateurs par gamme', () => {
  fixture(); const id1 = dot(R, 'com:com1', 'SUP-0002', 8, C1); const id2 = dot(C1, 'org:d1', 'SUP-0002', 5, D1);
  const d2 = S.vis.dotations.find(d => d.id === id2); assert.equal(d2.gamme, 'Turbo'); assert.equal(d2.type, 'Kakémono'); assert.equal(d2.parent, id1);
  visit(D1, 'pdv2', ymd(0, 1), ymd(0, 1) + 600e3, { vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0002', qty: 2, type: 'Affiche', gamme: 'BBL Energy' }] }, depPhoto: true });
  const dep = S.vis.deployments[0]; assert.equal(dep.gamme, 'Turbo'); assert.equal(dep.type, 'Kakémono', 'le type saisi par le client est ignoré');
  assert.equal(E.visKpis({ gamme: 'Turbo' }).deployed, 2); assert.equal(E.visKpis({ gamme: 'BBL Energy' }).deployed, 0); assert.equal(E.visKpis({ gamme: 'Turbo' }).received, 8);
  assert.throws(() => run('visCatalogSave', { ref: 'SUP-0002', name: 'Kakémono', type: 'Affiche', gamme: 'Turbo' }, M), /non modifiables/);
});
test('T14 — aucun objectif ni R/O de branding', () => {
  fixture(); const k = E.visKpis(); assert.ok(!('target' in k) && !('ro' in k) && !('objectif' in k));
  const t = Date.now(); const txt = E.reportText(E.reportData({ type: 'daily', from: t - DAY, to: t, scope: { kind: 'rcom', id: 'CI' } }, {}));
  assert.ok(!/R\/O/.test(txt.split('\n').filter(l => /Visibilité/.test(l)).join(' '))); assert.ok(!Object.keys(S.targets).some(k2 => /vis|brand/i.test(k2)));
});

/* ===================== Droits de tous les profils sur le module ===================== */
test('droits : chaque profil ne peut exécuter que les opérations de sa matrice', () => {
  fixture(); const id = dot(R, 'com:com1', 'SUP-0001', 5, null);
  const all = { M, DG, DAF, R, C1, D1, P1, CI1, PDV: { role: 'pdv', ref: 'pdv1' } };
  const allowed = { visCatalogSave: ['M'], visEntry: ['R'], visNeedUpdate: ['M', 'R'], visDepResolve: ['M'] };
  for (const [cmd, ok] of Object.entries(allowed)) for (const [k, a] of Object.entries(all)) {
    const payload = { visCatalogSave: { name: 'Test ' + k, type: 'Affiche', gamme: 'Turbo' }, visEntry: { ref: 'SUP-0001', qty: 1, docRef: 'X' }, visNeedUpdate: { id: 'none', status: 'ouvert', reason: 'x' }, visDepResolve: { id: 'none', decision: 'valider' } }[cmd];
    let err = null; try { run(cmd, payload, a); } catch (e) { err = e.message; }
    if (ok.includes(k)) assert.ok(!err || !/non autorisée/.test(err), cmd + ' devrait être permis à ' + k + ' : ' + err); else assert.match(err || '', /non autorisée/, cmd + ' refusé à ' + k);
  }
  for (const [k, a] of Object.entries(all)) { if (k === 'C1') continue; assert.throws(() => run('visDotDecide', { id, decision: 'approve' }, a), /bénéficiaire/, 'approbation par ' + k); }
  for (const k of ['DG', 'DAF', 'M']) assert.throws(() => run('visDotCreate', { to: 'org:d1', ref: 'SUP-0001', qty: 1 }, all[k]), /non autorisée/, 'DG/DAF/DCM ne dotent pas');
  assert.deepEqual(E.integrityCheck(), []);
});
test('migration additive : un état V7.0 existant est complété sans aucune perte', () => {
  const st = E.seed(); const old = JSON.parse(JSON.stringify(st)); delete old.vis; delete old.schema; delete old.opLog; old.users = old.users.filter(u => !['dg1', 'daf1', 'rcom1'].includes(u.id));
  old.visits.forEach(v => { delete v.startTs; delete v.endTs; }); const nSales = old.sales.length, nVis = old.visits.length, stock = JSON.stringify(old.stock);
  const m = E.migrate(old); assert.equal(m.schema, E.SCHEMA); assert.equal(m.sales.length, nSales); assert.equal(m.visits.length, nVis); assert.equal(JSON.stringify(m.stock), stock);
  assert.ok(m.visits.every(v => v.legacy), 'visites antérieures marquées sans heure de fin (aucune heure inventée)'); assert.ok(m.users.some(u => u.role === 'RCOM'));
  E.bindState(m); const h = E.hoursOf(m.visits, 0, Date.now() + DAY); assert.equal(h.avgEnd, null); assert.equal(h.avgAmp, null);
  assert.equal(E.migrate(m), m, 'migration idempotente');
});
