/* Remarques du DCM du 12/12/2026 — règles exécutées par le moteur (comme sur le serveur).
   Rattachements obligatoires (commercial BBL + gestionnaire), fiches modifiables, suppression = archivage,
   détection des PDV en double (téléphone, GPS, nom, photo), vues du commercial et de la gestionnaire. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../shared/engine.js');
const DAY = 864e5;
const M = { role: 'manager', ref: 'mgr1' }, C1 = { role: 'commercial', ref: 'com1' }, C2 = { role: 'commercial', ref: 'com2' }, C3 = { role: 'commercial', ref: 'com3' };
let S;
function run(cmd, payload, actor) { const snap = JSON.stringify(S); try { return E.runCommand(cmd, payload, actor); } catch (e) { S = JSON.parse(snap); E.bindState(S); throw e; } }
function fixture() {
  S = E.blankState(false); E.bindState(S);
  S.portfolios = [{ id: 'PF1', name: 'Abidjan' }, { id: 'PF2', name: 'Intérieur' }];
  S.users.push({ id: 'com1', name: 'Koffi', role: 'COM', org: 'dir', city: 'Abidjan', status: 'actif' }, { id: 'com2', name: 'Awa', role: 'COM', org: 'dir', city: 'Bouaké', status: 'actif' },
    { id: 'com3', name: 'Ramces', role: 'COM', org: 'dir', city: 'Abidjan', status: 'actif' },
    { id: 'g1', name: 'Aminata', role: 'GEST', org: 'dir', pf: 'PF1', status: 'actif' }, { id: 'g2', name: 'Bintou', role: 'GEST', org: 'dir', pf: 'PF2', status: 'actif' }, { id: 'g3', name: 'Sans portefeuille', role: 'GEST', org: 'dir', pf: null, status: 'actif' });
  S.orgs.push({ id: 'd1', type: 'Distributeur', name: 'Distributeur A', city: 'Abidjan', com: 'com1', partner: null, pf: 'PF1' }, { id: 'd2', type: 'Distributeur', name: 'Distributeur B', city: 'Bouaké', com: 'com2', partner: null, pf: 'PF2' });
  const mk = (id, o, c, extra) => Object.assign({ id, code: 'PDV-' + id, name: 'PDV ' + id, type: 'Boutique', city: 'Abidjan', commune: 'Cocody', org: o, com: c, x: 100, y: 100, lat: null, lng: null, classe: 'B', created: Date.now() - 50 * DAY, firstSale: null, lastSale: null, lastVisit: null, phone: '', stock: {}, alc: false }, extra || {});
  S.pdvs.push(mk('pdv1', 'd1', 'com1', { name: 'Maquis Le Baobab', phone: '07 08 09 10 11', lat: 5.3600, lng: -3.9900, phash: ['f0f0f0f0f0f0f0f0'] }),
    mk('pdv2', 'd2', 'com2', { name: 'Cave Chez Awa', phone: '05 44 33 22 11', lat: 7.6900, lng: -5.0300 }));
  ['org:d1', 'org:d2', 'com:com1', 'com:com2', 'com:com3'].forEach(l => { S.stock[l] = {}; });
}
test.beforeEach(fixture);

test('R4 — distributeur ou partenaire : commercial BBL ET gestionnaire obligatoires ; la structure rejoint le portefeuille du gestionnaire', () => {
  const base = { name: 'Distri Nouveau', type: 'Distributeur', city: 'Abidjan', com: 'com1' };
  assert.throws(() => run('orgCreate', base, M), /Gestionnaire de rattachement obligatoire/);
  assert.throws(() => run('orgCreate', Object.assign({}, base, { gest: 'g3' }), M), /pas de portefeuille/);
  assert.throws(() => run('orgCreate', Object.assign({}, base, { com: '', gest: 'g1' }), M), /Commercial BBL de rattachement obligatoire/);
  const r = run('orgCreate', Object.assign({}, base, { gest: 'g2', zone: 'Yopougon' }), M); const o = S.orgs.find(x => x.id === r.id);
  assert.equal(o.pf, 'PF2'); assert.equal(o.com, 'com1'); assert.equal(o.zone, 'Yopougon');
  assert.ok(S.notifs.some(n => n.to === 'g2'), 'la gestionnaire est prévenue');
});

test('R5 — orgLinks : le DCM change le commercial et le gestionnaire depuis le compte (journalisé), PDV transférés sur demande', () => {
  run('orgLinks', { org: 'd1', com: 'com3', gest: 'g2', withPdv: true }, M);
  const o = S.orgs.find(x => x.id === 'd1'); assert.equal(o.com, 'com3'); assert.equal(o.pf, 'PF2');
  assert.equal(S.pdvs.find(p => p.id === 'pdv1').com, 'com3');
  assert.ok(S.audit.some(a => /rattachements de Distributeur A/.test(a.msg || a.text || JSON.stringify(a))));
  assert.throws(() => run('orgLinks', { org: 'd1', com: 'com3', gest: '' }, M), /Gestionnaire/);
  assert.throws(() => run('orgLinks', { org: 'd1', com: 'com3', gest: 'g1' }, C1), /./, 'réservé au DCM');
});

test('R2/R5 — ficheUpdate : zone de travail saisie à la main, nom unique pour une structure', () => {
  run('ficheUpdate', { id: 'com3', zone: 'Abobo, Anyama', phone: '0102030405' }, M);
  assert.equal(S.users.find(u => u.id === 'com3').zone, 'Abobo, Anyama');
  assert.throws(() => run('ficheUpdate', { id: 'd1', name: 'distributeur b' }, M), /porte déjà ce nom/);
  assert.throws(() => run('ficheUpdate', { id: 'mgr1', name: 'X' }, M), /introuvable/);
});

test('R1 — suppression : un commercial qui supervise encore des structures n’est pas archivé sans confirmation', () => {
  assert.throws(() => run('ficheArchive', { id: 'com1' }, M), /supervise encore 1 structure/);
  run('ficheArchive', { id: 'com3' }, M); assert.equal(S.users.find(u => u.id === 'com3').status, 'inactif');
  assert.throws(() => run('orgLinks', { org: 'd1', com: 'com3', gest: 'g1' }, M), /Commercial BBL/, 'un commercial archivé ne peut plus être rattaché');
});

test('R7 — pdvMatch : même téléphone, même position + nom proche, photo ressemblante', () => {
  const tel = E.pdvMatch({ tel: '+225 0708091011' }); assert.equal(tel[0].id, 'pdv1'); assert.equal(tel[0].level, 'sûr');
  const geo = E.pdvMatch({ name: 'maquis le baobab', lat: 5.36005, lng: -3.99005 }); assert.equal(geo[0].id, 'pdv1'); assert.equal(geo[0].level, 'sûr');
  const photo = E.pdvMatch({ name: 'Baobab', phash: 'f0f0f0f0f0f0f0f1' }); assert.equal(photo[0].id, 'pdv1'); assert.ok(photo[0].reasons.includes('photo très ressemblante'));
  assert.equal(E.pdvMatch({ name: 'Supérette Étoile', lat: 5.40, lng: -4.02, tel: '0101010101' }).length, 0, 'rien de commun → nouveau PDV');
  assert.ok(E.hamming16('ffffffffffffffff', '0000000000000000') === 64 && E.nameSim('Le Baobab', 'baobab') > 0.6);
});

test('R7 — pdvCreate pendant la visite : doublon sûr refusé sans confirmation, empreinte photo conservée', () => {
  const p = { name: 'Maquis Le Baobab', tel: '0708091011', commune: 'Cocody', org: 'd1', city: 'Abidjan' };
  assert.throws(() => run('pdvCreate', p, C1), /existe déjà : Maquis Le Baobab/);
  const r = run('pdvCreate', Object.assign({}, p, { confirmNew: true, phash: 'abcdefabcdef0123' }), C1);
  const x = S.pdvs.find(z => z.id === r.id); assert.deepEqual(x.phash, ['abcdefabcdef0123']); assert.equal(x.com, 'com1');
  assert.ok(S.audit.some(a => /écartée par le commercial/.test(JSON.stringify(a))), 'le choix du commercial est journalisé');
  assert.throws(() => run('pdvCreate', { name: 'Nouveau', commune: 'Abobo', org: 'd1' }, C3), /Aucun distributeur ni partenaire ne vous est rattaché/);
  assert.throws(() => run('pdvCreate', { name: 'Nouveau', commune: 'Abobo', org: 'd2' }, C1), /Choisissez le distributeur/);
});

test('R8 — commercial : voit ses structures et leur gestionnaire (consultation)', () => {
  const v = E.viewFor(S, C1);
  assert.deepEqual(v.orgs.filter(o => o.type !== 'BBL').map(o => o.id), ['d1']);
  assert.ok(v.users.some(u => u.id === 'g1'), 'gestionnaire de sa structure visible'); assert.ok(!v.users.some(u => u.id === 'g2'));
  assert.deepEqual((v.portfolios || []).map(p => p.id), ['PF1']);
  assert.throws(() => run('orgLinks', { org: 'd1', com: 'com1', gest: 'g1' }, C1), /./, 'pas de modification par le commercial');
});

test('R9 — gestionnaire : voit le stock de ses structures ET des commerciaux qui les suivent, pas les autres', () => {
  const v = E.viewFor(S, { role: 'gest', ref: 'g1' });
  assert.ok(v.stock['org:d1'] && v.stock['com:com1'], 'stock structure + stock du commercial');
  assert.ok(!v.stock['org:d2'] && !v.stock['com:com2'] && !v.stock['com:com3']);
});

test('R9b — circuit du stock : Dépôt BBL → gestionnaire → commerciaux, distributeurs et partenaires (elle valide, pas le DCM)', () => {
  const G1 = { role: 'gest', ref: 'g1', name: 'Aminata' }, D1 = { role: 'distributeur', ref: 'd1' }, SKU = 'BBL-TRB', U = 240;
  S.stock.dir = { [SKU]: U * 10 };
  // 1. la gestionnaire demande au Dépôt BBL : c'est le DCM qui valide et expédie, elle réceptionne
  let r = run('mvRequest', { type: 'Approvisionnement', to: 'gst:g1', lines: [{ sku: SKU, units: U * 3 }] }, G1);
  let m = S.moves.find(x => x.id === r.id); assert.equal(m.from, 'dir');
  assert.throws(() => run('mvApprove', { id: m.id }, G1), /votre propre stock/);
  run('mvApprove', { id: m.id }, M); run('mvShip', { id: m.id }, M); run('mvReceive', { id: m.id, got: [U * 3] }, G1);
  assert.equal(S.stock['gst:g1'][SKU], U * 3);
  // 2. le commercial demande : la demande part vers SA gestionnaire, même si l'écran envoie encore « dépôt BBL »
  r = run('mvRequest', { type: 'Approvisionnement', from: 'dir', to: 'com:com1', lines: [{ sku: SKU, units: U }] }, C1);
  m = S.moves.find(x => x.id === r.id); assert.equal(m.from, 'gst:g1'); assert.match(r.msg, /votre gestionnaire/);
  assert.ok(S.notifs.some(n => n.to === 'g1' && /valider/.test(n.title)), 'la gestionnaire est prévenue');
  assert.throws(() => run('mvApprove', { id: m.id }, { role: 'gest', ref: 'g2' }), /votre propre stock/, 'une autre gestionnaire ne valide pas');
  run('mvApprove', { id: m.id }, G1); m = S.moves.find(x => x.id === r.id); assert.equal(m.validator, 'Aminata'); run('mvShip', { id: m.id }, G1); run('mvReceive', { id: m.id, got: [U] }, C1);
  assert.equal(S.stock['com:com1'][SKU], U); assert.equal(S.stock['gst:g1'][SKU], U * 2);
  // 3. elle approvisionne directement une structure de son portefeuille (réservé tout de suite), jamais hors portefeuille
  r = run('mvRequest', { from: 'gst:g1', to: 'org:d1', lines: [{ sku: SKU, units: U }] }, G1); m = S.moves.find(x => x.id === r.id);
  assert.equal(m.status, 'approuvé'); run('mvShip', { id: m.id }, G1); run('mvReceive', { id: m.id, got: [U] }, D1); assert.equal(S.stock['org:d1'][SKU], U);
  assert.throws(() => run('mvRequest', { from: 'gst:g1', to: 'org:d2', lines: [{ sku: SKU, units: 24 }] }, G1), /pas dans votre portefeuille/);
  assert.throws(() => run('mvRequest', { from: 'gst:g1', to: 'com:com2', lines: [{ sku: SKU, units: 24 }] }, G1), /pas dans votre portefeuille/);
  assert.throws(() => run('mvRequest', { from: 'gst:g1', to: 'org:d1', lines: [{ sku: SKU, units: U * 5 }] }, G1), /insuffisant/);
  // 4. le reste reste fermé : finances, contrats ; la Gestionnaire Senior reste en consultation
  assert.throws(() => run('commValidate', { org: 'd1' }, G1), /consultation/);
  assert.throws(() => run('mvRequest', { type: 'Approvisionnement', to: 'gst:g1', lines: [{ sku: SKU, units: 24 }] }, { role: 'gsenior', ref: 'gs1' }), /consultation/);
  // 5. sa vue : son stock, ses mouvements ; le commercial voit qui l'approvisionne
  const v = E.viewFor(S, G1); assert.ok(v.stock['gst:g1'] && v.moves.some(x => x.from === 'gst:g1'));
  assert.deepEqual(E.suppliersOf('com:com1'), ['gst:g1']); assert.deepEqual(E.suppliersOf('org:d2'), ['gst:g2']);
  assert.deepEqual(E.clientsOf('gst:g1').sort(), ['com:com1', 'org:d1']);
});

test('R3 — « Directrice Communication » : ancien libellé renommé à la mise à niveau', () => {
  const st = E.blankState(false); st.users.push({ id: 'rcomX', name: 'Responsable Communication', role: 'RCOM', org: 'dir' });
  const old = JSON.parse(JSON.stringify(st)); old.schema = 72; // base enregistrée avant cette version
  const up = E.migrate(old);
  assert.equal(up.users.find(x => x.id === 'rcomX').name, 'Directrice Communication');
  assert.ok(!/Responsable Communication/.test(JSON.stringify(E.blankState(false).users)));
});
