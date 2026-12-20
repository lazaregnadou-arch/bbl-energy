/* Tests du serveur (authentification, droits, filtrage, atomicité, sauvegardes) — node --test tests/ */
'use strict';
require('./_pg.js'); // configuration isolée du fichier .env du poste
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-api-'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT + '/api/';
let srv, CREDS = {};
/* chaque exécution des tests utilise un schéma PostgreSQL jetable (supprimé à la fin) */
const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/bbl_test';
const DB_SCHEMA = 'test_' + process.pid + '_' + Math.floor(Math.random() * 1e6);
const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', DATABASE_URL, DB_SCHEMA });

class Client {
  constructor() { this.cookie = ''; }
  async req(p, body, method, headers) {
    const r = await fetch(BASE + p, { method: method || (body ? 'POST' : 'GET'), headers: Object.assign({ 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: this.cookie }, headers || {}), body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { j = txt; }
    return { status: r.status, body: j };
  }
  async login(l) { const r = await this.req('login', { login: l, password: CREDS[l].pw }); assert.equal(r.status, 200, JSON.stringify(r.body));
    if (r.body.user.mustChange) { const np = 'Nouveau-' + l + '-2026!'; const c = await this.req('password', { old: CREDS[l].pw, password: np }); assert.equal(c.status, 200); CREDS[l].pw = np; } return r.body.user; }
  cmd(cmd, payload) { return this.req('cmd', { cmd, payload }); }
}

test.before(async () => {
  execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init', '--demo'], { env, stdio: 'pipe' });
  fs.readFileSync(path.join(DATA, 'IDENTIFIANTS_INITIAUX.txt'), 'utf8').split('\n').forEach(l => { const m = /^(\w+)\s+(\S+)\s+(\S+-\S+-\S+)/.exec(l); if (m) CREDS[m[2]] = { role: m[1], pw: m[3] }; });
  srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' });
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + 'health'); if (r.ok) return; } catch (e) { } await new Promise(r => setTimeout(r, 150)); }
  throw new Error('serveur non démarré');
});
test.after(async () => {
  if (srv) { srv.kill(); await new Promise(r => srv.once('exit', r)); }
  const { createDb } = require('../src/db.js'); const db = createDb({ url: DATABASE_URL, schema: DB_SCHEMA }); await db.dropSchema(); await db.close();
});

test('page servie avec en-têtes de sécurité ; santé ; non connecté', async () => {
  const r = await fetch('http://127.0.0.1:' + PORT + '/'); assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await r.text(), /BBL ENERGY/);
  const c = new Client(); assert.equal((await c.req('me')).body.user, null); assert.equal((await c.req('state')).status, 401);
});

test('connexion : mauvais mot de passe refusé, limitation des tentatives, cookie HttpOnly', async () => {
  const c = new Client();
  assert.equal((await c.req('login', { login: 'awa', password: 'faux' })).status, 401);
  const r = await fetch(BASE + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, body: JSON.stringify({ login: 'admin', password: CREDS.admin.pw }) });
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  // correctif du 03/12/2026 : 8 échecs RALENTISSENT le couple compte + adresse (plus de blocage du compte) ; le bon mot de passe passe après le délai
  for (let i = 0; i < 8; i++) await c.req('login', { login: 'gbeke', password: 'x' + i });
  const t0 = Date.now(); assert.equal((await c.req('login', { login: 'gbeke', password: 'x-encore' })).status, 401, 'toujours refusé, jamais bloqué'); assert.ok(Date.now() - t0 >= 1500, 'tentative ralentie');
  assert.equal((await c.req('login', { login: 'gbeke', password: CREDS.gbeke.pw })).status, 200);
});

test('mot de passe provisoire : aucune opération avant changement', async () => {
  const c = new Client(); const r = await c.req('login', { login: 'koffi', password: CREDS.koffi.pw }); assert.equal(r.body.user.mustChange, true);
  assert.equal((await c.cmd('notifRead', { to: 'com1' })).status, 403);
  assert.equal((await c.req('password', { old: CREDS.koffi.pw, password: 'court' })).status, 400);
  const np = 'Koffi-Terrain-2026'; assert.equal((await c.req('password', { old: CREDS.koffi.pw, password: np })).status, 200); CREDS.koffi.pw = np;
  assert.equal((await c.cmd('notifRead', { to: 'com1' })).status, 200);
});

test('protection CSRF : POST sans en-tête applicatif refusé', async () => {
  const c = new Client(); await c.login('admin');
  const r = await c.req('cmd', { cmd: 'funding', payload: {} }, 'POST', { 'X-BBL': '' }); assert.equal(r.status, 403);
});

test('cookie mal encodé d’une autre application : la session reste valide', async () => {
  const c = new Client(); await c.login('admin');
  const r = await c.req('state', null, 'GET', { Cookie: 'autre_app=100%; ' + c.cookie + '; vide=' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await new Client().req('me', null, 'GET', { Cookie: 'x=%E0%A4%A' })).status, 200);
});

test('filtrage : un distributeur ne reçoit que ses données', async () => {
  const c = new Client(); await c.login('adjame'); const st = (await c.req('state')).body.state;
  assert.ok(st.sales.length > 0 && st.sales.every(s => s.seller === 'org:d1'));
  assert.ok(!st.stock.dir && !st.stock['org:d2']); assert.equal(st.audit.length, 0);
  assert.ok(st.versements.every(v => v.org === 'd1')); assert.ok(st.orgs.every(o => ['dir', 'd1', 'p1'].includes(o.id)));
});

test('droits serveur : un distributeur ne peut pas approuver ; double approbation impossible ; échec sans effet', async () => {
  const d = new Client(); await d.login('adjame'); const m = new Client(); await m.login('admin');
  const r = await d.cmd('mvRequest', { type: 'Approvisionnement', to: 'org:d1', lines: [{ sku: 'BBL-NRG-250', units: 48 }] }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.result.id;
  const ko = await d.cmd('mvApprove', { id }); assert.equal(ko.status, 400); assert.match(ko.body.error, /non autorisée/);
  const v0 = (await m.req('state')).body.v;
  assert.equal((await m.cmd('mvApprove', { id })).status, 200);
  const again = await m.cmd('mvApprove', { id }); assert.equal(again.status, 400);
  const v1 = (await m.req('state')).body.v; assert.equal(v1, v0 + 1, 'un refus ne crée pas de version');
  const adm = (await m.req('admin/info')).body; assert.ok(adm.history.some(h => !h.ok && h.cmd === 'mvApprove'));
});

test('concurrence : deux expéditions simultanées du même mouvement → une seule acceptée', async () => {
  const m = new Client(); await m.login('admin');
  const st = (await m.req('state')).body.state; const mv = st.moves.find(x => x.status === 'approuvé' && x.from === 'dir'); assert.ok(mv);
  const before = st.stock.dir[mv.lines[0].sku];
  const [a, b] = await Promise.all([m.cmd('mvShip', { id: mv.id }), m.cmd('mvShip', { id: mv.id })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  const after = (await m.req('state')).body.state.stock.dir[mv.lines[0].sku]; assert.equal(after, before - mv.lines[0].units);
});

test('photo justificative stockée côté serveur et consultable par un utilisateur connecté', async () => {
  const d = new Client(); await d.login('adjame');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await d.cmd('defDeclare', { loc: 'org:d1', sku: 'BBL-TRB', packs: 1, motif: 'Autre motif', photo: true, photoData: png }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const def = r.body.state.defects.find(x => x.id === r.body.result.id); assert.ok(def.photoId);
  // l'indicateur « photo: true » sans image réellement envoyée n'est pas cru sur parole (recette locale du 04/12/2026)
  const nophoto = await d.cmd('defDeclare', { loc: 'org:d1', sku: 'BBL-TRB', packs: 1, motif: 'Autre motif', photo: true }); assert.equal(nophoto.status, 400); assert.match(nophoto.body.error, /Photo/i);
  const ph = await fetch(BASE + 'photo/' + def.photoId, { headers: { Cookie: d.cookie } }); assert.equal(ph.status, 200); assert.equal(ph.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(BASE + 'photo/' + def.photoId)).status, 401);
});

test('comptes : création par le manager uniquement, mot de passe provisoire, désactivation effective', async () => {
  const m = new Client(); await m.login('admin'); const d = new Client(); await d.login('ivoireboissons');
  assert.equal((await d.req('admin/users')).status, 403);
  const r = await m.req('admin/users', { action: 'create', login: 'didier.konan', display: 'Didier Konan', role: 'cdi', ref: 'ci3' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.password && r.body.users.some(u => u.login === 'didier.konan'));
  CREDS['didier.konan'] = { pw: r.body.password }; const c = new Client(); await c.login('didier.konan');
  const st = (await c.req('state')).body.state; assert.equal(st.comm.length, 0); assert.ok(st.sales.every(s => s.agent === 'ci3'));
  const bad = await m.req('admin/users', { action: 'create', login: 'x.y', role: 'pdv', ref: 'nexistepas' }); assert.equal(bad.status, 400);
  const id = r.body.users.find(u => u.login === 'didier.konan').id;
  await m.req('admin/users', { action: 'toggle', id }); assert.equal((await c.req('state')).status, 401);
});

test('PostgreSQL : après redémarrage, l’état relu en base est identique (version comprise)', async () => {
  const m = new Client(); await m.login('admin'); const d = new Client(); await d.login('adjame');
  const r = await d.cmd('mvRequest', { type: 'Approvisionnement', to: 'org:d1', lines: [{ sku: 'BBL-TRB', units: 48 }] }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await m.cmd('mvApprove', { id: r.body.result.id })).status, 200);
  assert.equal((await m.cmd('notifRead', { to: 'mgr' })).status, 200);
  const before = (await m.req('state')).body;
  srv.kill(); await new Promise(x => srv.once('exit', x));
  srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' });
  for (let i = 0; i < 80; i++) { try { const h = await fetch(BASE + 'health'); if (h.ok) break; } catch (e) { } await new Promise(x => setTimeout(x, 150)); }
  const after = (await m.req('state')).body;
  assert.equal(after.v, before.v); assert.deepEqual(after.state, before.state);
  const sql = require('../src/db.js').createDb({ url: DATABASE_URL, schema: DB_SCHEMA });
  try { const v = await sql.one("SELECT COUNT(*) n FROM v_mouvements WHERE id=$1 AND statut='approuvé'", [r.body.result.id]); assert.equal(v.n, 1); } finally { await sql.close(); }
});

test('synchronisation par différences via HTTP : commande et rafraîchissement', async () => {
  const E = require('../../shared/engine.js');
  const d = new Client(); await d.login('adjame'); const m = new Client(); await m.login('admin');
  const full = (await d.req('state')).body; assert.ok(full.idx && full.scope && full.lim.ledger === 3000);
  const st = full.state, idx = full.idx;
  // commande avec la version du navigateur : la réponse ne contient que les différences
  const r = await d.req('cmd', { cmd: 'mvRequest', payload: { type: 'Approvisionnement', to: 'org:d1', lines: [{ sku: 'BBL-TRB', units: 24 }] }, since: full.v, d: 1, scope: full.scope });
  assert.equal(r.status, 200); assert.ok(r.body.delta && !r.body.state, 'différence attendue'); assert.equal(r.body.from, full.v);
  E.applyDelta(st, idx, full.lim, r.body.delta);
  // une opération du manager, puis rafraîchissement par différence
  assert.equal((await m.cmd('mvApprove', { id: r.body.result.id })).status, 200);
  const p = await d.req('state?since=' + r.body.v + '&d=1&scope=' + encodeURIComponent(full.scope)); assert.ok(p.body.delta, 'différence attendue');
  E.applyDelta(st, idx, full.lim, p.body.delta);
  const now = (await d.req('state')).body; assert.equal(now.v, p.body.v); assert.deepEqual(st, now.state);
  assert.ok(JSON.stringify(p.body).length < JSON.stringify(now).length / 5, 'la différence est bien plus petite que la vue complète');
  // mauvais périmètre ou ancien navigateur (sans d=1) : vue complète
  assert.ok((await d.req('state?since=' + r.body.v + '&d=1&scope=faux')).body.state);
  assert.ok((await d.req('state?since=' + r.body.v)).body.state);
});

test('sauvegarde complète et restauration d’un point de restauration', async () => {
  const m = new Client(); await m.login('admin');
  const bk = await m.req('admin/backup'); assert.equal(bk.status, 200); assert.equal(bk.body.app, 'bbl-energy'); assert.ok(bk.body.state.sales.length > 0); assert.ok(bk.body.users.every(u => !u.hash && !u.salt));
  const info = (await m.req('admin/info')).body; const snap = info.snapshots[info.snapshots.length - 1];
  const r = await m.req('admin/restore', { version: snap.version }); assert.equal(r.status, 200); assert.ok(r.body.v > info.v);
  assert.ok(fs.readdirSync(path.join(DATA, 'backups')).some(f => f.includes('avant-restauration')));
});
