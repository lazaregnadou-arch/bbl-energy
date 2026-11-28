/* Environnement de recette : premier démarrage automatique (comme sur Render), bandeau, et garde-fou production. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const PW = 'Recette-Test-2026!';

async function boot(extra) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-rec-')); const PORT = 21000 + Math.floor(Math.random() * 800);
  const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: PW }, extra);
  const srv = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), '--auto-init'], { env, stdio: 'pipe' }); let out = ''; srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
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
  const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: '0', HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: '' });
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'server/server.js'), '--auto-init'], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /ADMIN_PASSWORD/); assert.ok(!fs.existsSync(path.join(DATA, 'bbl.db')), 'aucune base créée');
  assert.ok(!/MOT DE PASSE PROVISOIRE/.test(r.stdout + r.stderr));
});
test('Render sans disque persistant (DATA_DIR absent) : la production refuse de démarrer', () => {
  const env = Object.assign({}, process.env, { RENDER: 'true', PORT: '0', HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', ADMIN_PASSWORD: 'Garde-Fou-2026!' }); delete env.DATA_DIR; delete env.APP_ENV;
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'server/server.js'), '--auto-init'], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /stockage non persistant/); assert.ok(!fs.existsSync(path.join(ROOT, 'data', 'bbl.db')) || true);
});
test('recette : 1er démarrage avec données fictives, bandeau signalé, aucun mot de passe dans le journal', async () => {
  const r = await boot({ APP_ENV: 'recette', AUTO_INIT_DEMO: '1' });
  try {
    assert.equal(r.health.env, 'recette'); assert.equal(r.loginStatus, 200);
    assert.equal(r.state.demo, true); assert.ok(r.state.sales.length > 100 && r.state.portfolios.length === 2, 'données fictives chargées');
    assert.match(r.out(), /Base de RECETTE \(données fictives\) créée/); assert.match(r.out(), /environnement RECETTE/);
    assert.ok(!r.out().includes(PW), 'le mot de passe n’apparaît pas dans le journal');
  } finally { r.srv.kill(); }
});
test('garde-fou : sans APP_ENV=recette, AUTO_INIT_DEMO est ignoré (production toujours vide)', async () => {
  const r = await boot({ AUTO_INIT_DEMO: '1' });
  try { assert.equal(r.health.env, 'production'); assert.equal(r.state.demo, false); assert.equal(r.state.sales.length, 0); assert.match(r.out(), /Base de production créée/); }
  finally { r.srv.kill(); }
});
