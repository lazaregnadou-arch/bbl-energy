/* Tests du suivi des modifications (backend/src/tracker.js), sans base de données :
   - après chaque opération acceptée, l'état reconstruit à partir des SEULS changements enregistrés est identique à l'état en mémoire ;
   - après chaque opération refusée, l'état en mémoire est exactement celui d'avant. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const { createStore } = require('../src/tracker.js');
const MGR = { role: 'manager', ref: 'mgr1' };

/* base « factice » appliquant les changements comme backend/src/db.js */
function fakeDb() {
  let layout = null; const docs = new Map(); const rows = new Map(); // coll → Map(k → {ord, json})
  const coll = c => { if (!rows.has(c)) rows.set(c, new Map()); return rows.get(c); };
  return {
    apply(ch) {
      if (ch.full) { docs.clear(); rows.clear(); Object.keys(ch.colls).forEach(c => ch.colls[c].forEach(r => coll(c).set(r.k, { ord: r.ord, json: JSON.stringify(r.data) }))); Object.keys(ch.docs).forEach(k => docs.set(k, JSON.stringify(ch.docs[k]))); layout = ch.layout; return; }
      Object.keys(ch.replace).forEach(c => { rows.delete(c); ch.replace[c].forEach(r => coll(c).set(r.k, { ord: r.ord, json: JSON.stringify(r.data) })); });
      ch.deletes.forEach(d => coll(d.coll).delete(d.k));
      ch.upserts.forEach(u => coll(u.coll).set(u.k, { ord: u.ord, json: JSON.stringify(u.data) }));
      Object.keys(ch.docs).forEach(k => { if (ch.docs[k] === undefined) docs.delete(k); else docs.set(k, JSON.stringify(ch.docs[k])); });
      if (ch.layout) layout = ch.layout;
    },
    rebuild() {
      const st = {};
      for (const l of layout) {
        if (l.kind === 'coll') st[l.key] = [...coll(l.key).entries()].sort((a, b) => a[1].ord - b[1].ord || a[0] - b[0]).map(e => JSON.parse(e[1].json));
        else if (docs.has(l.key)) st[l.key] = JSON.parse(docs.get(l.key));
      }
      return st;
    },
    stats() { let n = 0; rows.forEach(m => { n += m.size; }); return { rows: n, docs: docs.size }; }
  };
}
const plain = o => JSON.parse(JSON.stringify(o));

function harness() {
  const store = createStore(); const db = fakeDb();
  const st = E.seed(); db.apply(store.adopt(st)); E.bindState(store.root);
  let written = 0;
  const run = (cmd, payload, actor, checkRollback) => {
    const before = checkRollback ? JSON.stringify(store.root) : null;
    const P = store.begin(); E.bindState(P); E.setTxHook(store);
    try { const r = E.runCommand(cmd, payload, actor); E.bindState(store.root); E.setTxHook(null); const ch = store.commit(); written += ch.upserts.length + ch.deletes.length; db.apply(ch); return r; }
    catch (e) { store.rollback(); E.bindState(store.root); E.setTxHook(null); if (before !== null) assert.equal(JSON.stringify(store.root), before, 'annulation incomplète après : ' + cmd + ' — ' + e.message); throw e; }
  };
  return { store, db, run, get S() { return store.root; }, get written() { return written; } };
}

test('suivi : l’état reconstruit depuis les seuls changements est identique (1 500 opérations aléatoires)', () => {
  const H = harness(); const S = () => H.S;
  let seedN = 11; const rnd = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; }; const pick = a => a[Math.floor(rnd() * a.length)];
  const skus = S().products.map(p => p.sku); const orgs = ['d1', 'd2', 'd3', 'p1', 'p2']; let ok = 0, refused = 0;
  const actorOf = loc => loc === 'dir' ? MGR : loc.startsWith('com:') ? { role: 'commercial', ref: loc.slice(4) } : loc.startsWith('org:') ? { role: S().orgs.find(o => o.id === loc.slice(4)).type === 'Partenaire' ? 'partenaire' : 'distributeur', ref: loc.slice(4) } : { role: 'pdv', ref: loc };
  for (let i = 0; i < 1500; i++) {
    const r = rnd(); const chk = i % 7 === 0;
    try {
      if (r < .16) { const o = pick(orgs); H.run('mvRequest', { type: 'Approvisionnement', to: 'org:' + o, lines: [{ sku: pick(skus), units: 24 * (1 + Math.floor(rnd() * 30)) }] }, actorOf('org:' + o), chk); }
      else if (r < .28) { const o = pick(orgs); const p = pick(S().pdvs.filter(x => x.org === o)); H.run('sale', { pdv: p.id, lines: [{ sku: pick(skus), packs: 1 + Math.floor(rnd() * 6), price: 9000 }] }, actorOf('org:' + o), chk); }
      else if (r < .40) { const m = pick(S().moves.filter(x => x.status === 'en attente')); if (m) (rnd() < .8 ? H.run('mvApprove', { id: m.id }, MGR, chk) : H.run('mvRefuse', { id: m.id, reason: 'test' }, MGR, chk)); }
      else if (r < .44) { const ids = S().moves.filter(x => x.status === 'en attente').slice(0, 6).map(x => x.id); if (ids.length) H.run('mvBatch', { ids }, MGR, chk); }
      else if (r < .55) { const m = pick(S().moves.filter(x => x.status === 'approuvé')); if (m) H.run('mvShip', { id: m.id }, m.from === 'dir' ? MGR : actorOf(m.from), chk); }
      else if (r < .68) { const m = pick(S().moves.filter(x => x.status === 'en transit')); if (m) { const recv = m.to === 'dir' ? MGR : m.to.startsWith('pdv') && !(S().pdvs.find(p => p.id === m.to) || {}).connected ? actorOf(m.from) : actorOf(m.to);
          H.run('mvReceive', { id: m.id, got: m.lines.map(l => rnd() < .85 ? l.units : Math.max(0, l.units - 24)) }, recv, chk); } }
      else if (r < .72) { const m = pick(S().moves.filter(x => x.status === 'litige')); if (m) H.run('litResolve', { id: m.id, how: rnd() < .5 ? 'perte' : 'retrouvé' }, MGR, chk); }
      else if (r < .78) { const o = pick(orgs); H.run('defDeclare', { loc: 'org:' + o, sku: pick(skus), packs: 1 + Math.floor(rnd() * 3), motif: 'Autre motif', photo: true }, actorOf('org:' + o), chk); }
      else if (r < .83) { const d = pick(S().defects.filter(x => ['en quarantaine', 'expertise'].includes(x.status))); if (d) H.run('defDecide', { id: d.id, dec: pick(['retour', 'remplacement', 'expertise', 'regul', 'destruction']), avoir: rnd() < .5 }, MGR, chk); }
      else if (r < .88) { const o = pick(orgs); H.run('versementDeclare', { amount: 1000 * (1 + Math.floor(rnd() * 400)) }, actorOf('org:' + o), chk); const v = S().versements[S().versements.length - 1]; if (v.status === 'à confirmer' && rnd() < .8) H.run('versementConfirm', { id: v.id }, MGR, chk); }
      else if (r < .91) { const o = pick(orgs); const sku = pick(skus); H.run('mvRequest', { from: 'org:' + o, type: E.T.ADJ, lines: [{ sku, counted: Math.max(0, (S().stock['org:' + o][sku] || 0) - 24) }], note: 'inv' }, actorOf('org:' + o), chk); }
      else if (r < .94) { H.run('notifRead', { to: 'mgr' }, MGR, chk); }
      else if (r < .96) { H.run('paramsSave', { lowPacks: 5 + Math.floor(rnd() * 20), retardDays: 10, wowDrop: 20, momDrop: 10, gpsMaxDist: 100, versementValidation: rnd() < .7 }, MGR, chk); }
      else if (r < .97) { H.run('productUpdate', { sku: pick(skus), cess: 6000 + Math.floor(rnd() * 3000), pv: 9500 }, MGR, chk); }
      else { const m = pick(S().moves.filter(x => x.status === 'en attente')); if (m && !m.from.startsWith('ext') && m.from !== 'dir') H.run('mvCancel', { id: m.id }, actorOf(m.from), chk); }
      ok++;
    } catch (e) { if (!e.biz) throw e; refused++; }
    if (i % 50 === 0) assert.deepEqual(H.db.rebuild(), plain(H.S), 'divergence base / mémoire à l’itération ' + i);
  }
  assert.deepEqual(H.db.rebuild(), plain(H.S));
  E.bindState(H.S); assert.deepEqual(E.integrityCheck(), []);
  assert.ok(ok > 600, 'acceptées ' + ok + ' / refusées ' + refused);
  // l'écriture est proportionnelle aux changements, pas à la taille des données
  assert.ok(H.written / ok < 40, 'lignes écrites par opération : ' + (H.written / ok).toFixed(1));
});

test('suivi : une opération refusée ne laisse aucune trace (mémoire et base)', () => {
  const H = harness(); const before = JSON.stringify(H.S); const dbBefore = JSON.stringify(H.db.rebuild());
  assert.throws(() => H.run('mvApprove', { id: 'inexistant' }, MGR, true), e => e.biz);
  assert.throws(() => H.run('mvRequest', { from: 'dir', to: 'org:d1', lines: [{ sku: 'BBL-TRB', units: 24 * 1e6 }] }, MGR, true), e => e.biz);
  assert.equal(JSON.stringify(H.S), before); assert.equal(JSON.stringify(H.db.rebuild()), dbBefore);
});

test('suivi : validation groupée — un mouvement bloqué est annulé seul, les autres sont validés', () => {
  const H = harness(); const S = H.S;
  const a = H.run('mvRequest', { from: 'dir', to: 'org:d1', lines: [{ sku: 'BBL-TRB', units: 24 }] }, MGR);
  const b = H.run('mvRequest', { from: 'dir', to: 'org:d2', lines: [{ sku: 'BBL-TRB', units: 24 }] }, MGR);
  S.stock.dir['BBL-TRB'] = 24 + (S.res.dir ? (S.res.dir['BBL-TRB'] || 0) : 0); // assez pour un seul des deux (modification directe : resynchronisée ci-dessous)
  H.db.apply(H.store.adopt(S)); E.bindState(H.store.root);
  const r = H.run('mvBatch', { ids: [a.id, b.id] }, MGR);
  assert.equal(r.ko.length, 1, JSON.stringify(r));
  assert.deepEqual(H.db.rebuild(), plain(H.S)); E.bindState(H.S); assert.deepEqual(E.integrityCheck(), []);
});
