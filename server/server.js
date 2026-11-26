#!/usr/bin/env node
/* ============ BBL ENERGY — SERVEUR (v7.0) ============
   Aucune dépendance externe : Node.js ≥ 22.13 (module intégré node:sqlite).
   - Base de données centralisée SQLite (fichier data/bbl.db), mode WAL.
   - Authentification par identifiant / mot de passe (scrypt), sessions par cookie HttpOnly.
   - Toutes les opérations métier sont exécutées ICI par le moteur partagé (app/engine.js) :
     droits par profil, contrôles de stock, calculs. Le navigateur n'envoie que des intentions.
   - Chaque opération est journalisée (compte, IP, date, résultat) ; points de restauration et
     sauvegardes automatiques compressées.

   Commandes :
     node server/server.js --init [--demo] [--admin <identifiant>]   création de la base
     node server/server.js                                           démarrage
     node server/server.js --reset-password <identifiant>            nouveau mot de passe provisoire
   Variables d'environnement : PORT (8080), HOST (0.0.0.0), DATA_DIR (./data), SESSION_HOURS (12),
     BACKUP_HOURS (6), BACKUP_KEEP (30), TRUST_PROXY (1 si derrière un proxy HTTPS), FORCE_SECURE_COOKIE (1)
*/
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const E = require('../app/engine.js');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const DB_FILE = path.join(DATA_DIR, 'bbl.db');
const PORT = +process.env.PORT || 8080, HOST = process.env.HOST || '0.0.0.0';
const SESSION_MS = (+process.env.SESSION_HOURS || 12) * 3600e3;
const BACKUP_HOURS = +process.env.BACKUP_HOURS || 6, BACKUP_KEEP = +process.env.BACKUP_KEEP || 30;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ROLES = ['manager', 'commercial', 'distributeur', 'partenaire', 'pdv', 'cdi'];
const args = process.argv.slice(2), flag = n => args.includes(n), opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- Base de données ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const isNew = !fs.existsSync(DB_FILE);
const AUTO_INIT = isNew && !flag('--init') && (flag('--auto-init') || process.env.AUTO_INIT === '1');
if (isNew && !flag('--init') && !AUTO_INIT) { console.error('Base absente. Initialisez-la d’abord :  node server/server.js --init  (ajoutez --demo pour un jeu de données de démonstration)'); process.exit(1); }
if (!isNew && flag('--init') && !flag('--force')) { console.error('Une base existe déjà (' + DB_FILE + '). Ajoutez --force pour la RECRÉER (l’ancienne est conservée en .bak).'); process.exit(1); }
if (!isNew && flag('--init') && flag('--force')) fs.renameSync(DB_FILE, DB_FILE + '.' + Date.now() + '.bak');
const db = new DatabaseSync(DB_FILE);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL COLLATE NOCASE, display TEXT NOT NULL, role TEXT NOT NULL, ref TEXT NOT NULL,
  salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL, ip TEXT, ua TEXT);
CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS commands(id INTEGER PRIMARY KEY, version INTEGER, ts INTEGER NOT NULL, user_id INTEGER, login TEXT, cmd TEXT NOT NULL, payload TEXT, ok INTEGER NOT NULL, error TEXT, ip TEXT);
CREATE INDEX IF NOT EXISTS commands_ts ON commands(ts);
CREATE TABLE IF NOT EXISTS snapshots(version INTEGER PRIMARY KEY, ts INTEGER NOT NULL, reason TEXT, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id INTEGER, mime TEXT NOT NULL, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS login_fail(k TEXT NOT NULL, ts INTEGER NOT NULL);`);

/* ---------- Mots de passe ---------- */
const scrypt = (pw, salt) => crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
const newPassword = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const b = crypto.randomBytes(12); for (let i = 0; i < 12; i++) s += A[b[i] % A.length]; return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8); };
function setPassword(id, pw, mustChange) { const salt = crypto.randomBytes(16).toString('hex'); db.prepare('UPDATE users SET salt=?, hash=?, must_change=? WHERE id=?').run(salt, scrypt(pw, salt), mustChange ? 1 : 0, id); }
function createUser(login, display, role, ref) {
  login = String(login || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(login)) throw biz('Identifiant invalide (3 à 40 caractères : lettres, chiffres, point, tiret).');
  if (!ROLES.includes(role)) throw biz('Profil invalide.');
  if (db.prepare('SELECT 1 FROM users WHERE login=?').get(login)) throw biz('Cet identifiant existe déjà.');
  const pw = newPassword(), salt = crypto.randomBytes(16).toString('hex');
  const r = db.prepare('INSERT INTO users(login,display,role,ref,salt,hash,active,must_change,created) VALUES(?,?,?,?,?,?,1,1,?)').run(login, String(display || login).slice(0, 60), role, String(ref), salt, scrypt(pw, salt), Date.now());
  return { id: Number(r.lastInsertRowid), login, password: pw };
}
const biz = m => { const e = new Error(m); e.biz = true; return e; };

/* ---------- État métier (source de vérité) ---------- */
let STATE = null, VERSION = 0, CACHE = { v: -1 };
function loadState() { const r = db.prepare('SELECT version, data FROM state WHERE id=1').get(); if (!r) return false; STATE = E.migrate(JSON.parse(r.data)); VERSION = r.version; return true; }
function snapshot(reason) { const data = zlib.gzipSync(JSON.stringify(STATE)); db.prepare('INSERT OR REPLACE INTO snapshots(version,ts,reason,data) VALUES(?,?,?,?)').run(VERSION, Date.now(), reason, data);
  const keep = db.prepare('SELECT version FROM snapshots ORDER BY version DESC LIMIT 1 OFFSET 60').get(); if (keep) db.prepare('DELETE FROM snapshots WHERE version<=?').run(keep.version); }
function commit(next, meta) {
  const json = JSON.stringify(next);
  db.exec('BEGIN IMMEDIATE');
  try {
    VERSION += 1;
    db.prepare('INSERT INTO state(id,version,data,updated) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, data=excluded.data, updated=excluded.updated').run(VERSION, json, Date.now());
    db.prepare('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES(?,?,?,?,?,?,1,NULL,?)').run(VERSION, Date.now(), meta.user ? meta.user.id : null, meta.user ? meta.user.login : 'système', meta.cmd, meta.payload ? JSON.stringify(meta.payload).slice(0, 4000) : null, meta.ip || null);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); VERSION -= 1; throw e; }
  STATE = next; E.bindState(STATE);
  if (VERSION % 25 === 0) snapshot('Automatique (toutes les 25 opérations)');
}
function logFailure(user, cmd, payload, err, ip) { db.prepare('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES(?,?,?,?,?,?,0,?,?)').run(VERSION, Date.now(), user ? user.id : null, user ? user.login : null, cmd, payload ? JSON.stringify(payload).slice(0, 2000) : null, String(err).slice(0, 500), ip || null); }
/* exécution atomique : le moteur travaille sur une copie ; en cas d'erreur, rien n'est écrit */
function execute(user, cmd, payload, ip) {
  const next = structuredClone(STATE);
  E.bindState(next);
  try {
    const actor = { role: user.role, ref: user.ref, name: user.display, login: user.login };
    const result = E.runCommand(cmd, payload, actor);
    commit(next, { user, cmd, payload: scrub(payload), ip });
    return result;
  } catch (e) { E.bindState(STATE); throw e; }
}
const scrub = p => { if (!p || typeof p !== 'object') return p; const c = Object.assign({}, p); delete c.photoData; return c; };
function viewJSON(user) {
  // vue complète (manager) mise en cache par version ; vues filtrées calculées à la demande
  if (user.role === 'manager') { if (CACHE.v !== VERSION) CACHE = { v: VERSION, json: JSON.stringify({ v: VERSION, state: STATE }) }; return CACHE.json; }
  return JSON.stringify({ v: VERSION, state: E.viewFor(STATE, { role: user.role, ref: user.ref }) });
}

/* ---------- Initialisation ---------- */
if (flag('--init')) {
  const demo = flag('--demo');
  STATE = demo ? E.seed() : E.blankState(false);
  if (!demo) { STATE.demo = false; STATE.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: 'Base de production initialisée' }]; }
  VERSION = 0; commit(STATE, { cmd: demo ? 'init-demo' : 'init', user: null }); snapshot('Initialisation');
  const lines = [];
  const add = (login, display, role, ref) => { const u = createUser(login, display, role, ref); lines.push([u.login, u.password, role, ref, display]); return u; };
  add(opt('--admin') || 'admin', 'Manager BBL', 'manager', 'mgr1');
  if (demo) {
    add('koffi', 'Koffi N’Guessan', 'commercial', 'com1'); add('awa', 'Awa Traoré', 'commercial', 'com2');
    add('adjame', 'Dépôt Adjamé Plus', 'distributeur', 'd1'); add('gbeke', 'Gbêkê Distribution', 'distributeur', 'd2');
    add('ivoireboissons', 'Réseau Ivoire Boissons', 'partenaire', 'p1'); add('serge', 'Serge Kouadio', 'cdi', 'ci1');
    E.bindState(STATE); const pdvId = STATE.session.pdv; add('pdv.test', (STATE.pdvs.find(p => p.id === pdvId) || {}).name || 'PDV test', 'pdv', pdvId);
  }
  const txt = 'BBL ENERGY — IDENTIFIANTS INITIAUX (' + new Date().toLocaleString('fr-FR') + ')\n' + (demo ? 'ENVIRONNEMENT DE DÉMONSTRATION — données fictives\n' : 'ENVIRONNEMENT DE PRODUCTION\n') +
    'Chaque mot de passe est provisoire et devra être changé à la première connexion.\nSupprimez ce fichier après distribution des accès.\n\n' + lines.map(l => `${l[2].padEnd(13)} ${l[0].padEnd(16)} ${l[1]}   (${l[4]})`).join('\n') + '\n';
  fs.writeFileSync(path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt'), txt, { mode: 0o600 });
  console.log('\n' + txt + '\nFichier : ' + path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt') + '\nDémarrez ensuite le serveur :  node server/server.js\n');
  process.exit(0);
}
/* Premier démarrage d'un hébergement : base de PRODUCTION vide + compte manager.
   Le mot de passe est celui saisi par le client dans la variable ADMIN_PASSWORD de l'hébergeur (jamais transmis à un tiers) ;
   à défaut, un mot de passe provisoire est généré et écrit uniquement dans le journal du serveur. */
if (AUTO_INIT) {
  STATE = E.blankState(false); STATE.demo = false; STATE.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: 'Base de production initialisée automatiquement (premier démarrage)' }];
  VERSION = 0; commit(STATE, { cmd: 'init-auto', user: null }); snapshot('Initialisation');
  const login = (process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase(); const u = createUser(login, 'Manager BBL', 'manager', 'mgr1');
  const chosen = process.env.ADMIN_PASSWORD || '';
  if (chosen.length >= 10) { setPassword(u.id, chosen, false); log('Base de production créée. Compte manager « ' + login + ' » avec le mot de passe défini dans ADMIN_PASSWORD.'); }
  else { log('Base de production créée. Compte manager « ' + login + ' » — MOT DE PASSE PROVISOIRE : ' + u.password + ' (à changer à la première connexion)'); }
}
if (flag('--reset-password')) { const l = opt('--reset-password'); const u = db.prepare('SELECT id FROM users WHERE login=?').get(l); if (!u) { console.error('Compte introuvable'); process.exit(1); }
  const pw = newPassword(); setPassword(u.id, pw, true); db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); db.prepare('UPDATE users SET active=1 WHERE id=?').run(u.id); console.log('Nouveau mot de passe provisoire pour ' + l + ' : ' + pw); process.exit(0); }
if (!loadState()) { console.error('Base vide : relancez avec --init'); process.exit(1); }
E.bindState(STATE);

/* ---------- Sauvegardes automatiques (fichiers .json.gz) ---------- */
const BK_DIR = path.join(DATA_DIR, 'backups'); fs.mkdirSync(BK_DIR, { recursive: true });
function fileBackup(tag) {
  const name = 'bbl-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '-v' + VERSION + (tag ? '-' + tag : '') + '.json.gz';
  fs.writeFileSync(path.join(BK_DIR, name), zlib.gzipSync(JSON.stringify(exportPayload())));
  const files = fs.readdirSync(BK_DIR).filter(f => f.endsWith('.json.gz')).sort(); while (files.length > BACKUP_KEEP) fs.unlinkSync(path.join(BK_DIR, files.shift()));
  return name;
}
function exportPayload() { return { app: 'bbl-energy', format: 1, exported: new Date().toISOString(), version: VERSION, state: STATE,
  users: db.prepare('SELECT id, login, display, role, ref, active, created, last_login FROM users').all() }; }
let lastBackupV = -1;
setInterval(() => { try { if (VERSION !== lastBackupV) { fileBackup(); lastBackupV = VERSION; } } catch (e) { log('Sauvegarde automatique en échec :', e.message); } }, BACKUP_HOURS * 3600e3).unref();
/* Sauvegarde et point de restauration de démarrage : faits seulement une fois le port obtenu (voir server.listen),
   pour qu'une seconde instance lancée par erreur sur la même base n'y écrive rien avant d'échouer. */
function startupBackup() { try { fileBackup('demarrage'); lastBackupV = VERSION; } catch (e) { log('Sauvegarde de démarrage en échec :', e.message); } snapshot('Démarrage du serveur'); }

/* ---------- Sessions ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(p => [p[0], decodeURIComponent(p.slice(1).join('='))]));
const clientIp = req => (TRUST_PROXY && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress) || '';
const isSecure = req => process.env.FORCE_SECURE_COOKIE === '1' || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || !!req.socket.encrypted;
function sessionUser(req) {
  const tok = cookies(req).bbl_sid; if (!tok || tok.length > 100) return null;
  const s = db.prepare('SELECT s.token, s.expires, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(sha(tok));
  if (!s || s.expires < Date.now() || !s.active) { if (s) db.prepare('DELETE FROM sessions WHERE token=?').run(s.token); return null; }
  if (s.expires - Date.now() < SESSION_MS / 2) db.prepare('UPDATE sessions SET expires=? WHERE token=?').run(Date.now() + SESSION_MS, s.token); // session glissante
  return s;
}
const pubUser = u => ({ login: u.login, name: u.display, role: u.role, ref: u.ref, mustChange: !!u.must_change });
function tooMany(keys) { const since = Date.now() - 15 * 60e3; db.prepare('DELETE FROM login_fail WHERE ts<?').run(since); return keys.some(k => db.prepare('SELECT COUNT(*) n FROM login_fail WHERE k=? AND ts>=?').get(k, since).n >= (k.startsWith('ip:') ? 30 : 8)); }

/* ---------- Photos ---------- */
function storePhoto(dataUrl, user) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw biz('Photo invalide.'); const buf = Buffer.from(m[2], 'base64'); if (buf.length > 3e6) throw biz('Photo trop lourde (3 Mo maximum).');
  const id = crypto.randomBytes(12).toString('hex'); db.prepare('INSERT INTO photos(id,ts,user_id,mime,data) VALUES(?,?,?,?,?)').run(id, Date.now(), user.id, m[1], buf); return id;
}

/* ---------- HTTP ---------- */
const DIST = path.join(ROOT, 'dist', 'BBL_Energy.html');
if (!fs.existsSync(DIST)) { try { require(path.join(ROOT, 'build.js')); } catch (e) { console.error('dist/BBL_Energy.html absent : lancez « node build.js »'); process.exit(1); } }
let PAGE = fs.readFileSync(DIST), PAGE_GZ = zlib.gzipSync(PAGE);
fs.watchFile(DIST, { interval: 5000 }, () => { try { PAGE = fs.readFileSync(DIST); PAGE_GZ = zlib.gzipSync(PAGE); log('Interface rechargée'); } catch (e) { } });
const SW = `const C='bbl-v7';self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.add('./')));self.skipWaiting();});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.pathname.indexOf('/api/')>=0)return;
e.respondWith(fetch(e.request).then(r=>{if(r.ok&&(u.pathname==='/'||u.pathname.endsWith('/index.html'))){const k=r.clone();caches.open(C).then(c=>c.put('./',k));}return r;}).catch(()=>caches.match('./')));});`;
const PWA = {};
['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'].forEach(f => { try { PWA['/' + f] = { body: fs.readFileSync(path.join(ROOT, 'app', 'pwa', f)), type: 'image/png' }; } catch (e) { } });
PWA['/manifest.webmanifest'] = { type: 'application/manifest+json; charset=utf-8', body: JSON.stringify({ name: 'BBL Energy — Application commerciale', short_name: 'BBL Energy', description: 'Stocks, ventes, encaissements, commissions et suivi terrain', lang: 'fr', id: './', start_url: './', scope: './', display: 'standalone', orientation: 'any', background_color: '#1D1D22', theme_color: '#1D1D22',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] }) };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
function send(req, res, code, body, type, extra) {
  const h = Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SEC, extra || {});
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  if (buf.length > 1024 && /gzip/.test(req.headers['accept-encoding'] || '') && !h['Content-Encoding']) { buf = zlib.gzipSync(buf); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  h['Content-Length'] = buf.length; res.writeHead(code, h); res.end(req.method === 'HEAD' ? undefined : buf);
}
const err = (req, res, code, msg) => send(req, res, code, { error: msg });
function readBody(req, limit) { return new Promise((ok, ko) => { let n = 0; const chunks = []; req.on('data', c => { n += c.length; if (n > limit) { ko(biz('Requête trop volumineuse.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { ko(biz('Données illisibles.')); } }); req.on('error', ko); }); }
function refLabel(role, ref) { E.bindState(STATE); const S = STATE;
  if (role === 'manager') return 'National'; if (role === 'commercial' || role === 'cdi') { const u = S.users.find(x => x.id === ref); return u ? u.name + (role === 'cdi' ? ' · ' + ((S.orgs.find(o => o.id === u.org) || {}).name || u.org) : '') : '⚠ introuvable'; }
  if (role === 'pdv') { const p = S.pdvs.find(x => x.id === ref); return p ? p.name + ' · ' + p.code : '⚠ introuvable'; } const o = S.orgs.find(x => x.id === ref); return o ? o.name : '⚠ introuvable'; }
function refExists(role, ref) { const S = STATE; if (role === 'manager') return S.users.some(u => u.id === ref && u.role === 'MGR'); if (role === 'commercial') return S.users.some(u => u.id === ref && u.role === 'COM'); if (role === 'cdi') return S.users.some(u => u.id === ref && u.role === 'CDI');
  if (role === 'pdv') return S.pdvs.some(p => p.id === ref); const o = S.orgs.find(x => x.id === ref); return !!o && o.type === (role === 'distributeur' ? 'Distributeur' : 'Partenaire'); }
const usersList = () => db.prepare('SELECT id, login, display, role, ref, active, last_login FROM users ORDER BY role, display').all().map(u => ({ id: u.id, login: u.login, display: u.display, role: u.role, ref: u.ref, active: !!u.active, lastLogin: u.last_login, refLabel: refLabel(u.role, u.ref) }));

async function api(req, res, route, url) {
  const ip = clientIp(req);
  if (route === 'health') return send(req, res, 200, { app: 'bbl', ok: true, version: E.ENGINE_VERSION });
  if (req.method === 'POST' && req.headers['x-bbl'] !== '1') return err(req, res, 403, 'Requête refusée.'); // protection CSRF
  if (route === 'login' && req.method === 'POST') {
    const b = await readBody(req, 10e3); const login = String(b.login || '').trim().toLowerCase();
    if (tooMany(['u:' + login, 'ip:' + ip])) return err(req, res, 429, 'Trop de tentatives. Réessayez dans 15 minutes.');
    const u = db.prepare('SELECT * FROM users WHERE login=?').get(login);
    const okPw = u && crypto.timingSafeEqual(Buffer.from(scrypt(b.password || '', u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
    if (!u || !okPw || !u.active) { db.prepare('INSERT INTO login_fail(k,ts) VALUES(?,?),(?,?)').run('u:' + login, Date.now(), 'ip:' + ip, Date.now()); if (!u) scrypt('x', 'y'); return err(req, res, 401, u && okPw && !u.active ? 'Compte désactivé.' : 'Identifiant ou mot de passe incorrect.'); }
    const tok = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions(token,user_id,created,expires,ip,ua) VALUES(?,?,?,?,?,?)').run(sha(tok), u.id, Date.now(), Date.now() + SESSION_MS, ip, String(req.headers['user-agent'] || '').slice(0, 200));
    db.prepare('UPDATE users SET last_login=? WHERE id=?').run(Date.now(), u.id); db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
    log('Connexion', u.login, ip);
    return send(req, res, 200, { user: pubUser(u) }, null, { 'Set-Cookie': `bbl_sid=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_MS / 1000)}${isSecure(req) ? '; Secure' : ''}` });
  }
  const user = sessionUser(req);
  if (route === 'me') return send(req, res, 200, { user: user ? pubUser(user) : null });
  if (!user) return err(req, res, 401, 'Non connecté.');
  if (route === 'logout') { db.prepare('DELETE FROM sessions WHERE token=?').run(user.token); return send(req, res, 200, { ok: true }, null, { 'Set-Cookie': 'bbl_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
  if (route === 'password' && req.method === 'POST') {
    const b = await readBody(req, 10e3); const pw = String(b.password || '');
    if (!crypto.timingSafeEqual(Buffer.from(scrypt(b.old || '', user.salt), 'hex'), Buffer.from(user.hash, 'hex'))) return err(req, res, 400, 'Mot de passe actuel incorrect.');
    if (pw.length < 10 || /^(.)\1+$/.test(pw) || pw.toLowerCase() === user.login) return err(req, res, 400, 'Mot de passe trop faible (10 caractères minimum).');
    setPassword(user.id, pw, false); db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(user.id, user.token); log('Mot de passe modifié', user.login); return send(req, res, 200, { ok: true });
  }
  if (user.must_change && route !== 'state') return err(req, res, 403, 'Changez d’abord votre mot de passe provisoire.');
  if (route === 'state') { const since = +url.searchParams.get('since'); if (since && since === VERSION) { res.writeHead(204, SEC); return res.end(); } return send(req, res, 200, viewJSON(user)); }
  if (route === 'cmd' && req.method === 'POST') {
    const b = await readBody(req, 6e6); const cmd = String(b.cmd || ''); const payload = b.payload && typeof b.payload === 'object' ? b.payload : {};
    let photoId = null;
    try {
      if (payload.photoData) { photoId = storePhoto(payload.photoData, user); payload.photoId = photoId; delete payload.photoData; }
      const result = execute(user, cmd, payload, ip);
      return send(req, res, 200, '{"result":' + JSON.stringify(result) + ',' + viewJSON(user).slice(1));
    } catch (e) {
      if (photoId) db.prepare('DELETE FROM photos WHERE id=?').run(photoId);
      logFailure(user, cmd, scrub(payload), e.message, ip);
      if (e.biz) return err(req, res, 400, e.message);
      log('ERREUR', cmd, e.stack); return err(req, res, 500, 'Erreur technique : l’opération a été annulée, aucune donnée n’a été modifiée.');
    }
  }
  if (route.startsWith('photo/')) { const p = db.prepare('SELECT mime, data FROM photos WHERE id=?').get(route.slice(6)); if (!p) return err(req, res, 404, 'Photo introuvable.');
    return send(req, res, 200, Buffer.from(p.data), p.mime, { 'Cache-Control': 'private, max-age=86400' }); }
  /* ----- administration : manager uniquement ----- */
  if (route.startsWith('admin/')) {
    if (user.role !== 'manager') return err(req, res, 403, 'Réservé au manager BBL.');
    const sub = route.slice(6);
    if (sub === 'users' && req.method === 'GET') return send(req, res, 200, { users: usersList() });
    if (sub === 'users' && req.method === 'POST') {
      const b = await readBody(req, 10e3); let extra = {};
      if (b.action === 'create') {
        if (!refExists(b.role, b.ref)) throw biz('Périmètre invalide pour ce profil.');
        const u = createUser(b.login, b.display || refLabel(b.role, b.ref), b.role, b.ref);
        if (b.role === 'pdv') execute(user, 'pdvConnect', { pdv: b.ref, on: true }, ip);
        log('Compte créé', u.login, b.role, b.ref, 'par', user.login);
        extra = { created: { login: u.login, display: b.display || refLabel(b.role, b.ref) }, password: u.password };
      } else if (b.action === 'reset') {
        const t = db.prepare('SELECT * FROM users WHERE id=?').get(+b.id); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Utilisez « Changer mon mot de passe ».');
        const pw = newPassword(); setPassword(t.id, pw, true); db.prepare('DELETE FROM sessions WHERE user_id=?').run(t.id); log('Mot de passe réinitialisé', t.login, 'par', user.login); extra = { password: pw };
      } else if (b.action === 'toggle') {
        const t = db.prepare('SELECT * FROM users WHERE id=?').get(+b.id); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Vous ne pouvez pas désactiver votre propre compte.');
        db.prepare('UPDATE users SET active=? WHERE id=?').run(t.active ? 0 : 1, t.id); if (t.active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(t.id);
        if (t.role === 'pdv') execute(user, 'pdvConnect', { pdv: t.ref, on: !t.active }, ip);
        log('Compte', t.login, t.active ? 'désactivé' : 'activé', 'par', user.login);
      } else throw biz('Action inconnue.');
      return send(req, res, 200, Object.assign({ users: usersList() }, extra, JSON.parse(viewJSON(user))));
    }
    if (sub === 'info') return send(req, res, 200, { db: DB_FILE, v: VERSION, commands: db.prepare('SELECT COUNT(*) n FROM commands').get().n, autoHours: BACKUP_HOURS, keep: BACKUP_KEEP,
      snapshots: db.prepare('SELECT version, ts, reason, length(data) size FROM snapshots ORDER BY version DESC LIMIT 20').all(),
      history: db.prepare('SELECT version, ts, login, cmd, ok, error, ip FROM commands ORDER BY id DESC LIMIT 40').all().map(h => Object.assign(h, { ok: !!h.ok })) });
    if (sub === 'backup') { const name = fileBackup('manuelle'); log('Sauvegarde manuelle', name, 'par', user.login);
      return send(req, res, 200, JSON.stringify(exportPayload()), 'application/json; charset=utf-8', { 'Content-Disposition': 'attachment; filename="BBL_sauvegarde_v' + VERSION + '_' + new Date().toISOString().slice(0, 10) + '.json"' }); }
    if (sub === 'restore' && req.method === 'POST') {
      const b = await readBody(req, 40e6); let st;
      if (b.version) { const s = db.prepare('SELECT data FROM snapshots WHERE version=?').get(+b.version); if (!s) throw biz('Point de restauration introuvable.'); st = JSON.parse(zlib.gunzipSync(s.data).toString('utf8')); }
      else st = b.data;
      st = E.migrate(st); if (!st || !Array.isArray(st.moves) || !Array.isArray(st.sales) || !st.stock) throw biz('Fichier de sauvegarde invalide.');
      snapshot('Avant restauration (par ' + user.login + ')'); fileBackup('avant-restauration');
      commit(st, { user, cmd: 'restore', payload: { from: b.version ? 'version ' + b.version : 'fichier' }, ip }); snapshot('Restauration');
      log('Restauration', b.version || 'fichier', 'par', user.login); return send(req, res, 200, viewJSON(user));
    }
  }
  return err(req, res, 404, 'Ressource inconnue.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  try {
    if (p.startsWith('/api/')) return await api(req, res, p.slice(5), url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return err(req, res, 405, 'Méthode non autorisée.');
    if (p === '/' || p === '/index.html') { const gz = /gzip/.test(req.headers['accept-encoding'] || ''); const h = Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, SEC, gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {});
      const b = gz ? PAGE_GZ : PAGE; h['Content-Length'] = b.length; res.writeHead(200, h); return res.end(req.method === 'HEAD' ? undefined : b); }
    if (PWA[p]) return send(req, res, 200, PWA[p].body, PWA[p].type, { 'Cache-Control': 'public, max-age=86400' });
    if (p === '/sw.js') return send(req, res, 200, SW, 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    return err(req, res, 404, 'Page introuvable.');
  } catch (e) { if (e.biz) return err(req, res, 400, e.message); log('ERREUR', p, e.stack); return err(req, res, 500, 'Erreur technique.'); }
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('Le port ' + PORT + ' est déjà utilisé : BBL Energy (ou un autre programme) tourne sans doute déjà.\n' +
    'Ouvrez http://localhost:' + PORT + ' ou fermez l’autre fenêtre du serveur. Pour utiliser un autre port : variable PORT (ex. PORT=8081). Aucune donnée n’a été modifiée.');
  else if (e.code === 'EACCES') console.error('Accès refusé au port ' + PORT + ' (port réservé ou interdit). Choisissez un autre port avec la variable PORT. Aucune donnée n’a été modifiée.');
  else console.error('Démarrage impossible : ' + e.message);
  try { db.close(); } catch (x) { } process.exit(1);
});
server.listen(PORT, HOST, () => { startupBackup(); log(`BBL Energy — serveur démarré sur http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} · base ${DB_FILE} · version des données ${VERSION}${STATE.demo ? ' · DONNÉES DE DÉMONSTRATION' : ''}`); });
const stop = () => { log('Arrêt du serveur…'); try { fileBackup('arret'); } catch (e) { } server.close(); db.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
