/* Synchronisation par différences (server/sync.js + E.applyDelta) :
   - la vue complète construite ligne par ligne est identique à E.viewFor, pour chaque profil ;
   - un navigateur qui applique les différences obtient exactement la même vue qu'un rechargement complet,
     quel que soit le moment où il se synchronise (opérations quelconques, changements de périmètre compris). */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../app/engine.js');
const { createStore } = require('../server/tracker.js');
const { createSync } = require('../server/sync.js');
const MGR = { role: 'manager', ref: 'mgr1' };
const wire = o => JSON.parse(JSON.stringify(o)); // simule le passage par le réseau

function harness(maxLog) {
  const store = createStore(); let V = 1;
  store.adopt(E.seed()); E.bindState(store.root);
  const sync = createSync(store, E, { version: () => V, maxLog: maxLog || 2000 }); sync.recordFull(V);
  const run = (cmd, payload, actor) => {
    const P = store.begin(); E.bindState(P); E.setTxHook(store);
    try { const r = E.runCommand(cmd, payload, actor); E.bindState(store.root); E.setTxHook(null); const ch = store.commit(); V += 1; sync.record(V, ch); return r; }
    catch (e) { store.rollback(); E.bindState(store.root); E.setTxHook(null); throw e; }
  };
  return { store, sync, run, get S() { return store.root; }, get V() { return V; } };
}
function actorsOf(S) {
  const pdvRef = S.session.pdv || S.pdvs[0].id;
  return [MGR, { role: 'commercial', ref: 'com1' }, { role: 'commercial', ref: 'com2' }, { role: 'distributeur', ref: 'd1' }, { role: 'distributeur', ref: 'd2' },
    { role: 'partenaire', ref: 'p1' }, { role: 'cdi', ref: S.users.find(u => u.role === 'CDI').id }, { role: 'pdv', ref: pdvRef }];
}
/* navigateur simulé */
function client(H, a) {
  const c = { a, v: 0, state: null, idx: null, scope: '', lim: {}, deltas: 0, fulls: 0 };
  c.full = () => { const r = wire(JSON.parse(H.sync.fullJSON(a))); c.v = r.v; c.state = r.state; c.idx = r.idx; c.scope = r.scope; c.lim = r.lim; c.fulls++; };
  c.sync = () => {
    if (c.v === H.V) return;
    const d = H.sync.delta(c.v, a, c.scope);
    if (!d) return c.full();
    const r = wire(d); assert.equal(r.from, c.v); E.applyDelta(c.state, c.idx, c.lim, r.delta); c.v = r.v; c.deltas++;
  };
  c.full(); return c;
}
const expected = (H, a) => wire(a.role === 'manager' ? H.S : E.viewFor(H.S, a));

test('vue complète ligne par ligne = viewFor, pour chaque profil', () => {
  const H = harness();
  for (const a of actorsOf(H.S)) assert.deepEqual(wire(H.sync.buildView(a).state), expected(H, a), a.role + ' ' + a.ref);
});

test('différences : navigateurs synchronisés au hasard = rechargement complet (1 200 opérations, tous profils)', () => {
  const H = harness(); const S = () => H.S;
  const clients = actorsOf(S()).map(a => client(H, a));
  let seedN = 23; const rnd = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; }; const pick = a => a[Math.floor(rnd() * a.length)];
  const skus = S().products.map(p => p.sku); const orgs = ['d1', 'd2', 'd3', 'p1', 'p2'];
  const actorOf = loc => loc === 'dir' ? MGR : loc.startsWith('com:') ? { role: 'commercial', ref: loc.slice(4) } : loc.startsWith('org:') ? { role: S().orgs.find(o => o.id === loc.slice(4)).type === 'Partenaire' ? 'partenaire' : 'distributeur', ref: loc.slice(4) } : { role: 'pdv', ref: loc };
  let ok = 0;
  for (let i = 0; i < 1200; i++) {
    const r = rnd();
    try {
      if (r < .14) { const o = pick(orgs); H.run('mvRequest', { type: 'Approvisionnement', to: 'org:' + o, lines: [{ sku: pick(skus), units: 24 * (1 + Math.floor(rnd() * 30)) }] }, actorOf('org:' + o)); }
      else if (r < .26) { const o = pick(orgs); const p = pick(S().pdvs.filter(x => x.org === o)); H.run('sale', { pdv: p.id, lines: [{ sku: pick(skus), packs: 1 + Math.floor(rnd() * 6), price: 9000 }] }, actorOf('org:' + o)); }
      else if (r < .38) { const m = pick(S().moves.filter(x => x.status === 'en attente')); if (m) (rnd() < .8 ? H.run('mvApprove', { id: m.id }, MGR) : H.run('mvRefuse', { id: m.id, reason: 'test' }, MGR)); }
      else if (r < .48) { const m = pick(S().moves.filter(x => x.status === 'approuvé')); if (m) H.run('mvShip', { id: m.id }, m.from === 'dir' ? MGR : actorOf(m.from)); }
      else if (r < .60) { const m = pick(S().moves.filter(x => x.status === 'en transit')); if (m) { const recv = m.to === 'dir' ? MGR : m.to.startsWith('pdv') && !(S().pdvs.find(p => p.id === m.to) || {}).connected ? actorOf(m.from) : actorOf(m.to);
          H.run('mvReceive', { id: m.id, got: m.lines.map(l => rnd() < .85 ? l.units : Math.max(0, l.units - 24)) }, recv); } }
      else if (r < .66) { const o = pick(orgs); H.run('defDeclare', { loc: 'org:' + o, sku: pick(skus), packs: 1, motif: 'Autre motif', photo: true }, actorOf('org:' + o)); }
      else if (r < .72) { const o = pick(orgs); H.run('versementDeclare', { amount: 1000 * (1 + Math.floor(rnd() * 400)) }, actorOf('org:' + o)); const v = S().versements[S().versements.length - 1]; if (v.status === 'à confirmer' && rnd() < .8) H.run('versementConfirm', { id: v.id }, MGR); }
      else if (r < .77) { H.run('notifRead', { to: pick(['mgr', 'org:d1', 'com1']) }, pick([MGR, { role: 'distributeur', ref: 'd1' }, { role: 'commercial', ref: 'com1' }])); }
      else if (r < .81) { const com = pick(['com1', 'com2']); const o = pick(S().orgs.filter(x => x.com === com)); if (o) H.run('pdvCreate', { name: 'PDV test ' + i, org: o.id, city: 'Abidjan', commune: 'Cocody', type: 'Boutique' }, { role: 'commercial', ref: com }); }
      else if (r < .83) { H.run('transfer', { org: pick(['d1', 'd2', 'd3']), partner: pick(['p1', 'p2', null]), rate: 100 }, MGR); }
      else if (r < .85) { H.run('reassign', { org: pick(['d1', 'd2', 'p1']), com: pick(['com1', 'com2']), withPdv: rnd() < .5 }, MGR); }
      else if (r < .87) { H.run('paramsSave', { lowPacks: 5 + Math.floor(rnd() * 20), retardDays: 10, wowDrop: 20, momDrop: 10, gpsMaxDist: 100, versementValidation: true }, MGR); }
      else if (r < .89) { H.run('targetsSet', { id: pick(['d1', 'com1', 'p1']), volume: 100 + Math.floor(rnd() * 500) }, MGR); }
      else if (r < .91) { const p = pick(S().pdvs.filter(x => x.com === 'com1')); if (p) H.run('visitFinish', { pdv: p.id, result: 'Commande', photo: true, avail: { [pick(skus)]: pick(['present', 'absent']) } }, { role: 'commercial', ref: 'com1' }); }
      else if (r < .93) { H.run('cdiCreate', { name: 'Agent ' + i }, { role: 'distributeur', ref: pick(['d1', 'd2']) }); }
      else if (r < .95) { const ids = S().moves.filter(x => x.status === 'en attente').slice(0, 4).map(x => x.id); if (ids.length) H.run('mvBatch', { ids }, MGR); }
      else { const o = pick(orgs); const sku = pick(skus); H.run('mvRequest', { from: 'org:' + o, type: E.T.ADJ, lines: [{ sku, counted: Math.max(0, (S().stock['org:' + o][sku] || 0) - 24) }], note: 'inv' }, actorOf('org:' + o)); }
      ok++;
    } catch (e) { if (!e.biz) throw e; }
    for (const c of clients) if (rnd() < .3 || i === 1199) { c.sync(); const exp = expected(H, c.a);
      if (JSON.stringify(c.state) !== JSON.stringify(exp)) assert.deepEqual(c.state, exp, 'profil ' + c.a.role + ' ' + c.a.ref + ' — itération ' + i); }
  }
  assert.ok(ok > 500, 'opérations acceptées : ' + ok);
  const d = clients.reduce((x, c) => x + c.deltas, 0), f = clients.reduce((x, c) => x + c.fulls, 0);
  assert.ok(d > 5 * f, 'différences ' + d + ' / vues complètes ' + f + ' : les différences doivent être la règle');
});

test('différences : version trop ancienne pour le journal → vue complète', () => {
  const H = harness(5); const c = client(H, MGR);
  for (let i = 0; i < 8; i++) H.run('notifRead', { to: 'mgr' }, MGR); // 8 versions, journal de 5
  assert.equal(H.sync.delta(c.v, MGR, ''), null);
  c.sync(); assert.equal(c.fulls, 2); assert.deepEqual(c.state, expected(H, MGR));
});

test('différences : périmètre modifié (scope) → vue complète', () => {
  const H = harness(); const a = { role: 'commercial', ref: 'com1' }; const c = client(H, a);
  const o = H.S.orgs.find(x => x.com === 'com1');
  H.run('pdvCreate', { name: 'Nouveau PDV', org: o.id, city: 'Abidjan', commune: 'Cocody', type: 'Boutique' }, a);
  assert.equal(H.sync.delta(c.v, a, c.scope), null, 'nouveau PDV dans le portefeuille : vue complète');
  c.sync(); assert.deepEqual(c.state, expected(H, a));
  H.run('notifRead', { to: 'com1' }, a);
  assert.ok(H.sync.delta(c.v, a, c.scope), 'opération sans effet sur le périmètre : différence');
});
