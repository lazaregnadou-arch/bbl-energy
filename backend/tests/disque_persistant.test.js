/* Disque persistant (04/12/2026, sauvegardes depuis le passage à PostgreSQL) : sur Render, refus de démarrer si DATA_DIR n'est pas un dossier déjà monté ; la recette gratuite
   (STORAGE_MODE=temporaire) n'est pas concernée ; /api/health expose la date de création de la base, inchangée après redémarrage. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PG = require('./_pg.js'); const SCHEMAS = []; const sch = () => { const s = PG.newSchema('disque'); SCHEMAS.push(s); return s; };
test.after(() => { SCHEMAS.forEach(PG.dropSchema); });
const baseEnv = extra => { const e = Object.assign({}, process.env, { NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1', HOST: '127.0.0.1', ADMIN_PASSWORD: 'Admin-Disque-2026' }, PG.pgEnv(sch()), extra); for (const k of Object.keys(extra)) if (extra[k] === undefined) delete e[k]; return e; };
async function start(env) { const p = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  for (let i = 0; i < 80; i++) { if (p.exitCode !== null) return { p, out, dead: true }; try { const r = await fetch('http://127.0.0.1:' + env.PORT + '/api/health'); if (r.ok) return { p, out: () => out, health: await r.json() }; } catch (e) { } await sleep(150); }
  return { p, out, dead: true }; }
const stop = s => new Promise(ok => { if (s.p.exitCode !== null) return ok(); s.p.once('exit', ok); s.p.kill(); });

test('Render, disque absent (DATA_DIR inexistant) : démarrage refusé, aucun dossier ni aucune base créés', () => {
  const missing = path.join(os.tmpdir(), 'bbl-disque-absent-' + Date.now());
  const r = spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env: baseEnv({ RENDER: 'true', DATA_DIR: missing, PORT: '1', STORAGE_MODE: undefined, APP_ENV: 'recette' }), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 1); assert.match(r.stderr, /ARRÊT DE SÉCURITÉ : aucun disque persistant monté/); assert.ok(!fs.existsSync(missing), 'aucun dossier créé sur le stockage temporaire');
});

test('Render en production, DATA_DIR absent : refus existant inchangé', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--auto-init'], { env: baseEnv({ RENDER: 'true', DATA_DIR: undefined, PORT: '1', STORAGE_MODE: undefined, APP_ENV: undefined }), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 1); assert.match(r.stderr, /stockage non persistant/);
});

test('Render, disque monté : stockage persistant, base et date de création conservées après redémarrage', async () => {
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-disque-')); const port = String(25000 + Math.floor(Math.random() * 900));
  const env = baseEnv({ RENDER: 'true', DATA_DIR: disk, PORT: port, STORAGE_MODE: undefined, APP_ENV: 'recette', AUTO_INIT_DEMO: '1', RECETTE_TEST_PASSWORD: 'Recette-Disque-2026' });
  let s = await start(env); assert.ok(!s.dead, 'démarrage'); assert.equal(s.health.storage, 'persistant'); assert.ok(s.health.dbCreated, 'date de création exposée');
  const created = s.health.dbCreated; await stop(s);
  s = await start(env); assert.equal(s.health.dbCreated, created, 'même base après redémarrage'); assert.ok(!/créée\. Compte manager/.test(s.out()), 'aucune nouvelle initialisation');
  const r = await fetch('http://127.0.0.1:' + port + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, body: JSON.stringify({ login: 'koffi', password: 'Recette-Disque-2026' }) }); assert.equal(r.status, 200, 'compte de test conservé');
  await stop(s);
});

test('recette gratuite déclarée (STORAGE_MODE=temporaire) : non concernée par le garde-fou, stockage signalé temporaire', async () => {
  const tmp = path.join(os.tmpdir(), 'bbl-recette-tmp-' + Date.now()); const port = String(25900 + Math.floor(Math.random() * 90));
  const s = await start(baseEnv({ RENDER: 'true', DATA_DIR: tmp, PORT: port, STORAGE_MODE: 'temporaire', APP_ENV: 'recette', AUTO_INIT_DEMO: '1' }));
  assert.ok(!s.dead, 'démarrage'); assert.equal(s.health.storage, 'temporaire'); await stop(s);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); // dossier créé par le serveur lui-même
});
