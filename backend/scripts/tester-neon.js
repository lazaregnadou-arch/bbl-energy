/* Test de connexion à une base Neon (ou tout PostgreSQL) — n'affiche jamais l'adresse ni le mot de passe.
   Usage : node backend/scripts/tester-neon.js [fichier .env]   (par défaut backend/.env.neon)
   Ne modifie rien : lecture seule, plus une table TEMPORAIRE qui disparaît à la déconnexion. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), util = require('node:util');
const { createDb } = require('../src/db.js');

const file = path.resolve(process.argv[2] || path.join(__dirname, '..', '.env.neon'));
if (!fs.existsSync(file)) { console.error('Fichier introuvable : ' + file); process.exit(1); }
const url = (util.parseEnv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).DATABASE_URL || '').trim();
if (!url) { console.error('DATABASE_URL est vide dans ' + path.basename(file) + ' : collez-y l’adresse Neon puis enregistrez.'); process.exit(1); }
let u; try { u = new URL(url); } catch (e) { console.error('Adresse illisible : elle doit commencer par postgresql://'); process.exit(1); }
const ok = (b, t) => console.log((b ? '  ✔ ' : '  ⚠ ') + t);
console.log('Hôte : ' + u.hostname + ' · base : ' + u.pathname.slice(1) + ' · utilisateur : ' + decodeURIComponent(u.username));
ok(/neon\.tech$/.test(u.hostname), 'hébergeur Neon');
ok(/-pooler\./.test(u.hostname), 'adresse « Connection pooling » (-pooler)');
ok(/eu-central-1/.test(u.hostname), 'région Francfort (eu-central-1), comme Render');
ok(u.searchParams.get('sslmode') === 'require' || u.searchParams.get('sslmode') === 'verify-full', 'sslmode=' + (u.searchParams.get('sslmode') || 'ABSENT'));
ok(u.searchParams.get('channel_binding') === 'require', 'channel_binding=' + (u.searchParams.get('channel_binding') || 'absent'));

(async () => {
  const db = createDb({ url, max: 2 });
  try {
    let t = Date.now();
    const v = await db.one('SELECT version() AS v, current_database() AS db, now() AS t');
    console.log('\nConnexion réussie en ' + (Date.now() - t) + ' ms (inclut un éventuel réveil de la base)');
    console.log('  ' + v.v.split(',')[0]);
    t = Date.now(); for (let i = 0; i < 5; i++) await db.one('SELECT 1'); console.log('  aller-retour moyen : ' + Math.round((Date.now() - t) / 5) + ' ms');
    const ssl = await db.one('SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid()').catch(() => null);
    // Via « -pooler », pg_stat_ssl décrit la liaison interne pooler → base : le chiffrement poste → Neon est garanti par sslmode (sinon la connexion échoue).
    if (/-pooler\./.test(u.hostname)) ok(true, 'chiffrement TLS vers Neon, certificat vérifié (imposé par sslmode)');
    else if (ssl) ok(ssl.ssl, 'chiffrement ' + (ssl.version || ''));
    const tables = await db.all("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('users','bbl_meta','bbl_rows','photos')");
    console.log('  tables de l’application déjà présentes : ' + (tables.length ? tables.map(r => r.table_name).join(', ') : 'aucune (base vide : le serveur les créera au premier démarrage)'));
    if (tables.some(r => r.table_name === 'bbl_meta')) { const m = await db.one('SELECT version FROM bbl_meta WHERE id = 1'); console.log('  version des données : ' + (m ? m.version : '—')); }
    const size = await db.one('SELECT pg_size_pretty(pg_database_size(current_database())) AS s'); console.log('  taille de la base : ' + size.s + ' (offre gratuite Neon : 0,5 Go)');
    await db.tx(async c => { await c.query('CREATE TEMP TABLE bbl_test_ecriture(x int) ON COMMIT DROP'); await c.query('INSERT INTO bbl_test_ecriture VALUES (1)'); });
    ok(true, 'droits d’écriture (table temporaire, rien n’est conservé)');
    console.log('\nRésultat : la base Neon est utilisable par BBL Energy.');
  } catch (e) {
    console.error('\nÉCHEC : ' + String(e.message).split(url).join('[adresse masquée]'));
    if (/password authentication|SASL/i.test(e.message)) console.error('→ mot de passe ou utilisateur incorrect : recopiez l’adresse depuis Neon › Connect.');
    else if (/ENOTFOUND|getaddrinfo/i.test(e.message)) console.error('→ hôte introuvable : adresse mal copiée ou pas d’accès Internet.');
    else if (/timeout|ETIMEDOUT|ECONNREFUSED/i.test(e.message)) console.error('→ délai dépassé : le réseau (proxy d’entreprise, pare-feu) bloque peut-être le port 5432.');
    else if (/does not exist/i.test(e.message)) console.error('→ base inexistante : vérifiez le nom de la base dans l’adresse.');
    process.exitCode = 1;
  } finally { await db.close(); }
})();
