/* Synchronisation par différences (backend/src/sync.js + E.viewParts + E.applyDelta) :
   - la vue complète construite par le serveur (règles par collection + clés des lignes) est identique à E.viewFor, pour chaque profil ;
   - un navigateur qui applique les différences obtient exactement la même vue qu'un rechargement complet,
     quel que soit le moment où il se synchronise (opérations quelconques, changements de périmètre compris), pour les 11 profils. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const { createStore } = require('../src/tracker.js');
const { createSync } = require('../src/sync.js');
const MGR = { role: 'manager', ref: 'mgr1' };
const wire = o => JSON.parse(JSON.stringify(o)); // simule le passage par le réseau

function harness(maxLog) {
  const store = createStore(); let V = 1;
  store.adopt(E.seed()); E.bindState(store.root);
  const sync = createSync(store, E, { version: () => V, maxLog: maxLog || 2000 }); sync.recordFull(V);
  const run = (cmd, payload, actor) => {
    const P = store.begin(); E.bindState(P); E.setTxHook(store);
    try { const r = E.runCommand(cmd, payload, actor); E.bindState(store.root); E.setTxHook(null);
      if (r && r.dup) { store.rollback(); return r; } const ch = store.commit(); V += 1; sync.record(V, ch); return r; }
    catch (e) { store.rollback(); E.bindState(store.root); E.setTxHook(null); throw e; }
  };
  return { store, sync, run, get S() { return store.root; }, get V() { return V; } };
}
function actorsOf(S) {
  return [MGR, { role: 'dg', ref: 'dg1' }, { role: 'daf', ref: 'daf1' }, { role: 'rcom', ref: 'rcom1' }, { role: 'gsenior', ref: 'gs1' }, { role: 'gest', ref: 'g1' }, { role: 'gest', ref: 'g2' },
    { role: 'commercial', ref: 'com1' }, { role: 'commercial', ref: 'com2' }, { role: 'distributeur', ref: 'd1' }, { role: 'distributeur', ref: 'd2' },
    { role: 'partenaire', ref: 'p1' }, { role: 'cdi', ref: S.users.find(u => u.role === 'CDI').id }, { role: 'pdv', ref: S.session.pdv || S.pdvs[0].id }];
}
/* navigateur simulé */
function client(H, a) {
  const c = { a, v: 0, state: null, idx: null, scope: '', lim: {}, deltas: 0, fulls: 0 };
  c.full = () => { const r = JSON.parse(H.sync.fullJSON(a)); c.v = r.v; c.state = r.state; c.idx = r.idx; c.scope = r.scope; c.lim = r.lim; c.fulls++; };
  c.sync = () => {
    if (c.v === H.V) return;
    const d = H.sync.delta(c.v, a, c.scope);
    if (!d) return c.full();
    const r = wire(d); assert.equal(r.from, c.v); E.applyDelta(c.state, c.idx, c.lim, r.delta); c.v = r.v; c.deltas++;
  };
  c.full(); return c;
}
const expected = (H, a) => wire(a.role === 'manager' ? H.S : E.viewFor(H.S, a));
const same = (x, y, msg) => { if (JSON.stringify(x) !== JSON.stringify(y)) assert.deepEqual(x, y, msg); };

test('vue complète du serveur = viewFor, pour chaque profil', () => {
  const H = harness();
  for (const a of actorsOf(H.S)) same(wire(H.sync.buildView(a).state), expected(H, a), a.role + ' ' + a.ref);
});

test('différences : navigateurs synchronisés au hasard = rechargement complet (1 500 opérations, 14 profils)', () => {
  const H = harness(); const S = () => H.S;
  const clients = actorsOf(S()).map(a => client(H, a));
  let seedN = 23; const rnd = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; }; const pick = a => a[Math.floor(rnd() * a.length)];
  const skus = S().products.map(p => p.sku); const orgs = ['d1', 'd2', 'd3', 'p1', 'p2'];
  const orgActor = o => ({ role: S().orgs.find(x => x.id === o).type === 'Partenaire' ? 'partenaire' : 'distributeur', ref: o });
  const actorOf = loc => loc === 'dir' ? MGR : loc.startsWith('com:') ? { role: 'commercial', ref: loc.slice(4) } : loc.startsWith('gst:') ? { role: 'gest', ref: loc.slice(4) } : loc.startsWith('org:') ? orgActor(loc.slice(4)) : { role: 'pdv', ref: loc };
  const coms = () => S().users.filter(u => u.role === 'COM' && u.status !== 'inactif').map(u => u.id), gests = () => S().users.filter(u => u.role === 'GEST' && u.status !== 'inactif' && u.pf).map(u => u.id);
  const R = { role: 'rcom', ref: 'rcom1' }; let vn = 0;
  const OPS = [
    [14, () => { const o = pick(orgs); H.run('mvRequest', { type: 'Approvisionnement', to: 'org:' + o, lines: [{ sku: pick(skus), units: 24 * (1 + Math.floor(rnd() * 30)) }] }, orgActor(o)); }],
    [4, () => { const g = pick(['g1', 'g2']); H.run('mvRequest', { type: 'Approvisionnement', to: 'gst:' + g, lines: [{ sku: pick(skus), units: 24 * 5 }] }, { role: 'gest', ref: g }); }],
    [3, () => { const g = pick(['g1', 'g2']); const o = pick(orgs); H.run('mvRequest', { from: 'gst:' + g, to: 'org:' + o, lines: [{ sku: pick(skus), units: 24 }] }, { role: 'gest', ref: g }); }],
    [12, () => { const o = pick(orgs); const p = pick(S().pdvs.filter(x => x.org === o)); H.run('sale', { pdv: p.id, lines: [{ sku: pick(skus), packs: 1 + Math.floor(rnd() * 6), price: 9000 }] }, orgActor(o)); }],
    [12, () => { const m = pick(S().moves.filter(x => x.status === 'en attente')); if (m) { const ap = m.from.startsWith('gst:') ? { role: 'gest', ref: m.from.slice(4) } : MGR; rnd() < .8 ? H.run('mvApprove', { id: m.id }, ap) : H.run('mvRefuse', { id: m.id, reason: 'test' }, ap); } }],
    [10, () => { const m = pick(S().moves.filter(x => x.status === 'approuvé')); if (m) H.run('mvShip', { id: m.id }, m.from === 'dir' ? MGR : actorOf(m.from)); }],
    [12, () => { const m = pick(S().moves.filter(x => x.status === 'en transit')); if (m) { const recv = m.to === 'dir' ? MGR : m.to.startsWith('pdv') && !(S().pdvs.find(p => p.id === m.to) || {}).connected ? actorOf(m.from) : actorOf(m.to);
      H.run('mvReceive', { id: m.id, got: m.lines.map(l => rnd() < .85 ? l.units : Math.max(0, l.units - 24)) }, recv); } }],
    [5, () => { const o = pick(orgs); H.run('defDeclare', { loc: 'org:' + o, sku: pick(skus), packs: 1, motif: 'Autre motif', photo: true }, orgActor(o)); }],
    [6, () => { const o = pick(orgs); H.run('versementDeclare', { amount: 1000 * (1 + Math.floor(rnd() * 400)) }, orgActor(o)); const v = S().versements[S().versements.length - 1]; if (v.status === 'à confirmer' && rnd() < .8) H.run('versementConfirm', { id: v.id }, MGR); }],
    [5, () => { const a = pick([[MGR, 'mgr'], [{ role: 'distributeur', ref: 'd1' }, 'org:d1'], [{ role: 'commercial', ref: 'com1' }, 'com1'], [{ role: 'gest', ref: 'g1' }, 'g1'], [{ role: 'dg', ref: 'dg1' }, 'dg']]); H.run('notifRead', { to: a[1] }, a[0]); }],
    [4, () => { const com = pick(coms()); const o = pick(S().orgs.filter(x => x.com === com)); if (o) H.run('pdvCreate', { name: 'PDV test ' + (++vn), org: o.id, city: 'Abidjan', commune: pick(['Cocody', 'Abobo', 'Plateau']), type: 'Boutique', tel: '07' + String(1e7 + vn), confirmNew: true }, { role: 'commercial', ref: com }); }],
    [2, () => { H.run('orgLinks', { org: pick(orgs), com: pick(coms()), gest: pick(gests()), withPdv: rnd() < .5 }, MGR); }],
    [2, () => { H.run('pfAssignOrg', { org: pick(orgs), pf: pick((S().portfolios || []).map(p => p.id)) }, MGR); }],
    [1, () => { H.run('pfAssignGest', { user: pick(['g1', 'g2']), pf: pick((S().portfolios || []).map(p => p.id).concat([null])) }, MGR); }],
    [1, () => { H.run('staffCreate', { kind: 'GEST', name: 'Gestionnaire ' + (++vn), pf: pick((S().portfolios || []).map(p => p.id)) }, MGR); }],
    [2, () => { H.run('ficheUpdate', { id: pick(['d1', 'd2', 'com1', 'g1']), zone: 'Zone ' + Math.floor(rnd() * 5), phone: '0102' + Math.floor(rnd() * 1e6) }, MGR); }],
    [2, () => { H.run('paramsSave', { lowPacks: 5 + Math.floor(rnd() * 20), retardDays: 10, wowDrop: 20, momDrop: 10, gpsMaxDist: 100, versementValidation: true }, MGR); }],
    [2, () => { H.run('targetsSet', { id: pick(['d1', 'com1', 'p1']), volume: 100 + Math.floor(rnd() * 500) }, MGR); }],
    [5, () => { const com = pick(['com1', 'com2']); const p = pick(S().pdvs.filter(x => x.com === com)); if (!p) return; const t0 = Date.now() - Math.floor(rnd() * 3e6), vid = 'VIS-R' + String(++vn).padStart(7, '0');
      H.run('visitStart', { vid, pdv: p.id, startTs: t0 }, { role: 'commercial', ref: com });
      if (rnd() < .8) H.run('visitFinish', { vid, pdv: p.id, photo: true, result: 'Stock suffisant', startTs: t0, endTs: t0 + 9e5, vis: { has: 'non', deployed: 'non' }, opId: 'OP-' + vid }, { role: 'commercial', ref: com }); }],
    [2, () => { H.run('cdiCreate', { name: 'Agent ' + (++vn) }, { role: 'distributeur', ref: pick(['d1', 'd2']) }); }],
    [2, () => { const ids = S().moves.filter(x => x.status === 'en attente' && x.from === 'dir').slice(0, 4).map(x => x.id); if (ids.length) H.run('mvBatch', { ids }, MGR); }],
    [3, () => { const o = pick(orgs); const sku = pick(skus); H.run('mvRequest', { from: 'org:' + o, type: E.T.ADJ, lines: [{ sku, counted: Math.max(0, (S().stock['org:' + o][sku] || 0) - 24) }], note: 'inv' }, orgActor(o)); }],
    [2, () => { if (!(S().vis.catalog || []).length || rnd() < .2) H.run('visCatalogSave', { name: 'Support ' + (++vn), type: 'Affiche', gamme: 'BBL Energy' }, MGR);
      const ref = pick(S().vis.catalog).ref; H.run('visEntry', { ref, qty: 20, docRef: 'BL-' + vn }, R); }],
    [2, () => { const c = (S().vis.catalog || [])[0]; if (!c) return; const to = pick(['org:d1', 'org:d2', 'com:com1']); const r = H.run('visDotCreate', { to, ref: c.ref, qty: 1 + Math.floor(rnd() * 3) }, R);
      if (rnd() < .7) H.run('visDotDecide', { id: r.id, decision: 'approve' }, actorOf(to)); }],
  ];
  const total = OPS.reduce((x, o) => x + o[0], 0);
  let ok = 0; const kinds = {};
  const N = 900; for (let i = 0; i < N; i++) {
    let r = rnd() * total, k = 0; while (r >= OPS[k][0]) { r -= OPS[k][0]; k++; }
    try { const v0 = H.V; OPS[k][1](); if (H.V > v0) { ok++; kinds[k] = (kinds[k] || 0) + 1; } } catch (e) { if (!e.biz) throw e; }
    for (const c of clients) if (rnd() < .15 || i === N - 1) { c.sync(); same(c.state, expected(H, c.a), 'profil ' + c.a.role + ' ' + c.a.ref + ' — itération ' + i); }
  }
  assert.ok(ok > 350, 'opérations acceptées : ' + ok);
  const never = OPS.map((o, i) => i).filter(i => !kinds[i]); assert.deepEqual(never, [], 'chaque type d’opération doit réussir au moins une fois');
  const d = clients.reduce((x, c) => x + c.deltas, 0), f = clients.reduce((x, c) => x + c.fulls, 0);
  assert.ok(d > 5 * f, 'différences ' + d + ' / vues complètes ' + f + ' : les différences doivent être la règle');
});

test('différences : version trop ancienne pour le journal → vue complète', () => {
  const H = harness(5); const c = client(H, MGR);
  for (let i = 0; i < 8; i++) H.run('paramsSave', { lowPacks: 5 + i, retardDays: 10, wowDrop: 20, momDrop: 10, gpsMaxDist: 100, versementValidation: true }, MGR);
  assert.equal(H.sync.delta(c.v, MGR, ''), null);
  c.sync(); assert.equal(c.fulls, 2); same(c.state, expected(H, MGR));
});

test('différences : périmètre modifié (scope) → vue complète', () => {
  const H = harness(); const a = { role: 'commercial', ref: 'com1' }; const c = client(H, a);
  const o = H.S.orgs.find(x => x.com === 'com1');
  H.run('pdvCreate', { name: 'Nouveau PDV', org: o.id, city: 'Abidjan', commune: 'Cocody', type: 'Boutique', tel: '0700000001', confirmNew: true }, a);
  assert.equal(H.sync.delta(c.v, a, c.scope), null, 'nouveau PDV dans le portefeuille : vue complète');
  c.sync(); same(c.state, expected(H, a));
  H.run('paramsSave', { lowPacks: 7, retardDays: 10, wowDrop: 20, momDrop: 10, gpsMaxDist: 100, versementValidation: true }, MGR);
  assert.ok(H.sync.delta(c.v, a, c.scope), 'opération sans effet sur le périmètre : différence');
});

test('différences : une opération d’une autre structure ne renvoie pas le grand livre', () => {
  const H = harness(); const a = { role: 'distributeur', ref: 'd1' }; const c = client(H, a);
  const p = H.S.pdvs.find(x => x.org === 'd2');
  H.run('sale', { pdv: p.id, lines: [{ sku: H.S.products[0].sku, packs: 1, price: 9000 }] }, { role: 'distributeur', ref: 'd2' });
  const d = H.sync.delta(c.v, a, c.scope); assert.ok(d);
  assert.ok(JSON.stringify(d).length < 2000, 'différence de ' + JSON.stringify(d).length + ' octets');
});
