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
   - Navigateurs synchronisés par différences (server/sync.js) : seules les lignes modifiées depuis leur version.
   - Chaque opération est journalisée (compte, IP, date, résultat) ; points de restauration et sauvegardes compressées.

   Commandes :
     node server/server.js --init [--demo] [--admin <identifiant>] [--force]   création de la base
     node server/server.js                                                     démarrage
     node server/server.js --reset-password <identifiant>                      nouveau mot de passe provisoire
     node server/server.js --restaurer-complet <fichier.json.gz> [--force]     restauration d'une copie intégrale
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
const RPT = require('./reports.js');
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
const ROLES = ['manager', 'dg', 'daf', 'rcom', 'gsenior', 'gest', 'commercial', 'distributeur', 'partenaire', 'pdv', 'cdi'];
const STAFF_ROLE = { dg: 'DG', daf: 'DAF', rcom: 'RCOM', gsenior: 'GSEN', gest: 'GEST' }; // rôle de compte → fiche utilisateur de l'état métier
const args = process.argv.slice(2), flag = n => args.includes(n), opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const log = (...a) => console.log(new Date().toISOString(), ...a);
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip), scryptAsync = promisify(crypto.scrypt);
const biz = m => { const e = new Error(m); e.biz = true; return e; };
const safeDb = u => String(u).replace(/\/\/([^:@/]+):[^@/]*@/, '//$1:***@');

/* ---------- Garde-fous de démarrage (avant tout accès à la base) ---------- */
const APP_ENV = process.env.APP_ENV === 'recette' ? 'recette' : 'production'; // « recette » : bandeau visible et données fictives possibles au 1er démarrage
// stockage temporaire DÉCLARÉ (STORAGE_MODE=temporaire : base de recette qui peut être effacée) ; les données sont sinon dans PostgreSQL, persistantes
const EPHEMERAL = process.env.STORAGE_MODE === 'temporaire';
if (EPHEMERAL && APP_ENV === 'production' && process.env.ALLOW_EPHEMERAL_STORAGE !== '1') { console.error('Démarrage refusé : stockage temporaire déclaré en production. Utilisez une base PostgreSQL permanente (DATABASE_URL) et un disque persistant pour les sauvegardes (DATA_DIR=/var/data).'); process.exit(1); }
/* Garde-fou disque (sauvegardes) : chez un hébergeur (Render) ou si REQUIRE_PERSISTENT_DISK=1, DATA_DIR doit être un dossier DÉJÀ monté.
   Sans cette vérification, une erreur de chemin ou un disque absent ferait écrire les sauvegardes et copies intégrales sur le stockage
   temporaire : elles seraient effacées au premier redémarrage alors que tout semblerait sauvegardé. La recette gratuite déclarée
   (STORAGE_MODE=temporaire) n'est pas concernée. */
if ((process.env.RENDER || process.env.REQUIRE_PERSISTENT_DISK === '1') && !EPHEMERAL && process.env.ALLOW_EPHEMERAL_STORAGE !== '1' && !flag('--init')) {
  if (!process.env.DATA_DIR && APP_ENV === 'production') { console.error('Démarrage refusé : stockage non persistant pour les sauvegardes. Ajoutez un disque persistant monté sur /var/data et la variable DATA_DIR=/var/data, puis redéployez. Aucune donnée n’a été créée ni modifiée.'); process.exit(1); }
  if (process.env.DATA_DIR && !fs.existsSync(DATA_DIR)) { console.error('ARRÊT DE SÉCURITÉ : aucun disque persistant monté sur ' + DATA_DIR + '.\n' +
    'Ajoutez un disque persistant monté sur ce chemin (Render : onglet « Disks », Mount Path /var/data) avec DATA_DIR=/var/data, puis redéployez. Aucune donnée n’a été créée ni modifiée.'); process.exit(1); }
}
/* Garde-fou base de données : chez un hébergeur (Render) ou si REQUIRE_DATABASE_URL=1, la base doit être désignée explicitement (DATABASE_URL).
   Sans cette vérification, le serveur chercherait une base locale inexistante chez l'hébergeur. */
if ((process.env.RENDER || process.env.REQUIRE_DATABASE_URL === '1') && !process.env.DATABASE_URL) {
  console.error('Démarrage refusé : aucune base PostgreSQL configurée. Créez une base PostgreSQL chez l’hébergeur (Render : « New › PostgreSQL ») et renseignez la variable DATABASE_URL (Internal Database URL), puis redéployez. Aucune donnée n’a été créée ni modifiée.');
  process.exit(1);
}

const db = createDb({ url: DATABASE_URL, schema: process.env.DB_SCHEMA || null });
const store = createStore();

/* ---------- Mots de passe (scrypt asynchrone : ne bloque pas les autres utilisateurs) ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scrypt = async (pw, salt) => (await scryptAsync(String(pw), salt, 64, SCRYPT)).toString('hex');
const samePw = async (pw, salt, hash) => { const a = Buffer.from(await scrypt(pw, salt), 'hex'), b = Buffer.from(hash, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const newPassword = () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const b = crypto.randomBytes(12); for (let i = 0; i < 12; i++) s += A[b[i] % A.length]; return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8); };
async function setPassword(id, pw, mustChange) { const salt = crypto.randomBytes(16).toString('hex'); await db.q('UPDATE users SET salt=$1, hash=$2, must_change=$3 WHERE id=$4', [salt, await scrypt(pw, salt), !!mustChange, id]); await revokeDevices(id, 'mot de passe changé ou réinitialisé'); }
const likeEsc = s => s.replace(/[\\%_]/g, '\\$&');
/* appareils de confiance d'un compte (limitation des connexions) : révoqués à chaque changement ou réinitialisation de mot de passe et à la
   désactivation du compte — un appareil qui aurait servi à une connexion frauduleuse perd immédiatement ce statut */
async function revokeDevices(userId, why) { const u = await db.one('SELECT login FROM users WHERE id=$1', [userId]); if (!u) return;
  const n = (await db.q("DELETE FROM login_fail WHERE k LIKE $1 ESCAPE '\\' OR k LIKE $2 ESCAPE '\\'", ['dev:' + likeEsc(u.login) + '|%', 'pd:' + likeEsc(u.login) + '|%'])).rowCount;
  if (n) log('Appareils de confiance révoqués', u.login, '(' + why + ')'); }
async function checkLogin(login, role) {
  login = String(login || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(login)) throw biz('Identifiant invalide (3 à 40 caractères : lettres, chiffres, point, tiret).');
  if (!ROLES.includes(role)) throw biz('Profil invalide.');
  if (await db.one('SELECT 1 FROM users WHERE login=$1', [login])) throw biz('Cet identifiant existe déjà.');
  return login;
}
async function createUser(login, display, role, ref) {
  login = await checkLogin(login, role);
  const pw = newPassword(), salt = crypto.randomBytes(16).toString('hex');
  const r = await db.one('INSERT INTO users(login,display,role,ref,salt,hash,active,must_change,created) VALUES($1,$2,$3,$4,$5,$6,TRUE,TRUE,$7) RETURNING id',
    [login, String(display || login).slice(0, 60), role, String(ref), salt, await scrypt(pw, salt), Date.now()]);
  return { id: r.id, login, password: pw };
}

/* ---------- État métier (source de vérité : PostgreSQL ; copie de travail en mémoire) ---------- */
let STATE = null, VERSION = 0, lastSnapshotV = -1, lastSnapshotTs = 0;
let MIGRATION = null; // migration des données en attente d'enregistrement (faite une fois le port obtenu, après sauvegarde intégrale)
const SYNC = createSync(store, E, { version: () => VERSION, maxLog: 2000 });
const actorOf = u => ({ role: u.role, ref: u.ref });
/* une seule opération à la fois : le moteur est synchrone, l'écriture en base ne l'est pas */
let chain = Promise.resolve();
const serial = fn => { const p = chain.then(fn); chain = p.catch(() => { }); return p; };
const settled = () => chain; // les lectures attendent la fin de l'écriture en cours (jamais de donnée non validée)

async function loadState() {
  const r = await db.loadState(); if (!r) return false;
  const st = store.load(r.layout, r.docs, r.rows); store.setNextKey(r.nextKey);
  const before = st.schema || 0, raw = before < E.SCHEMA ? JSON.stringify(st) : null, up0 = st.upgradedAt;
  const m = E.migrate(st); if (!m) { console.error('État illisible : migration impossible. Aucune donnée modifiée.'); process.exit(1); }
  if (raw || m !== st) MIGRATION = { raw, state: m, from: before }; // enregistrée au démarrage (startupBackup), après sauvegarde
  else st.upgradedAt = up0; // aucune migration : l'état en mémoire reste identique à la base
  STATE = m === st ? st : m; VERSION = r.version; E.bindState(STATE); SYNC.recordFull(VERSION); return true;
}
async function persistFull(st, version, journal) {
  const ch = store.adopt(st);
  await db.writeChanges(ch, version, store.nextKey, journal ? { userId: journal.userId || null, login: journal.login || 'système', cmd: journal.cmd, payload: journal.payload || null, ip: journal.ip || null } : null);
  STATE = store.root; VERSION = version; E.bindState(STATE); SYNC.recordFull(version);
}
async function snapshot(reason, data) {
  data = data || await gzip(JSON.stringify(STATE));
  await db.q('INSERT INTO snapshots(version,ts,reason,data) VALUES($1,$2,$3,$4) ON CONFLICT (version) DO UPDATE SET ts=excluded.ts, reason=excluded.reason, data=excluded.data', [VERSION, Date.now(), reason, data]);
  const keep = await db.one('SELECT version FROM snapshots ORDER BY version DESC LIMIT 1 OFFSET 60'); if (keep) await db.q('DELETE FROM snapshots WHERE version<=$1', [keep.version]);
  lastSnapshotV = VERSION; lastSnapshotTs = Date.now();
}
const logFailure = (user, cmd, payload, err, ip) => db.q('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES($1,$2,$3,$4,$5,$6,FALSE,$7,$8)',
  [VERSION, Date.now(), user ? user.id : null, user ? user.login : null, cmd, payload ? JSON.stringify(payload).slice(0, 2000) : null, String(err).slice(0, 500), ip || null]).catch(e => log('Journal en échec :', e.message));
const scrub = p => { if (!p || typeof p !== 'object') return p; const c = Object.assign({}, p); delete c.photoData; delete c.depPhotoData; return c; };

/* exécution atomique : le moteur travaille sur un proxy qui trace les changements ; seules les lignes touchées sont écrites */
function execute(user, cmd, payload, ip, withView) {
  return serial(async () => {
    const P = store.begin(); E.bindState(P); E.setTxHook(store);
    let result;
    // planificateur (profil « system ») : jamais attribuable à un compte
    const actor = user.id ? { role: user.role, ref: user.ref, name: user.display, login: user.login } : { role: user.role, ref: user.ref, name: user.display };
    try { result = E.runCommand(cmd, payload, actor); }
    catch (e) { store.rollback(); throw e; }
    finally { E.setTxHook(null); E.bindState(STATE); }
    if (result && result.dup) store.rollback(); // retransmission : rien n'est réécrit
    else {
      const ch = store.commit();
      try {
        await db.writeChanges(ch, VERSION + 1, store.nextKey, { userId: user.id || null, login: user.id ? user.login : 'système', cmd, payload: payload ? JSON.stringify(scrub(payload)).slice(0, 4000) : null, ip: ip || null });
      } catch (e) { // la mémoire contient des changements non enregistrés : on recharge l'état validé
        log('ERREUR base de données pendant', cmd, '— rechargement de l’état :', e.message);
        try { await loadState(); } catch (x) { log('Rechargement impossible :', x.message); process.exit(1); }
        throw e;
      }
      VERSION += 1; SYNC.record(VERSION, ch);
      if (VERSION % 200 === 0) snapshot('Automatique (toutes les 200 opérations)').catch(e => log('Point de restauration en échec :', e.message));
    }
    // la vue renvoyée est calculée sous le même verrou : elle contient cette opération et aucune opération non validée ;
    // si le navigateur indique sa version, seules les différences lui sont envoyées
    if (!withView) return result;
    const body = (withView.since && SYNC.deltaJSON(withView.since, actorOf(withView.user), withView.scope)) || viewJSON(withView.user);
    return '{"result":' + JSON.stringify(result) + ',' + body.slice(1);
  });
}
/* exécution par le serveur lui-même (planificateur) : profil « system », jamais attribuable à un compte */
const SYSTEM = { id: null, role: 'system', ref: 'system', display: 'Planificateur', login: 'système' };
const systemExec = (cmd, payload) => execute(SYSTEM, cmd, payload, null);
/* vue complète (avec clés et rangs des lignes) : mise en cache par version pour le manager, calculée à la demande sinon */
const viewJSON = user => SYNC.fullJSON(actorOf(user));

/* ---------- Sauvegardes (DATA_DIR/backups) : état métier (.json.gz) et copie intégrale de la base (bbl-complet-*.json.gz) ---------- */
const BK_DIR = path.join(DATA_DIR, 'backups');
async function exportPayload(withSecrets) {
  const cols = withSecrets ? '*' : 'id, login, display, role, ref, active, created, last_login';
  return { app: 'bbl-energy', format: 1, exported: new Date().toISOString(), version: VERSION, state: STATE, users: await db.all('SELECT ' + cols + ' FROM users ORDER BY id') };
}
async function fileBackup(tag, withSecrets) {
  fs.mkdirSync(BK_DIR, { recursive: true });
  const name = 'bbl-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '-v' + VERSION + (tag ? '-' + tag : '') + '.json.gz';
  fs.writeFileSync(path.join(BK_DIR, name), await gzip(JSON.stringify(await exportPayload(withSecrets))), { mode: 0o600 });
  const files = fs.readdirSync(BK_DIR).filter(f => /^bbl-\d.*\.json\.gz$/.test(f)).sort(); while (files.length > BACKUP_KEEP) fs.unlinkSync(path.join(BK_DIR, files.shift()));
  return name;
}
/* copie intégrale quotidienne de la base (photos, preuves, rapports, comptes, journal compris) — restauration : --restaurer-complet <fichier> */
const DB_KEEP = +process.env.DB_BACKUP_KEEP || 7;
async function dbBackup(tag) {
  fs.mkdirSync(BK_DIR, { recursive: true });
  const name = 'bbl-complet-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + (tag ? '-' + tag : '') + '.json.gz';
  fs.writeFileSync(path.join(BK_DIR, name), await gzip(JSON.stringify(await db.exportAll())), { mode: 0o600 });
  const files = fs.readdirSync(BK_DIR).filter(f => /^bbl-complet-.*\.json\.gz$/.test(f)).sort(); while (files.length > DB_KEEP) fs.unlinkSync(path.join(BK_DIR, files.shift()));
  return name;
}
const backupNow = (tag, withSecrets) => serial(() => fileBackup(tag, withSecrets));
const snapshotNow = reason => serial(() => snapshot(reason));
const dbBackupNow = tag => serial(() => dbBackup(tag));
const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');
const dbBackupList = () => { try { return fs.readdirSync(BK_DIR).filter(f => /^bbl-complet-.*\.json\.gz$/.test(f)).sort().reverse(); } catch (e) { return []; } };
const dailyDb = () => { if (!dbBackupList().some(f => f.startsWith('bbl-complet-' + today()))) dbBackupNow('quotidienne').then(n => log('Copie intégrale de la base :', n)).catch(e => log('Copie intégrale en échec :', e.message)); };
/* Sauvegarde, migration et point de restauration de démarrage : faits seulement une fois le port obtenu (voir server.listen),
   pour qu'une seconde instance lancée par erreur sur la même base n'y écrive rien avant d'échouer (correction du 26/11/2026).
   Les requêtes attendent la fin de la migration (verrou d'écriture). */
let lastBackupV = -1;
function startupBackup() {
  if (MIGRATION) { const mg = MIGRATION; MIGRATION = null;
    serial(async () => { // migration des données : sauvegarde intégrale AVANT écriture, puis enregistrement de l'état migré (réversible : ajouts uniquement)
      const name = 'bbl-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '-v' + VERSION + '-avant-migration-schema' + E.SCHEMA + '.json.gz';
      fs.mkdirSync(BK_DIR, { recursive: true });
      if (mg.raw) { fs.writeFileSync(path.join(BK_DIR, name), await gzip('{"app":"bbl-energy","format":1,"exported":' + JSON.stringify(new Date().toISOString()) + ',"version":' + VERSION + ',"state":' + mg.raw + ',"users":' + JSON.stringify(await db.all('SELECT id, login, display, role, ref, active, created, last_login FROM users')) + '}'), { mode: 0o600 });
        await snapshot('Avant migration des données (schéma ' + E.SCHEMA + ')', await gzip(mg.raw)); }
      await persistFull(mg.state, VERSION + 1, { cmd: 'migration-schema-' + E.SCHEMA });
      log('Migration des données vers le schéma ' + E.SCHEMA + ' effectuée' + (mg.raw ? ' (sauvegarde préalable : ' + name + ')' : ''));
    }).catch(e => { log('Migration en échec :', e.message); process.exit(1); });
  }
  const v = VERSION; backupNow('demarrage').then(() => { lastBackupV = v; }).catch(e => log('Sauvegarde de démarrage en échec :', e.message));
  dailyDb(); setInterval(dailyDb, 3600e3).unref();
  snapshotNow('Démarrage du serveur').catch(e => log('Point de restauration en échec :', e.message));
}

/* ---------- Sessions ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
// lecture des cookies qui n'échoue jamais : une valeur mal encodée (cookie posé par un autre outil sur le domaine) est ignorée
const safeDecode = v => { try { return decodeURIComponent(v); } catch (e) { return null; } };
const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(p => [p[0], safeDecode(p.slice(1).join('='))]).filter(p => p[1] !== null));
/* ---------- Adresse du client (méthode qui échoue de manière sécurisée) ----------
   Sur Render, le trafic public traverse Cloudflare puis le répartiteur de Render ; Cloudflare AJOUTE son entrée à X-Forwarded-For sans
   effacer celle que le client a pu envoyer, et le nombre exact de proxys n'est pas documenté. Aucune position de l'en-tête n'est donc
   retenue par défaut. L'adresse n'est considérée comme FIABLE que si sa source est configurée explicitement :
   - sans TRUST_PROXY : adresse de la connexion (serveur exposé directement) ;
   - CLIENT_IP_HEADER=cf-connecting-ip : en-tête posé par Cloudflare (Cloudflare refuse les requêtes publiques qui l'envoient déjà) ;
   - TRUSTED_PROXY_HOPS=n : n-ième entrée en partant de la droite de X-Forwarded-For, à condition que l'en-tête en compte au moins n.
   Dans tous les autres cas (TRUST_PROXY sans source configurée, en-tête absent, incomplet ou illisible) l'adresse est « non vérifiée » :
   la limitation des connexions ne s'appuie alors sur AUCUNE adresse (pas de regroupement par adresse, pas de détection d'attaque
   répartie, donc jamais de blocage), seulement sur le compte et sur l'appareil de confiance — jamais une valeur que le client a pu fabriquer. */
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;
const IP_HEADER = String(process.env.CLIENT_IP_HEADER || '').trim().toLowerCase();
const HOPS = process.env.TRUSTED_PROXY_HOPS != null && process.env.TRUSTED_PROXY_HOPS !== '' ? Math.floor(+process.env.TRUSTED_PROXY_HOPS) : 0;
if (IP_HEADER && !/^(cf-connecting-ip|true-client-ip|x-real-ip)$/.test(IP_HEADER)) { console.error('CLIENT_IP_HEADER non pris en charge : ' + IP_HEADER + ' (valeurs : cf-connecting-ip, true-client-ip, x-real-ip).'); process.exit(1); }
if (process.env.TRUSTED_PROXY_HOPS && !(HOPS >= 1 && HOPS <= 5)) { console.error('TRUSTED_PROXY_HOPS doit être un entier de 1 à 5.'); process.exit(1); }
if (IP_HEADER && HOPS) { console.error('CLIENT_IP_HEADER et TRUSTED_PROXY_HOPS sont définis ensemble : choisissez une seule source pour l’adresse du client.'); process.exit(1); }
function clientAddr(req) { const sock = req.socket.remoteAddress || '';
  if (!TRUST_PROXY) return { ip: sock, ok: true, via: 'connexion directe' };
  if (IP_HEADER) { const h = String(req.headers[IP_HEADER] || '').trim(); return IP_RE.test(h) ? { ip: h, ok: true, via: IP_HEADER } : { ip: null, ok: false, via: IP_HEADER + ' absent ou illisible' }; }
  if (HOPS) { const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); const v = xff.length >= HOPS ? xff[xff.length - HOPS] : '';
    return IP_RE.test(v) ? { ip: v, ok: true, via: 'x-forwarded-for, ' + HOPS + ' proxy(s) de confiance' } : { ip: null, ok: false, via: 'x-forwarded-for incomplet (' + xff.length + ' entrée(s) pour ' + HOPS + ' proxy(s))' }; }
  return { ip: null, ok: false, via: 'source de l’adresse non configurée (CLIENT_IP_HEADER ou TRUSTED_PROXY_HOPS)' }; }
let PROXY_DIAG = 0;
/* diagnostic, sur les requêtes de CONNEXION uniquement (au plus une ligne toutes les 10 minutes) : vérifier sur l'hébergeur la source
   retenue ; les en-têtes fournis par le client ne sont pas recopiés, seulement comptés */
function proxyDiag(req, a) { if (!TRUST_PROXY || Date.now() - PROXY_DIAG < 10 * 60e3) return; PROXY_DIAG = Date.now(); const xn = String(req.headers['x-forwarded-for'] || '').split(',').filter(s => s.trim()).length;
  log('Proxy : adresse ' + (a.ok ? 'retenue ' + a.ip + ' (' + a.via + ')' : 'NON VÉRIFIÉE — ' + a.via + ' : limitation par compte et appareil uniquement') + ' · X-Forwarded-For ' + xn + ' entrée(s) · CF-Connecting-IP ' + (req.headers['cf-connecting-ip'] ? 'présent' : 'absent') + ' · connexion depuis ' + (req.socket.remoteAddress || '?')); }
const clientIp = req => { const a = clientAddr(req); return a.ok ? a.ip : 'non-verifiee'; };
const isSecure = req => process.env.FORCE_SECURE_COOKIE === '1' || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || !!req.socket.encrypted;
async function sessionUser(req) {
  const tok = cookies(req).bbl_sid; if (!tok || tok.length > 100) return null;
  const s = await db.one('SELECT s.token, s.expires, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1', [sha(tok)]);
  if (!s || s.expires < Date.now() || !s.active) { if (s) await db.q('DELETE FROM sessions WHERE token=$1', [s.token]); return null; }
  if (s.expires - Date.now() < SESSION_MS / 2) await db.q('UPDATE sessions SET expires=$1 WHERE token=$2', [Date.now() + SESSION_MS, s.token]); // session glissante
  return s;
}
const pubUser = u => ({ login: u.login, name: u.display, role: u.role, ref: u.ref, mustChange: !!u.must_change });
/* ---------- Limitation des tentatives de connexion (correctif du 03/12/2026) ----------
   La table login_fail reçoit plusieurs familles de clés (même format k / ts). Fenêtre de 15 minutes.
   Aucun échec d'un AUTRE utilisateur ne peut refuser un bon mot de passe ; seuls des RALENTISSEMENTS s'appliquent,
   sauf attaque répartie caractérisée, et même alors un APPAREIL DE CONFIANCE du titulaire reste accepté. La confiance est liée à
   l'appareil (jeton aléatoire impossible à fabriquer), jamais à une adresse IP.
   1. Couple compte + adresse : au-delà de LOGIN_PAIR_SLOW (8) échecs, les tentatives de CE couple sont ralenties progressivement
      (2 s, doublé tous les 4 échecs, 30 s au plus). Le compte n'est pas bloqué ; le titulaire n'est pas gêné depuis une autre adresse.
   2. Compte, depuis plusieurs adresses (ou adresse non vérifiée) : au-delà de LOGIN_ACCT_SLOW (8) échecs, le compte est ralenti
      progressivement (1 s, doublé tous les 8 échecs, 30 s au plus), sauf depuis un appareil de confiance.
   3. Attaque répartie caractérisée : au moins LOGIN_ATTACK_FAILS (40) échecs venant d'au moins LOGIN_ATTACK_IPS (5) adresses VÉRIFIÉES
      différentes en 15 minutes : le compte est protégé (refus) sauf depuis un appareil de confiance, jusqu'à retomber sous ces seuils.
      Si l'adresse n'est pas vérifiable, aucune attaque répartie ne peut être caractérisée : jamais de blocage, seulement des ralentissements.
   4. Adresse vérifiée : au-delà de LOGIN_IP_SLOW (20) échecs, elle est ralentie (3 s, une tentative à la fois) mais JAMAIS bloquée.
   Accès simultanés : les tentatives sur un même compte sont traitées une à une (file par compte), celles d'une adresse ralentie aussi ;
   seules des files anormalement longues (attaque) sont refusées, jamais depuis un appareil de confiance. Le comptage et l'enregistrement
   d'un échec ne sont jamais entrelacés avec une autre tentative sur le même compte (verrou par compte, appareils de confiance compris).
   Une connexion réussie efface les échecs du couple compte + adresse et de l'appareil. Chaque ralentissement, blocage, fin de
   ralentissement et déblocage est écrit au journal du serveur (identifiant, adresse, compteurs), jamais un mot de passe.
   Compteurs et appareils de confiance sont en base (conservés au redémarrage) ; files d'attente en mémoire (instance unique). */
const envN = (k, d) => process.env[k] != null && process.env[k] !== '' ? +process.env[k] : d;
const LOGIN_WINDOW = envN('LOGIN_WINDOW_MS', 15 * 60e3), TRUST_MS = envN('LOGIN_TRUST_MS', 30 * 864e5);
const PAIR_SLOW = envN('LOGIN_PAIR_SLOW', 8), ACCT_SLOW = envN('LOGIN_ACCT_SLOW', 8), ATTACK_FAILS = envN('LOGIN_ATTACK_FAILS', 40), ATTACK_IPS = envN('LOGIN_ATTACK_IPS', 5);
const IP_SLOW = envN('LOGIN_IP_SLOW', 20), IP_DELAY = envN('LOGIN_IP_DELAY_MS', 3000), DELAY_UNIT = envN('LOGIN_DELAY_UNIT_MS', 1000), DELAY_MAX = envN('LOGIN_DELAY_MAX_MS', 30000);
const IP_QUEUE = envN('LOGIN_IP_QUEUE', 50), ACCT_QUEUE = envN('LOGIN_ACCT_QUEUE', 20);
const logSafe = s => String(s || '').replace(/[^\w.@-]/g, '?').slice(0, 60); // identifiant saisi : aucun caractère de contrôle dans le journal
const failCount = async k => (await db.one('SELECT COUNT(*) n FROM login_fail WHERE k=$1 AND ts>=$2', [k, Date.now() - LOGIN_WINDOW])).n;
// adresses distinctes VÉRIFIÉES ayant échoué sur ce compte (les tentatives à adresse non vérifiée sont regroupées sous « ? » et ne comptent pas)
const failIps = async login => (await db.one("SELECT COUNT(DISTINCT k) n FROM login_fail WHERE k LIKE $1 ESCAPE '\\' AND k NOT LIKE $2 ESCAPE '\\' AND ts>=$3", ['p:' + likeEsc(login) + '|%', 'p:' + likeEsc(login) + '|?', Date.now() - LOGIN_WINDOW])).n;
/* appareil de confiance : jeton aléatoire de 256 bits remis dans un cookie HttpOnly après une connexion réussie ; seule son empreinte est
   conservée. Valable TRUST_DAYS jours après la dernière connexion réussie avec ce jeton, pour CE compte uniquement ; révoqué au changement
   ou à la réinitialisation du mot de passe et à la désactivation du compte ; perd ce statut après PAIR_SLOW échecs depuis cet appareil. */
const DEV_RE = /^[A-Za-z0-9_-]{43}$/;
const devHashOf = req => { const t = cookies(req).bbl_dev; return t && DEV_RE.test(t) ? sha(t) : null; };
const deviceKnown = async (login, dh) => !!dh && !!(await db.one('SELECT 1 FROM login_fail WHERE k=$1 AND ts>=$2', ['dev:' + login + '|' + dh, Date.now() - TRUST_MS]));
async function loginCounters(login, ipKey, dh) { const P = await failCount('p:' + login + '|' + (ipKey || '?')), A = await failCount('u:' + login), D = await failIps(login), I = ipKey ? await failCount('ip:' + ipKey) : 0;
  const trusted = (await deviceKnown(login, dh)) && (await failCount('pd:' + login + '|' + dh)) < PAIR_SLOW;
  return { P, A, D, I, trusted, attack: A >= ATTACK_FAILS && D >= ATTACK_IPS, pairSlow: P >= PAIR_SLOW, acctSlow: A >= ACCT_SLOW && (D >= 2 || !ipKey), ipSlow: I >= IP_SLOW }; }
const progressive = (n, base, step, unit) => Math.min(DELAY_MAX, unit * base * Math.pow(2, Math.floor(Math.max(0, n) / step)));
/* files d'attente : une tentative à la fois par clé (compte, adresse ralentie) */
const QUEUES = new Map();
async function turn(key, cap) { const q = QUEUES.get(key) || { n: 0, tail: Promise.resolve() }; if (q.n >= cap) return null;
  q.n++; QUEUES.set(key, q); let release; const mine = new Promise(r => { release = r; }); const prev = q.tail; q.tail = prev.then(() => mine); await prev;
  return () => { release(); q.n--; if (q.n === 0 && QUEUES.get(key) === q) QUEUES.delete(key); }; }
/* états de protection en cours (pour journaliser leur début et leur fin, une seule fois) */
const LIMITS = new Map(), LOAD_ERR = new Map();
function limitOn(key, text) { if (LIMITS.has(key) || LIMITS.size > 20000) return; LIMITS.set(key, Date.now()); log(text); }
function limitOff(key, text) { if (!LIMITS.has(key)) return; LIMITS.delete(key); log(text); }
let SWEEPING = false;
setInterval(async () => { // fin des ralentissements et déblocages : constatés dès que les compteurs repassent sous les seuils
  if (SWEEPING) return; SWEEPING = true;
  try { for (const key of [...LIMITS.keys()]) { const [kind, a, b] = key.split('\u0001'); let still;
      if (kind === 'pair') still = await failCount('p:' + a + '|' + b) >= PAIR_SLOW; else if (kind === 'ip') still = await failCount('ip:' + a) >= IP_SLOW;
      else { const A = await failCount('u:' + a), D = await failIps(a); // même condition que loginCounters : plusieurs adresses vérifiées, ou tentatives à adresse non vérifiée
        still = kind === 'attack' ? A >= ATTACK_FAILS && D >= ATTACK_IPS : A >= ACCT_SLOW && (D >= 2 || await failCount('p:' + a + '|?') > 0); }
      if (!still) limitOff(key, { pair: 'Fin de ralentissement ' + logSafe(a) + ' depuis ' + (b === '?' ? 'adresse non vérifiée' : b), ip: 'Fin de ralentissement de l’adresse ' + a, acct: 'Fin de ralentissement du compte ' + logSafe(a), attack: 'Déblocage du compte ' + logSafe(a) + ' (attaque répartie terminée)' }[kind]); }
    await db.q("DELETE FROM login_fail WHERE ts<$1 AND k NOT LIKE 'dev:%'", [Date.now() - LOGIN_WINDOW]); await db.q("DELETE FROM login_fail WHERE ts<$1 AND k LIKE 'dev:%'", [Date.now() - TRUST_MS]);
  } catch (e) { log('Limitation des connexions :', e.message); } finally { SWEEPING = false; } }, +process.env.LOGIN_SWEEP_MS || 60e3).unref();
const K = (...p) => p.join('\u0001');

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
function refLabel(role, ref) { E.bindState(STATE); const S = STATE; const z = x => x && x.zone ? ' · zone : ' + x.zone : '';
  if (role === 'manager') return 'National';
  if (role === 'gest') { const u = S.users.find(x => x.id === ref); const p = u && (S.portfolios || []).find(x => x.id === u.pf); return u ? u.name + ' · portefeuille ' + (p ? p.name : 'non attribué') + z(u) : '⚠ introuvable'; }
  if (STAFF_ROLE[role]) { const u = S.users.find(x => x.id === ref); return 'National' + z(u); }
  if (role === 'commercial') { const u = S.users.find(x => x.id === ref); if (!u) return '⚠ introuvable'; const n = S.orgs.filter(o => o.com === u.id).length; return (u.city || '') + z(u) + ' · ' + n + ' structure(s) supervisée(s)' + (u.status === 'inactif' ? ' · fiche archivée' : ''); }
  if (role === 'cdi') { const u = S.users.find(x => x.id === ref); return u ? u.name + ' · ' + ((S.orgs.find(o => o.id === u.org) || {}).name || u.org) : '⚠ introuvable'; }
  if (role === 'pdv') { const p = S.pdvs.find(x => x.id === ref); return p ? p.name + ' · ' + p.code : '⚠ introuvable'; }
  const o = S.orgs.find(x => x.id === ref); if (!o) return '⚠ introuvable';
  const c = S.users.find(u => u.id === o.com); const pf = (S.portfolios || []).find(p => p.id === o.pf); const gs = S.users.filter(u => u.role === 'GEST' && u.status !== 'inactif' && o.pf && u.pf === o.pf).map(u => u.name);
  return o.name + z(o) + ' · commercial BBL : ' + (c ? c.name : '⚠ aucun') + ' · gestionnaire : ' + (gs.length ? gs.join(', ') : '⚠ aucun') + (pf ? ' (' + pf.name + ')' : ''); }
/* fiche de chaque compte, pour la fiche détaillée du DCM (consultation et modification) */
function ficheOf(role, ref) { const S = STATE; const u = S.users.find(x => x.id === ref); if (u) return { kind: 'user', id: u.id, name: u.name, zone: u.zone || '', phone: u.phone || '', city: u.city || '', pf: u.pf || null, status: u.status || 'actif' };
  const o = S.orgs.find(x => x.id === ref); if (o) return { kind: 'org', id: o.id, name: o.name, zone: o.zone || '', phone: o.phone || '', city: o.city || '', com: o.com || null, pf: o.pf || null, partner: o.partner || null, type: o.type };
  const p = S.pdvs.find(x => x.id === ref); if (p) return { kind: 'pdv', id: p.id, name: p.name, city: p.city, phone: p.phone, code: p.code }; return null; }
function refExists(role, ref) { const S = STATE; if (role === 'manager') return S.users.some(u => u.id === ref && u.role === 'MGR');
  if (STAFF_ROLE[role]) return S.users.some(u => u.id === ref && u.role === STAFF_ROLE[role]); if (role === 'commercial') return S.users.some(u => u.id === ref && u.role === 'COM'); if (role === 'cdi') return S.users.some(u => u.id === ref && u.role === 'CDI');
  if (role === 'pdv') return S.pdvs.some(p => p.id === ref); const o = S.orgs.find(x => x.id === ref); return !!o && o.type === (role === 'distributeur' ? 'Distributeur' : 'Partenaire'); }
const usersList = async () => (await db.all('SELECT id, login, display, role, ref, active, last_login FROM users ORDER BY role, display')).map(u => ({ id: u.id, login: u.login, display: u.display, role: u.role, ref: u.ref, active: !!u.active, lastLogin: u.last_login, refLabel: refLabel(u.role, u.ref), fiche: ficheOf(u.role, u.ref) }));

/* ---------- Journal des accès refusés et des changements d'habilitation (table « commands », non modifiable depuis l'application) ---------- */
function denied(user, what, ip, why) {
  db.q('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES($1,$2,$3,$4,$5,$6,FALSE,$7,$8)', [VERSION, Date.now(), user ? user.id : null, user ? user.login : null, 'ACCES REFUSE', String(what).slice(0, 300), String(why || 'non autorisé').slice(0, 300), ip || null]).catch(() => { });
  log('Accès refusé', user ? user.login : '?', what, why || '');
}
async function habLog(user, what, ip) { await db.q('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) VALUES($1,$2,$3,$4,$5,$6,TRUE,NULL,$7)', [VERSION, Date.now(), user ? user.id : null, user ? user.login : 'système', 'HABILITATION', String(what).slice(0, 1000), ip || null]); log('Habilitation :', what, 'par', user ? user.login : 'système'); }

/* ---------- Portefeuilles : consultation et exports contrôlés par le serveur (gestionnaires) ----------
   Les droits sont calculés à partir de la session (compte en base) et des rattachements de l'état métier ;
   aucun identifiant de rôle, de portefeuille ou d'utilisateur fourni par le navigateur n'est pris en compte. */
function portfolioApi(req, res, user, rest, ip) {
  E.bindState(STATE); const a = actorOf(user);
  if (req.method !== 'GET') { denied(user, 'portfolios/' + rest + ' (' + req.method + ')', ip, 'lecture seule'); return err(req, res, 405, 'Consultation uniquement.'); }
  if (rest === '') {
    if (!['manager', 'dg', 'gsenior', 'gest'].includes(user.role)) { denied(user, 'portfolios', ip, 'profil sans portefeuille'); return err(req, res, 403, 'Accès non autorisé.'); }
    const list = (STATE.portfolios || []).filter(p => E.portfolioAllowed(a, p.id)).map(p => { const s = E.portfolioSummary(p.id); return { id: p.id, name: p.name, gest: s.gest, orgs: s.orgs.length, totals: s.totals }; });
    return send(req, res, 200, { portfolios: list, national: E.nationalAllowed(a) ? E.portfolioSummary(null).totals : null });
  }
  if (!E.portfolioAllowed(a, rest)) { denied(user, 'portfolios/' + rest, ip, 'portefeuille hors périmètre'); return err(req, res, 403, 'Portefeuille hors de votre périmètre.'); }
  return send(req, res, 200, { portfolio: E.portfolioSummary(rest) });
}
const csvCell = c => { let v = c == null ? '' : String(c); if (/^[=+\-@]/.test(v) && isNaN(Number(v))) v = "'" + v; return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function exportApi(req, res, user, rest, ip) {
  E.bindState(STATE); const a = actorOf(user); let sum, fname;
  if (rest === 'national.csv') { if (!E.nationalAllowed(a)) { denied(user, 'export/' + rest, ip, 'export national non autorisé'); return err(req, res, 403, 'Export national non autorisé pour votre profil.'); } sum = E.portfolioSummary(null); fname = 'national'; }
  else { const m = /^portefeuille-([A-Za-z0-9_-]{1,20})\.csv$/.exec(rest); if (!m || !E.portfolioAllowed(a, m[1])) { denied(user, 'export/' + rest, ip, 'portefeuille hors périmètre'); return err(req, res, 403, 'Export hors de votre périmètre.'); } sum = E.portfolioSummary(m[1]); fname = 'portefeuille_' + m[1]; }
  const pfName = id => ((STATE.portfolios || []).find(p => p.id === id) || {}).name || 'non attribué';
  const rows = [['Structure', 'Type', 'Ville', 'Portefeuille', 'Commercial BBL', 'PDV', 'CA 30 j (F)', 'Packs 30 j', 'Encaissements 30 j (F)', 'Reste à reverser (F)', 'Dont échu (F)', 'Commissions non réglées (F)', 'Commissions réglées (F)', 'Stock (packs)']]
    .concat(sum.orgs.map(o => [o.name, o.type, o.city, pfName(o.pf), o.com, o.pdvs, o.ca30, o.packs30, o.enc30, o.due, o.overdue, o.commDue, o.commPaid, o.stockPacks]))
    .concat([['TOTAL ' + sum.name, '', '', '', '', sum.totals.pdvs, sum.totals.ca30, sum.totals.packs30, sum.totals.enc30, sum.totals.due, sum.totals.overdue, sum.totals.commDue, sum.totals.commPaid, sum.totals.stockPacks]]);
  log('Export', fname, 'par', user.login);
  return send(req, res, 200, '\uFEFF' + rows.map(r => r.map(csvCell).join(';')).join('\r\n'), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="BBL_' + fname + '_' + new Date().toISOString().slice(0, 10) + '.csv"' });
}

/* ---------- Rapports intelligents (section 19, 20.08, 21.15) ---------- */
const notifKeyOfAccount = u => u.role === 'manager' ? 'mgr' : ['dg', 'daf', 'rcom', 'gsenior'].includes(u.role) ? u.role : (u.role === 'distributeur' || u.role === 'partenaire') ? 'org:' + u.ref : u.ref;
async function syncInfo() { // dernière opération acceptée par acteur terrain (couverture des données)
  const out = {};
  (await db.all('SELECT u.role, u.ref, MAX(c.ts) ts FROM commands c JOIN users u ON u.id=c.user_id WHERE c.ok GROUP BY u.id, u.role, u.ref')).forEach(r => { const k = (r.role === 'distributeur' || r.role === 'partenaire') ? 'org:' + r.ref : r.ref; out[k] = Math.max(out[k] || 0, r.ts); });
  (await db.all('SELECT role, ref, last_login FROM users WHERE last_login IS NOT NULL')).forEach(r => { const k = (r.role === 'distributeur' || r.role === 'partenaire') ? 'org:' + r.ref : r.ref; out[k] = Math.max(out[k] || 0, r.last_login); });
  const l = await db.one('SELECT MAX(ts) t FROM commands WHERE ok AND user_id IS NOT NULL');
  return { sync: out, lastData: l && l.t };
}
async function buildReport(spec, t) {
  const si = await syncInfo(); await settled(); E.bindState(STATE); const ctx = { now: t, sync: si.sync, lastData: si.lastData };
  const data = E.reportData(spec, ctx); let text = E.reportText(data);
  if (spec.type === 'daily' && spec.scope.kind !== 'rcom') { const d0 = new Date(spec.to - 1); const m0 = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), 1);
    const mtd = E.reportData(Object.assign({}, spec, { from: m0 }), ctx); data.mtd = mtd.k;
    text = text.replace('\nPLAN D’ACTION', '\nCUMUL DU MOIS (du ' + E.dfull(m0) + ' au ' + E.dfull(spec.to - 1) + ')\n• CA validé ' + mtd.k.caVal.toLocaleString('fr-FR').replace(/ | /g, ' ') + ' F' + (mtd.k.ro != null ? ' · R/O ' + String(mtd.k.ro).replace('.', ',') + ' %' : ' · R/O non calculable') + ' · ' + mtd.k.visits + ' visite(s)\n\nPLAN D’ACTION'); }
  return { data, text };
}
async function generateReport(spec, key, opts) {
  opts = opts || {}; if (await db.one('SELECT 1 FROM reports WHERE key=$1', [key])) return null; // clé unique : aucun doublon
  const t = opts.now || Date.now(); const b = await buildReport(spec, t); const w = await RPT.aiRewrite(b.text);
  const id = 'RPT-' + crypto.randomBytes(6).toString('hex').toUpperCase(); const isRcom = spec.scope.kind === 'rcom';
  const ins = await db.q('INSERT INTO reports(id,key,type,scope_kind,scope_id,period_from,period_to,generated,status,data,text_initial,text_current,actions,writer,versions,parent) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (key) DO NOTHING',
    [id, key, spec.type, spec.scope.kind, String(spec.scope.id), spec.from, spec.to, t, isRcom ? 'transmis' : 'généré', JSON.stringify(b.data), w.text, w.text, JSON.stringify(b.data.actions), w.by, '[]', opts.parent || null]);
  if (!ins.rowCount) return null; // généré entre-temps (aucun doublon)
  if (isRcom) { // la Directrice Communication reçoit directement son rapport dédié à 08h00 (21.15) ; aucun envoi aux acteurs terrain
    for (const u of await db.all("SELECT id FROM users WHERE role='rcom' AND active")) await db.q('INSERT INTO report_reads(report_id,user_id,sent,role) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, u.id, t, 'destinataire']);
    await db.q('UPDATE reports SET shared=$1, shared_by=$2 WHERE id=$3', [t, 'Planificateur', id]); }
  return id;
}
let RUNNING = false;
async function runReports(t) {
  if (RUNNING) return { skipped: true }; RUNNING = true; const made = [];
  try { await settled(); E.bindState(STATE); const eds = RPT.dueEditions(t); const scopes = RPT.scopesOf(STATE);
    for (const ed of eds) for (const sc of scopes) { const key = ed.key + '|' + sc.kind + ':' + sc.id;
      try { const id = await generateReport({ type: ed.type, from: ed.from, to: ed.to, scope: sc }, key, { now: t }); if (id) made.push({ id, key, kind: sc.kind }); }
      catch (e) { await db.q('INSERT INTO report_runs(ts,key,ok,info) VALUES($1,$2,FALSE,$3)', [Date.now(), key, String(e.message).slice(0, 300)]).catch(() => { }); log('Rapport en échec', key, e.message);
        try { await systemExec('sysNotify', { to: ['mgr'], title: 'Échec de génération d’un rapport IA', body: key + ' · nouvelle tentative automatique dans une minute' }); } catch (x) { } } }
    if (made.length) { await db.q('INSERT INTO report_runs(ts,key,ok,info) VALUES($1,$2,TRUE,$3)', [Date.now(), null, made.length + ' rapport(s)']);
      const dcm = made.filter(m => m.kind !== 'rcom').length, rc = made.length - dcm;
      await systemExec('sysNotify', { to: dcm ? ['mgr'] : [], title: 'Rapports IA disponibles', body: dcm + ' rapport(s) généré(s) à lire, modifier et valider (aucune diffusion sans votre validation)' });
      if (rc) await systemExec('sysNotify', { to: ['rcom'], title: 'Votre rapport IA visibilité est disponible', body: rc + ' rapport(s) — ' + new Date(t).toISOString().slice(0, 10) }); }
    return { made: made.length };
  } finally { RUNNING = false; }
}
/* destinataires autorisés d'un rapport : périmètre + hiérarchie automatique (19.16) ; jamais d'élargissement */
async function reportAudience(r) {
  const accounts = await db.all('SELECT id, login, display, role, ref, active FROM users WHERE active'); await settled(); E.bindState(STATE); const anomalies = [];
  let primary = [], hier = () => [];
  if (r.scope_kind === 'national') primary = accounts.filter(a => ['dg', 'daf', 'gsenior'].includes(a.role));
  else if (r.scope_kind === 'portfolio') { const gs = STATE.users.filter(u => u.role === 'GEST' && u.pf === r.scope_id && u.status !== 'inactif').map(u => u.id);
    primary = accounts.filter(a => a.role === 'gest' && gs.includes(a.ref)).concat(accounts.filter(a => a.role === 'gsenior'));
    hier = () => { if (!gs.length) anomalies.push('Aucun gestionnaire actif rattaché à ce portefeuille.'); return accounts.filter(a => a.role === 'gsenior'); }; }
  else if (r.scope_kind === 'rcom') primary = accounts.filter(a => a.role === 'rcom');
  else if (r.scope_kind === 'zone') { const coms = STATE.users.filter(u => u.role === 'COM' && u.city === r.scope_id).map(u => u.id); primary = accounts.filter(a => a.role === 'commercial' && coms.includes(a.ref)).concat(accounts.filter(a => ['dg', 'gsenior'].includes(a.role))); }
  else { const o = STATE.orgs.find(x => x.id === r.scope_id); primary = accounts.filter(a => (a.role === 'partenaire' || a.role === 'distributeur') && a.ref === r.scope_id);
    hier = () => { const h = accounts.filter(a => a.role === 'commercial' && o && a.ref === o.com); if (!o || !o.com || !h.length) anomalies.push('Commercial BBL de rattachement sans compte actif : à régulariser par le DCM.');
      const gs = o && o.pf ? STATE.users.filter(u => u.role === 'GEST' && u.pf === o.pf && u.status !== 'inactif').map(u => u.id) : []; const hg = accounts.filter(a => a.role === 'gest' && gs.includes(a.ref));
      if (!hg.length) anomalies.push('Aucun gestionnaire de rattachement actif (structure sans portefeuille ou portefeuille sans gestionnaire) : aucun accès élargi.'); return h.concat(hg); }; }
  return { primary, hierarchy: hier(), anomalies };
}
const pubReport = r => ({ id: r.id, key: r.key, type: r.type, scopeKind: r.scope_kind, scopeId: r.scope_id, from: r.period_from, to: r.period_to, generated: r.generated, status: r.status, parent: r.parent, writer: r.writer, validated: r.validated, shared: r.shared });
async function reportsApi(req, res, user, rest, ip) {
  const isDcm = user.role === 'manager';
  if (rest === '' && req.method === 'GET') {
    if (isDcm) { const list = await db.all('SELECT * FROM reports ORDER BY generated DESC, key LIMIT 600');
      const reads = new Map((await db.all('SELECT report_id, COUNT(*) n, COUNT(read) r FROM report_reads GROUP BY report_id')).map(x => [x.report_id, { n: x.n, r: x.r }]));
      return send(req, res, 200, { reports: list.map(r => Object.assign(pubReport(r), { reads: reads.get(r.id) || { n: 0, r: 0 } })) }); }
    return send(req, res, 200, { reports: (await db.all("SELECT r.*, rr.read rd, rr.sent st FROM reports r JOIN report_reads rr ON rr.report_id=r.id AND rr.user_id=$1 WHERE r.status IN ('partagé','transmis') ORDER BY r.generated DESC LIMIT 200", [user.id])).map(r => Object.assign(pubReport(r), { read: r.rd, sent: r.st })) });
  }
  if (rest === 'run' && req.method === 'POST') { if (!isDcm) { denied(user, 'reports/run', ip, 'réservé au DCM'); return err(req, res, 403, 'Réservé au DCM.'); } const b = await readBody(req, 1e4);
    const at = b.at && process.env.REPORT_TEST_CLOCK === '1' ? +new Date(b.at) : Date.now(); return send(req, res, 200, await runReports(at)); }
  const m = /^(RPT-[0-9A-F]{12})(\/recipients)?$/.exec(rest); if (!m) return err(req, res, 404, 'Rapport introuvable.');
  const r = await db.one('SELECT * FROM reports WHERE id=$1', [m[1]]); if (!r) return err(req, res, 404, 'Rapport introuvable.');
  if (!isDcm) { // destinataire : lecture seule de la version diffusée, uniquement s'il fait partie des destinataires habilités
    const rr = await db.one('SELECT * FROM report_reads WHERE report_id=$1 AND user_id=$2', [r.id, user.id]);
    if (!rr || !['partagé', 'transmis'].includes(r.status) || req.method !== 'GET' || m[2]) { denied(user, 'reports/' + rest + ' (' + req.method + ')', ip, 'rapport hors périmètre ou lecture seule'); return err(req, res, 403, 'Rapport hors de votre périmètre.'); }
    if (!rr.read) await db.q('UPDATE report_reads SET read=$1 WHERE report_id=$2 AND user_id=$3', [Date.now(), r.id, user.id]);
    return send(req, res, 200, { report: Object.assign(pubReport(r), { text: r.text_current, actions: JSON.parse(r.actions || '[]'), comment: r.comment }) });
  }
  if (m[2]) { const a = await reportAudience(r); const f = x => ({ id: x.id, login: x.login, display: x.display, role: x.role }); return send(req, res, 200, { primary: a.primary.map(f), hierarchy: a.hierarchy.map(f), anomalies: a.anomalies }); }
  if (req.method === 'GET') return send(req, res, 200, { report: Object.assign(pubReport(r), { data: JSON.parse(r.data), textInitial: r.text_initial, text: r.text_current, actions: JSON.parse(r.actions || '[]'), comment: r.comment, versions: JSON.parse(r.versions), recipients: JSON.parse(r.recipients),
    reads: await db.all('SELECT rr.*, u.login, u.display, u.role urole FROM report_reads rr JOIN users u ON u.id=rr.user_id WHERE rr.report_id=$1 ORDER BY rr.role, u.display', [r.id]) }) });
  const b = await readBody(req, 3e5); const now = Date.now(); const versions = JSON.parse(r.versions);
  const locked = ['partagé', 'transmis'].includes(r.status);
  if (b.action === 'save') { if (locked) throw biz('Version déjà diffusée : régénérez pour créer une nouvelle version (la version partagée reste inchangée).');
    const text = String(b.text == null ? r.text_current : b.text).slice(0, 60000); const actions = Array.isArray(b.actions) ? b.actions.slice(0, 10).map(x => ({ action: String(x.action || '').slice(0, 300), owner: String(x.owner || '').slice(0, 120), due: String(x.due || '').slice(0, 40), kpi: String(x.kpi || '').slice(0, 120) })).filter(x => x.action) : JSON.parse(r.actions || '[]');
    versions.push({ ts: now, by: user.login, text: r.text_current, actions: JSON.parse(r.actions || '[]'), comment: r.comment });
    await db.q("UPDATE reports SET text_current=$1, actions=$2, comment=$3, versions=$4, status='brouillon', validated=NULL WHERE id=$5", [text, JSON.stringify(actions), String(b.comment || '').slice(0, 2000), JSON.stringify(versions.slice(-30)), r.id]);
    log('Rapport', r.id, 'brouillon enregistré par', user.login); return send(req, res, 200, { ok: true, status: 'brouillon' }); }
  if (b.action === 'regenerate') { const spec = { type: r.type, from: r.period_from, to: r.period_to, scope: { kind: r.scope_kind, id: r.scope_id } };
    if (locked) { const n = (await db.one('SELECT COUNT(*) n FROM reports WHERE key LIKE $1', [r.key.split('#')[0] + '#%'])).n + 2; const id = await generateReport(spec, r.key.split('#')[0] + '#v' + n, { parent: r.id });
      return send(req, res, 200, { ok: true, id, msg: 'Nouvelle version générée ; la version diffusée reste inchangée.' }); }
    const bb = await buildReport(spec, now); const w = await RPT.aiRewrite(bb.text); versions.push({ ts: now, by: user.login + ' (avant régénération)', text: r.text_current, actions: JSON.parse(r.actions || '[]'), comment: r.comment });
    await db.q("UPDATE reports SET data=$1, text_initial=$2, text_current=$3, actions=$4, writer=$5, versions=$6, status='généré', generated=$7, validated=NULL WHERE id=$8", [JSON.stringify(bb.data), w.text, w.text, JSON.stringify(bb.data.actions), w.by, JSON.stringify(versions.slice(-30)), now, r.id]);
    return send(req, res, 200, { ok: true, id: r.id, msg: 'Rapport régénéré avec les données à jour (versions précédentes conservées).' }); }
  if (b.action === 'validate') { if (locked) throw biz('Rapport déjà diffusé.'); await db.q("UPDATE reports SET status='validé', validated=$1, validated_by=$2 WHERE id=$3", [now, user.login, r.id]); log('Rapport', r.id, 'validé par', user.login); return send(req, res, 200, { ok: true, status: 'validé' }); }
  if (b.action === 'share') { if (r.status !== 'validé') throw biz('Validez le rapport avant de le partager : aucun brouillon n’est diffusé.');
    const aud = await reportAudience(r); const ids = (Array.isArray(b.recipients) ? b.recipients : []).map(Number); if (!ids.length) throw biz('Sélectionnez au moins un destinataire.');
    const bad = ids.filter(i => !aud.primary.some(a => a.id === i)); if (bad.length) throw biz('Destinataire hors périmètre de ce rapport : partage refusé.');
    const prim = aud.primary.filter(a => ids.includes(a.id)), all = prim.map(a => [a, 'destinataire']).concat(aud.hierarchy.filter(h => !ids.includes(h.id)).map(a => [a, 'hiérarchie']));
    for (const [a, role] of all) await db.q('INSERT INTO report_reads(report_id,user_id,sent,role) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [r.id, a.id, now, role]); // dédupliqué par utilisateur
    await db.q("UPDATE reports SET status='partagé', shared=$1, shared_by=$2, recipients=$3 WHERE id=$4", [now, user.login, JSON.stringify(all.map(([a, role]) => ({ id: a.id, login: a.login, role }))), r.id]);
    await systemExec('sysNotify', { to: [...new Set(all.map(([a]) => notifKeyOfAccount(a)))], title: 'Nouveau rapport BBL Energy (' + ({ daily: 'journalier', weekly: 'hebdomadaire', monthly: 'mensuel' }[r.type]) + ')', body: 'Rapport validé par le DCM — à consulter dans « Rapports reçus » (' + r.id + ')' });
    log('Rapport', r.id, 'partagé par', user.login, 'à', all.length, 'destinataire(s)'); return send(req, res, 200, { ok: true, status: 'partagé', sent: all.length, anomalies: aud.anomalies }); }
  throw biz('Action inconnue.');
}

async function api(req, res, route, url) {
  const ip = clientIp(req);
  if (route === 'health') { // dbCreated : date de la première opération enregistrée (création de la base) ; si elle change après un redémarrage, la base a été recréée
    try { const first = await db.one('SELECT MIN(ts) t FROM commands'); return send(req, res, 200, { app: 'bbl', ok: true, version: E.ENGINE_VERSION, env: APP_ENV, storage: EPHEMERAL ? 'temporaire' : 'persistant', dbCreated: first && first.t ? new Date(first.t).toISOString() : null }); }
    catch (e) { return send(req, res, 503, { app: 'bbl', ok: false, env: APP_ENV, error: 'Base de données injoignable' }); } }
  if (req.method === 'POST' && req.headers['x-bbl'] !== '1') return err(req, res, 403, 'Requête refusée.'); // protection CSRF
  if (route === 'login' && req.method === 'POST') {
    const b = await readBody(req, 10e3); const login = String(b.login || '').trim().toLowerCase().slice(0, 80); const L = logSafe(login);
    await db.q("DELETE FROM login_fail WHERE ts<$1 AND k NOT LIKE 'dev:%'", [Date.now() - LOGIN_WINDOW]);
    const A0 = clientAddr(req), ipKey = A0.ok ? A0.ip : null, where = ipKey || 'adresse non vérifiée', dh = devHashOf(req); proxyDiag(req, A0);
    const protectedMsg = 'Ce compte est temporairement protégé : de nombreuses tentatives ont été faites depuis plusieurs adresses. Réessayez depuis votre appareil habituel dans quelques minutes, ou contactez le DCM.';
    const refuseAttack = c => { limitOn(K('attack', login), 'Blocage du compte ' + L + ' : attaque répartie (' + c.A + ' échecs depuis ' + c.D + ' adresses vérifiées en 15 min) ; seuls les appareils de confiance restent acceptés');
      log('Connexion refusée', L, where, 'compte protégé (attaque répartie)'); return err(req, res, 429, protectedMsg); };
    let c = await loginCounters(login, ipKey, dh);
    if (c.attack && !c.trusted) return refuseAttack(c);
    const releases = [];
    try {
      if (!c.trusted) { // un appareil de confiance n'attend jamais derrière les tentatives d'un attaquant
        // 1. compte : une tentative à la fois ; ralentissement progressif du couple compte + adresse et du compte attaqué depuis plusieurs adresses
        const ra = await turn('acct:' + login, ACCT_QUEUE);
        if (!ra) { log('Connexion refusée', L, where, 'trop de tentatives simultanées sur ce compte'); return err(req, res, 429, 'Trop de tentatives simultanées sur ce compte. Réessayez dans une minute.'); }
        releases.push(ra); c = await loginCounters(login, ipKey, dh); if (c.attack && !c.trusted) return refuseAttack(c);
        let wait = 0;
        if (c.pairSlow) { const d = progressive(c.P - PAIR_SLOW, 2, 4, DELAY_UNIT); wait = Math.max(wait, d); limitOn(K('pair', login, ipKey || '?'), 'Ralentissement ' + L + ' depuis ' + where + ' : ' + c.P + ' échecs de ce couple compte + adresse en 15 min (compte non bloqué)'); }
        if (c.acctSlow) { const d = progressive(c.A - ACCT_SLOW, 1, 8, DELAY_UNIT); wait = Math.max(wait, d); limitOn(K('acct', login), 'Ralentissement du compte ' + L + ' : ' + c.A + ' échecs en 15 min, ' + c.D + ' adresse(s) vérifiée(s) (appareils de confiance non ralentis)'); }
        if (wait) await new Promise(r => setTimeout(r, wait));
        // 2. adresse vérifiée : ralentie au-delà du seuil, une tentative à la fois, jamais bloquée
        if (c.ipSlow) { limitOn(K('ip', ipKey), 'Adresse ralentie ' + ipKey + ' : ' + c.I + ' échecs en 15 min (tentatives espacées de ' + IP_DELAY / 1000 + ' s, aucun compte bloqué)');
          const ri = await turn('ip:' + ipKey, IP_QUEUE);
          if (!ri) { log('Connexion refusée', L, where, 'afflux de connexions simultanées depuis cette adresse'); return err(req, res, 429, 'Trop de connexions simultanées depuis votre réseau. Réessayez dans une minute.'); }
          releases.push(ri); await new Promise(r => setTimeout(r, IP_DELAY)); }
      }
      // vérification : jamais entrelacée avec une autre vérification du même compte (comptage et enregistrement de l'échec cohérents)
      releases.push(await turn('chk:' + login, Infinity));
      const u = await db.one('SELECT * FROM users WHERE login=$1', [login]);
      const okPw = u ? await samePw(b.password || '', u.salt, u.hash) : (await scrypt('x', 'y'), false); // même durée si le compte n'existe pas
      if (!u || !okPw || !u.active) { const t = Date.now(); const keys = ['u:' + login, 'p:' + login + '|' + (ipKey || '?')]; if (ipKey) keys.push('ip:' + ipKey);
        if (dh && await deviceKnown(login, dh)) keys.push('pd:' + login + '|' + dh); // compteur d'échecs uniquement pour un appareil de confiance de ce compte
        await db.q('INSERT INTO login_fail(k,ts) SELECT k, $2 FROM unnest($1::text[]) k', [keys, t]);
        log('Connexion refusée', L, where, !u ? 'identifiant inconnu' : !okPw ? 'mot de passe incorrect' : 'compte désactivé'); // jamais le mot de passe
        return err(req, res, 401, u && okPw && !u.active ? 'Compte désactivé.' : 'Identifiant ou mot de passe incorrect.'); }
      // succès : échecs du couple compte + adresse et de l'appareil effacés ; appareil de confiance pour ce compte (jeton renouvelé, TRUST_MS)
      await db.q('DELETE FROM login_fail WHERE k=$1', ['p:' + login + '|' + (ipKey || '?')]);
      if (dh) await db.q('DELETE FROM login_fail WHERE k=$1 OR k=$2', ['pd:' + login + '|' + dh, 'dev:' + login + '|' + dh]);
      const devTok = crypto.randomBytes(32).toString('base64url'); await db.q('INSERT INTO login_fail(k,ts) VALUES($1,$2)', ['dev:' + login + '|' + sha(devTok), Date.now()]);
      limitOff(K('pair', login, ipKey || '?'), 'Fin de ralentissement ' + L + ' depuis ' + where + ' (connexion réussie)');
      const tok = crypto.randomBytes(32).toString('base64url');
      await db.q('INSERT INTO sessions(token,user_id,created,expires,ip,ua) VALUES($1,$2,$3,$4,$5,$6)', [sha(tok), u.id, Date.now(), Date.now() + SESSION_MS, ipKey || 'non-verifiee', String(req.headers['user-agent'] || '').slice(0, 200)]);
      await db.q('UPDATE users SET last_login=$1 WHERE id=$2', [Date.now(), u.id]); await db.q('DELETE FROM sessions WHERE expires<$1', [Date.now()]);
      log('Connexion', u.login, where + (c.trusted && (c.attack || c.acctSlow) ? ' (appareil de confiance, compte sous protection)' : ''));
      const sec = isSecure(req) ? '; Secure' : '';
      return send(req, res, 200, { user: pubUser(u) }, null, { 'Set-Cookie': [`bbl_sid=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(SESSION_MS / 1000)}${sec}`,
        `bbl_dev=${devTok}; HttpOnly; SameSite=Strict; Path=/api/login; Max-Age=${Math.round(TRUST_MS / 1000)}${sec}`] });
    } finally { releases.reverse().forEach(r => r()); }
  }
  const user = await sessionUser(req);
  if (route === 'me') return send(req, res, 200, { user: user ? pubUser(user) : null });
  if (!user) return err(req, res, 401, 'Non connecté.');
  if (route === 'logout') { await db.q('DELETE FROM sessions WHERE token=$1', [user.token]); return send(req, res, 200, { ok: true }, null, { 'Set-Cookie': 'bbl_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
  /* erreur de chargement de l'espace APRÈS une connexion réussie (signalée par l'écran) : écrite au journal du serveur, pour distinguer un
     échec d'authentification d'un problème d'affichage. Texte borné, au plus 5 lignes par compte et par 10 minutes, aucune écriture en base. */
  if (route === 'client-error' && req.method === 'POST') { const b = await readBody(req, 4e3); const now = Date.now();
    const recent = (LOAD_ERR.get(user.id) || []).filter(t => t > now - 10 * 60e3);
    if (recent.length < 5) { recent.push(now); log('Erreur de chargement de l’espace', user.login, '(' + user.role + ')', (String(b.stage || 'chargement').slice(0, 40) + ' : ' + String(b.message || '').slice(0, 220)).replace(/[\r\n\t]+/g, ' ')); }
    LOAD_ERR.set(user.id, recent); return send(req, res, 200, { ok: true }); }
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
    const stored = [];
    try {
      // les preuves photo ne sont reconnues que si le serveur a réellement reçu l'image (aucun indicateur « photo: true » n'est cru sur parole)
      delete payload.photoId; delete payload.depPhotoId; if (cmd === 'visitFinish') { payload.photo = false; payload.depPhoto = false; }
      if (cmd === 'defDeclare') payload.photo = false; // photo du produit défectueux obligatoire : seule une image réellement reçue compte
      if (payload.photoData) { payload.photoId = await storePhoto(payload.photoData, user); stored.push(payload.photoId); delete payload.photoData; if (cmd === 'visitFinish' || cmd === 'defDeclare') payload.photo = true; }
      if (payload.depPhotoData) { payload.depPhotoId = await storePhoto(payload.depPhotoData, user); stored.push(payload.depPhotoId); delete payload.depPhotoData; }
      const out = await execute(user, cmd, payload, ip, { user, since: b.d === 1 ? +b.since || 0 : 0, scope: String(b.scope || '') });
      if (stored.length && /^\{"result":\{"dup":true/.test(out)) for (const id of stored) await db.q('DELETE FROM photos WHERE id=$1', [id]).catch(() => { });
      return send(req, res, 200, out);
    } catch (e) {
      for (const id of stored) await db.q('DELETE FROM photos WHERE id=$1', [id]).catch(() => { });
      logFailure(user, cmd, scrub(payload), e.message, ip);
      if (e.biz) return err(req, res, 400, e.message);
      log('ERREUR', cmd, e.stack); return err(req, res, 500, 'Erreur technique : l’opération a été annulée, aucune donnée n’a été modifiée.');
    }
  }
  /* visite : ce point de vente est-il déjà enregistré ? Recherche sur l'ensemble des PDV (y compris ceux d'un autre commercial), réponse réduite au strict nécessaire */
  if (route === 'pdv-match' && req.method === 'POST') {
    if (user.role !== 'commercial') { denied(user, 'pdv-match', ip, 'réservé au commercial BBL'); return err(req, res, 403, 'Réservé au commercial BBL.'); }
    const b = await readBody(req, 10e3); await settled(); E.bindState(STATE);
    const matches = E.pdvMatch({ name: String(b.name || '').slice(0, 80), tel: String(b.tel || '').slice(0, 30), lat: b.lat, lng: b.lng, phash: String(b.phash || '').slice(0, 16) })
      .map(c => c.com === user.ref ? { id: c.id, code: c.code, name: c.name, commune: c.commune, d: c.d, level: c.level, reasons: c.reasons, mine: true }
        : { id: null, code: c.code, name: c.name, commune: c.commune, d: c.d, level: c.level, reasons: c.reasons, mine: false });
    return send(req, res, 200, { matches });
  }
  if (route === 'portfolios' || route.startsWith('portfolios/')) { await settled(); return portfolioApi(req, res, user, route === 'portfolios' ? '' : decodeURIComponent(route.slice(11)), ip); }
  if (route.startsWith('export/')) { await settled(); return exportApi(req, res, user, decodeURIComponent(route.slice(7)), ip); }
  if (route === 'reports' || route.startsWith('reports/')) return await reportsApi(req, res, user, route === 'reports' ? '' : route.slice(8), ip);
  if (route === 'admin/reminders' && req.method === 'POST') { if (user.role !== 'manager') return err(req, res, 403, 'Réservé au DCM.'); const r = await systemExec('visReminders', {}); await settled(); return send(req, res, 200, Object.assign({ alerts: r.alerts }, JSON.parse(viewJSON(user)))); }
  if (route.startsWith('photo/')) { const pid = route.slice(6); if (!/^[0-9a-f]{24}$/.test(pid)) return err(req, res, 404, 'Photo introuvable.');
    // droits sur les photos (15.02, 21.14) : la photo doit figurer dans les données que le serveur autorise pour ce profil
    if (user.role !== 'manager') { await settled(); if (viewJSON(user).indexOf('"' + pid + '"') < 0) { denied(user, 'photo/' + pid, ip, 'hors périmètre'); return err(req, res, 403, 'Photo hors de votre périmètre.'); } }
    const p = await db.one('SELECT mime, data FROM photos WHERE id=$1', [pid]); if (!p) return err(req, res, 404, 'Photo introuvable.');
    return send(req, res, 200, Buffer.from(p.data), p.mime, { 'Cache-Control': 'private, max-age=86400' }); }
  /* ----- administration : manager uniquement ----- */
  if (route.startsWith('admin/')) {
    if (user.role !== 'manager') { denied(user, route + ' (' + req.method + ')', ip, 'administration réservée au DCM'); return err(req, res, 403, 'Réservé au manager BBL.'); }
    const sub = route.slice(6);
    if (sub === 'users' && req.method === 'GET') { await settled(); return send(req, res, 200, { users: await usersList() }); }
    if (sub === 'users' && req.method === 'POST') {
      const b = await readBody(req, 10e3); let extra = {}; await settled();
      if (b.action === 'create') {
        // tout se règle à la création : la fiche de la personne ou de la structure est créée en même temps que le compte (plus de fiche en double)
        await checkLogin(b.login, b.role); const f = b.fiche && typeof b.fiche === 'object' ? b.fiche : {}; let ref = String(b.ref || ''); const display = String(b.display || f.name || '').trim();
        const NATIONAL_FICHE = { manager: 'MGR', dg: 'DG', daf: 'DAF', rcom: 'RCOM' };
        if (NATIONAL_FICHE[b.role] && (!ref || ref === 'new')) ref = (STATE.users.find(x => x.role === NATIONAL_FICHE[b.role]) || {}).id || '';
        else if (!ref || ref === 'new') {
          const name = String(f.name || display).trim(); if (!name) throw biz('Nom obligatoire.');
          if (b.role === 'commercial') ref = (await execute(user, 'commercialCreate', { name, city: f.city, zone: f.zone, phone: f.phone, visites: f.visites, uniques: f.uniques, nouveaux: f.nouveaux, ca: f.ca }, ip)).id;
          else if (b.role === 'gest' || b.role === 'gsenior') { if (b.role === 'gest' && !f.pf) throw biz('Portefeuille obligatoire pour un gestionnaire.'); ref = (await execute(user, 'staffCreate', { kind: b.role === 'gest' ? 'GEST' : 'GSEN', name, pf: f.pf, zone: f.zone, phone: f.phone }, ip)).id; }
          else if (b.role === 'distributeur' || b.role === 'partenaire') ref = (await execute(user, 'orgCreate', { type: b.role === 'distributeur' ? 'Distributeur' : 'Partenaire', name, city: f.city, zone: f.zone, phone: f.phone, com: f.com, gest: f.gest, partner: f.partner }, ip)).id;
          else throw biz('Choisissez le périmètre de ce compte.');
        } else if ((b.role === 'distributeur' || b.role === 'partenaire') && refExists(b.role, ref)) {
          // structure existante : ses deux rattachements (commercial BBL et gestionnaire) sont obligatoires
          if (f.com || f.gest) await execute(user, 'orgLinks', { org: ref, com: f.com, gest: f.gest }, ip);
          const o = STATE.orgs.find(x => x.id === ref); E.bindState(STATE);
          if (!o.com || !STATE.users.some(u => u.id === o.com && u.role === 'COM' && u.status !== 'inactif') || !o.pf || !STATE.users.some(u => u.role === 'GEST' && u.status !== 'inactif' && u.pf === o.pf)) throw biz('Cette structure doit être rattachée à un commercial BBL et à un gestionnaire : choisissez-les.');
        }
        if (!refExists(b.role, ref)) throw biz('Périmètre invalide pour ce profil.');
        if (['commercial', 'gest', 'gsenior'].includes(b.role)) { const other = await db.one('SELECT login FROM users WHERE role=$1 AND ref=$2', [b.role, ref]); if (other) throw biz('Cette personne a déjà un compte (' + other.login + ').'); }
        const u = await createUser(b.login, display || refLabel(b.role, ref), b.role, ref);
        if (b.role === 'pdv') await execute(user, 'pdvConnect', { pdv: ref, on: true }, ip);
        await habLog(user, 'Compte créé ' + u.login + ' : profil ' + b.role + ', périmètre ' + ref + ' (' + refLabel(b.role, ref) + ')', ip);
        extra = { created: { login: u.login, display: display || refLabel(b.role, ref) }, password: u.password };
      } else if (b.action === 'delete') { // suppression d'un compte : DCM uniquement, jamais son propre compte ni le dernier DCM ; l'historique métier est conservé
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Vous ne pouvez pas supprimer votre propre compte.');
        if (t.role === 'manager' && !await db.one("SELECT 1 FROM users WHERE role='manager' AND active AND id<>$1", [t.id])) throw biz('Impossible de supprimer le dernier compte DCM.');
        const shared = await db.one('SELECT 1 FROM users WHERE role=$1 AND ref=$2 AND id<>$3', [t.role, t.ref, t.id]);
        if (['commercial', 'gest', 'gsenior'].includes(t.role) && !shared) await execute(user, 'ficheArchive', { id: t.ref, force: !!b.force }, ip);
        if (t.role === 'pdv' && !shared) await execute(user, 'pdvConnect', { pdv: t.ref, on: false }, ip);
        await revokeDevices(t.id, 'compte supprimé'); await db.q('DELETE FROM sessions WHERE user_id=$1', [t.id]); await db.q('DELETE FROM users WHERE id=$1', [t.id]);
        await habLog(user, 'Compte supprimé ' + t.login + ' (profil ' + t.role + ', périmètre ' + t.ref + ') : sessions fermées, historique conservé', ip);
      } else if (b.action === 'rename') {
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); const d = String(b.display || '').trim().slice(0, 60); if (!d) throw biz('Nom affiché obligatoire.');
        if (d !== t.display) { await db.q('UPDATE users SET display=$1 WHERE id=$2', [d, t.id]); await habLog(user, 'Compte ' + t.login + ' : nom affiché « ' + t.display + ' » → « ' + d + ' »', ip); }
      } else if (b.action === 'reset') {
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Utilisez « Changer mon mot de passe ».');
        const pw = newPassword(); await setPassword(t.id, pw, true); await db.q('DELETE FROM sessions WHERE user_id=$1', [t.id]); await habLog(user, 'Mot de passe réinitialisé : ' + t.login + ' (sessions fermées)', ip); extra = { password: pw };
      } else if (b.action === 'toggle') {
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Vous ne pouvez pas désactiver votre propre compte.');
        await db.q('UPDATE users SET active=$1 WHERE id=$2', [!t.active, t.id]); if (t.active) { await db.q('DELETE FROM sessions WHERE user_id=$1', [t.id]); await revokeDevices(t.id, 'compte désactivé'); }
        if (t.role === 'pdv') await execute(user, 'pdvConnect', { pdv: t.ref, on: !t.active }, ip);
        await habLog(user, 'Compte ' + t.login + ' ' + (t.active ? 'désactivé (sessions fermées)' : 'réactivé'), ip);
      } else if (b.action === 'update') { // changement de profil ou de périmètre d'un compte : DCM uniquement, jamais sur son propre compte, effet immédiat
        const t = await db.one('SELECT * FROM users WHERE id=$1', [+b.id || 0]); if (!t) throw biz('Compte introuvable.'); if (t.id === user.id) throw biz('Vous ne pouvez pas modifier votre propre profil.');
        if (!ROLES.includes(b.role) || !refExists(b.role, String(b.ref))) throw biz('Profil ou périmètre invalide.');
        await db.q('UPDATE users SET role=$1, ref=$2 WHERE id=$3', [b.role, String(b.ref), t.id]);
        await habLog(user, 'Compte ' + t.login + ' : profil ' + t.role + ' / ' + t.ref + ' → ' + b.role + ' / ' + b.ref + ' (appliqué immédiatement, sessions ouvertes comprises)', ip);
      } else throw biz('Action inconnue.');
      await settled(); const users = await usersList();
      return send(req, res, 200, Object.assign({ users }, extra, JSON.parse(viewJSON(user))));
    }
    if (sub === 'backup-db') { const name = await dbBackupNow('manuelle'); log('Copie intégrale manuelle', name, 'par', user.login); const buf = fs.readFileSync(path.join(BK_DIR, name));
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/gzip', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="' + name + '"' }, SEC)); return res.end(buf); }
    if (sub === 'info') { await settled(); return send(req, res, 200, { db: safeDb(DATABASE_URL), dbBackups: dbBackupList().slice(0, 10), v: VERSION, commands: (await db.one('SELECT COUNT(*) n FROM commands')).n, autoHours: BACKUP_HOURS, keep: BACKUP_KEEP,
      snapshots: await db.all('SELECT version, ts, reason, octet_length(data) size FROM snapshots ORDER BY version DESC LIMIT 20'),
      history: (await db.all('SELECT version, ts, login, cmd, ok, error, ip FROM commands ORDER BY id DESC LIMIT 40')).map(h => Object.assign(h, { ok: !!h.ok })) }); }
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
const DEMO_ACCOUNTS = [['koffi', 'Koffi N’Guessan', 'commercial', 'com1'], ['awa', 'Awa Traoré', 'commercial', 'com2'], ['adjame', 'Dépôt Adjamé Plus', 'distributeur', 'd1'], ['gbeke', 'Gbêkê Distribution', 'distributeur', 'd2'],
  ['ivoireboissons', 'Réseau Ivoire Boissons', 'partenaire', 'p1'], ['serge', 'Serge Kouadio', 'cdi', 'ci1'], ['directeur', 'Directeur Général', 'dg', 'dg1'], ['daf.bbl', 'Directeur Administratif et Financier', 'daf', 'daf1'],
  ['communication', 'Directrice Communication', 'rcom', 'rcom1'], ['gest.senior', 'Gestionnaire Senior', 'gsenior', 'gs1'], ['gest.abidjan', 'Gestionnaire Abidjan', 'gest', 'g1'], ['gest.interieur', 'Gestionnaire Intérieur', 'gest', 'g2']];
async function main() {
  try { await db.migrateSchema(); }
  catch (e) { console.error('Connexion à PostgreSQL impossible (' + safeDb(DATABASE_URL) + ') : ' + e.message + '\nVérifiez que PostgreSQL est démarré et la variable DATABASE_URL.'); process.exit(1); }
  if (flag('--restaurer-complet')) { // restauration d'une copie intégrale (serveur arrêté) : remplace TOUTE la base
    const file = opt('--restaurer-complet'); if (!file || !fs.existsSync(file)) { console.error('Fichier introuvable : ' + file); process.exit(1); }
    if (await db.one('SELECT 1 FROM bbl_meta WHERE id=1') && !flag('--force')) { console.error('La base contient des données. Ajoutez --force pour les REMPLACER par la copie ' + path.basename(file) + ' (une copie intégrale de la base actuelle est d’abord écrite dans ' + BK_DIR + ').'); process.exit(1); }
    if (await db.one('SELECT 1 FROM bbl_meta WHERE id=1')) console.log('Copie intégrale de la base actuelle : ' + path.join(BK_DIR, await dbBackup('avant-restauration-complete')));
    await db.importAll(JSON.parse((await gunzip(fs.readFileSync(file))).toString('utf8'))); console.log('Base restaurée depuis ' + file + '. Démarrez le serveur :  node server/server.js'); await db.close(); process.exit(0);
  }
  const isNew = !(await db.one('SELECT 1 FROM bbl_meta WHERE id=1'));
  const AUTO_INIT = isNew && !flag('--init') && (flag('--auto-init') || process.env.AUTO_INIT === '1');
  /* Premier démarrage automatique (hébergeur) : mot de passe administrateur OBLIGATOIRE, vérifié AVANT de créer les données,
     pour qu'aucun mot de passe provisoire n'apparaisse jamais dans les journaux de l'hébergeur. */
  if (AUTO_INIT && String(process.env.ADMIN_PASSWORD || '').length < 10) { console.error('Premier démarrage refusé : définissez la variable ADMIN_PASSWORD (10 caractères minimum) chez l’hébergeur, puis redéployez. Aucune donnée n’a été créée.'); process.exit(1); }
  if (isNew && !flag('--init') && !AUTO_INIT) { console.error('Base vide. Initialisez-la d’abord :  node server/server.js --init  (ajoutez --demo pour un jeu de données de démonstration)'); process.exit(1); }
  if (!isNew && flag('--init') && !flag('--force')) { console.error('Une base existe déjà (' + safeDb(DATABASE_URL) + '). Ajoutez --force pour la RECRÉER (une sauvegarde complète est d’abord écrite dans ' + BK_DIR + ').'); process.exit(1); }
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (flag('--init')) {
    if (!isNew) { await loadState(); const name = await dbBackup('avant-reinitialisation'); console.log('Ancienne base sauvegardée (copie intégrale) : ' + path.join(BK_DIR, name)); await db.wipeState(); }
    const demo = flag('--demo');
    const st = demo ? E.seed() : E.blankState(false);
    if (!demo) { st.demo = false; st.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: 'Base de production initialisée' }]; }
    await persistFull(st, 1, { cmd: demo ? 'init-demo' : 'init' }); await snapshot('Initialisation');
    const lines = [];
    const add = async (login, display, role, ref) => { const u = await createUser(login, display, role, ref); lines.push([u.login, u.password, role, ref, display]); return u; };
    await add(opt('--admin') || 'admin', 'Manager BBL', 'manager', 'mgr1');
    if (demo) {
      for (const [l, disp, r, ref] of DEMO_ACCOUNTS) await add(l, disp, r, ref);
      E.bindState(STATE); const pdvId = STATE.session.pdv; await add('pdv.test', (STATE.pdvs.find(p => p.id === pdvId) || {}).name || 'PDV test', 'pdv', pdvId);
    }
    const txt = 'BBL ENERGY — IDENTIFIANTS INITIAUX (' + new Date().toLocaleString('fr-FR') + ')\n' + (demo ? 'ENVIRONNEMENT DE DÉMONSTRATION — données fictives\n' : 'ENVIRONNEMENT DE PRODUCTION\n') +
      'Chaque mot de passe est provisoire et devra être changé à la première connexion.\nSupprimez ce fichier après distribution des accès.\n\n' + lines.map(l => `${l[2].padEnd(13)} ${l[0].padEnd(16)} ${l[1]}   (${l[4]})`).join('\n') + '\n';
    fs.writeFileSync(path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt'), txt, { mode: 0o600 });
    console.log('\n' + txt + '\nFichier : ' + path.join(DATA_DIR, 'IDENTIFIANTS_INITIAUX.txt') + '\nDémarrez ensuite le serveur :  node server/server.js\n');
    await db.close(); process.exit(0);
  }
  /* Premier démarrage d'un hébergement : base de PRODUCTION vide + compte manager.
     Le mot de passe est celui saisi par le client dans la variable ADMIN_PASSWORD de l'hébergeur (jamais transmis à un tiers ni écrit
     dans les journaux) ; son absence est refusée plus haut, avant toute création de données. */
  if (AUTO_INIT) {
    // environnement de RECETTE uniquement : données fictives de démonstration au premier démarrage (jamais en production)
    const demoSeed = APP_ENV === 'recette' && process.env.AUTO_INIT_DEMO === '1';
    const st = demoSeed ? E.seed() : E.blankState(false); if (!demoSeed) st.demo = false;
    st.audit = [{ ts: Date.now(), who: 'Système', role: 'système', what: demoSeed ? 'Base de RECETTE initialisée avec des données fictives de démonstration' : 'Base de production initialisée automatiquement (premier démarrage)' }];
    await persistFull(st, 1, { cmd: demoSeed ? 'init-auto-recette' : 'init-auto' }); await snapshot('Initialisation');
    const login = (process.env.ADMIN_LOGIN || 'admin').trim().toLowerCase(); const u = await createUser(login, 'Manager BBL', 'manager', 'mgr1');
    const kind = demoSeed ? 'Base de RECETTE (données fictives)' : 'Base de production';
    await setPassword(u.id, process.env.ADMIN_PASSWORD, false); log(kind + ' créée. Compte manager « ' + login + ' » avec le mot de passe défini dans ADMIN_PASSWORD.');
    // RECETTE uniquement : comptes de test créés au premier démarrage avec un mot de passe commun défini dans RECETTE_TEST_PASSWORD (jamais écrit dans les journaux)
    if (demoSeed && String(process.env.RECETTE_TEST_PASSWORD || '').length >= 10) {
      const made = [];
      for (const [l, disp, r, ref] of DEMO_ACCOUNTS) if (l !== login && refExists(r, ref)) { const t = await createUser(l, disp, r, ref); await setPassword(t.id, process.env.RECETTE_TEST_PASSWORD, false); made.push(l); }
      log('Comptes de test de RECETTE créés (mot de passe commun défini dans RECETTE_TEST_PASSWORD) : ' + made.join(', '));
    }
  }
  if (flag('--reset-password')) { const l = String(opt('--reset-password') || '').toLowerCase(); const u = await db.one('SELECT id FROM users WHERE login=$1', [l]); if (!u) { console.error('Compte introuvable'); process.exit(1); }
    const pw = newPassword(); await setPassword(u.id, pw, true); await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]); await db.q('UPDATE users SET active=TRUE WHERE id=$1', [u.id]); console.log('Nouveau mot de passe provisoire pour ' + l + ' : ' + pw); await db.close(); process.exit(0); }
  if (!await loadState()) { console.error('Base vide : relancez avec --init'); process.exit(1); }
  // libellé du profil communication (schéma 73) : seul le nom affiché d'origine est renommé
  await db.q("UPDATE users SET display='Directrice Communication' WHERE role='rcom' AND display='Responsable Communication'");
  loadPage();

  setInterval(() => { if (VERSION !== lastBackupV) { const v = VERSION; backupNow().then(() => { lastBackupV = v; }).catch(e => log('Sauvegarde automatique en échec :', e.message)); } }, BACKUP_HOURS * 3600e3).unref();
  // point de restauration horaire s'il y a eu des opérations (en plus de celui toutes les 200 opérations)
  setInterval(() => { if (VERSION !== lastSnapshotV && Date.now() - lastSnapshotTs > 3600e3) snapshotNow('Automatique (horaire)').catch(e => log('Point de restauration en échec :', e.message)); }, 600e3).unref();
  /* planificateur : vérification chaque minute (08h00 Abidjan) ; relance automatique en cas d'échec ; alertes J+7 des dotations */
  if (process.env.REPORTS_DISABLED !== '1') {
    setInterval(() => { runReports(Date.now()).catch(e => log('Planificateur rapports :', e.message)); }, 60e3).unref();
    setTimeout(() => { runReports(Date.now()).catch(e => log('Planificateur rapports :', e.message)); }, 5e3).unref();
  }
  setInterval(() => { settled().then(() => { E.bindState(STATE); if ((STATE.vis && STATE.vis.dotations || []).some(d => d.status === 'en attente' && Date.now() - d.ts >= 7 * 864e5 && !d.alert7)) return systemExec('visReminders', {}); }).catch(e => log('Rappels dotations :', e.message)); }, 15 * 60e3).unref();

  server.listen(PORT, HOST, () => {
    startupBackup();
    log(`BBL Energy — serveur démarré sur http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} · base ${safeDb(DATABASE_URL)}${process.env.DB_SCHEMA ? ' (schéma ' + process.env.DB_SCHEMA + ')' : ''} · version des données ${VERSION}${STATE.demo ? ' · DONNÉES DE DÉMONSTRATION' : ''} · environnement ${APP_ENV.toUpperCase()}`);
  });
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; log('Arrêt du serveur…'); server.close();
    try { await backupNow('arret'); } catch (e) { } try { await db.close(); } catch (e) { } process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
main().catch(e => { console.error('Démarrage impossible : ' + (e.stack || e.message)); process.exit(1); });
