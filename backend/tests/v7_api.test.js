/* Recette V7.0 détaillée côté serveur (HTTP réel) : droits, photos, retransmission, rapports IA, migration avec sauvegarde */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const PG = require('./_pg.js'); const SCHEMAS = new Map(); const schemaFor = DATA => { if (!SCHEMAS.has(DATA)) SCHEMAS.set(DATA, PG.newSchema('v7')); return SCHEMAS.get(DATA); };
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function startServer(DATA, PORT, extraEnv) {
  const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORT_TEST_CLOCK: '1', REPORTS_DISABLED: '1' }, PG.pgEnv(schemaFor(DATA)), extraEnv || {});
  const srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' }); let out = ''; srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
  return { srv, env, log: () => out, ready: (async () => { for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + PORT + '/api/health'); if (r.ok) return; } catch (e) { } await new Promise(r => setTimeout(r, 150)); } throw new Error('serveur non démarré : ' + out); })() };
}
function initDemo(DATA, PORT) { const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, PG.pgEnv(schemaFor(DATA))); execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init', '--demo'], { env, stdio: 'pipe' });
  const C = {}; fs.readFileSync(path.join(DATA, 'IDENTIFIANTS_INITIAUX.txt'), 'utf8').split('\n').forEach(l => { const m = /^(\w+)\s+(\S+)\s+(\S+-\S+-\S+)/.exec(l); if (m) C[m[2]] = { role: m[1], pw: m[3] }; }); return C; }
class Client {
  constructor(base, creds) { this.base = base; this.creds = creds; this.cookie = ''; }
  async req(p, body, method) { const r = await fetch(this.base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0]; const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; } return { status: r.status, body: j }; }
  async login(l) { const c = this.creds[l]; const r = await this.req('login', { login: l, password: c.pw }); assert.equal(r.status, 200, l + ' ' + JSON.stringify(r.body));
    if (r.body.user.mustChange) { const np = 'Nouveau-' + l + '-2026!'; assert.equal((await this.req('password', { old: c.pw, password: np })).status, 200); c.pw = np; } return this; }
  cmd(cmd, payload) { return this.req('cmd', { cmd, payload }); }
}

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-v7-')); const PORT = 19000 + Math.floor(Math.random() * 800); const BASE = 'http://127.0.0.1:' + PORT + '/api/';
let S1, CREDS; const as = async l => new Client(BASE, CREDS).login(l);
test.before(async () => { CREDS = initDemo(DATA, PORT); S1 = startServer(DATA, PORT); await S1.ready; });
test.after(async () => { if (S1 && S1.srv.exitCode === null) { const ex = new Promise(r => S1.srv.once('exit', r)); S1.srv.kill(); await ex; } for (const s of SCHEMAS.values()) PG.dropSchema(s); });

test('nouveaux profils : DG, DAF et Directrice Communication se connectent avec des vues conformes', async () => {
  const rc = await as('communication'); const st = (await rc.req('state')).body.state;
  assert.equal(st.sales.length, 0); assert.equal(st.versements.length, 0); assert.equal(st.comm.length, 0); assert.ok(st.vis.stock.central); assert.ok(st.pdvs.length > 0 && st.pdvs.every(p => p.firstSale === undefined));
  assert.equal((await rc.cmd('mvApprove', { id: 'x' })).status, 400, 'aucun droit commercial'); assert.equal((await rc.req('admin/users')).status, 403);
  const dg = await as('directeur'); const sd = (await dg.req('state')).body.state; assert.ok(sd.sales.length > 0 && sd.vis.dotations.length > 0);
  const r1 = await dg.cmd('visCatalogSave', { name: 'X', type: 'Affiche', gamme: 'Turbo' }); assert.equal(r1.status, 400); assert.match(r1.body.error, /non autorisée/);
  const daf = await as('daf.bbl'); const sf = (await daf.req('state')).body.state; assert.ok(sf.vis.obs.length > 0); assert.ok(sf.visits.every(v => v.startTs === undefined), 'DAF : pas d’horaires');
  const r2 = await daf.cmd('visDotCreate', { to: 'org:d1', ref: 'SUP-0001', qty: 1 }); assert.equal(r2.status, 400); assert.equal((await daf.cmd('mvApprove', { id: 'x' })).status, 400, 'DAF : aucune validation');
  const m = await as('admin'); const u = (await m.req('admin/users')).body.users; assert.ok(['dg', 'daf', 'rcom'].every(r => u.some(x => x.role === r)));
});

test('T11 serveur : l’indicateur « photo » envoyé sans image est ignoré — blocage avec le message exact', async () => {
  const k = await as('koffi'); const st = (await k.req('state')).body.state; const pdvId = st.pdvs.find(p => p.com === 'com1').id;
  const r = await k.cmd('visitFinish', { pdv: pdvId, photo: true, photoData: PNG, result: 'Stock suffisant', startTs: Date.now() - 600e3, depPhoto: true, vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 1 }] } });
  assert.equal(r.status, 400); assert.equal(r.body.error, "Veuillez prendre une photo du support de visibilité déployé avant de passer à l'étape suivante.");
});

test('déploiement avec preuve, retransmission sans doublon, droits sur les photos', async () => {
  const k = await as('koffi'); const st = (await k.req('state')).body.state; const pdvId = st.pdvs.find(p => p.com === 'com1').id; const before = st.vis.stock['com:com1']['SUP-0001'].avail;
  const vid = 'VIS-APITEST' + Date.now().toString(36).toUpperCase();
  assert.equal((await k.cmd('visitStart', { vid, pdv: pdvId, startTs: Date.now() - 1200e3, opId: 'OP-' + vid + '-S' })).status, 200);
  const p = { vid, pdv: pdvId, photo: true, photoData: PNG, result: 'Stock suffisant', startTs: Date.now() - 1200e3, endTs: Date.now(), opId: 'OP-' + vid + '-F', depPhotoData: PNG, vis: { has: 'oui', state: 'bon', deployed: 'oui', items: [{ ref: 'SUP-0001', qty: 2 }] } };
  const r1 = await k.cmd('visitFinish', p); assert.equal(r1.status, 200, JSON.stringify(r1.body)); const r2 = await k.cmd('visitFinish', p); assert.equal(r2.status, 200); assert.equal(r2.body.result.dup, true);
  const s2 = r2.body.state; assert.equal(s2.vis.stock['com:com1']['SUP-0001'].avail, before - 2, 'une seule déduction'); assert.equal(s2.vis.deployments.filter(d => d.visit === vid).length, 1);
  const v = s2.visits.find(x => x.id === vid); assert.ok(v.startTs && v.endTs && v.endTs > v.startTs);
  const dep = s2.vis.deployments.find(d => d.visit === vid); assert.ok(dep.photoId);
  const ph = id => fetch(BASE + 'photo/' + id, { headers: { Cookie: k.cookie } }); assert.equal((await ph(dep.photoId)).status, 200);
  const awa = await as('awa'); assert.equal((await fetch(BASE + 'photo/' + dep.photoId, { headers: { Cookie: awa.cookie } })).status, 403, 'photo hors portefeuille refusée');
  const rc = await as('communication'); assert.equal((await fetch(BASE + 'photo/' + dep.photoId, { headers: { Cookie: rc.cookie } })).status, 200, 'Communication : preuves photographiques');
  const sa = (await awa.req('state')).body.state; assert.ok(!sa.visits.some(x => x.id === vid), 'H07 : horaires d’un autre portefeuille non transmis (écran et export)');
  const m = await as('admin'); const sm = (await m.req('state')).body.state; assert.ok(sm.notifs.some(n => n.to === 'dg' && /Déploiement/.test(n.title)));
});

test('dotation par la Communication, rejet motivé, approbation, relance J+7 sans accord automatique', async () => {
  const rc = await as('communication'); const r = await rc.cmd('visDotCreate', { to: 'org:d2', ref: 'SUP-0002', qty: 3 }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const gb = await as('gbeke'); assert.equal((await gb.cmd('visDotDecide', { id: r.body.result.id, decision: 'reject' })).status, 400);
  assert.equal((await gb.cmd('visDotDecide', { id: r.body.result.id, decision: 'reject', reason: 'Non commandé' })).status, 200);
  const ad = await as('adjame'); assert.equal((await ad.cmd('visDotCreate', { to: 'org:d2', ref: 'SUP-0001', qty: 1 })).status, 400, 'transfert horizontal refusé');
  const m = await as('admin'); const rem = await m.req('admin/reminders', {}); assert.equal(rem.status, 200); assert.ok(rem.body.alerts >= 1, 'dotation de démonstration de plus de 7 jours signalée');
  const late = rem.body.state.vis.dotations.find(d => d.alert7); assert.equal(late.status, 'en attente', 'aucun accord automatique');
  assert.ok(rem.body.state.notifs.some(n => n.to === 'rcom' && /7 jours/.test(n.title)));
});

test('rapports IA : 08h00, sans doublon, workflow DCM, diffusion hiérarchique, statuts de lecture, aucune commande automatique', async () => {
  const m = await as('admin'); const s0 = (await m.req('state')).body.state; const moves0 = s0.moves.length, stock0 = JSON.stringify(s0.stock), vstock0 = JSON.stringify(s0.vis.stock);
  assert.equal((await m.req('reports/run', { at: '2026-12-01T07:59:00Z' })).body.made, 0, 'rien avant 08h00');
  const run = await m.req('reports/run', { at: '2026-12-01T08:00:00Z' }); assert.ok(run.body.made > 5, JSON.stringify(run.body));
  assert.equal((await m.req('reports/run', { at: '2026-12-01T09:30:00Z' })).body.made, 0, 'aucun doublon à la relance');
  const s1 = (await m.req('state')).body.state; assert.equal(s1.moves.length, moves0); assert.equal(JSON.stringify(s1.stock), stock0); assert.equal(JSON.stringify(s1.vis.stock), vstock0);
  const list = (await m.req('reports')).body.reports; assert.ok(list.some(r => r.type === 'monthly'), 'le 1er : rapport mensuel'); assert.ok(['national', 'zone', 'partner', 'distributor', 'rcom'].every(k => list.some(r => r.scopeKind === k)));
  const rp = list.find(r => r.scopeKind === 'partner' && r.scopeId === 'p1' && r.type === 'daily'); const full = (await m.req('reports/' + rp.id)).body.report;
  assert.match(full.text, /PLAN D’ACTION/); assert.ok(full.data.hours && 'avgAmp' in full.data.hours); assert.match(full.text, /CUMUL DU MOIS/);
  const p1 = await as('ivoireboissons'); assert.equal((await p1.req('reports/' + rp.id)).status, 403, 'aucun brouillon diffusé'); assert.equal((await p1.req('reports')).body.reports.length, 0);
  assert.equal((await m.req('reports/' + rp.id, { action: 'save', text: full.text + '\nCommentaire DCM.', comment: 'Priorité réassort' })).status, 200);
  const ed = (await m.req('reports/' + rp.id)).body.report; assert.equal(ed.status, 'brouillon'); assert.equal(ed.textInitial, full.textInitial, 'texte initial IA conservé'); assert.equal(ed.versions.length, 1);
  const aud0 = (await m.req('reports/' + rp.id + '/recipients')).body; const pAcc = aud0.primary.find(u => u.login === 'ivoireboissons');
  assert.equal((await m.req('reports/' + rp.id, { action: 'share', recipients: [pAcc.id] })).status, 400, 'partage impossible avant validation');
  assert.equal((await m.req('reports/' + rp.id, { action: 'validate' })).status, 200);
  const awaId = (await m.req('admin/users')).body.users.find(u => u.login === 'awa').id;
  assert.equal((await m.req('reports/' + rp.id, { action: 'share', recipients: [awaId] })).status, 400, 'destinataire hors périmètre refusé');
  const sh = await m.req('reports/' + rp.id, { action: 'share', recipients: [pAcc.id] }); assert.equal(sh.status, 200); assert.equal(sh.body.sent, 3, '19.16 T11 : partenaire + commercial BBL + gestionnaire de rattachement'); assert.equal(sh.body.anomalies.length, 0);
  const pr = (await p1.req('reports/' + rp.id)).body.report; assert.match(pr.text, /Commentaire DCM/); assert.equal(pr.data, undefined);
  const k = await as('koffi'); assert.equal((await k.req('reports/' + rp.id)).status, 200, 'hiérarchie informée'); const awa = await as('awa'); assert.equal((await awa.req('reports/' + rp.id)).status, 403);
  assert.equal((await p1.req('reports/' + rp.id, { action: 'save', text: 'x' })).status, 403, 'lecture seule');
  const ga = await as('gest.abidjan'); assert.equal((await ga.req('reports/' + rp.id)).status, 200, 'gestionnaire du portefeuille informé'); const gi = await as('gest.interieur'); assert.equal((await gi.req('reports/' + rp.id)).status, 403, 'autre gestionnaire refusé');
  const reads = (await m.req('reports/' + rp.id)).body.report.reads; assert.equal(reads.length, 3); assert.ok(reads.every(x => x.read), 'statuts de lecture individuels');
  const sp = (await p1.req('state')).body.state; assert.ok(sp.notifs.some(n => /Nouveau rapport/.test(n.title)));
  const rg = await m.req('reports/' + rp.id, { action: 'regenerate' }); assert.ok(rg.body.id && rg.body.id !== rp.id, 'nouvelle version'); assert.equal((await p1.req('reports/' + rp.id)).body.report.text, pr.text, 'version diffusée inchangée');
  const rc = await as('communication'); const rl = (await rc.req('reports')).body.reports; assert.ok(rl.length >= 1 && rl.every(r => r.scopeKind === 'rcom'), 'rapport visibilité transmis à la Communication');
  assert.match((await rc.req('reports/' + rl[0].id)).body.report.text, /Visibilité/);
});

test('migration d’une base V7.0 existante : sauvegarde préalable, données et comptes conservés', async () => {
  const D2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-mig-')); const P2 = PORT + 900; const C2 = initDemo(D2, P2);
  // base au format V7.0 : l'état enregistré dans PostgreSQL est ramené à l'ancien schéma (sans visibilité, sans nouveaux profils)
  const db = require('../src/db.js').createDb({ url: PG.DATABASE_URL, schema: schemaFor(D2) }); const store = require('../src/tracker.js').createStore();
  const r0 = await db.loadState(); store.load(r0.layout, r0.docs, r0.rows); store.setNextKey(r0.nextKey); const st = JSON.parse(JSON.stringify(store.root));
  delete st.vis; delete st.schema; delete st.opLog; st.users = st.users.filter(u => !['dg1', 'daf1', 'rcom1'].includes(u.id)); st.visits.forEach(v => { delete v.startTs; delete v.endTs; });
  const nSales = st.sales.length; const ch = store.adopt(st); await db.writeChanges(ch, r0.version + 1, store.nextKey, { login: 'test', cmd: 'retour-schema-v7.0' }); await db.close();
  const s = startServer(D2, P2); try { await s.ready;
    assert.ok(fs.readdirSync(path.join(D2, 'backups')).some(f => /avant-migration-schema/.test(f)), 'sauvegarde intégrale avant migration');
    const k = await new Client('http://127.0.0.1:' + P2 + '/api/', C2).login('koffi'); const sk = (await k.req('state')).body.state; assert.ok(sk.vis);
    const m = await new Client('http://127.0.0.1:' + P2 + '/api/', C2).login('admin'); const sm = (await m.req('state')).body.state; assert.equal(sm.sales.length, nSales); assert.equal(sm.schema, require('../../shared/engine.js').SCHEMA);
    const info = (await m.req('admin/info')).body; assert.ok(info.snapshots.some(x => /Avant migration/.test(x.reason)), 'point de restauration avant migration');
    assert.ok(info.dbBackups.length >= 1, 'copie intégrale quotidienne de la base');
    const full = await fetch('http://127.0.0.1:' + P2 + '/api/admin/backup-db', { headers: { Cookie: m.cookie } }); const buf = Buffer.from(await full.arrayBuffer());
    assert.equal(full.status, 200); const dump = JSON.parse(require('node:zlib').gunzipSync(buf).toString('utf8')); assert.equal(dump.format, 'pg-1', 'copie intégrale de la base'); for (const tb of ['users', 'photos', 'reports', 'commands', 'bbl_rows']) assert.ok(Array.isArray(dump.tables[tb]), tb + ' (photos et rapports compris)');
    assert.equal((await fetch('http://127.0.0.1:' + P2 + '/api/admin/backup-db', { headers: { Cookie: k.cookie } })).status, 403);
  } finally { s.srv.kill(); }
});
