#!/usr/bin/env node
/* ============ BBL ENERGY — TRANSFERT D'UNE BASE SQLite (v7.0) VERS PostgreSQL (v7.1) ============
   Usage :  npm run migrer:sqlite -- chemin/vers/bbl.db [--force]   (ou, dans backend/ : node src/migrer_sqlite.js chemin/vers/bbl.db)
   Variables : DATABASE_URL, DB_SCHEMA (comme le serveur, fichier backend/.env compris).
   Transfère : état métier, comptes (mots de passe inchangés), journal des opérations, photos, points de restauration,
   rapports intelligents (lectures et exécutions comprises) et appareils de confiance.
   Les sessions ne sont pas transférées : chaque utilisateur se reconnecte une fois.
   La base SQLite est ouverte en LECTURE SEULE : elle n'est jamais modifiée.
*/
'use strict';
require('./config.js'); // fichier backend/.env (DATABASE_URL, DB_SCHEMA)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const E = require('../../shared/engine.js');
const { createDb } = require('./db.js');
const { createStore } = require('./tracker.js');

async function main() {
  const args = process.argv.slice(2); const file = args.find(a => !a.startsWith('--')); const force = args.includes('--force');
  if (!file || !fs.existsSync(file)) { console.error('Usage : npm run migrer:sqlite -- <fichier bbl.db> [--force]'); process.exit(1); }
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
      // rapports intelligents (bases de la branche recette) : rapports, lectures et exécutions du planificateur ; appareils de confiance
      const has = t => !!src.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
      const N = v => v == null ? null : Number(v);
      let nRep = 0;
      if (has('reports')) for (const r of src.prepare('SELECT * FROM reports').all()) { nRep++;
        await c.query('INSERT INTO reports(id,key,type,scope_kind,scope_id,period_from,period_to,generated,status,data,text_initial,text_current,actions,comment,writer,versions,recipients,parent,validated,validated_by,shared,shared_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)',
          [r.id, r.key, r.type, r.scope_kind, r.scope_id, N(r.period_from), N(r.period_to), N(r.generated), r.status, r.data, r.text_initial, r.text_current, r.actions, r.comment, r.writer, r.versions || '[]', r.recipients || '[]', r.parent, N(r.validated), r.validated_by, N(r.shared), r.shared_by]); }
      if (has('report_reads')) for (const r of src.prepare('SELECT * FROM report_reads').all()) await c.query('INSERT INTO report_reads(report_id,user_id,sent,read,role) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [r.report_id, N(r.user_id), N(r.sent), N(r.read), r.role]);
      if (has('report_runs')) for (const r of src.prepare('SELECT * FROM report_runs').all()) await c.query('INSERT INTO report_runs(ts,key,ok,info) VALUES($1,$2,$3,$4)', [N(r.ts), r.key, !!r.ok, r.info]);
      if (has('login_fail')) for (const r of src.prepare("SELECT k, ts FROM login_fail WHERE k LIKE 'dev:%'").all()) await c.query('INSERT INTO login_fail(k,ts) VALUES($1,$2)', [r.k, N(r.ts)]);
      return { users: users.length, commands: nCmd, photos: photos.length, snapshots: snaps.length, reports: nRep };
    });
    const rows = await db.one('SELECT COUNT(*) n FROM bbl_rows');
    console.log('Transfert terminé vers ' + url.replace(/\/\/([^:@/]+):[^@/]*@/, '//$1:***@') + '\n' +
      '  version des données : ' + row.version + ' · ventes ' + st.sales.length + ' · mouvements ' + st.moves.length + ' · lignes métier ' + rows.n + '\n' +
      '  comptes ' + counts.users + ' · opérations journalisées ' + counts.commands + ' · photos ' + counts.photos + ' · points de restauration ' + counts.snapshots + ' · rapports ' + counts.reports + '\n' +
      'Démarrez le serveur :  npm start   (chaque utilisateur devra se reconnecter une fois)');
  } finally { src.close(); await db.close(); }
}
main().catch(e => { console.error('Transfert impossible : ' + (e.stack || e.message) + '\nAucune donnée SQLite n’a été modifiée. Corrigez puis relancez avec --force.'); process.exit(1); });
