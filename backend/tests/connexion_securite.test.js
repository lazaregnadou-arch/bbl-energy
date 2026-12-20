/* Correctif de connexion (03/12/2026) : aucun blocage collectif par adresse IP ; ralentissement du couple compte + adresse ;
   ralentissement progressif d'un compte attaqué ; blocage uniquement en cas d'attaque répartie caractérisée ; appareils de confiance
   (jeton aléatoire) toujours acceptés ; adresse du client retenue uniquement depuis une source configurée, sinon « non vérifiée »
   (échec sécurisé) ; journalisation sans mot de passe ; aucune modification de la base ni des comptes. Exécution : npm test */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const PG = require('./_pg.js');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
const UNIT = 40, IPD = 60; // délais réduits pour le test (1 s et 3 s en production)
const TUNING = { LOGIN_DELAY_UNIT_MS: String(UNIT), LOGIN_IP_DELAY_MS: String(IPD), LOGIN_DELAY_MAX_MS: '600', LOGIN_IP_QUEUE: '4', LOGIN_ACCT_QUEUE: '6' };
const VERIFIED = { TRUST_PROXY: '1', TRUSTED_PROXY_HOPS: '1' }; // configuration vérifiée : le proxy de confiance ajoute l'adresse du client à droite
const PW = l => 'Securite-' + l + '-2026';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ACCOUNTS = ['admin', 'koffi', 'awa', 'serge', 'gbeke', 'gest.abidjan', 'ivoireboissons', 'adjame', 'directeur'];

async function boot(extra, accounts) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-sec-')); const port = 20000 + Math.floor(Math.random() * 3000);
  const schema = PG.newSchema('sec'); const env = Object.assign({}, process.env, { DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1' }, PG.pgEnv(schema), TUNING, extra || {}); delete env.RENDER;
  for (const k of ['TRUST_PROXY', 'TRUSTED_PROXY_HOPS', 'CLIENT_IP_HEADER']) if (!(extra && extra[k])) delete env[k];
  execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init', '--demo'], { env, stdio: 'pipe' });
  const creds = {}; fs.readFileSync(path.join(data, 'IDENTIFIANTS_INITIAUX.txt'), 'utf8').split('\n').forEach(l => { const m = /^(\w+)\s+(\S+)\s+(\S+-\S+-\S+)/.exec(l); if (m) creds[m[2]] = m[3]; });
  const S = { data, env, schema, base: 'http://127.0.0.1:' + port + '/api/', out: '' };
  S.start = async () => { S.proc = spawn(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] }); S.proc.stdout.on('data', d => S.out += d); S.proc.stderr.on('data', d => S.out += d);
    for (let i = 0; i < 80; i++) { try { if ((await fetch(S.base + 'health')).ok) return; } catch (e) { } await sleep(150); } throw new Error('serveur non démarré'); };
  S.stop = () => new Promise(ok => { if (!S.proc || S.proc.exitCode !== null) return ok(); S.proc.once('exit', ok); S.proc.kill(); });
  S.drop = async () => { await S.stop(); PG.dropSchema(schema); };
  await S.start();
  // h : en-têtes réseau simulés (X-Forwarded-For, CF-Connecting-IP…) ; dev : cookie d'appareil présenté
  S.login = async (l, pw, h, dev) => { const t = Date.now(); const headers = Object.assign({ 'Content-Type': 'application/json', 'X-BBL': '1' }, typeof h === 'string' ? { 'X-Forwarded-For': h } : (h || {}));
    if (dev) headers.Cookie = 'bbl_dev=' + dev; const r = await fetch(S.base + 'login', { method: 'POST', headers, body: JSON.stringify({ login: l, password: pw }) });
    const j = await r.json().catch(() => ({})); const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    const pick = n => (sc.find(c => c.startsWith(n + '=')) || '').split(';')[0];
    return { status: r.status, error: j.error, ms: Date.now() - t, cookie: pick('bbl_sid'), dev: pick('bbl_dev').slice(8) || null, devCookie: sc.find(c => c.startsWith('bbl_dev=')) || '' }; };
  S.call = async (p, cookie, body) => { const r = await fetch(S.base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', Cookie: cookie, 'X-Forwarded-For': '10.0.0.1', 'CF-Connecting-IP': '10.0.0.1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) }; };
  let n = 0; for (const l of (accounts || ACCOUNTS)) { const ip = '10.9.0.' + (++n);
    const r = await S.login(l, creds[l], { 'X-Forwarded-For': ip, 'CF-Connecting-IP': ip }); assert.equal(r.status, 200, l); assert.equal((await S.call('password', r.cookie, { old: creds[l], password: PW(l) })).status, 200); }
  S.db = q => q(PG.sqlite(schema));
  S.schema = () => PG.schemaOf(schema);
  S.users = () => S.db(d => JSON.stringify(d.prepare('SELECT id, login, display, role, ref, salt, hash, active, must_change, created FROM users ORDER BY id').all()));
  return S;
}
let S, SCHEMA0, USERS0;
test.before(async () => { S = await boot(VERIFIED); SCHEMA0 = S.schema(); USERS0 = S.users(); });
test.after(async () => { if (S) await S.drop(); });

/* ---------- comportements, configuration d'adresse vérifiée ---------- */
test('faux blocage — IP partagée : les erreurs d’autres utilisateurs ne refusent jamais un bon mot de passe', async () => {
  const SHARED = '41.202.10.20';
  for (let i = 0; i < 25; i++) assert.equal((await S.login(['koffi', 'serge', 'gbeke', 'inconnu' + i][i % 4], 'mauvais-' + i, SHARED)).status, 401);
  for (const l of ['awa', 'gest.abidjan', 'directeur', 'koffi', 'serge', 'gbeke']) { const r = await S.login(l, PW(l), SHARED); assert.equal(r.status, 200, l + ' : ' + r.error); }
});

test('attaque ciblée depuis une adresse : au-delà de 8 échecs le couple compte + adresse est ralenti progressivement, sans blocage', async () => {
  const ATT = '102.50.0.1';
  for (let i = 0; i < 8; i++) assert.equal((await S.login('ivoireboissons', 'faux' + i, ATT)).status, 401);
  const d = []; for (let i = 0; i < 12; i++) { const r = await S.login('ivoireboissons', 'faux-b' + i, ATT); assert.equal(r.status, 401, 'ralenti, jamais bloqué'); d.push(r.ms); }
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(Math.min(...d.slice(0, 4)) >= 2 * UNIT, 'premier palier : ' + d.join(','));
  // comparaison des temps MINIMAUX de chaque palier (insensibles aux pics de charge des tests lancés en parallèle) : écart théorique 6 unités
  assert.ok(Math.min(...d.slice(8)) >= 8 * UNIT && Math.min(...d.slice(8)) - Math.min(...d.slice(0, 4)) >= 3 * UNIT, 'ralentissement progressif : ' + d.join(',')); void avg;
  assert.equal((await S.login('ivoireboissons', PW('ivoireboissons'), '154.0.0.9')).status, 200, 'le titulaire, depuis son adresse, n’est pas gêné');
  assert.equal((await S.login('ivoireboissons', PW('ivoireboissons'), ATT)).status, 200, 'bon mot de passe accepté même depuis l’adresse de l’attaque (après délai)');
  assert.match(S.out, /Ralentissement ivoireboissons depuis 102\.50\.0\.1 : \d+ échecs/); assert.match(S.out, /Fin de ralentissement ivoireboissons depuis 102\.50\.0\.1 \(connexion réussie\)/);
});

test('plusieurs adresses : ralentissement progressif du compte ; l’appareil de confiance n’est pas ralenti', async () => {
  for (let i = 0; i < 12; i++) assert.equal((await S.login('serge', 'x' + i, '103.0.' + (i % 3) + '.1')).status, 401);
  const fresh = await S.login('serge', PW('serge'), '103.9.9.9'); assert.equal(fresh.status, 200); assert.ok(fresh.ms >= UNIT, 'ralenti : ' + fresh.ms); assert.ok(fresh.dev, 'jeton d’appareil remis');
  assert.match(fresh.devCookie, /HttpOnly; SameSite=Strict; Path=\/api\/login; Max-Age=2592000/);
  const again = await S.login('serge', PW('serge'), '103.9.9.10', fresh.dev); assert.equal(again.status, 200);
  // vérification déterministe (une mesure de temps est faussée par la charge des tests en parallèle) : le serveur a traité la connexion
  // comme venant d'un appareil de confiance alors que le compte est sous ralentissement
  assert.match(S.out, /Connexion serge 103\.9\.9\.10 \(appareil de confiance, compte sous protection\)/, 'appareil de confiance : aucune file d’attente ni délai');
  assert.notEqual(again.dev, fresh.dev, 'jeton renouvelé à chaque connexion');
  assert.match(S.out, /Ralentissement du compte serge : \d+ échecs en 15 min/);
});

test('attaque répartie caractérisée : refus pour les appareils inconnus, appareil de confiance du titulaire accepté', async () => {
  const home = await S.login('adjame', PW('adjame'), '160.0.0.1'); assert.equal(home.status, 200); let dev = home.dev;
  for (let i = 0; i < 39; i++) await S.login('adjame', 'r' + i, '105.' + (i % 13) + '.0.1');
  assert.equal((await S.login('adjame', PW('adjame'), '170.0.0.1')).status, 200, 'sous le seuil (39 échecs) : accepté après ralentissement');
  for (let i = 0; i < 6; i++) await S.login('adjame', 's' + i, '106.' + i + '.0.1');
  const stranger = await S.login('adjame', PW('adjame'), '171.0.0.1'); assert.equal(stranger.status, 429); assert.match(stranger.error, /temporairement protégé/);
  const mine = await S.login('adjame', PW('adjame'), '171.0.0.2', dev); assert.equal(mine.status, 200, 'appareil de confiance, depuis une adresse quelconque'); dev = mine.dev;
  assert.equal((await S.login('awa', PW('awa'), '106.0.0.1')).status, 200, 'les autres comptes ne sont pas affectés');
  assert.match(S.out, /Blocage du compte adjame : attaque répartie \(\d+ échecs depuis \d+ adresses vérifiées en 15 min\)/); assert.match(S.out, /\(appareil de confiance, compte sous protection\)/);
  S.adjameDev = dev;
});

test('falsification : un jeton d’appareil inventé, réutilisé sur un autre compte ou périmé ne donne aucune confiance', async () => {
  const forged = 'A'.repeat(43); assert.equal((await S.login('adjame', PW('adjame'), '171.0.0.3', forged)).status, 429, 'jeton inventé');
  assert.equal((await S.login('adjame', PW('adjame'), '171.0.0.3', 'pas un jeton ; injection=1')).status, 429, 'cookie illisible');
  const other = await S.login('gbeke', PW('gbeke'), '171.0.0.4'); assert.equal((await S.login('adjame', PW('adjame'), '171.0.0.5', other.dev)).status, 429, 'jeton d’un autre compte');
  const old = S.adjameDev; const used = await S.login('adjame', PW('adjame'), '171.0.0.6', old); assert.equal(used.status, 200);
  assert.equal((await S.login('adjame', PW('adjame'), '171.0.0.7', old)).status, 429, 'ancien jeton (déjà renouvelé) refusé'); S.adjameDev = used.dev;
});

test('attaque concentrée sur deux adresses : jamais de blocage global', async () => {
  for (let i = 0; i < 44; i++) await S.login('gbeke', 'z' + i, i % 2 ? '107.0.0.1' : '107.0.0.2');
  const r = await S.login('gbeke', PW('gbeke'), '172.0.0.1'); assert.equal(r.status, 200, r.error);
});

test('accès simultanés : un à un, comptage exact, file bornée ; appareil de confiance non retardé', async () => {
  const count = () => S.db(d => d.prepare("SELECT COUNT(*) n FROM login_fail WHERE k='u:koffi'").get().n);
  const trusted = await S.login('koffi', PW('koffi'), '41.202.10.21');
  const before = count(); const burst = await Promise.all(Array.from({ length: 14 }, (_, i) => S.login('koffi', 'p' + i, '108.0.0.' + (i + 1))));
  const done = burst.filter(r => r.status === 401).length, refused = burst.filter(r => r.status === 429);
  assert.equal(done + refused.length, 14); assert.ok(refused.length >= 1 && refused.every(r => /simultanées sur ce compte/.test(r.error)), 'file bornée');
  assert.equal(count() - before, done, 'chaque échec traité compté une fois');
  const ok = await Promise.all([S.login('koffi', PW('koffi'), '41.202.10.21', trusted.dev), S.login('koffi', 'p-late', '108.0.0.99')]);
  assert.equal(ok[0].status, 200); assert.ok(ok[0].ms < 800, 'sans attendre la file : ' + ok[0].ms + ' ms');
});

test('révocation : changement de mot de passe et désactivation retirent la confiance de tous les appareils', async () => {
  const a = await S.login('directeur', PW('directeur'), '120.0.0.1'); const dev = a.dev;
  const r = await S.call('password', a.cookie, { old: PW('directeur'), password: 'Nouveau-directeur-2026' }); assert.equal(r.status, 200);
  assert.ok(S.db(d => d.prepare("SELECT COUNT(*) n FROM login_fail WHERE k LIKE 'dev:directeur|%'").get().n) === 0, 'appareils révoqués en base');
  assert.match(S.out, /Appareils de confiance révoqués directeur \(mot de passe changé ou réinitialisé\)/);
  // un appareil révoqué n'échappe plus au ralentissement d'un compte attaqué
  for (let i = 0; i < 10; i++) await S.login('directeur', 'w' + i, '121.0.' + (i % 2) + '.1');
  const t = await S.login('directeur', 'Nouveau-directeur-2026', '122.0.0.1', dev); assert.equal(t.status, 200); assert.ok(t.ms >= UNIT, 'appareil révoqué : ralenti comme un inconnu (' + t.ms + ' ms)');
  // désactivation par le DCM
  const adm = await S.login('admin', PW('admin'), '10.1.1.1'); const users = (await S.call('admin/users', adm.cookie)).body.users; const g = users.find(u => u.login === 'gest.abidjan');
  await S.login('gest.abidjan', PW('gest.abidjan'), '123.0.0.1'); assert.equal((await S.call('admin/users', adm.cookie, { action: 'toggle', id: g.id })).status, 200);
  assert.match(S.out, /Appareils de confiance révoqués gest\.abidjan \(compte désactivé\)/);
  assert.equal((await S.call('admin/users', adm.cookie, { action: 'toggle', id: g.id })).status, 200); // réactivé pour la suite
});

test('appareil de confiance : perd ce statut après 8 échecs depuis cet appareil', async () => {
  const a = await S.login('awa', PW('awa'), '124.0.0.1'); for (let i = 0; i < 8; i++) await S.login('awa', 'e' + i, '124.0.0.1', a.dev);
  for (let i = 0; i < 4; i++) await S.login('awa', 'f' + i, '125.0.0.' + i);
  const r = await S.login('awa', PW('awa'), '124.0.0.1', a.dev); assert.equal(r.status, 200); assert.ok(r.ms >= 2 * UNIT, 'ralenti : ' + r.ms);
});

test('journal : refus, ralentissements, blocages tracés ; aucun mot de passe en journal ni en base', async () => {
  for (const re of [/Connexion refusée koffi 41\.202\.10\.20 mot de passe incorrect/, /Connexion refusée inconnu\d+ 41\.202\.10\.20 identifiant inconnu/, /Adresse ralentie 41\.202\.10\.20 : \d+ échecs/,
    /Ralentissement ivoireboissons/, /Ralentissement du compte serge/, /Blocage du compte adjame/, /compte protégé \(attaque répartie\)/, /trop de tentatives simultanées sur ce compte/, /Proxy : adresse retenue \S+ \(x-forwarded-for, 1 proxy\(s\) de confiance\)/]) assert.match(S.out, re);
  for (const p of ['mauvais-3', 'faux1', 'faux-b2', 'r12', PW('awa'), PW('admin'), PW('adjame'), 'Nouveau-directeur-2026']) assert.ok(!S.out.includes(p), 'aucun mot de passe dans le journal : ' + p);
  const dump = S.db(d => JSON.stringify(d.prepare('SELECT * FROM login_fail').all())); assert.ok(!dump.includes('mauvais-') && !dump.includes(PW('awa')));
  assert.ok(!/dev:[^"|]+\|[A-Za-z0-9_-]{43}"/.test(dump), 'seule l’empreinte des jetons d’appareil est conservée');
});

test('erreur de chargement après connexion réussie : tracée séparément d’un échec d’authentification', async () => {
  const k = await S.login('gbeke', PW('gbeke'), '10.2.2.2'); assert.equal(k.status, 200);
  assert.equal((await S.call('client-error', '', { stage: 'connexion', message: 'x' })).status, 401);
  for (let i = 0; i < 7; i++) assert.equal((await S.call('client-error', k.cookie, { stage: 'connexion', message: 'TypeError: lecture impossible\nligne ' + i })).status, 200);
  await sleep(200); assert.equal(S.out.split('\n').filter(l => /Erreur de chargement de l’espace gbeke \(distributeur\) connexion : TypeError/.test(l)).length, 5);
});

test('aucune modification de la structure de la base ; comptes inchangés hors changement de mot de passe demandé', async () => {
  assert.equal(S.schema(), SCHEMA0);
  const strip = j => JSON.parse(j).filter(u => u.login !== 'directeur'); assert.deepEqual(strip(S.users()), strip(USERS0));
});

/* ---------- configurations de proxy et falsifications ---------- */
const FEW = ['admin', 'koffi', 'awa'];
async function spoofCampaign(T, hdr) { // 60 échecs « depuis 20 adresses » inventées par le client
  for (let i = 0; i < 60; i++) await T.login('koffi', 'v' + i, hdr(i)); return T.login('koffi', PW('koffi'), hdr(999)); }

test('sans proxy déclaré (TRUST_PROXY absent) : les en-têtes d’adresse fournis par le client sont ignorés', async () => {
  const T = await boot({ LOGIN_DELAY_MAX_MS: '150' }, FEW);
  try { const r = await spoofCampaign(T, i => ({ 'X-Forwarded-For': '9.9.' + (i % 20) + '.1', 'CF-Connecting-IP': '8.8.' + (i % 20) + '.1' }));
    assert.equal(r.status, 200, 'aucune attaque répartie fabriquée : ' + r.error); assert.match(T.out, /Connexion refusée koffi 127\.0\.0\.1 mot de passe incorrect/);
    assert.ok(!/Connexion refusée koffi (9\.9|8\.8)\./.test(T.out), 'adresses inventées jamais retenues'); }
  finally { await T.drop(); }
});

test('TRUST_PROXY sans source configurée : adresse « non vérifiée », échec sécurisé (ralentissement, jamais de blocage ni de confiance par adresse)', async () => {
  const T = await boot({ TRUST_PROXY: '1', LOGIN_DELAY_MAX_MS: '150' }, FEW);
  try { const r = await spoofCampaign(T, i => '9.9.' + (i % 20) + '.1, 10.0.0.' + (i % 3));
    assert.equal(r.status, 200, 'pas de blocage fabriqué avec de fausses adresses : ' + r.error); assert.ok(r.ms >= UNIT, 'compte ralenti');
    assert.match(T.out, /Proxy : adresse NON VÉRIFIÉE — source de l’adresse non configurée/); assert.match(T.out, /Connexion refusée koffi adresse non vérifiée mot de passe incorrect/);
    assert.ok(!/Blocage du compte koffi/.test(T.out)); assert.ok(!/Connexion refusée koffi 9\.9\./.test(T.out)); }
  finally { await T.drop(); }
});

test('CLIENT_IP_HEADER=cf-connecting-ip : en-tête de Cloudflare retenu, X-Forwarded-For ignoré, en-tête absent = non vérifiée', async () => {
  const T = await boot({ TRUST_PROXY: '1', CLIENT_IP_HEADER: 'cf-connecting-ip' }, FEW);
  try { await T.login('koffi', 'a', { 'CF-Connecting-IP': '41.66.1.2', 'X-Forwarded-For': '6.6.6.6, 41.66.1.2, 172.70.1.1' });
    assert.match(T.out, /Connexion refusée koffi 41\.66\.1\.2 mot de passe incorrect/);
    await T.login('koffi', 'b', { 'X-Forwarded-For': '6.6.6.6' }); assert.match(T.out, /Connexion refusée koffi adresse non vérifiée mot de passe incorrect/);
    await T.login('koffi', 'c', { 'CF-Connecting-IP': '<script>' }); assert.ok(!T.out.includes('<script>'), 'valeur illisible écartée'); }
  finally { await T.drop(); }
});

test('TRUSTED_PROXY_HOPS=2 : n-ième entrée depuis la droite ; entrée ajoutée par le client à gauche ignorée ; en-tête incomplet = non vérifiée', async () => {
  const T = await boot({ TRUST_PROXY: '1', TRUSTED_PROXY_HOPS: '2', LOGIN_DELAY_MAX_MS: '150' }, FEW);
  try { await T.login('koffi', 'a', '6.6.6.6, 41.66.1.2, 172.70.1.1'); assert.match(T.out, /Connexion refusée koffi 41\.66\.1\.2 mot de passe incorrect/);
    await T.login('koffi', 'b', '41.66.1.3'); assert.match(T.out, /Connexion refusée koffi adresse non vérifiée mot de passe incorrect/);
    const r = await spoofCampaign(T, i => '9.9.' + (i % 20) + '.1, 41.66.1.2, 172.70.1.1'); assert.equal(r.status, 200, 'une seule vraie adresse : pas d’attaque répartie'); }
  finally { await T.drop(); }
});

test('configuration invalide : le serveur refuse de démarrer plutôt que d’interpréter l’en-tête au hasard', async () => {
  for (const bad of [{ TRUST_PROXY: '1', CLIENT_IP_HEADER: 'x-forwarded-for' }, { TRUST_PROXY: '1', TRUSTED_PROXY_HOPS: 'abc' }, { TRUST_PROXY: '1', TRUSTED_PROXY_HOPS: '9' },
    { TRUST_PROXY: '1', CLIENT_IP_HEADER: 'cf-connecting-ip', TRUSTED_PROXY_HOPS: '1' } /* R5 : deux sources à la fois */]) {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-bad-')); const schema = PG.newSchema('bad'); const env = Object.assign({}, process.env, { DATA_DIR: data, PORT: '1', NODE_NO_WARNINGS: '1', REPORTS_DISABLED: '1' }, PG.pgEnv(schema), bad); delete env.RENDER;
    execFileSync(process.execPath, [path.join(ROOT, 'backend/src/server.js'), '--init'], { env: Object.assign({}, env, { CLIENT_IP_HEADER: '', TRUSTED_PROXY_HOPS: '' }), stdio: 'pipe' });
    const r = spawnSync(process.execPath, [path.join(ROOT, 'backend/src/server.js')], { env, encoding: 'utf8', timeout: 15000 }); PG.dropSchema(schema);
    assert.equal(r.status, 1, JSON.stringify(bad)); assert.match(r.stderr, /CLIENT_IP_HEADER non pris en charge|TRUSTED_PROXY_HOPS doit être un entier|définis ensemble : choisissez une seule source/); }
});

/* ---------- corrections issues de la revue du commit 85f9710 ---------- */
test('R1 — cookie mal encodé sur le domaine : la connexion et la session fonctionnent (aucune erreur technique)', async () => {
  const bad = 'autre=%E0%A4%A; suivi=%%%; bbl_dev=%ZZ';
  const send = (l, pw, cookie) => fetch(S.base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1', 'X-Forwarded-For': '140.0.0.1', Cookie: cookie }, body: JSON.stringify({ login: l, password: pw }) });
  const ok = await send('awa', PW('awa'), bad); assert.equal(ok.status, 200, 'bon mot de passe accepté malgré le cookie illisible');
  assert.equal((await send('awa', 'faux', bad)).status, 401, 'mauvais mot de passe : refus normal, pas 500');
  const sid = ok.headers.getSetCookie().find(c => c.startsWith('bbl_sid=')).split(';')[0];
  const st = await fetch(S.base + 'me', { headers: { Cookie: bad + '; ' + sid } }); assert.equal(st.status, 200); assert.equal((await st.json()).user.login, 'awa', 'session reconnue malgré un autre cookie illisible');
  assert.ok(!/ERREUR/.test(S.out), 'aucune erreur technique au journal');
});

test('R4 — un jeton inventé ou inconnu ne crée aucun compteur en base ; un appareil de confiance, si', async () => {
  // compte sans historique d'attaque dans cette suite (admin), pour obtenir un appareil de confiance
  const pd = () => S.db(d => d.prepare("SELECT COUNT(*) n FROM login_fail WHERE k LIKE 'pd:admin|%'").get().n); const before = pd();
  for (let i = 0; i < 3; i++) await S.login('admin', 'n' + i, '141.0.0.' + i, require('node:crypto').randomBytes(32).toString('base64url'));
  assert.equal(pd(), before, 'aucune ligne pour des jetons inventés');
  const t = await S.login('admin', PW('admin'), '141.0.0.9'); assert.equal(t.status, 200); assert.ok(t.dev);
  await S.login('admin', 'n-dev', '141.0.0.9', t.dev); assert.equal(pd(), before + 1, 'échec compté pour l’appareil de confiance');
});

test('R2 — adresse non vérifiée : pas d’annonce prématurée de fin de ralentissement du compte', async () => {
  const T = await boot({ TRUST_PROXY: '1', LOGIN_SWEEP_MS: '150', LOGIN_DELAY_MAX_MS: '150' }, FEW);
  try { for (let i = 0; i < 10; i++) await T.login('koffi', 'u' + i, '9.9.9.' + i);
    assert.match(T.out, /Ralentissement du compte koffi/); await sleep(700);
    assert.ok(!/Fin de ralentissement du compte koffi/.test(T.out), 'le ralentissement est toujours actif : aucune fin annoncée');
    const r = await T.login('koffi', PW('koffi'), '9.9.9.99'); assert.equal(r.status, 200); assert.ok(r.ms >= UNIT, 'toujours ralenti');
    assert.equal((T.out.match(/Ralentissement du compte koffi/g) || []).length, 1, 'début du ralentissement journalisé une seule fois'); }
  finally { await T.drop(); }
});

/* ---------- durée de vie : expiration, redémarrage ---------- */
test('expiration de la confiance, déblocage automatique et persistance après redémarrage', async () => {
  // fenêtre de 8 s (15 min en production) : assez longue pour couvrir les tentatives ralenties ET le redémarrage, même sur une machine chargée
  const T = await boot(Object.assign({ LOGIN_WINDOW_MS: '8000', LOGIN_SWEEP_MS: '200', LOGIN_ATTACK_FAILS: '10', LOGIN_ATTACK_IPS: '3', LOGIN_TRUST_MS: '11000' }, VERIFIED), FEW);
  try {
    const home = await T.login('koffi', PW('koffi'), '130.0.0.1');
    for (let i = 0; i < 12; i++) await T.login('koffi', 'q' + i, '131.0.' + (i % 4) + '.1');
    assert.equal((await T.login('koffi', PW('koffi'), '132.0.0.1')).status, 429, 'attaque répartie : appareil inconnu refusé');
    // redémarrage pendant l'attaque : compteurs et appareils de confiance conservés en base
    await T.stop(); await T.start();
    assert.equal((await T.login('koffi', PW('koffi'), '132.0.0.2')).status, 429, 'protection maintenue après redémarrage');
    const h2 = await T.login('koffi', PW('koffi'), '132.0.0.3', home.dev); assert.equal(h2.status, 200, 'appareil de confiance reconnu après redémarrage');
    await sleep(8600); // fenêtre écoulée : déblocage
    assert.match(T.out, /Déblocage du compte koffi \(attaque répartie terminée\)/);
    assert.equal((await T.login('koffi', PW('koffi'), '132.0.0.4')).status, 200, 'accès rétabli automatiquement');
    await sleep(3000); // confiance expirée (11 s pour le test, 30 jours en production)
    assert.equal(T.db(d => d.prepare("SELECT COUNT(*) n FROM login_fail WHERE k=?").get('dev:koffi|' + require('node:crypto').createHash('sha256').update(h2.dev).digest('hex')).n), 0, 'jeton expiré purgé');
  } finally { await T.drop(); }
});
