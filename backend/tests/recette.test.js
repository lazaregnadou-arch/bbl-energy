/* Environnement de recette : premier démarrage automatique (comme sur Render), bandeau, et garde-fou production. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const PG = require('./_pg.js'); const SCHEMAS = []; const sch = () => { const s = PG.newSchema('rec'); SCHEMAS.push(s); return s; };
test.after(() => { SCHEMAS.forEach(PG.dropSchema); });
// aucune donnée créée : ni état métier ni compte dans le schéma de test (les tables vides peuvent exister)
const noData = s => !PG.schemaExists(s) || PG.querySync(s, 'SELECT (SELECT COUNT(*) FROM bbl_meta) + (SELECT COUNT(*) FROM users) n')[0].n === 0;
const PW = 'Recette-Test-2026!';

const stopSrv = p => new Promise(ok => { if (p.exitCode !== null) return ok(); p.once('exit', ok); p.kill(); });
async function boot(extra) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-rec-')); const PORT = 21000 + Math.floor(Math.random() * 800);
  const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: PW }, PG.pgEnv(sch()), extra);
  const srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env, stdio: 'pipe' }); let out = ''; srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
  const base = 'http://127.0.0.1:' + PORT + '/api/';
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + 'health')).ok) break; } catch (e) { } await new Promise(r => setTimeout(r, 150)); }
  const login = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, body: JSON.stringify({ login: 'admin', password: PW }) });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const state = (await (await fetch(base + 'state', { headers: { Cookie: cookie } })).json()).state;
  const health = await (await fetch(base + 'health')).json();
  return { srv, out: () => out, state, health, loginStatus: login.status, base, data: DATA };
}

test('premier démarrage sans ADMIN_PASSWORD : refusé, aucune base créée, aucun mot de passe dans le journal', () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-nopw-'));
  const S0 = sch(); const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: '0', HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: '' }, PG.pgEnv(S0));
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /ADMIN_PASSWORD/); assert.ok(noData(S0), 'aucune base créée');
  assert.ok(!/MOT DE PASSE PROVISOIRE/.test(r.stdout + r.stderr));
});
test('Render sans disque persistant (DATA_DIR absent) : la production refuse de démarrer', () => {
  const S1 = sch(); const env = Object.assign({}, process.env, { RENDER: 'true', PORT: '0', HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: 'Garde-Fou-2026!' }, PG.pgEnv(S1)); delete env.DATA_DIR; delete env.APP_ENV;
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /stockage non persistant/); assert.ok(noData(S1), 'aucune donnée créée');
});
test('recette : 1er démarrage avec données fictives, bandeau signalé, aucun mot de passe dans le journal', async () => {
  const r = await boot({ APP_ENV: 'recette', AUTO_INIT_DEMO: '1' });
  try {
    assert.equal(r.health.env, 'recette'); assert.equal(r.loginStatus, 200);
    assert.equal(r.state.demo, true); assert.ok(r.state.sales.length > 100 && r.state.portfolios.length === 2, 'données fictives chargées');
    assert.match(r.out(), /Base de RECETTE \(données fictives\) créée/); assert.match(r.out(), /environnement RECETTE/);
    assert.ok(!r.out().includes(PW), 'le mot de passe n’apparaît pas dans le journal');
  } finally { await stopSrv(r.srv); }
});
test('recette GRATUITE (Render Free, stockage temporaire) : démarrage, connexion des comptes de test, fonctions principales', async () => {
  const TPW = 'Testeurs-Recette-2026';
  const r = await boot({ APP_ENV: 'recette', AUTO_INIT_DEMO: '1', STORAGE_MODE: 'temporaire', RENDER: 'true', RECETTE_TEST_PASSWORD: TPW });
  try {
    assert.equal(r.health.env, 'recette'); assert.equal(r.health.storage, 'temporaire'); assert.equal(r.loginStatus, 200, 'DCM connecté');
    assert.equal(r.state.demo, true, 'données exclusivement fictives');
    const as = async l => { const x = await fetch(r.base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, body: JSON.stringify({ login: l, password: TPW }) }); assert.equal(x.status, 200, l); const j = await x.json(); assert.equal(j.user.mustChange, false); return (x.headers.get('set-cookie') || '').split(';')[0]; };
    const call = (c, cmd, payload) => fetch(r.base + 'cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: c }, body: JSON.stringify({ cmd, payload }) });
    const k = await as('koffi'); const sk = (await (await fetch(r.base + 'state', { headers: { Cookie: k } })).json()).state; assert.ok(sk.visits.length > 0 && sk.vis.stock['com:com1'], 'commercial : visites et supports');
    const rc = await as('communication'); assert.equal((await call(rc, 'visEntry', { ref: 'SUP-0001', qty: 5, docRef: 'BL-RECETTE' })).status, 200, 'Communication : entrée au stock central');
    const g = await as('gest.abidjan'); assert.equal((await fetch(r.base + 'portfolios/PF2', { headers: { Cookie: g } })).status, 403, 'droits des gestionnaires actifs');
    for (const l of ['directeur', 'daf.bbl', 'gest.senior', 'adjame', 'ivoireboissons', 'serge']) await as(l);
    assert.match(r.out(), /Comptes de test de RECETTE créés/); assert.ok(!r.out().includes(TPW) && !r.out().includes(PW), 'aucun mot de passe dans le journal');
  } finally { await stopSrv(r.srv); }
});
test('stockage temporaire déclaré en production : démarrage refusé', () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-tmpprod-'));
  const S2 = sch(); const env = Object.assign({}, process.env, { DATA_DIR: DATA, STORAGE_MODE: 'temporaire', PORT: '0', HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: 'Garde-Fou-2026!' }, PG.pgEnv(S2)); delete env.APP_ENV;
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /stockage temporaire déclaré en production/); assert.ok(noData(S2));
});
test('garde-fou : sans APP_ENV=recette, AUTO_INIT_DEMO est ignoré (production toujours vide)', async () => {
  const r = await boot({ AUTO_INIT_DEMO: '1' });
  try { assert.equal(r.health.env, 'production'); assert.equal(r.state.demo, false); assert.equal(r.state.sales.length, 0); assert.match(r.out(), /Base de production créée/); }
  finally { await stopSrv(r.srv); }
});
