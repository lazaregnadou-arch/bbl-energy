/* Recette des droits des gestionnaires (arbitrage du 27/11/2026) — serveur HTTP réel + moteur.
   Gestionnaire Senior : consultation nationale, finance en lecture seule. Gestionnaire : son seul portefeuille, finance en lecture seule. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const PG = require('./_pg.js'); const SCH = PG.newSchema('gest');
const E = require('../../shared/engine.js');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-gest-')); const PORT = 20000 + Math.floor(Math.random() * 800); const BASE = 'http://127.0.0.1:' + PORT + '/api/';
let srv, CREDS = {};
class Client {
  constructor() { this.cookie = ''; }
  async req(p, body, method) { const r = await fetch(BASE + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0]; const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; } return { status: r.status, body: j, text: t }; }
  async login(l) { const r = await this.req('login', { login: l, password: CREDS[l].pw }); assert.equal(r.status, 200, l + ' ' + JSON.stringify(r.body));
    if (r.body.user.mustChange) { const np = 'Nouveau-' + l + '-2026!'; assert.equal((await this.req('password', { old: CREDS[l].pw, password: np })).status, 200); CREDS[l].pw = np; } return this; }
  cmd(cmd, payload) { return this.req('cmd', { cmd, payload }); }
}
const as = l => new Client().login(l);
const journal = () => { const db = PG.sqlite(SCH); const r = db.prepare("SELECT login, cmd, payload, ok, error FROM commands ORDER BY id DESC LIMIT 400").all(); db.close(); return r; };
test.before(async () => {
  const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', REPORT_TEST_CLOCK: '1' }, PG.pgEnv(SCH));
  execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init', '--demo'], { env, stdio: 'pipe' });
  fs.readFileSync(path.join(DATA, 'IDENTIFIANTS_INITIAUX.txt'), 'utf8').split('\n').forEach(l => { const m = /^(\w+)\s+(\S+)\s+(\S+-\S+-\S+)/.exec(l); if (m) CREDS[m[2]] = { role: m[1], pw: m[3] }; });
  srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'health')).ok) return; } catch (e) { } await new Promise(r => setTimeout(r, 150)); } throw new Error('serveur non démarré');
});
test.after(async () => { if (srv && srv.exitCode === null) { const ex = new Promise(r => srv.once('exit', r)); srv.kill(); await ex; } PG.dropSchema(SCH); });

/* PF1 = Abidjan (p1, d1) — gestionnaire « gest.abidjan » ; PF2 = Intérieur et Sud (d3, p2, d2) — « gest.interieur » ; « gest.senior » national */
test('01-03 Senior : portefeuilles A et B et données nationales autorisés', async () => {
  const s = await as('gest.senior');
  assert.equal((await s.req('portfolios/PF1')).status, 200); assert.equal((await s.req('portfolios/PF2')).status, 200);
  const list = (await s.req('portfolios')).body; assert.equal(list.portfolios.length, 2); assert.ok(list.national && list.national.ca30 > 0);
  const st = (await s.req('state')).body.state; assert.ok(st.sales.length > 500 && st.versements.length > 0 && st.comm.length > 0, 'vue nationale complète (ventes, encaissements, commissions)');
  assert.ok(['p1', 'd1', 'd3', 'p2', 'd2'].every(o => st.orgs.some(x => x.id === o)));
  assert.equal((await s.req('export/national.csv')).status, 200);
  assert.equal(st.vis.obs.length, 0, 'module visibilité non ouvert aux gestionnaires (21.14)');
});
test('04-05 Senior : modifier un encaissement ou valider une commission est refusé par le serveur', async () => {
  const s = await as('gest.senior'); const st = (await s.req('state')).body.state; const v0 = st.v;
  for (const [cmd, p] of [['versementConfirm', { id: (st.versements.find(v => v.status === 'à confirmer') || st.versements[0]).id }], ['versementReject', { id: st.versements[0].id, reason: 'x' }], ['versementDeclare', { amount: 1000 }],
    ['commValidate', { org: 'd1' }], ['commPay', { org: 'd1', proof: 'x' }], ['avenant', { ctr: st.contracts[0].id, sku: 'BBL-TRB', price: 1 }], ['mvApprove', { id: st.moves[0].id }], ['defDecide', { id: 'x', dec: 'regul' }], ['quarDispose', { sku: 'BBL-TRB', packs: 1, mode: 'regul' }], ['pfAssignOrg', { org: 'd1', pf: 'PF2' }]]) {
    const r = await s.cmd(cmd, p); assert.equal(r.status, 400, cmd); assert.match(r.body.error, /non autorisée/, cmd); }
  assert.equal((await s.req('state')).body.state.v, v0, 'aucune donnée modifiée');
  assert.equal((await s.req('admin/users', { action: 'update', id: 1, role: 'gsenior', ref: 'gs1' })).status, 403, 'aucune habilitation sur les autres utilisateurs');
});
test('06-07 Gestionnaire A : son portefeuille autorisé, portefeuille B refusé', async () => {
  const a = await as('gest.abidjan'); const pf = await a.req('portfolios/PF1'); assert.equal(pf.status, 200); assert.deepEqual(pf.body.portfolio.orgs.map(o => o.id).sort(), ['d1', 'p1']);
  assert.equal((await a.req('portfolios/PF2')).status, 403);
  const list = (await a.req('portfolios')).body; assert.deepEqual(list.portfolios.map(p => p.id), ['PF1']); assert.equal(list.national, null, 'pas de données nationales');
  const st = (await a.req('state')).body.state;
  assert.deepEqual(st.orgs.filter(o => o.type !== 'BBL').map(o => o.id).sort(), ['d1', 'p1']); assert.ok(st.sales.every(s => ['org:p1', 'org:d1'].includes(s.seller) || st.pdvs.some(p => p.id === s.buyer)));
  assert.ok(st.versements.every(v => ['p1', 'd1'].includes(v.org))); assert.ok(st.comm.every(c => ['p1', 'd1'].includes(c.ben))); assert.ok(!st.stock['org:d2'] && !st.stock.dir);
  // remarque n°9 (12/12/2026) : la gestionnaire voit aussi le stock des commerciaux BBL qui suivent ses structures, et seulement eux
  const coms = st.orgs.filter(o => ['p1', 'd1'].includes(o.id)).map(o => 'com:' + o.com);
  assert.deepEqual(Object.keys(st.stock).sort(), ['org:d1', 'org:p1', 'gst:g1'].concat(coms).filter((x, i, arr) => arr.indexOf(x) === i).sort()); // + son propre stock (elle approvisionne)
  assert.ok(st.pdvs.every(p => ['p1', 'd1'].includes(p.org))); assert.equal(st.audit.length, 0);
});
test('08-09 Gestionnaire A : URL modifiée ou appel direct de l’API du portefeuille B → refusé et journalisé', async () => {
  const a = await as('gest.abidjan');
  for (const u of ['portfolios/PF2', 'portfolios/PF2?pf=PF2', 'portfolios/pf2', 'portfolios/PF999', 'portfolios/..%2FPF2', 'export/portefeuille-PF2.csv', 'export/portefeuille-PF2.csv?pf=PF1', 'state?pf=PF2&role=gsenior'].slice(0, 7)) {
    const r = await a.req(u); assert.ok([403, 404].includes(r.status), u + ' → ' + r.status); }
  const st = (await a.req('state?pf=PF2&role=gsenior&ref=g2')).body.state; assert.ok(!st.orgs.some(o => o.id === 'd2'), 'paramètres du navigateur ignorés');
  const r2 = await a.req('portfolios/PF1', { pf: 'PF2' }, 'POST'); assert.equal(r2.status, 405);
  assert.ok(journal().some(j => j.login === 'gest.abidjan' && j.cmd === 'ACCES REFUSE' && /PF2/.test(j.payload)), 'accès refusé journalisé');
  const pfIds = (await new Client().login('admin')).req('state'); const sm = (await pfIds).body.state; const photo = sm.defects.find(d => d.photoId && !['org:p1', 'org:d1'].includes(d.loc));
  if (photo) assert.equal((await fetch(BASE + 'photo/' + photo.photoId, { headers: { Cookie: a.cookie } })).status, 403);
});
test('10-11 Gestionnaire A : finances de son portefeuille en lecture, toute opération financière refusée', async () => {
  const a = await as('gest.abidjan'); const st = (await a.req('state')).body.state; const v0 = st.v;
  assert.ok(st.versements.length > 0 && st.payments.length >= 0 && st.comm.length > 0, 'données financières visibles');
  for (const [cmd, p] of [['versementConfirm', { id: st.versements[0].id }], ['versementReject', { id: st.versements[0].id, reason: 'x' }], ['commValidate', { org: 'd1' }], ['commPay', { org: 'd1', proof: 'x' }], ['contractUpdate', { ctr: st.contracts[0].id }],
    ['litResolve', { id: st.moves[0].id, how: 'perte' }], ['sale', { pdv: st.pdvs[0].id, lines: [] }], ['pfAssignGest', { user: 'g1', pf: 'PF2' }], ['staffCreate', { kind: 'GSEN', name: 'Moi' }]]) {
    const r = await a.cmd(cmd, p); assert.equal(r.status, 400, cmd); assert.match(r.body.error, /non autorisée/, cmd); }
  // depuis le 12/12/2026 elle gère son stock, mais seulement le sien : annuler ou valider le mouvement d'un autre reste refusé
  const other = st.moves.find(m => m.status === 'en attente' && m.from !== 'gst:g1' && m.to !== 'gst:g1');
  if (other) { let r = await a.cmd('mvCancel', { id: other.id }); assert.equal(r.status, 400); r = await a.cmd('mvApprove', { id: other.id }); assert.equal(r.status, 400); assert.match(r.body.error, /votre propre stock/); }
  assert.equal((await a.req('state')).body.state.v, v0);
  assert.ok(journal().some(j => j.login === 'gest.abidjan' && j.cmd === 'commValidate' && !j.ok), 'tentative journalisée');
});
test('12-13 Export : portefeuille A autorisé dans son périmètre, export national refusé', async () => {
  const a = await as('gest.abidjan'); const r = await a.req('export/portefeuille-PF1.csv'); assert.equal(r.status, 200);
  assert.match(r.text, /Distributeur A|Partenaire A/); assert.ok(!/Gbêkê|Sassandra|Lacs Yamoussoukro/.test(r.text), 'aucune donnée d’un autre portefeuille');
  assert.equal((await a.req('export/national.csv')).status, 403); assert.equal((await a.req('export/portefeuille-PF2.csv')).status, 403);
  const k = await as('koffi'); assert.equal((await k.req('export/national.csv')).status, 403, 'non-régression : commercial sans export national');
});
test('14 Gestionnaire désactivé : connexion refusée et session coupée', async () => {
  const m = await as('admin'); const users = (await m.req('admin/users')).body.users; const gi = users.find(u => u.login === 'gest.interieur');
  const g = await as('gest.interieur'); assert.equal((await g.req('state')).status, 200);
  await m.req('admin/users', { action: 'toggle', id: gi.id }); assert.equal((await g.req('state')).status, 401, 'session ouverte coupée');
  assert.equal((await new Client().req('login', { login: 'gest.interieur', password: CREDS['gest.interieur'].pw })).status, 401);
  await m.req('admin/users', { action: 'toggle', id: gi.id }); assert.ok(journal().some(j => j.cmd === 'HABILITATION' && /gest\.interieur désactivé/.test(j.payload)));
});
test('15 Gestionnaire : impossible de modifier son rôle, son portefeuille ou de s’en attribuer un autre', async () => {
  const a = await as('gest.abidjan'); const me = (await a.req('me')).body.user;
  assert.equal((await a.req('admin/users', { action: 'update', id: 1, role: 'gsenior', ref: 'gs1' })).status, 403);
  assert.equal((await a.cmd('pfAssignGest', { user: 'g1', pf: 'PF2' })).status, 400); assert.equal((await a.cmd('pfAssignOrg', { org: 'd2', pf: 'PF1' })).status, 400);
  const r = await a.req('cmd', { cmd: 'notifRead', payload: { to: 'g1' }, role: 'gsenior', ref: 'gs1' }); assert.equal(r.status, 200); assert.equal((await a.req('me')).body.user.role, me.role, 'rôle transmis par le navigateur ignoré');
  const m = await as('admin'); const self = (await m.req('admin/users')).body.users.find(u => u.login === 'admin'); assert.equal((await m.req('admin/users', { action: 'update', id: self.id, role: 'gest', ref: 'g1' })).status, 400, 'nul ne modifie son propre profil');
});
test('16 Rôle et portefeuille modifiés pendant une session active : nouveaux droits immédiats', async () => {
  const m = await as('admin'); const a = await as('gest.abidjan'); const acc = (await m.req('admin/users')).body.users.find(u => u.login === 'gest.abidjan');
  assert.equal((await a.req('portfolios/PF2')).status, 403);
  assert.equal((await m.cmd('pfAssignGest', { user: 'g1', pf: 'PF2' })).status, 200); // changement de portefeuille par le DCM
  assert.equal((await a.req('portfolios/PF2')).status, 200); assert.equal((await a.req('portfolios/PF1')).status, 403, 'ancien portefeuille immédiatement retiré');
  assert.ok((await a.req('state')).body.state.orgs.some(o => o.id === 'd2'));
  assert.equal((await m.req('admin/users', { action: 'update', id: acc.id, role: 'gsenior', ref: 'gs1' })).status, 200); // changement de rôle
  assert.equal((await a.req('me')).body.user.role, 'gsenior'); assert.equal((await a.req('portfolios/PF1')).status, 200); assert.equal((await a.req('export/national.csv')).status, 200);
  assert.equal((await m.req('admin/users', { action: 'update', id: acc.id, role: 'gest', ref: 'g1' })).status, 200); assert.equal((await a.req('export/national.csv')).status, 403, 'retour au rôle gestionnaire immédiat');
  await m.cmd('pfAssignGest', { user: 'g1', pf: 'PF1' }); assert.equal((await a.req('portfolios/PF1')).status, 200);
  assert.ok(journal().filter(j => j.cmd === 'HABILITATION' && /gest\.abidjan : profil/.test(j.payload)).length >= 2, 'changements de rôle journalisés');
  const sm = (await m.req('state')).body.state; assert.ok(sm.audit.some(x => /Habilitation : portefeuille de Gestionnaire Abidjan/.test(x.what)), 'changement de portefeuille journalisé');
  assert.equal((await m.cmd('staffToggle', { user: 'g1' })).status, 200); assert.equal((await a.req('state')).body.state.orgs.filter(o => o.type !== 'BBL').length, 0, 'fiche gestionnaire désactivée : plus aucune donnée');
  await m.cmd('staffToggle', { user: 'g1' });
});
test('rapports : le gestionnaire lit les rapports de son portefeuille diffusés par le DCM, jamais ceux d’un autre', async () => {
  const m = await as('admin'); const env = { at: '2026-12-02T08:00:00Z' }; void env;
  // génération d'une édition (horloge de test désactivée ici : on génère pour la date du jour)
  assert.ok((await m.req('reports/run', { at: '2026-12-02T08:00:00Z' })).body.made > 0); const list = (await m.req('reports')).body.reports; const rp = list.find(r => r.scopeKind === 'portfolio' && r.scopeId === 'PF1');
  assert.ok(rp, 'rapport par portefeuille généré');
  await m.req('reports/' + rp.id, { action: 'validate' }); const aud = (await m.req('reports/' + rp.id + '/recipients')).body; const g = aud.primary.find(u => u.login === 'gest.abidjan'); assert.ok(g);
  assert.ok(!aud.primary.some(u => u.login === 'gest.interieur')); assert.equal((await m.req('reports/' + rp.id, { action: 'share', recipients: [g.id] })).status, 200);
  const a = await as('gest.abidjan'); assert.equal((await a.req('reports/' + rp.id)).status, 200); const i = await as('gest.interieur'); assert.equal((await i.req('reports/' + rp.id)).status, 403);
});

/* ---------- moteur : refus par défaut de TOUTES les commandes pour les deux profils ---------- */
test('refus par défaut : aucune commande métier exécutable par un gestionnaire (liste extraite du code)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'shared/engine.js'), 'utf8'); const cmds = [...new Set([...src.matchAll(/^\s{2}(\w+): function \(p, a\)/gm)].map(m => m[1]))];
  assert.ok(cmds.length > 50, 'commandes trouvées : ' + cmds.length);
  const st = E.seed(); E.bindState(st);
  // exception décidée le 12/12/2026 : la gestionnaire gère son propre stock (elle approvisionne son portefeuille) — liste fermée, rien d'autre
  const STOCK = ['mvRequest', 'mvApprove', 'mvRefuse', 'mvShip', 'mvReceive', 'mvCancel'];
  assert.deepEqual(Object.keys(E.READ_ONLY_ROLES.gest).filter(c => c !== 'notifRead').sort(), STOCK.slice().sort());
  for (const role of [{ role: 'gsenior', ref: 'gs1' }, { role: 'gest', ref: 'g1' }]) for (const c of cmds) {
    if (c === 'notifRead') continue; if (role.role === 'gest' && STOCK.includes(c)) { assert.throws(() => E.runCommand(c, {}, role), undefined, c); continue; }
    assert.throws(() => E.runCommand(c, {}, role), /non autorisée/, role.role + ' / ' + c); }
  assert.doesNotThrow(() => E.runCommand('notifRead', { to: 'g1' }, { role: 'gest', ref: 'g1' }));
  assert.throws(() => E.runCommand('notifRead', { to: 'g2' }, { role: 'gest', ref: 'g1' }), /autre utilisateur/);
});
test('non-régression : les vues des profils existants sont inchangées', () => {
  const st = E.seed(); E.bindState(st);
  assert.equal(E.viewFor(st, { role: 'manager', ref: 'mgr1' }), st, 'DCM : vue complète');
  const dg = E.viewFor(st, { role: 'dg', ref: 'dg1' }); assert.equal(dg.sales.length, st.sales.length); assert.ok(dg.notifs.every(n => n.to === 'dg'), 'DG : uniquement ses notifications (correction)');
  const d1 = E.viewFor(st, { role: 'distributeur', ref: 'd1' }); assert.ok(d1.sales.every(s => s.seller === 'org:d1' || d1.pdvs.some(p => p.id === s.buyer)));
  const c1 = E.viewFor(st, { role: 'commercial', ref: 'com1' }); assert.ok(c1.orgs.every(o => o.id === 'dir' || o.com === 'com1'));
  E.bindState(st); assert.equal(E.scopeKeys({ role: 'manager', ref: 'mgr1' }), null); assert.deepEqual(E.scopeKeys({ role: 'daf', ref: 'daf1' }), [], 'DAF : aucun droit sur les horaires (inchangé)');
  assert.ok(E.portfolioAllowed({ role: 'dg', ref: 'dg1' }, 'PF1') && !E.portfolioAllowed({ role: 'daf', ref: 'daf1' }, 'PF1') && !E.portfolioAllowed({ role: 'commercial', ref: 'com1' }, 'PF1'));
});
test('migration : un état existant reçoit les portefeuilles sans perte', () => {
  const st = E.seed(); const old = JSON.parse(JSON.stringify(st)); old.schema = 71; delete old.portfolios; old.orgs.forEach(o => { delete o.pf; });
  const n = old.sales.length; const m = E.migrate(old); assert.equal(m.schema, E.SCHEMA); assert.deepEqual(m.portfolios, []); assert.ok(m.orgs.filter(o => o.type !== 'BBL').every(o => o.pf === null)); assert.equal(m.sales.length, n);
  E.bindState(m); assert.equal(E.viewFor(m, { role: 'gest', ref: 'g1' }).sales.length, 0, 'sans portefeuille attribué : aucune donnée (refus par défaut)');
});
