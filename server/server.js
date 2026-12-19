#!/usr/bin/env node
/* ============ BBL ENERGY — SERVEUR (v7.1, PostgreSQL) ============
   Node.js ≥ 22.13 · une seule dépendance : le pilote PostgreSQL « pg ».
   - Base de données centralisée PostgreSQL (voir server/db.js) : chaque vente, mouvement, versement, commission,
     ligne du grand livre… est une ligne ; seules les lignes modifiées par une opération sont écrites.
   - Authentification par identifiant / mot de passe (scrypt), sessions par cookie HttpOnly.
   - Toutes les opérations métier sont exécutées ICI par le moteur partagé (app/engine.js) :
     droits par profil, contrôles de stock, calculs. Le navigateur n'envoie que des intentions.
   - Exécution atomique sans copie de l'état : le moteur travaille sur un proxy qui trace les changements
     (server/tracker.js) ; en cas d'erreur tout est annulé en mémoire et rien n'est écrit.
   - Chaque opération est journalisée (compte, IP, date, résultat) ; points de restauration et sauvegardes compressées.

   Commandes :
     node server/server.js --init [--demo] [--admin <identifiant>] [--force]   création de la base
     node server/server.js                                                     démarrage
     node server/server.js --reset-password <identifiant>                      nouveau mot de passe provisoire
   Variables d'environnement : DATABASE_URL (postgres://postgres@localhost:5432/bbl), DB_SCHEMA, PGSSL (1 = TLS),
     PORT (8080), HOST (0.0.0.0), DATA_DIR (./data : sauvegardes et identifiants initiaux), SESSION_HOURS (12),
     BACKUP_HOURS (6), BACKUP_KEEP (30), TRUST_PROXY (1 si derrière un proxy HTTPS), FORCE_SECURE_COOKIE (1)
*/
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const E = require('../app/engine.js');
const { createDb } = require('./db.js');
const { createStore } = require('./tracker.js');
const { createSync } = require('./sync.js');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const DATABASE_URL = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/bbl';
const PORT = +process.env.PORT || 8080, HOST = process.env.HOST || '0.0.0.0';
const SESSION_MS = (+process.env.SESSION_HOURS || 12) * 3600e3;
const BACKUP_HOURS = +process.env.BACKUP_HOURS || 6, BACKUP_KEEP = +process.env.BACKUP_KEEP || 30;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ROLES = ['manager', 'commercial', 'distributeur', 'partenaire', 'pdv', 'cdi'];
const args = process.argv.slice(2), flag = n => args.includes(n), opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const log = (...a) => console.log(new Date().toISOString(), ...a);
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip), scryptAsync = promisify(crypto.scrypt);
const biz = m => { const e = new Error(m); e.biz = true; return e; };
const safeDb = u => String(u).replace(/\/\/([^:@/]+):[^@/]*@/, '//$1:***@');

const db = createDb({ url: DATABASE_URL, schema: process.env.DB_SCHEMA || null });
const store = createStore();

/* ---------- Mots de passe (scrypt asynchrone : ne bloque pas les autres utilisateurs) ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scrypt = async (pw, salt) => (await scryptAsync(String(pw), salt, 64, SCRYPT)).toString('hex');
const samePw = async (pw, salt, hash) => { const a = Buffer.from(await scrypt(pw, salt), 'hex'), b = Buffer.from(hash, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const newPassword = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const b = crypto.randomBytes(12); for (let i = 0; i < 12; i++) s += A[b[i] % A.length]; return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8); };
async function setPassword(id, pw, mustChange) { const salt = crypto.randomBytes(16).toString('hex'); await db.q('UPDATE users SET salt=$1, hash=$2, must_change=$3 WHERE id=$4', [salt, await scrypt(pw, salt), !!mustChange, id]); }
async function createUser(login, display, role, ref) {
  login = String(login || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(login)) throw biz('Identifiant invalide (3 à 40 caractères : lettres, chiffres, point, tiret).');
  if (!ROLES.includes(role)) throw biz('Profil invalide.');
  if (await db.one('SELECT 1 FROM users WHERE login=$1', [login])) throw biz('Cet identifiant existe déjà.');
  const pw = newPassword(), salt = crypto.randomBytes(16).toString('hex');
  const r = await db.one('INSERT INTO users(login,display,role,ref,salt,hash,active,must_change,created) VALUES($1,$2,$3,$4,$5,$6,TRUE,TRUE,$7) RETURNING id',
    [login, String(display || login).slice(0, 60), role, String(ref), salt, await scrypt(pw, salt), Date.now()]);
  return { id: r.id, login, password: pw };
}

/* ---------- État métier (source de vérité : PostgreSQL ; copie de travail en mémoire) ---------- */
let STATE = null, VERSION = 0, lastSnapshotV = -1, lastSnapshotTs = 0;
const SYNC = createSync(store, E, { version: () => VERSION, maxLog: 2000 });
const actorOf = u => ({ role: u.role, ref: u.ref });
/* une seule opération à la fois : le moteur est synchrone, l'écriture en base ne l'est pas */
let chain = Promise.resolve();
const serial = fn => { const p = chain.then(fn); chain = p.catch(() => { }); return p; };
const settled = () => chain; // les lectures attendent la fin de l'écriture en cours (jamais de donnée non validée)

async function loadState() {
  const r = await db.loadState(); if (!r) return false;
  const st = store.load(r.layout, r.docs, r.rows); store.setNextKey(r.nextKey); const v0 = st.v;
  const m = E.migrate(st); if (!m) throw new Error('Données de version inconnue en base.');
  if (m !== st || m.v !== v0) { await persistFull(m, r.version + 1, { cmd: 'migration v' + v0 + ' → v' + m.v, userId: null, login: 'système' }); return true; }
  STATE = st; VERSION = r.version; E.bindState(STATE); return true;
}
async function persistFull(st, version, journal) {
  const ch = store.adopt(st);
  await db.writeChanges(ch, version, store.nextKey, journal ? { userId: journal.userId, login: journal.login, cmd: journal.cmd, payload: journal.payload || null, ip: journal.ip || null } : null);
  STATE = store.root; VERSION = version; E.bindState(STATE); SYNC.recordFull(version);
}
async function snapshot(reason) {
  const data = await gzip(JSON.stringify(STATE));
  await db.q('INSERT INTO snapshots(version,ts,reason,data) VALUES($1,$2,$3,$4) ON CONFLICT (version) DO UPDATE SET ts=excluded.ts, reason=excluded.reason, data=excluded.data', [VERSION, Date.now(), reason, data]);
  const keep = await db.one('SELECT version FROM snapshots ORDER BY version DESC LIMIT 1 OFFSET 60'); if (keep) await db.q('DELETE FROM snapshots WHERE version<=$1', [keep.version]);
  lastSnapshotV = VERSION; lastSnapshotTs = Date.now();
}
const logFailure = (user, cmd, payload, err, ip) => db.q('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES($1,$2,$3,$4,$5,$6,FALSE,$7,$8)',
  [VERSION, Date.now(), user ? user.id : null, user ? user.login : null, cmd, payload ? JSON.stringify(payload).slice(0, 2000) : null, String(err).slice(0, 500), ip || null]).catch(e => log('Journal en échec :', e.message));
const scrub = p => { if (!p || typeof p !== 'object') return p; const c = Object.assign({}, p); delete c.photoData; return c; };

/* exécution atomique : le moteur travaille sur un proxy qui trace les changements ; seules les lignes touchées sont écrites */
function execute(user, cmd, payload, ip, withView) {
  return serial(async () => {
    const P = store.begin(); E.bindState(P); E.setTxHook(store);
    let result;
    try { result = E.runCommand(cmd, payload, { role: user.role, ref: user.ref, name: user.display, login: user.login }); }
    catch (e) { store.rollback(); throw e; }
    finally { E.setTxHook(null); E.bindState(STATE); }
    const ch = store.commit();
    try {
      await db.writeChanges(ch, VERSION + 1, store.nextKey, { userId: user.id, login: user.login, cmd, payload: payload ? JSON.stringify(scrub(payload)).slice(0, 4000) : null, ip: ip || null });
    } catch (e) { // la mémoire contient des changements non enregistrés : on recharge l'état validé
      log('ERREUR base de données pendant', cmd, '— rechargement de l’état :', e.message);
      try { await loadState(); } catch (x) { log('Rechargement impossible :', x.message); process.exit(1); }
      throw e;
    }
    VERSION += 1; SYNC.record(VERSION, ch);
    if (VERSION % 200 === 0) snapshot('Automatique (toutes les 200 opérations)').catch(e => log('Point de restauration en échec :', e.message));
    // la vue renvoyée est calculée sous le même verrou : elle contient cette opération et aucune opération non validée ;
    // si le navigateur indique sa version, seules les différences lui sont envoyées
    if (!withView) return result;
    const body = (withView.since && SYNC.deltaJSON(withView.since, actorOf(withView.user), withView.scope)) || viewJSON(withView.user);
    return '{"result":' + JSON.stringify(result) + ',' + body.slice(1);
  });
}
/* sauvegardes et points de restauration : sous le verrou, pour ne jamais capter une opération en cours d'écriture */
const backupNow = (tag, withSecrets) => serial(() => fileBackup(tag, withSecrets));
const snapshotNow = reason => serial(() => snapshot(reason));
/* vue complète (avec clés et rangs des lignes) : mise en cache par version pour le manager, calculée à la demande sinon */
const viewJSON = user => SYNC.fullJSON(actorOf(user));

/* ---------- Sauvegardes (fichiers .json.gz dans DATA_DIR/backups) ---------- */
const BK_DIR = path.join(DATA_DIR, 'backups');
async function exportPayload(withSecrets) {
  const cols = withSecrets ? '*' : 'id, login, display, role, ref, active, created, last_login';
  return { app: 'bbl-energy', format: 1, exported: new Date().toISOString(), version: VERSION, state: STATE, users: await db.all('SELECT ' + cols + ' FROM users ORDER BY id') };
}
async function fileBackup(tag, withSecrets) {
  fs.mkdirSync(BK_DIR, { recursive: true });
  const name = 'bbl-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '-v' + VERSION + (tag ? '-' + tag : '') + '.json.gz';
  fs.writeFileSync(path.join(BK_DIR, name), await gzip(JSON.stringify(await exportPayload(withSecrets))), { mode: 0o600 });
  const files = fs.readdirSync(BK_DIR).filter(f => f.endsWith('.json.gz')).sort(); while (files.length > BACKUP_KEEP) fs.unlinkSync(path.join(BK_DIR, files.shift()));
  return name;
}

/* ---------- Sessions ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
/* Un cookie mal encodé (posé par une autre application sur le même domaine, ex. localhost) ne doit pas bloquer l'API : il est gardé tel quel. */
const cookies = req => { const out = {}; for (const c of (req.headers.cookie || '').split(';')) { const i = c.indexOf('='); if (i < 1) continue; const k = c.slice(0, i).trim(); let v = c.slice(i + 1).trim(); try { v = decodeURIComponent(v); } catch (e) { } if (k && !(k in out)) out[k] = v; } return out; };
/* Derrière un proxy de confiance, l'adresse réelle est la DERNIÈRE de X-Forwarded-For (celle ajoutée par le proxy) :
   les premières valeurs peuvent être écrites par le client lui-même et ne doivent pas servir au contrôle des tentatives. */
const clientIp = req => (TRUST_PROXY && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').map(s => s.trim()).filter(Boolean).pop() : req.socket.remoteAddress) || req.socket.remoteAddress || '';
const isSecure = req => process.env.FORCE_SECURE_COOKIE === '1' || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || !!req.socket.encrypted;
async function sessionUser(req) {
  const tok = cookies(req).bbl_sid; if (!tok || tok.length > 100) return null;
  const s = await db.one('SELECT s.token, s.expires, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1', [sha(tok)]);
  if (!s || s.expires < Date.now() || !s.active) { if (s) await db.q('DELETE FROM sessions WHERE token=$1', [s.token]); return null; }
  if (s.expires - Date.now() < SESSION_MS / 2) await db.q('UPDATE sessions SET expires=$1 WHERE token=$2', [Date.now() + SESSION_MS, s.token]); // session glissante
  return s;
}
const pubUser = u => ({ login: u.login, name: u.display, role: u.role, ref: u.ref, mustChange: !!u.must_change });
async function tooMany(keys) {
  const since = Date.now() - 15 * 60e3; await db.q('DELETE FROM login_fail WHERE ts<$1', [since]);
  for (const k of keys) { const r = await db.one('SELECT COUNT(*) n FROM login_fail WHERE k=$1 AND ts>=$2', [k, since]); if (r.n >= (k.startsWith('ip:') ? 30 : 8)) return true; }
  return false;
}

/* ---------- Photos ---------- */
async function storePhoto(dataUrl, user) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw biz('Photo invalide.'); const buf = Buffer.from(m[2], 'base64'); if (buf.length > 3e6) throw biz('Photo trop lourde (3 Mo maximum).');
  const id = crypto.randomBytes(12).toString('hex'); await db.q('INSERT INTO photos(id,ts,user_id,mime,data) VALUES($1,$2,$3,$4,$5)', [id, Date.now(), user.id, m[1], buf]); return id;
}

/* ---------- HTTP ---------- */
const DIST = path.join(ROOT, 'dist', 'BBL_Energy.html');
let PAGE = null, PAGE_GZ = null;
function loadPage() {
  if (!fs.existsSync(DIST)) { try { require(path.join(ROOT, 'build.js')); } catch (e) { console.error('dist/BBL_Energy.html absent : lancez « node build.js »'); process.exit(1); } }
  PAGE = fs.readFileSync(DIST); PAGE_GZ = zlib.gzipSync(PAGE);
  fs.watchFile(DIST, { interval: 5000 }, () => { try { PAGE = fs.readFileSync(DIST); PAGE_GZ = zlib.gzipSync(PAGE); log('Interface rechargée'); } catch (e) { } });
}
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
function refLabel(role, ref) { const S = STATE;
  if (role === 'manager') return 'National'; if (role === 'commercial' || role === 'cdi') { const u = S.users.find(x => x.id === ref); return u ? u.name + (role === 'cdi' ? ' · ' + ((S.orgs.find(o => o.id === u.org) || {}).name || u.org) : '') : '⚠ introuvable'; }
  if (role === 'pdv') { const p = S.pdvs.find(x => x.id === ref); return p ? p.name + ' · ' + p.code : '⚠ introuvable'; } const o = S.orgs.find(x => x.id === ref); return o ? o.name : '⚠ introuvable'; }
function refExists(role, ref) { const S = STATE; if (role === 'manager') return S.users.some(u => u.id === ref && u.role === 'MGR'); if (role === 'commercial') return S.users.some(u => u.id === ref && u.role === 'COM'); if (role === 'cdi') return S.users.some(u => u.id === ref && u.role === 'CDI');
  if (role === 'pdv') return S.pdvs.some(p => p.id === ref); const o = S.orgs.find(x => x.id === ref); return !!o && o.type === (role === 'distributeur' ? 'Distributeur' : 'Partenaire'); }
const usersList = async () => (await db.all('SELECT id, login, display, role, ref, active, last_login FROM users ORDER BY role, display')).map(u => ({ id: u.id, login: u.login, display: u.display, role: u.role, ref: u.ref, active: !!u.active, lastLogin: u.last_login, refLabel: refLabel(u.role, u.ref) }));

async function api(req, res, route, url) {
  const ip = clientIp(req);
  if (route === 'health') { try { await db.q('SELECT 1'); return send(req, res, 200, { app: 'bbl', ok: true, version: E.ENGINE_VERSION }); } catch (e) { return send(req, res, 503, { app: 'bbl', ok: false, error: 'Base de données injoignable' }); } }
  if (req.method === 'POST' && req.headers['x-bbl'] !== '1') return err(req, res, 403, 'Requête refusée.'); // protection CSRF
  if (route === 'login' && req.method === 'POST') {
    const b = await readBody(req, 10e3); const login = String(b.login || '').trim().toLowerCase();
    if (await tooMany(['u:' + login, 'ip:' + ip])) return err(req, res, 429, 'Trop de tentatives. Réessayez dans 15 minutes.');
    const u = await db.one('SELECT * FROM users WHERE login=$1', [login]);
    const okPw = u ? await samePw(b.password || '', u.salt, u.hash) : (await scrypt('x', 'y'), false); // même durée si le compte n'existe pas
    if (!u || !okPw || !u.active) { await db.q('INSERT INTO login_fail(k,ts) VALUES($1,$2),($3,$2)', ['u:' + login, Date.now(), 'ip:' + ip]); return err(req, res, 401, u && okPw && !u.active ? 'Compte désactivé.' : 'Identifiant ou mot de passe incorrect.'); }
    const tok = crypto.randomBytes(32).toString('base64url');
    await db.q('INSERT INTO sessions(token,user_id,created,expires,ip,ua) VALUES($1,$2,$3,$4,$5,$6)', [sha(tok), u.id, Date.now(), Date.now() + SESSION_MS, ip, String(req.headers['user-agent'] || '').slice(0, 200)]);
    await db.q('UPDATE users SET last_login=$1 WHERE id=$2', [Date.now(), u.id]); await db.q('DELETE FROM sessions WHERE expires<$1', [Date.now()]);
    log('Connexion', u.login, ip);
    return send(req, res, 200, { user: pubUser(u) }, null, { 'Set-Cookie': `bbl_sid=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_MS / 1000)}${isSecure(req) ? '; Secure' : ''}` });
  }
  const user = await sessionUser(req);
  if (route === 'me') return send(req, res, 200, { user: user ? pubUser(user) : null });
  if (!user) return err(req, res, 401, 'Non connecté.');
  if (route === 'logout') { await db.q('DELETE FROM sessions WHERE token=$1', [user.token]); return send(req, res, 200, { ok: true }, null, { 'Set-Cookie': 'bbl_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
  if (route === 'password' && req.method === 'POST') {
    const b = await readBody(req, 10e3); const pw = String(b.password || '');
    if (!await samePw(b.old || '', user.salt, user.hash)) return err(req, res, 400, 'Mot de passe actuel incorrect.');
    if (pw.length < 10 || /^(.)\1+$/.test(pw) || pw.toLowerCase() === user.login) return err(req, res, 400, 'Mot de passe trop faible (10 caractères minimum).');
    await setPassword(user.id, pw, false); await db.q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2', [user.id, user.token]); log('Mot de passe modifié', user.login); return send(req, res, 200, { ok: true });
  }
  if (user.must_change && route !== 'state') return err(req, res, 403, 'Changez d’abord votre mot de passe provisoire.');
  if (route === 'state') {
    await settled(); const since = +url.searchParams.get('since');
    if (since && since === VERSION) { res.writeHead(204, SEC); return res.end(); }
    const d = since && url.searchParams.get('d') === '1' ? SYNC.deltaJSON(since, actorOf(user), url.searchParams.get('scope') || '') : null;
    return send(req, res, 200, d || viewJSON(user));
  }
  if (route === 'cmd' && req.method === 'POST') {
    const b = await readBody(req, 6e6); const cmd = String(b.cmd || ''); const payload = b.payload && typeof b.payload === 'object' ? b.payload : {};
    let photoId = null;
    try {
      if (payload.photoData) { photoId = await storePhoto(payload.photoData, user); payload.photoId = photoId; delete payload.photoData; }
      return send(req, res, 200, await execute(user, cmd, payload, ip, { user, since: b.d === 1 ? +b.since || 0 : 0, scope: String(b.scope || '') }));
    } catch (e) {
      if (photoId) await db.q('DELETE FROM photos WHERE id=$1', [photoId]).catch(() => { });
      logFailure(user, cmd, scrub(payload), e.message, ip);
      if (e.biz) return err(req, res, 400, e.message);
      log('ERREUR', cmd, e.stack); return err(req, res, 500, 'Erreur technique : l’opération a été annulée, aucune donnée n’a été modifiée.');
    }
  }
  if (route.startsWith('photo/')) { const p = await db.one('SELECT mime, data FROM photos WHERE id=$1', [route.slice(6)]); if (!p) return err(req, res, 404, 'Photo introuvable.');
    return send(req, res, 200, Buffer.from(p.data), p.mime, { 'Cache-Control': 'private, max-age=86400' }); }
  /* ----- administration : manager uniquement ----- */
  if (route.startsWith('admin/')) {
    if (user.role !== 'manager') return err(req, res, 403, 'Réservé au manager BBL.');
    const sub = route.slice(6);
    if (sub === 'users' && req.method === 'GET') return send(req, res, 200, { users: await usersList() });
    if (sub === 'users' && req.method === 'POST') {
      const b = await readBody(req, 10e3); let extra = {};
      await settled();
      if (b.action === 'create') {
        if (!refExists(b.role, b.ref)) throw biz('Périmètre invalide pour ce profil.');
        const u = await createUser(b.login, b.display || refLabel(b.role, b.ref), b.role, b.ref);
        if (b.role === 'pdv') await execute(user, 'pdvConnect', { pdv: b.ref, on: true }, ip);
        log('Compte créé', u.login, b.role, b.ref, 'par', user.login);
        extra = { created: { login: u.login, display: b.display || refLabel(b.role, b.ref) }, password: u.password };
      } else if (b.action === 'reset') {
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Utilisez « Changer mon mot de passe ».');
        const pw = newPassword(); await setPassword(t.id, pw, true); await db.q('DELETE FROM sessions WHERE user_id=$1', [t.id]); log('Mot de passe réinitialisé', t.login, 'par', user.login); extra = { password: pw };
      } else if (b.action === 'toggle') {
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Vous ne pouvez pas désactiver votre propre compte.');
        await db.q('UPDATE users SET active=$1 WHERE id=$2', [!t.active, t.id]); if (t.active) await db.q('DELETE FROM sessions WHERE user_id=$1', [t.id]);
        if (t.role === 'pdv') await execute(user, 'pdvConnect', { pdv: t.ref, on: !t.active }, ip);
        log('Compte', t.login, t.active ? 'désactivé' : 'activé', 'par', user.login);
      } else throw biz('Action inconnue.');
      const users = await usersList(); await settled();
      return send(req, res, 200, Object.assign({ users }, extra, JSON.parse(viewJSON(user))));
    }
    if (sub === 'info') return send(req, res, 200, { db: safeDb(DATABASE_URL), v: VERSION, commands: (await db.one('SELECT COUNT(*) n FROM commands')).n, autoHours: BACKUP_HOURS, keep: BACKUP_KEEP,
      snapshots: await db.all('SELECT version, ts, reason, length(data) size FROM snapshots ORDER BY version DESC LIMIT 20'),
      history: (await db.all('SELECT version, ts, login, cmd, ok, error, ip FROM commands ORDER BY id DESC LIMIT 40')).map(h => Object.assign(h, { ok: !!h.ok })) });
    if (sub === 'backup') { const out = await serial(async () => { const name = await fileBackup('manuelle'); return { name, json: JSON.stringify(await exportPayload(false)) }; }); log('Sauvegarde manuelle', out.name, 'par', user.login);
      return send(req, res, 200, out.json, 'application/json; charset=utf-8', { 'Content-Disposition': 'attachment; filename="BBL_sauvegarde_v' + VERSION + '_' + new Date().toISOString().slice(0, 10) + '.json"' }); }
    if (sub === 'restore' && req.method === 'POST') {
      const b = await readBody(req, 40e6);
      await serial(async () => {
        let st;
        if (b.version) { const s = await db.one('SELECT data FROM snapshots WHERE version=$1', [+b.version]); if (!s) throw biz('Point de restauration introuvable.'); st = JSON.parse((await gunzip(s.data)).toString('utf8')); }
        else st = b.data;
        st = E.migrate(st); if (!st || !Array.isArray(st.moves) || !Array.isArray(st.sales) || !st.stock) throw biz('Fichier de sauvegarde invalide.');
        await snapshot('Avant restauration (par ' + user.login + ')'); await fileBackup('avant-restauration');
        await persistFull(st, VERSION + 1, { userId: user.id, login: user.login, cmd: 'restore', payload: JSON.stringify({ from: b.version ? 'version ' + b.version : 'fichier' }), ip });
        await snapshot('Restauration');
      });
      log('Restauration', b.version || 'fichier', 'par', user.login); return send(req, res, 200, viewJSON(user));
    }
  }
  return err(req, res, 404, 'Ressource inconnue.');
}

const server = http.createServer(async (req, res) => {
  let p = '/';
  try {
    const url = new URL(req.url, 'http://x'); p = url.pathname;
    if (p.startsWith('/api/')) return await api(req, res, p.slice(5), url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return err(req, res, 405, 'Méthode non autorisée.');
    if (p === '/' || p === '/index.html') { const gz = /gzip/.test(req.headers['accept-encoding'] || ''); const h = Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, SEC, gz ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {});
      const b = gz ? PAGE_GZ : PAGE; h['Content-Length'] = b.length; res.writeHead(200, h); return res.end(req.method === 'HEAD' ? undefined : b); }
    if (PWA[p]) return send(req, res, 200, PWA[p].body, PWA[p].type, { 'Cache-Control': 'public, max-age=86400' });
    if (p === '/sw.js') return send(req, res, 200, SW, 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    return err(req, res, 404, 'Page introuvable.');
  } catch (e) { if (res.headersSent) { res.destroy(); return; } if (e.biz) return err(req, res, 400, e.message); log('ERREUR', p, e.stack); return err(req, res, 500, 'Erreur technique.'); }
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('Le port ' + PORT + ' est déjà utilisé : BBL Energy (ou un autre programme) tourne sans doute déjà.\n' +
    'Ouvrez http://localhost:' + PORT + ' ou fermez l’autre fenêtre du serveur. Pour utiliser un autre port : variable PORT (ex. PORT=8081). Aucune donnée n’a été modifiée.');
  else if (e.code === 'EACCES') console.error('Accès refusé au port ' + PORT + ' (port réservé ou interdit). Choisissez un autre port avec la variable PORT. Aucune donnée n’a été modifiée.');
  else console.error('Démarrage impossible : ' + e.message);
  db.close().catch(() => { }).finally(() => process.exit(1));
});

/* ---------- Démarrage ---------- */
async function main() {
  try { await db.migrateSchema(); }
  catch (e) { console.error('Connexion à PostgreSQL impossible (' + safeDb(DATABASE_URL) + ') : ' + e.message + '\nVérifiez que PostgreSQL est démarré et la variable DATABASE_URL.'); process.exit(1); }
  const isNew = !(await db.one('SELECT 1 FROM bbl_meta WHERE id=1'));
  const AUTO_INIT = isNew && !flag('--init') && (flag('--auto-init') || process.env.AUTO_INIT === '1');
  if (isNew && !flag('--init') && !AUTO_INIT) { console.error('Base vide. Initialisez-la d’abord :  node server/server.js --init  (ajoutez --demo pour un jeu de données de démonstration)'); process.exit(1); }
  if (!isNew && flag('--init') && !flag('--force')) { console.error('Une base existe déjà (' + safeDb(DATABASE_URL) + '). Ajoutez --force pour la RECRÉER (une sauvegarde complète est d’abord écrite dans ' + BK_DIR + ').'); process.exit(1); }
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (flag('--init')) {
    if (!isNew) { await loadState(); const name = await fileBackup('avant-reinitialisation', true); console.log('Ancienne base sauvegardée : ' + path.join(BK_DIR, name)); await db.wipeState(); }
    const demo = flag('--demo');
    const st = demo ? E.seed() : E.blankState(false);
    if (!demo) { st.demo = false; st.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: 'Base de production initialisée' }]; }
    await persistFull(st, 1, { cmd: demo ? 'init-demo' : 'init', userId: null, login: 'système' }); await snapshot('Initialisation');
    const lines = [];
    const add = async (login, display, role, ref) => { const u = await createUser(login, display, role, ref); lines.push([u.login, u.password, role, ref, display]); return u; };
    await add(opt('--admin') || 'admin', 'Manager BBL', 'manager', 'mgr1');
    if (demo) {
      await add('koffi', 'Koffi N’Guessan', 'commercial', 'com1'); await add('awa', 'Awa Traoré', 'commercial', 'com2');
      await add('adjame', 'Dépôt Adjamé Plus', 'distributeur', 'd1'); await add('gbeke', 'Gbêkê Distribution', 'distributeur', 'd2');
      await add('ivoireboissons', 'Réseau Ivoire Boissons', 'partenaire', 'p1'); await add('serge', 'Serge Kouadio', 'cdi', 'ci1');
      const pdvId = STATE.session.pdv; await add('pdv.test', (STATE.pdvs.find(p => p.id === pdvId) || {}).name || 'PDV test', 'pdv', pdvId);
    }
    const txt = 'BBL ENERGY — IDENTIFIANTS INITIAUX (' + new Date().toLocaleString('fr-FR') + ')\n' + (demo ? 'ENVIRONNEMENT DE DÉMONSTRATION — données fictives\n' : 'ENVIRONNEMENT DE PRODUCTION\n') +
      'Chaque mot de passe est provisoire et devra être changé à la première connexion.\nSupprimez ce fichier après distribution des accès.\n\n' + lines.map(l => `${l[2].padEnd(13)} ${l[0].padEnd(16)} ${l[1]}   (${l[4]})`).join('\n') + '\n';
    fs.writeFileSync(path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt'), txt, { mode: 0o600 });
    console.log('\n' + txt + '\nFichier : ' + path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt') + '\nDémarrez ensuite le serveur :  node server/server.js\n');
    await db.close(); process.exit(0);
  }
  /* Premier démarrage d'un hébergement : base de PRODUCTION vide + compte manager.
     Le mot de passe est celui saisi par le client dans la variable ADMIN_PASSWORD de l'hébergeur (jamais transmis à un tiers) ;
     à défaut, un mot de passe provisoire est généré et écrit uniquement dans le journal du serveur. */
  if (AUTO_INIT) {
    const st = E.blankState(false); st.demo = false; st.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: 'Base de production initialisée automatiquement (premier démarrage)' }];
    await persistFull(st, 1, { cmd: 'init-auto', userId: null, login: 'système' }); await snapshot('Initialisation');
    const login = (process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase(); const u = await createUser(login, 'Manager BBL', 'manager', 'mgr1');
    const chosen = process.env.ADMIN_PASSWORD || '';
    if (chosen.length >= 10) { await setPassword(u.id, chosen, false); log('Base de production créée. Compte manager « ' + login + ' » avec le mot de passe défini dans ADMIN_PASSWORD.'); }
    else { log('Base de production créée. Compte manager « ' + login + ' » — MOT DE PASSE PROVISOIRE : ' + u.password + ' (à changer à la première connexion)'); }
  }
  if (flag('--reset-password')) { const l = String(opt('--reset-password') || '').toLowerCase(); const u = await db.one('SELECT id FROM users WHERE login=$1', [l]); if (!u) { console.error('Compte introuvable'); process.exit(1); }
    const pw = newPassword(); await setPassword(u.id, pw, true); await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]); await db.q('UPDATE users SET active=TRUE WHERE id=$1', [u.id]); console.log('Nouveau mot de passe provisoire pour ' + l + ' : ' + pw); await db.close(); process.exit(0); }
  if (!await loadState()) { console.error('Base vide : relancez avec --init'); process.exit(1); }
  loadPage();

  let lastBackupV = -1;
  setInterval(() => { if (VERSION !== lastBackupV) { const v = VERSION; backupNow().then(() => { lastBackupV = v; }).catch(e => log('Sauvegarde automatique en échec :', e.message)); } }, BACKUP_HOURS * 3600e3).unref();
  // point de restauration horaire s'il y a eu des opérations (en plus de celui toutes les 200 opérations)
  setInterval(() => { if (VERSION !== lastSnapshotV && Date.now() - lastSnapshotTs > 3600e3) snapshotNow('Automatique (horaire)').catch(e => log('Point de restauration en échec :', e.message)); }, 600e3).unref();

  server.listen(PORT, HOST, () => {
    /* sauvegarde et point de restauration de démarrage : faits seulement une fois le port obtenu,
       pour qu'une seconde instance lancée par erreur n'écrive rien avant d'échouer */
    const v = VERSION; backupNow('demarrage').then(() => { lastBackupV = v; }).catch(e => log('Sauvegarde de démarrage en échec :', e.message));
    snapshotNow('Démarrage du serveur').catch(e => log('Point de restauration en échec :', e.message));
    log(`BBL Energy — serveur démarré sur http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} · base ${safeDb(DATABASE_URL)}${process.env.DB_SCHEMA ? ' (schéma ' + process.env.DB_SCHEMA + ')' : ''} · version des données ${VERSION}${STATE.demo ? ' · DONNÉES DE DÉMONSTRATION' : ''}`);
  });
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; log('Arrêt du serveur…'); server.close();
    try { await backupNow('arret'); } catch (e) { } try { await db.close(); } catch (e) { } process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
main().catch(e => { console.error('Démarrage impossible : ' + (e.stack || e.message)); process.exit(1); });
