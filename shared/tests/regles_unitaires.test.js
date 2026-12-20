/* Tests unitaires des règles métier (dossier de reprise, section « Règles métier appliquées ») :
   prix de cession, commissions directes et indirectes, cycle et régularisation, versements, créances échues,
   statut des PDV, horodatage hors connexion, contrôles GPS. Aucun serveur ni base : moteur seul. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const MGR = { role: 'manager', ref: 'mgr1' };
const DAY = E.DAY;
const fresh = () => { const st = E.seed(); E.bindState(st); return st; };
const run = (c, p, a) => E.runCommand(c, p, a);
const rejects = (fn, re) => assert.throws(fn, e => e.biz && (!re || re.test(e.message)));
const ok = () => assert.deepEqual(E.integrityCheck(), []);
const SKU = 'BBL-NRG-250';
const D1 = { role: 'distributeur', ref: 'd1' };

/* vend `packs` packs de SKU au prix `price` depuis d1 vers un de ses PDV ; rend la vente et ses commissions */
function sell(S, packs, price) {
  const p = S.pdvs.find(x => x.org === 'd1' && x.alc);
  const r = run('sale', { pdv: p.id, lines: [{ sku: SKU, packs, price }] }, D1);
  const s = S.sales.find(x => x.id === r.id);
  return { s, dir: S.comm.find(c => c.sale === s.id && c.type === 'directe'), ind: S.comm.find(c => c.sale === s.id && c.type === 'indirecte') };
}
/* déclare puis confirme un versement soldant toute la dette de d1 */
function payAll(S) {
  run('versementDeclare', { amount: E.dueOf('d1'), mode: 'Virement' }, D1);
  const v = S.versements.filter(x => x.org === 'd1' && x.status === 'à confirmer').pop();
  run('versementConfirm', { id: v.id }, MGR); return v;
}

test('prix de cession : contrat, puis avenant en vigueur à la date de la vente, sinon prix catalogue', () => {
  const S = fresh(); const c = S.contracts.find(x => x.org === 'd1');
  assert.equal(E.cessPrice('d1', SKU), c.prices[SKU]);
  assert.equal(E.cessPrice('inconnu', SKU), E.P(SKU).cess, 'sans contrat : prix catalogue');
  run('avenant', { ctr: c.id, sku: SKU, price: c.prices[SKU] + 500 }, MGR);
  assert.equal(E.cessPrice('d1', SKU), c.prices[SKU] + 500, 'avenant appliqué');
  assert.equal(E.cessPrice('d1', SKU, null, Date.now() - DAY), c.prices[SKU], 'une vente antérieure garde l’ancien prix');
  rejects(() => run('avenant', { ctr: c.id, sku: SKU, price: 0 }, MGR), /Prix obligatoire/);
  rejects(() => run('avenant', { ctr: c.id, sku: 'XXX', price: 100 }, MGR), /Produit inconnu/);
  rejects(() => run('avenant', { ctr: c.id, sku: SKU, price: 100 }, D1), /non autorisée/);
});

test('commission directe = montant − coût de cession ; indirecte = packs × taux, versée au partenaire', () => {
  const S = fresh(); const o = S.orgs.find(x => x.id === 'd1'); const ctr = S.contracts.find(x => x.org === 'd1');
  const { s, dir, ind } = sell(S, 3, 9000);
  assert.equal(s.amount, 27000); assert.equal(s.cost, 3 * E.cessPrice('d1', SKU));
  assert.equal(dir.amount, s.amount - s.cost); assert.equal(dir.ben, 'd1'); assert.equal(dir.state, 'provisoire');
  assert.ok(o.partner, 'd1 est rattaché à un partenaire dans la démo');
  assert.equal(ind.ben, o.partner); assert.equal(ind.amount, Math.round(3 * ctr.indirect.rate)); assert.equal(ind.state, 'provisoire'); ok();
});

test('financement « marge » : l’indirecte est retirée de la commission directe du distributeur', () => {
  const S = fresh(); run('funding', {}, MGR); assert.equal(S.params.funding, 'marge');
  const { s, dir, ind } = sell(S, 2, 9000);
  assert.equal(dir.amount, s.amount - s.cost - ind.amount);
  rejects(() => run('funding', {}, D1), /non autorisée/);
});

test('distributeur direct (sans partenaire) : aucune commission indirecte', () => {
  const S = fresh(); run('transfer', { org: 'd1', partner: '' }, MGR);
  assert.equal(S.contracts.find(x => x.org === 'd1').indirect, null);
  assert.equal(sell(S, 2, 9000).ind, undefined);
});

test('cycle : provisoire → acquise (vente soldée) → validée → réglée ; pas de double règlement', () => {
  const S = fresh();
  S.comm.filter(c => c.ben === 'd1' && c.state === 'validée').forEach(c => { c.state = 'réglée'; }); // la démo contient déjà des commissions validées
  const { s, dir } = sell(S, 2, 9000);
  rejects(() => run('commPay', { org: 'd1', proof: 'VIR-1' }, MGR), /Rien à régler/);
  payAll(S);
  assert.equal(s.status, 'soldée'); assert.equal(dir.state, 'acquise'); assert.equal(dir.amount, s.reversed - s.cost);
  run('commValidate', { org: 'd1' }, MGR); assert.equal(dir.state, 'validée');
  rejects(() => run('commPay', { org: 'd1' }, MGR), /justificatif/);
  run('commPay', { org: 'd1', proof: 'VIR-1' }, MGR); assert.equal(dir.state, 'réglée');
  rejects(() => run('commPay', { org: 'd1', proof: 'VIR-2' }, MGR), /Rien à régler/);
  rejects(() => run('commValidate', { org: 'd1' }, MGR), /Aucune commission acquise/); ok();
});

test('une commission réglée n’est jamais réécrite : l’annulation passe par une ligne de régularisation', () => {
  const S = fresh(); const { s, dir } = sell(S, 2, 9000); const paid = dir.amount;
  payAll(S); run('commValidate', { org: 'd1' }, MGR); run('commPay', { org: 'd1', proof: 'VIR-1' }, MGR);
  const mv = S.moves.find(m => m.sale === s.id);
  run('mvRefuse', { id: mv.id, reason: 'PDV fermé' }, MGR);
  assert.equal(dir.amount, paid, 'la ligne réglée reste intacte');
  const reg = S.comm.filter(c => c.sale === s.id && c.regul && c.type === 'directe');
  assert.equal(reg.length, 1); assert.equal(reg[0].amount, -paid); assert.equal(reg[0].state, 'acquise');
});

test('versement : confirmé par le DCM seulement, rejet motivé, affectation aux ventes les plus anciennes', () => {
  const S = fresh();
  rejects(() => run('versementDeclare', { amount: 0 }, D1), /Montant obligatoire/);
  run('versementDeclare', { amount: 5000 }, D1);
  const v = S.versements.filter(x => x.org === 'd1').pop();
  assert.equal(v.status, 'à confirmer'); assert.equal(v.alloc.length, 0, 'rien n’est affecté avant confirmation');
  rejects(() => run('versementConfirm', { id: v.id }, D1), /non autorisée/);
  rejects(() => run('versementReject', { id: v.id, reason: '' }, MGR), /Motif obligatoire/);
  const oldest = S.sales.filter(x => x.seller === 'org:d1' && x.status !== 'soldée').sort((a, b) => a.ts - b.ts)[0];
  const before = oldest.reversed;
  run('versementConfirm', { id: v.id }, MGR);
  assert.equal(v.alloc[0].sale, oldest.id, 'FIFO : la plus ancienne vente non soldée d’abord');
  assert.equal(oldest.reversed, before + Math.min(5000, oldest.amount - before));
  rejects(() => run('versementConfirm', { id: v.id }, MGR), /déjà traité/);
  run('versementDeclare', { amount: 7000 }, D1); const v2 = S.versements.filter(x => x.org === 'd1').pop();
  run('versementReject', { id: v2.id, reason: 'Fonds non reçus' }, MGR); assert.equal(v2.status, 'rejeté'); ok();
});

test('créance échue : une vente non soldée au-delà de retardDays (10 j par défaut)', () => {
  const S = fresh(); assert.equal(S.params.retardDays, 10);
  S.sales.filter(x => x.seller === 'org:d1').forEach(x => { x.status = 'soldée'; x.reversed = x.amount; });
  const { s } = sell(S, 2, 9000);
  assert.equal(E.overdueOf('d1'), 0, 'vente du jour : pas encore échue');
  s.ts = Date.now() - 11 * DAY; assert.equal(E.overdueOf('d1'), s.amount);
  S.params.retardDays = 15; assert.equal(E.overdueOf('d1'), 0, 'le seuil est réglable');
});

test('statut d’un PDV : Créé, Nouveau actif, Réactivé, Actif (≤ 60 j), Inactif', () => {
  fresh(); const t = Date.now();
  assert.equal(E.pdvStatus({ firstSale: null }), 'Créé');
  assert.equal(E.pdvStatus({ firstSale: t - 10 * DAY, lastSale: t - 10 * DAY }), 'Nouveau actif');
  assert.equal(E.pdvStatus({ firstSale: t - 200 * DAY, lastSale: t - 5 * DAY, reactivated: t - 5 * DAY }), 'Réactivé');
  assert.equal(E.pdvStatus({ firstSale: t - 200 * DAY, lastSale: t - 59 * DAY }), 'Actif');
  assert.equal(E.pdvStatus({ firstSale: t - 200 * DAY, lastSale: t - 61 * DAY }), 'Inactif');
});

/* ---------- visites ---------- */
const COM = { role: 'commercial', ref: 'com1' };
const myPdv = S => S.pdvs.find(x => x.com === 'com1');
let n = 0; const vid = () => 'VIS-TEST-' + (++n) + '-' + Date.now();

test('horodatage hors connexion : conservé jusqu’à 30 jours, sinon heure du serveur et signalement', () => {
  const S = fresh(); const p = myPdv(S); const t = Date.now();
  const ok2 = vid(); run('visitStart', { pdv: p.id, vid: ok2, startTs: t - 2 * DAY }, COM);
  assert.equal(S.visits.find(v => v.id === ok2).startTs, t - 2 * DAY); assert.deepEqual(S.visits.find(v => v.id === ok2).flags, []);
  const old = vid(); run('visitStart', { pdv: p.id, vid: old, startTs: t - 31 * DAY }, COM);
  const vo = S.visits.find(v => v.id === old); assert.ok(vo.startTs >= t); assert.match(vo.flags[0], /horodatage incohérent/);
  const fut = vid(); run('visitStart', { pdv: p.id, vid: fut, startTs: t + 3600000 }, COM);
  assert.match(S.visits.find(v => v.id === fut).flags[0], /horodatage incohérent/);
  const r = run('visitStart', { pdv: p.id, vid: ok2, startTs: t }, COM); assert.equal(r.dup, true, 'renvoi hors connexion : pas de doublon');
  rejects(() => run('visitStart', { pdv: p.id, vid: 'mauvais' }, COM), /Identifiant de visite invalide/);
});

test('contrôles GPS : position éloignée (> 100 m), précision faible (> 150 m), GPS indisponible', () => {
  const S = fresh(); const p = myPdv(S); p.lat = 5.3600; p.lng = -4.0083;
  const finish = gps => { const id = vid(); run('visitFinish', { pdv: p.id, vid: id, result: 'Visite', photo: true, gps }, COM); return S.visits.find(v => v.id === id); };
  assert.deepEqual(finish({ lat: 5.3601, lng: -4.0083, acc: 10 }).flags.filter(f => /GPS|éloignée/.test(f)), []);
  const far = finish({ lat: 5.3700, lng: -4.0083, acc: 10 }); assert.ok(far.flags.includes('position éloignée')); assert.equal(far.status, 'à vérifier');
  assert.ok(finish({ lat: 5.3600, lng: -4.0083, acc: 200 }).flags.includes('précision GPS faible'));
  assert.ok(finish(null).flags.includes('GPS indisponible'));
  S.params.gpsMaxDist = 2000; assert.ok(!finish({ lat: 5.3700, lng: -4.0083, acc: 10 }).flags.includes('position éloignée'), 'seuil réglable');
  rejects(() => run('visitFinish', { pdv: p.id, vid: vid(), result: 'Visite' }, COM), /Photo du point de vente obligatoire/);
  rejects(() => run('visitFinish', { pdv: p.id, vid: vid(), photo: true }, COM), /Résultat/);
});

test('position de référence d’un PDV : fixée à la première visite précise à 50 m ou mieux', () => {
  const S = fresh(); const p = myPdv(S); p.lat = null; p.lng = null;
  run('visitFinish', { pdv: p.id, vid: vid(), result: 'Visite', photo: true, gps: { lat: 5.31, lng: -4.02, acc: 80 } }, COM);
  assert.equal(p.lat, null, 'précision 80 m : pas de position de référence');
  run('visitFinish', { pdv: p.id, vid: vid(), result: 'Visite', photo: true, gps: { lat: 5.32, lng: -4.03, acc: 40 } }, COM);
  assert.equal(p.lat, 5.32); assert.equal(p.lng, -4.03);
  run('visitFinish', { pdv: p.id, vid: vid(), result: 'Visite', photo: true, gps: { lat: 5.40, lng: -4.10, acc: 5 } }, COM);
  assert.equal(p.lat, 5.32, 'une fois fixée, la référence ne bouge plus');
});

test('visite d’un PDV hors portefeuille refusée', () => {
  const S = fresh(); const other = S.pdvs.find(x => x.com && x.com !== 'com1');
  rejects(() => run('visitStart', { pdv: other.id, vid: vid() }, COM), /hors de votre portefeuille/);
});

/* ---------- création d'un PDV depuis le formulaire de vente (arbitrage du 20/12/2026) ---------- */
test('PDV créé par la structure : rattaché à elle, suivi par son commercial BBL, qui est notifié', () => {
  const S = fresh(); const o = S.orgs.find(x => x.id === 'd1');
  const r = run('pdvCreate', { name: 'Maquis Tantie Rose', commune: 'Yopougon', city: 'Abidjan', tel: '07 11 22 33 44', org: 'd3' }, D1);
  const p = S.pdvs.find(x => x.id === r.id);
  assert.equal(p.org, 'd1', 'toujours SA structure, quel que soit le champ org envoyé'); assert.equal(p.com, o.com); assert.equal(p.createdBy, 'org:d1');
  assert.ok(S.notifs.some(n => n.to === o.com && /Nouveau PDV/.test(n.title) && n.body.includes('Maquis Tantie Rose')));
  const s = run('sale', { pdv: p.id, lines: [{ sku: SKU, packs: 1 }] }, D1); assert.ok(s.id, 'vente immédiate possible sur le nouveau PDV');
});

test('PDV créé par un partenaire et par un commercial externe : rattaché à leur structure', () => {
  const S = fresh();
  const rp = run('pdvCreate', { name: 'Cave Partenaire Test', commune: 'Cocody', city: 'Abidjan' }, { role: 'partenaire', ref: 'p1' });
  assert.equal(S.pdvs.find(x => x.id === rp.id).org, 'p1');
  const cdi = S.users.find(u => u.role === 'cdi' || /^ci/.test(u.id));
  if (cdi) { const rc = run('pdvCreate', { name: 'Kiosque Externe Test', commune: 'Abobo', city: 'Abidjan' }, { role: 'cdi', ref: cdi.id }); assert.equal(S.pdvs.find(x => x.id === rc.id).org, cdi.org); }
  rejects(() => run('pdvCreate', { name: 'Interdit', commune: 'Abobo' }, { role: 'pdv', ref: S.pdvs[0].id }), /non autorisée/);
  rejects(() => run('pdvCreate', { name: 'Interdit', commune: 'Abobo' }, { role: 'gest', ref: 'g1' }), /non autorisée/);
});

test('anti-doublon depuis la vente : le PDV d’une autre structure n’est jamais nommé', () => {
  const S = fresh(); const other = S.pdvs.find(x => x.org !== 'd1' && x.phone && /\d{2}.*\d{2}$/.test(x.phone) && !/•/.test(x.phone));
  const own = S.pdvs.find(x => x.org === 'd1');
  own.phone = '07 98 76 54 32';
  assert.throws(() => run('pdvCreate', { name: own.name, commune: own.commune, tel: '0798765432' }, D1), e => e.biz && e.message.includes(own.name) && /Choisissez-le dans la liste/.test(e.message));
  const far = S.pdvs.find(x => x.org === 'd2'); far.phone = '05 44 33 22 11';
  assert.throws(() => run('pdvCreate', { name: far.name, commune: far.commune, tel: '0544332211' }, D1), e => e.biz && !e.message.includes(far.name) && /autre structure/.test(e.message));
  void other;
});
