#!/usr/bin/env node
/* ============ BBL ENERGY — TRANSFERT D'UNE BASE SQLite (v7.0) VERS PostgreSQL (v7.1) ============
   Usage :  node server/migrer_sqlite.js data/bbl.db [--force]
   Variables : DATABASE_URL, DB_SCHEMA (comme le serveur).
   Transfère : état métier, comptes (mots de passe inchangés), journal des opérations, photos, points de restauration.
   Les sessions ne sont pas transférées : chaque utilisateur se reconnecte une fois.
   La base SQLite est ouverte en LECTURE SEULE : elle n'est jamais modifiée.
*/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const E = require('../app/engine.js');
const { createDb } = require('./db.js');
const { createStore } = require('./tracker.js');

async function main() {
  const args = process.argv.slice(2); const file = args.find(a => !a.startsWith('--')); const force = args.includes('--force');
  if (!file || !fs.existsSync(file)) { console.error('Usage : node server/migrer_sqlite.js <fichier bbl.db> [--force]'); process.exit(1); }
  const url = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/bbl';
  const src = new DatabaseSync(path.resolve(file), { readOnly: true });
  const db = createDb({ url, schema: process.env.DB_SCHEMA || null });
  try {
    await db.migrateSchema();
    if (await db.one('SELECT 1 FROM bbl_meta WHERE id=1')) {
      if (!force) { console.error('La base PostgreSQL contient déjà des données. Ajoutez --force pour les REMPLACER par celles du fichier SQLite.'); process.exit(1); }
      await db.wipeState();
    }
    const row = src.prepare('SELECT version, data FROM state WHERE id=1').get();
    if (!row) { console.error('Le fichier SQLite ne contient pas d’état métier.'); process.exit(1); }
    const st = E.migrate(JSON.parse(row.data)); if (!st) { console.error('Version de données inconnue.'); process.exit(1); }
    const store = createStore(); const ch = store.adopt(st);
    await db.writeChanges(ch, Number(row.version), store.nextKey, { userId: null, login: 'système', cmd: 'transfert SQLite → PostgreSQL', payload: JSON.stringify({ from: path.basename(file) }), ip: null });

    const counts = await db.tx(async c => {
      const users = src.prepare('SELECT * FROM users ORDER BY id').all();
      for (const u of users) await c.query('INSERT INTO users(id,login,display,role,ref,salt,hash,active,must_change,created,last_login) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [Number(u.id), String(u.login).toLowerCase(), u.display, u.role, u.ref, u.salt, u.hash, !!u.active, !!u.must_change, Number(u.created), u.last_login == null ? null : Number(u.last_login)]);
      await c.query("SELECT setval(pg_get_serial_sequence('users','id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM users), 1))");
      let nCmd = 0; const it = src.prepare('SELECT version, ts, user_id, login, cmd, payload, ok, error, ip FROM commands ORDER BY id').iterate(); let batch = [];
      const flush = async () => { if (!batch.length) return;
        await c.query('INSERT INTO commands(version,ts,user_id,login,cmd,payload,ok,error,ip) SELECT * FROM unnest($1::bigint[],$2::bigint[],$3::int[],$4::text[],$5::text[],$6::text[],$7::bool[],$8::text[],$9::text[])',
          [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => batch.map(b => b[i]))); nCmd += batch.length; batch = []; };
      for (const r of it) { batch.push([r.version == null ? null : Number(r.version), Number(r.ts), r.user_id == null ? null : Number(r.user_id), r.login, r.cmd, r.payload, !!r.ok, r.error, r.ip]); if (batch.length >= 2000) await flush(); }
      await flush();
      const photos = src.prepare('SELECT id, ts, user_id, mime, data FROM photos').all();
      for (const p of photos) await c.query('INSERT INTO photos(id,ts,user_id,mime,data) VALUES($1,$2,$3,$4,$5)', [p.id, Number(p.ts), p.user_id == null ? null : Number(p.user_id), p.mime, Buffer.from(p.data)]);
      const snaps = src.prepare('SELECT version, ts, reason, data FROM snapshots').all();
      for (const s of snaps) await c.query('INSERT INTO snapshots(version,ts,reason,data) VALUES($1,$2,$3,$4) ON CONFLICT (version) DO NOTHING', [Number(s.version), Number(s.ts), s.reason, Buffer.from(s.data)]);
      return { users: users.length, commands: nCmd, photos: photos.length, snapshots: snaps.length };
    });
    const rows = await db.one('SELECT COUNT(*) n FROM bbl_rows');
    console.log('Transfert terminé vers ' + url.replace(/\/\/([^:@/]+):[^@/]*@/, '//$1:***@') + '\n' +
      '  version des données : ' + row.version + ' · ventes ' + st.sales.length + ' · mouvements ' + st.moves.length + ' · lignes métier ' + rows.n + '\n' +
      '  comptes ' + counts.users + ' · opérations journalisées ' + counts.commands + ' · photos ' + counts.photos + ' · points de restauration ' + counts.snapshots + '\n' +
      'Démarrez le serveur :  node server/server.js   (chaque utilisateur devra se reconnecter une fois)');
  } finally { src.close(); await db.close(); }
}
main().catch(e => { console.error('Transfert impossible : ' + (e.stack || e.message) + '\nAucune donnée SQLite n’a été modifiée. Corrigez puis relancez avec --force.'); process.exit(1); });
