/* Tests des règles de gestion — exécution : node --test tests/ */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const MGR = { role: 'manager', ref: 'mgr1' };
const fresh = () => { const st = E.seed(); E.bindState(st); return st; };
const run = (c, p, a) => E.runCommand(c, p, a);
const rejects = (fn, re) => assert.throws(fn, e => e.biz && (!re || re.test(e.message)));
const ok = () => assert.deepEqual(E.integrityCheck(), []);

test('flux complet dépôt → distributeur : réservation, expédition, réception, pas de double comptage', () => {
  const S = fresh(); const sku = 'BBL-JUS-GIC-330';
  const d0 = S.stock.dir[sku], o0 = S.stock['org:d2'][sku] || 0;
  const r = run('mvRequest', { from: 'dir', to: 'org:d2', lines: [{ sku, units: 240 }] }, MGR);
  assert.equal(E.availRaw('dir', sku), d0 - E.qOf('res', 'dir', sku) - 240 - pendingOther(S, 'dir', sku, r.id));
  run('mvApprove', { id: r.id }, MGR); assert.equal(E.qOf('res', 'dir', sku) >= 240, true);
  rejects(() => run('mvApprove', { id: r.id }, MGR), /plus en attente/);
  run('mvShip', { id: r.id }, MGR); assert.equal(S.stock.dir[sku], d0 - 240);
  rejects(() => run('mvShip', { id: r.id }, MGR), /approuvé/);
  const D2 = { role: 'distributeur', ref: 'd2' };
  run('mvReceive', { id: r.id, got: [240] }, D2); assert.equal(S.stock['org:d2'][sku], o0 + 240);
  rejects(() => run('mvReceive', { id: r.id, got: [240] }, D2), /pas en transit/);
  assert.equal(S.stock['org:d2'][sku], o0 + 240); ok();
});
function pendingOther(S, loc, sku, except) { return S.moves.filter(m => m.from === loc && m.status === 'en attente' && m.id !== except && !m.noStock && m.type !== E.T.DEFOUT).reduce((a, m) => a + m.lines.filter(l => l.sku === sku).reduce((b, l) => b + l.units, 0), 0); }

test('aucun stock négatif : demande, approbation et expédition au-delà du stock bloquées', () => {
  const S = fresh(); const C2 = { role: 'commercial', ref: 'com2' };
  S.stock['com:com2']['BBL-TRB'] = 24;
  rejects(() => run('mvRequest', { from: 'com:com2', to: 'org:d2', lines: [{ sku: 'BBL-TRB', units: 240 }] }, C2), /insuffisant/);
  const r = run('mvRequest', { from: 'com:com2', to: 'org:d2', lines: [{ sku: 'BBL-TRB', units: 24 }] }, C2);
  S.stock['com:com2']['BBL-TRB'] = 0; // le stock a bougé entre-temps
  rejects(() => run('mvApprove', { id: r.id }, MGR), /stock libre insuffisant/);
  assert.equal(S.moves.find(m => m.id === r.id).status, 'en attente'); ok();
});

test('droits : un acteur ne peut ni approuver, ni expédier, ni réceptionner pour un autre', () => {
  fresh(); const D1 = { role: 'distributeur', ref: 'd1' }, D3 = { role: 'distributeur', ref: 'd3' };
  const r = run('mvRequest', { type: 'Approvisionnement', to: 'org:d1', lines: [{ sku: 'BBL-NRG-250', units: 48 }] }, D1);
  rejects(() => run('mvApprove', { id: r.id }, D1), /non autorisée/);
  run('mvApprove', { id: r.id }, MGR);
  rejects(() => run('mvShip', { id: r.id }, D1), /détenteur/);
  // depuis le 12/12/2026, d1 est approvisionné par sa gestionnaire (portefeuille Abidjan) : c'est elle qui expédie depuis son stock
  assert.equal(E.getState().moves.find(m => m.id === r.id).from, 'gst:g1'); rejects(() => run('mvShip', { id: r.id }, MGR), /détenteur/);
  run('mvShip', { id: r.id }, { role: 'gest', ref: 'g1' });
  rejects(() => run('mvReceive', { id: r.id, got: [48] }, D3), /destinataire/);
  rejects(() => run('mvRequest', { from: 'org:d3', to: 'dir', type: E.T.RET, lines: [{ sku: 'BBL-NRG-250', units: 24 }] }, D1), /propre stock/);
  rejects(() => run('commPay', { org: 'd1', proof: 'x' }, D1), /non autorisée/);
});

test('vente refusée à la livraison : vente annulée, créance et commissions retirées', () => {
  const S = fresh(); const D1 = { role: 'distributeur', ref: 'd1' };
  const p = S.pdvs.find(x => x.org === 'd1' && x.alc); const due0 = E.dueOf('d1'), n0 = S.sales.length, c0 = S.comm.length;
  const r = run('sale', { pdv: p.id, lines: [{ sku: 'BBL-NRG-250', packs: 2, price: 9000 }] }, D1);
  assert.equal(S.sales.length, n0 + 1);
  const mvId = S.moves.find(m => m.sale === r.id).id;
  run('mvRefuse', { id: mvId, reason: 'PDV fermé' }, MGR);
  assert.equal(S.sales.length, n0); assert.equal(E.dueOf('d1'), due0); assert.equal(S.comm.length, c0);
  assert.ok(S.cancelled.some(c => c.sale.id === r.id)); ok();
});

test('litige constaté en perte sur une livraison PDV : vente réduite, plus de plantage', () => {
  const S = fresh(); const D1 = { role: 'distributeur', ref: 'd1' };
  const p = S.pdvs.find(x => x.org === 'd1' && x.alc && !x.connected);
  const r = run('sale', { pdv: p.id, lines: [{ sku: 'BBL-NRG-330', packs: 4, price: 10500 }] }, D1);
  const m = S.moves.find(x => x.sale === r.id);
  run('mvApprove', { id: m.id }, MGR); run('mvShip', { id: m.id }, D1);
  run('mvReceive', { id: m.id, got: [72, 0].slice(0, m.lines.length) }, D1);
  assert.equal(m.status, 'litige');
  run('litResolve', { id: m.id, how: 'perte' }, MGR);
  const s = S.sales.find(x => x.id === r.id); assert.equal(s.amount, 3 * 10500);
  // litige "retrouvé" vers un PDV (plantait dans la version d'origine)
  const r2 = run('sale', { pdv: p.id, lines: [{ sku: 'BBL-NRG-330', packs: 2, price: 10500 }] }, D1);
  const m2 = S.moves.find(x => x.sale === r2.id); run('mvApprove', { id: m2.id }, MGR); run('mvShip', { id: m2.id }, D1); run('mvReceive', { id: m2.id, got: [24] }, D1);
  run('litResolve', { id: m2.id, how: 'retrouvé' }, MGR); assert.equal(m2.status, 'clôturé'); ok();
});

test('défectueux : expertise puis destruction libère correctement la quarantaine ; avoir réduit la créance', () => {
  const S = fresh(); const D2 = { role: 'distributeur', ref: 'd2' };
  const s0 = S.stock['org:d2']['BBL-TRB'];
  rejects(() => run('defDeclare', { loc: 'org:d2', sku: 'BBL-TRB', packs: 2, motif: 'Autre motif' }, D2), /Photo/);
  const r = run('defDeclare', { loc: 'org:d2', sku: 'BBL-TRB', packs: 2, motif: 'Autre motif', photo: true }, D2);
  assert.equal(S.stock['org:d2']['BBL-TRB'], s0 - 48); assert.equal(E.qOf('quar', 'org:d2', 'BBL-TRB') >= 48, true);
  run('defDecide', { id: r.id, dec: 'expertise' }, MGR); assert.equal(E.qOf('defst', 'org:d2', 'BBL-TRB'), 48);
  const due0 = E.dueOf('d2');
  run('defDecide', { id: r.id, dec: 'destruction', avoir: true }, MGR);
  assert.equal(E.qOf('defst', 'org:d2', 'BBL-TRB'), 0);
  const d = S.defects.find(x => x.id === r.id); assert.equal(d.status, 'clôturé');
  assert.ok(E.dueOf('d2') < due0 || due0 === 0, 'avoir imputé sur la créance');
  rejects(() => run('defDecide', { id: r.id, dec: 'destruction' }, MGR), /déjà été traitée/); ok();
});

test('versement : à confirmer par le manager, puis rapprochement FIFO ; double confirmation impossible', () => {
  const S = fresh(); const D3 = { role: 'distributeur', ref: 'd3' };
  const due0 = E.dueOf('d3'); assert.ok(due0 > 0);
  const r = run('versementDeclare', { amount: 100000, mode: 'Wave' }, D3);
  const v = S.versements[S.versements.length - 1]; assert.equal(v.status, 'à confirmer'); assert.equal(E.dueOf('d3'), due0);
  run('versementConfirm', { id: v.id }, MGR); assert.equal(E.dueOf('d3'), due0 - 100000);
  rejects(() => run('versementConfirm', { id: v.id }, MGR), /déjà traité/); void r; ok();
});

test('commissions : validation puis règlement, justificatif obligatoire, pas de double paiement', () => {
  const S = fresh(); const org = 'p1';
  const acq = S.comm.filter(c => c.ben === org && c.state === 'acquise');
  if (!acq.length) return;
  run('commValidate', { org }, MGR);
  rejects(() => run('commPay', { org }, MGR), /justificatif/);
  run('commPay', { org, proof: 'OV-123', mode: 'Virement' }, MGR);
  rejects(() => run('commPay', { org, proof: 'OV-124' }, MGR), /Rien à régler/);
});

test('ajustement d’inventaire : historisé, refusé si la quantité comptée est inférieure au réservé', () => {
  const S = fresh(); const P2 = { role: 'partenaire', ref: 'p2' };
  const before = S.stock['org:p2']['BBL-NRG-250'];
  const r = run('mvRequest', { from: 'org:p2', type: E.T.ADJ, lines: [{ sku: 'BBL-NRG-250', counted: before - 24 }], note: 'Inventaire' }, P2);
  run('mvApprove', { id: r.id }, MGR); assert.equal(S.stock['org:p2']['BBL-NRG-250'], before - 24);
  assert.ok(S.ledger.some(e => e.ref === r.id && e.d === -24));
  // réservé > compté : bloqué
  const ret = run('mvRequest', { from: 'org:p2', to: 'dir', type: E.T.RET, lines: [{ sku: 'BBL-JUS-BIS-330', units: 48 }], note: 'Invendus' }, P2);
  run('mvApprove', { id: ret.id }, MGR);
  const r3 = run('mvRequest', { from: 'org:p2', type: E.T.ADJ, lines: [{ sku: 'BBL-JUS-BIS-330', counted: 24 }], note: 'Inventaire' }, P2);
  rejects(() => run('mvApprove', { id: r3.id }, MGR), /inférieure au stock réservé/); ok();
});

test('entrée en stock usine : uniquement après réception et comptage au dépôt', () => {
  const S = fresh(); const sku = 'BBL-NRG-250'; const d0 = S.stock.dir[sku];
  rejects(() => run('mvRequest', { type: E.T.ENTRY, lines: [{ sku, units: 2400 }] }, MGR), /Référence/);
  const r = run('mvRequest', { type: E.T.ENTRY, lines: [{ sku, units: 2400 }], docRef: 'BP-001' }, MGR);
  assert.equal(S.stock.dir[sku], d0);
  run('mvApprove', { id: r.id }, MGR); assert.equal(S.stock.dir[sku], d0);
  run('mvReceive', { id: r.id, got: [2400] }, MGR); assert.equal(S.stock.dir[sku], d0 + 2400); ok();
});

test('vue filtrée : un distributeur ne reçoit pas les données des autres acteurs', () => {
  const S = fresh(); const v = E.viewFor(S, { role: 'distributeur', ref: 'd2' });
  assert.ok(v.sales.every(s => s.seller === 'org:d2'));
  assert.ok(!v.stock['org:d1'] && !v.stock.dir);
  assert.ok(v.versements.every(x => x.org === 'd2'));
  assert.equal(v.audit.length, 0);
  const vp = E.viewFor(S, { role: 'pdv', ref: S.session.pdv }); assert.ok(vp.pdvs.length === 1 && vp.comm.length === 0);
  E.bindState(S); assert.ok(E.getState() === S);
});

test('migration v6 → v7 : données conservées', () => {
  const st = E.seed(); st.v = 6; delete st.ledger; delete st.cancelled; const n = st.sales.length;
  const m = E.migrate(st); assert.equal(m.v, E.ENGINE_VERSION); assert.equal(m.sales.length, n); assert.ok(Array.isArray(m.ledger));
});

test('test aléatoire : 1 500 opérations mélangées, tous profils — aucun stock négatif, aucune incohérence', () => {
  const S = fresh(); let seedN = 7; const rnd = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; }; const pick = a => a[Math.floor(rnd() * a.length)];
  const skus = S.products.map(p => p.sku); const orgs = ['d1', 'd2', 'd3', 'p1', 'p2']; let ok = 0, refused = 0;
  const actorOf = loc => loc === 'dir' ? MGR : loc.startsWith('com:') ? { role: 'commercial', ref: loc.slice(4) } : loc.startsWith('org:') ? { role: S.orgs.find(o => o.id === loc.slice(4)).type === 'Partenaire' ? 'partenaire' : 'distributeur', ref: loc.slice(4) } : { role: 'pdv', ref: loc };
  for (let i = 0; i < 1500; i++) {
    const r = rnd(); const snapshotOk = true; void snapshotOk;
    try {
      if (r < .18) { const o = pick(orgs); run('mvRequest', { type: 'Approvisionnement', to: 'org:' + o, lines: [{ sku: pick(skus), units: 24 * (1 + Math.floor(rnd() * 30)) }] }, actorOf('org:' + o)); }
      else if (r < .30) { const o = pick(orgs); const p = pick(S.pdvs.filter(x => x.org === o)); run('sale', { pdv: p.id, lines: [{ sku: pick(skus), packs: 1 + Math.floor(rnd() * 6), price: 9000 }] }, actorOf('org:' + o)); }
      else if (r < .45) { const m = pick(S.moves.filter(x => x.status === 'en attente') || []); if (m) (rnd() < .8 ? run('mvApprove', { id: m.id }, MGR) : run('mvRefuse', { id: m.id, reason: 'test' }, MGR)); }
      else if (r < .58) { const m = pick(S.moves.filter(x => x.status === 'approuvé')); if (m) run('mvShip', { id: m.id }, m.from === 'dir' ? MGR : actorOf(m.from)); }
      else if (r < .72) { const m = pick(S.moves.filter(x => x.status === 'en transit')); if (m) { const recv = m.to === 'dir' ? MGR : m.to.startsWith('pdv') && !(S.pdvs.find(p => p.id === m.to) || {}).connected ? actorOf(m.from) : actorOf(m.to);
          run('mvReceive', { id: m.id, got: m.lines.map(l => rnd() < .85 ? l.units : Math.max(0, l.units - 24)) }, recv); } }
      else if (r < .76) { const m = pick(S.moves.filter(x => x.status === 'litige')); if (m) run('litResolve', { id: m.id, how: rnd() < .5 ? 'perte' : 'retrouvé' }, MGR); }
      else if (r < .82) { const o = pick(orgs); run('defDeclare', { loc: 'org:' + o, sku: pick(skus), packs: 1 + Math.floor(rnd() * 3), motif: 'Autre motif', photo: true }, actorOf('org:' + o)); }
      else if (r < .87) { const d = pick(S.defects.filter(x => ['en quarantaine', 'expertise'].includes(x.status))); if (d) run('defDecide', { id: d.id, dec: pick(['retour', 'remplacement', 'expertise', 'regul', 'destruction']), avoir: rnd() < .5 }, MGR); }
      else if (r < .92) { const o = pick(orgs); run('versementDeclare', { amount: 1000 * (1 + Math.floor(rnd() * 400)) }, actorOf('org:' + o)); const v = S.versements[S.versements.length - 1]; if (v.status === 'à confirmer' && rnd() < .8) run('versementConfirm', { id: v.id }, MGR); }
      else if (r < .95) { const o = pick(orgs); const sku = pick(skus); run('mvRequest', { from: 'org:' + o, type: E.T.ADJ, lines: [{ sku, counted: Math.max(0, (S.stock['org:' + o][sku] || 0) - 24) }], note: 'inv' }, actorOf('org:' + o)); }
      else { const m = pick(S.moves.filter(x => x.status === 'en attente')); if (m && !m.from.startsWith('ext') && m.from !== 'dir') run('mvCancel', { id: m.id }, actorOf(m.from)); }
      ok++;
    } catch (e) { if (!e.biz) throw e; refused++; }
    if (i % 100 === 0) assert.deepEqual(E.integrityCheck(), [], 'itération ' + i);
  }
  assert.deepEqual(E.integrityCheck(), []);
  assert.ok(ok > 600, 'opérations acceptées : ' + ok + ' / refusées : ' + refused);
});

test('défectueux retournés au dépôt : sortie de quarantaine par destruction tracée', () => {
  const S = fresh(); const D2 = { role: 'distributeur', ref: 'd2' };
  const d = run('defDeclare', { loc: 'org:d2', sku: 'BBL-TRB', packs: 1, motif: 'Autre motif', photo: true }, D2);
  run('defDecide', { id: d.id, dec: 'retour' }, MGR);
  const m = S.moves.find(x => x.def === d.id); run('mvShip', { id: m.id }, D2); run('mvReceive', { id: m.id, got: [24] }, MGR);
  const q0 = E.qOf('quar', 'dir', 'BBL-TRB'); assert.ok(q0 >= 24);
  run('quarDispose', { loc: 'dir', sku: 'BBL-TRB', packs: 1, mode: 'destruction' }, MGR);
  assert.equal(E.qOf('quar', 'dir', 'BBL-TRB'), q0 - 24); assert.equal(S.defects.find(x => x.id === d.id).status, 'clôturé');
  rejects(() => run('quarDispose', { loc: 'dir', sku: 'BBL-TRB', packs: 999, mode: 'destruction' }, MGR), /insuffisante/); ok();
});
