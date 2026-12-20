/* Tests d'intégration de bout en bout : vrai serveur Node.js, vraie base PostgreSQL (schéma jetable), vrais comptes.
   1. chaîne métier complète à travers l'API : approvisionnement → réception → vente → livraison → versement → commission réglée,
      chaque étape faite par le compte qui en a le droit ; contrôle des vues de chaque profil, des vues SQL et du journal ;
      persistance après redémarrage.
   2. construction du frontend avec un frontend/.env de test et page servie par le serveur (CSP OpenStreetMap, configuration). */
'use strict';
const PG = require('./_pg.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-integ-'));
const PORT = 21000 + Math.floor(Math.random() * 1000);
const ORIGIN = 'http://127.0.0.1:' + PORT;
const SCHEMA = PG.newSchema('integ');
const env = Object.assign({}, process.env, PG.pgEnv(SCHEMA), { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1' });
const CREDS = {};
let srv;

class Client {
  constructor() { this.cookie = ''; }
  async req(p, body) {
    const r = await fetch(ORIGIN + '/api/' + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; }
    return { status: r.status, body: j };
  }
  async login(l) {
    const r = await this.req('login', { login: l, password: CREDS[l] }); assert.equal(r.status, 200, l + ' : ' + JSON.stringify(r.body));
    if (r.body.user.mustChange) { const np = 'Integ-' + l + '-2026!'; assert.equal((await this.req('password', { old: CREDS[l], password: np })).status, 200); CREDS[l] = np; }
    return this;
  }
  async cmd(cmd, payload) { const r = await this.req('cmd', { cmd, payload }); return r; }
  async must(cmd, payload) { const r = await this.cmd(cmd, payload); assert.equal(r.status, 200, cmd + ' : ' + JSON.stringify(r.body)); return r.body.result; }
  async refused(cmd, payload, re) { const r = await this.cmd(cmd, payload); assert.ok(r.status >= 400 && r.status < 500, cmd + ' aurait dû être refusé : ' + r.status); if (re) assert.match(JSON.stringify(r.body), re); }
  async state() { const r = await this.req('state'); assert.equal(r.status, 200); return r.body.state; }
}
async function start() {
  srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(ORIGIN + '/api/health')).ok) return; } catch (e) { } await new Promise(r => setTimeout(r, 150)); }
  throw new Error('serveur non démarré');
}
async function stop() { if (srv && srv.exitCode === null) { srv.kill(); await new Promise(r => srv.once('exit', r)); } }

test.before(async () => {
  execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init', '--demo'], { env, stdio: 'pipe' });
  fs.readFileSync(path.join(DATA, 'IDENTIFIANTS_INITIAUX.txt'), 'utf8').split('\n').forEach(l => { const m = /^\w+\s+(\S+)\s+(\S+-\S+-\S+)/.exec(l); if (m) CREDS[m[1]] = m[2]; });
  await start();
});
test.after(async () => { await stop(); PG.dropSchema(SCHEMA); fs.rmSync(DATA, { recursive: true, force: true }); });

const SKU = 'BBL-JUS-GIC-330';
const ctx = {};

test('chaîne métier complète à travers l’API, chaque étape par le bon profil', async () => {
  const dcm = await new Client().login('admin'), d2 = await new Client().login('gbeke'), d1 = await new Client().login('adjame');

  // 1. approvisionnement Dépôt BBL → Gbêkê Distribution : demande, approbation, expédition par le DCM
  const req = await dcm.must('mvRequest', { from: 'dir', to: 'org:d2', lines: [{ sku: SKU, units: 240 }] });
  await d2.refused('mvApprove', { id: req.id }, /autoris/); // un distributeur n’approuve pas
  await dcm.must('mvApprove', { id: req.id }); await dcm.must('mvShip', { id: req.id });
  // 2. réception et comptage par le distributeur (lui seul)
  await d1.refused('mvReceive', { id: req.id, got: [240] }, /destinataire/); // un autre distributeur ne réceptionne pas
  const before = (await d2.state()).stock['org:d2'][SKU] || 0;
  await d2.must('mvReceive', { id: req.id, got: [240] });
  assert.equal((await d2.state()).stock['org:d2'][SKU], before + 240);

  // 3. vente à un PDV du distributeur ; la livraison part en validation chez le DCM
  const s2 = await d2.state(); const pdv = s2.pdvs.find(p => p.org === 'd2');
  const sale = await d2.must('sale', { pdv: pdv.id, lines: [{ sku: SKU, packs: 2 }] }); ctx.sale = sale.id;
  let sm = await dcm.state(); const mv = sm.moves.find(m => m.sale === sale.id);
  assert.equal(sm.sales.find(s => s.id === sale.id).deliv, 'en attente de validation');
  await dcm.must('mvApprove', { id: mv.id });
  await d2.must('mvShip', { id: mv.id });
  sm = await dcm.state(); assert.equal(sm.sales.find(s => s.id === sale.id).deliv, 'en transit');

  // 4. le distributeur reverse toute sa dette, le DCM confirme la réception des fonds
  const due = (await d2.state()).sales.filter(s => s.seller === 'org:d2' && s.status !== 'soldée').reduce((a, s) => a + s.amount - s.reversed, 0);
  assert.ok(due > 0);
  await d2.must('versementDeclare', { amount: due, mode: 'Virement', docRef: 'INTEG-1' });
  sm = await dcm.state(); const v = sm.versements.find(x => x.org === 'd2' && x.status === 'à confirmer' && x.amount === due);
  await d2.refused('versementConfirm', { id: v.id }, /autoris/); // le distributeur ne confirme pas ses propres fonds
  await dcm.must('versementConfirm', { id: v.id });

  // 5. vente soldée → commission acquise → validée → réglée avec justificatif
  sm = await dcm.state(); const s = sm.sales.find(x => x.id === sale.id); assert.equal(s.status, 'soldée');
  const c = sm.comm.find(x => x.sale === sale.id && x.type === 'directe'); assert.equal(c.state, 'acquise'); assert.equal(c.amount, s.reversed - s.cost);
  await dcm.must('commValidate', { org: 'd2' });
  await dcm.refused('commPay', { org: 'd2' }, /justificatif/);
  await dcm.must('commPay', { org: 'd2', proof: 'VIR-INTEG-1' });

  // 6. ce que voit chaque profil
  const v2 = await d2.state();
  assert.equal(v2.comm.find(x => x.sale === sale.id && x.type === 'directe').state, 'réglée');
  assert.ok(v2.payments.some(p => p.proof === 'VIR-INTEG-1'));
  const v1 = await d1.state();
  assert.ok(!v1.sales.some(x => x.id === sale.id), 'un autre distributeur ne voit pas cette vente');
  assert.ok(!v1.comm.some(x => x.sale === sale.id), 'ni ses commissions');
  ctx.comm = c.id; ctx.amount = c.amount;
});

test('PostgreSQL : vues d’analyse et journal des commandes reflètent la chaîne', () => {
  const db = PG.sqlite(SCHEMA);
  const vte = db.prepare('SELECT * FROM v_ventes WHERE id = ?').get(ctx.sale);
  assert.ok(vte, 'vente visible dans v_ventes'); assert.equal(vte.vendeur, 'org:d2');
  const com = db.prepare('SELECT * FROM v_commissions WHERE id = ?').get(ctx.comm);
  assert.ok(com, 'commission visible dans v_commissions'); assert.equal(com.beneficiaire, 'd2');
  const rows = db.prepare('SELECT login, cmd, ok, error FROM commands ORDER BY id').all();
  const done = rows.filter(r => r.ok).map(r => r.login + ':' + r.cmd);
  for (const x of ['admin:mvRequest', 'gbeke:mvReceive', 'gbeke:sale', 'gbeke:versementDeclare', 'admin:versementConfirm', 'admin:commValidate', 'admin:commPay']) assert.ok(done.includes(x), 'journal : ' + x);
  const ko = rows.filter(r => r.login === 'adjame' && r.cmd === 'mvReceive');
  assert.ok(ko.length >= 1 && ko.every(r => !r.ok && /destinataire/.test(r.error)), 'la commande refusée est journalisée comme refusée, avec le motif');
  assert.ok(rows.some(r => r.login === 'gbeke' && r.cmd === 'mvApprove' && !r.ok), 'tentative d’approbation par le distributeur tracée');
});

test('persistance : après redémarrage du serveur, la vente et la commission réglée sont relues à l’identique', async () => {
  const before = await (await new Client().login('admin')).state();
  await stop(); await start();
  const after = await (await new Client().login('admin')).state();
  assert.equal(after.v, before.v, 'même version');
  assert.deepEqual(after.sales.find(s => s.id === ctx.sale), before.sales.find(s => s.id === ctx.sale));
  const c = after.comm.find(x => x.id === ctx.comm); assert.equal(c.state, 'réglée'); assert.equal(c.amount, ctx.amount);
});

test('frontend : construction avec un frontend/.env de test, page servie avec la carte OpenStreetmap autorisée', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-dist-')); const envFile = path.join(out, 'test.env');
  fs.writeFileSync(envFile, 'BBL_APP_TITLE=BBL Intégration\nBBL_PAGE_SIZE=7\nDATABASE_URL=postgres://ne-doit-pas-sortir\n');
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'frontend/build.js')], { env: Object.assign({}, process.env, { FRONTEND_ENV_FILE: envFile, FRONTEND_DIST_DIR: out }), stdio: 'pipe' });
    const html = fs.readFileSync(path.join(out, 'BBL_Energy.html'), 'utf8');
    assert.match(html, /<title>BBL Intégration<\/title>/);
    assert.match(html, /"pageSize":7/); assert.match(html, /"apiUrl":"api\/"/);
    assert.ok(!html.includes('ne-doit-pas-sortir'), 'aucune variable non BBL_ dans la page');
    assert.ok(html.includes('L.version') || /Leaflet/.test(html), 'Leaflet intégré'); assert.ok(!/sourceMappingURL=leaflet/.test(html));
    assert.ok(html.includes('function mountMaps') && html.includes('function paginate') && html.includes('ENGINE_VERSION'), 'carte, mise en page et moteur intégrés');
    for (const f of ['sw.js', 'manifest.webmanifest']) assert.ok(fs.existsSync(path.join(out, f)), f);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }

  const r = await fetch(ORIGIN + '/'); assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /img-src[^;]*https:\/\/tile\.openstreetmap\.org/, 'tuiles OpenStreetMap autorisées');
  assert.doesNotMatch(csp, /script-src[^;]*https?:/, 'aucun script externe autorisé');
  const page = await r.text(); assert.match(page, /var CONFIG = Object\.freeze\(|CONFIG/); assert.match(page, /tile\.openstreetmap\.org/);
  const sw = await fetch(ORIGIN + '/sw.js'); assert.equal(sw.status, 200);
});
