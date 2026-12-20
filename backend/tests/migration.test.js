/* Transfert d'une base SQLite v7.0 vers PostgreSQL : données, comptes et mots de passe conservés */
'use strict';
require('./_pg.js'); // configuration isolée du fichier .env du poste
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto'), zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const E = require('../../shared/engine.js');
const { createDb } = require('../src/db.js');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/bbl_test';
const DB_SCHEMA = 'test_mig_' + process.pid + '_' + Math.floor(Math.random() * 1e6);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-mig-'));
const PORT = 19000 + Math.floor(Math.random() * 1000);
const env = Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', DATABASE_URL, DB_SCHEMA });
let srv;

/* base SQLite au format de la v7.0 (schéma de l'ancien server.js) */
function oldSqlite(file, st, pw) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL COLLATE NOCASE, display TEXT NOT NULL, role TEXT NOT NULL, ref TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, last_login INTEGER);
    CREATE TABLE sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, ip TEXT, ua TEXT);
    CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE commands(id INTEGER PRIMARY KEY, version INTEGER, ts INTEGER NOT NULL, user_id INTEGER, login TEXT, cmd TEXT NOT NULL, payload TEXT, ok INTEGER NOT NULL, error TEXT, ip TEXT);
    CREATE TABLE snapshots(version INTEGER PRIMARY KEY, ts INTEGER NOT NULL, reason TEXT, data BLOB NOT NULL);
    CREATE TABLE photos(id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id INTEGER, mime TEXT NOT NULL, data BLOB NOT NULL);`);
  const salt = crypto.randomBytes(16).toString('hex'); const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  db.prepare('INSERT INTO users(id,login,display,role,ref,salt,hash,active,must_change,created) VALUES(1,?,?,?,?,?,?,1,0,?)').run('admin', 'Manager BBL', 'manager', 'mgr1', salt, hash, Date.now());
  db.prepare('INSERT INTO users(id,login,display,role,ref,salt,hash,active,must_change,created) VALUES(5,?,?,?,?,?,?,1,0,?)').run('adjame', 'Dépôt Adjamé Plus', 'distributeur', 'd1', salt, hash, Date.now());
  db.prepare('INSERT INTO state(id,version,data,updated) VALUES(1,?,?,?)').run(137, JSON.stringify(st), Date.now());
  db.exec('BEGIN'); for (let i = 0; i < 2500; i++) db.prepare('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES(?,?,?,?,?,?,?,?,?)').run(i, Date.now(), 1, 'admin', 'notifRead', '{}', i % 3 ? 1 : 0, i % 3 ? null : 'refus', '127.0.0.1'); db.exec('COMMIT');
  db.prepare('INSERT INTO photos(id,ts,user_id,mime,data) VALUES(?,?,?,?,?)').run('ph1', Date.now(), 5, 'image/png', Buffer.from([1, 2, 3]));
  db.prepare('INSERT INTO snapshots(version,ts,reason,data) VALUES(?,?,?,?)').run(100, Date.now(), 'ancien', zlib.gzipSync(JSON.stringify(st)));
  db.close();
}

test.after(async () => {
  if (srv) { srv.kill(); await new Promise(r => srv.once('exit', r)); }
  const db = createDb({ url: DATABASE_URL, schema: DB_SCHEMA }); await db.dropSchema(); await db.close();
});

test('transfert SQLite → PostgreSQL : état, comptes, mots de passe, journal, photos et points de restauration', async () => {
  const st = E.seed(); const pw = 'Ancien-Mot-2026!'; const file = path.join(DATA, 'bbl.db'); oldSqlite(file, st, pw);
  const out = execFileSync(process.execPath, [path.join(ROOT, 'backend/src/migrer_sqlite.js'), file], { env, encoding: 'utf8' });
  assert.match(out, /Transfert terminé/);
  assert.throws(() => execFileSync(process.execPath, [path.join(ROOT, 'backend/src/migrer_sqlite.js'), file], { env, stdio: 'pipe' }), /contient déjà/); // pas d'écrasement sans --force

  srv = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: 'pipe' });
  const BASE = 'http://127.0.0.1:' + PORT + '/api/';
  for (let i = 0; i < 80; i++) { try { const h = await fetch(BASE + 'health'); if (h.ok) break; } catch (e) { } await new Promise(x => setTimeout(x, 150)); }
  const login = await fetch(BASE + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, body: JSON.stringify({ login: 'admin', password: pw }) });
  assert.equal(login.status, 200, 'mot de passe d’origine accepté');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const state = await (await fetch(BASE + 'state', { headers: { Cookie: cookie } })).json();
  assert.equal(state.v, 137); assert.deepEqual(state.state, JSON.parse(JSON.stringify(st)));
  const info = await (await fetch(BASE + 'admin/info', { headers: { Cookie: cookie } })).json();
  assert.equal(info.commands, 2501); assert.ok(info.snapshots.some(s => s.version === 100));
  // une nouvelle opération fonctionne et un nouveau compte reçoit un identifiant après ceux transférés
  const r = await fetch(BASE + 'cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: cookie }, body: JSON.stringify({ cmd: 'notifRead', payload: { to: 'mgr' } }) });
  assert.equal(r.status, 200); assert.equal((await r.json()).v, 138);
  const u = await fetch(BASE + 'admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: cookie }, body: JSON.stringify({ action: 'create', login: 'nouveau.compte', role: 'commercial', ref: 'com1' }) });
  assert.equal(u.status, 200, await u.clone().text()); assert.ok((await u.json()).users.find(x => x.login === 'nouveau.compte').id > 5);
});
