/* ============ BBL ENERGY — ACCÈS À POSTGRESQL (v7.1) ============
   Schéma :
     - tables techniques : users, sessions, login_fail, commands (journal), snapshots, photos, reports / report_reads / report_runs (rapports IA) ;
     - état métier : bbl_meta (version, organisation de l'état), bbl_docs (stock, paramètres, catalogue…),
       bbl_rows (1 ligne par vente, mouvement, versement, commission, ligne du grand livre…) ;
     - vues de consultation (rapports SQL) : v_ventes, v_mouvements, v_versements, v_commissions, v_grand_livre.
   Variables : DATABASE_URL (postgres://utilisateur:motdepasse@hôte:5432/base), DB_SCHEMA (optionnel), PGSSL=1 (TLS).
*/
'use strict';
const pg = require('pg');

const BIGINT = 20;
const types = { getTypeParser: (oid, format) => oid === BIGINT ? (v => v === null ? null : Number(v)) : pg.types.getTypeParser(oid, format) };

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, login TEXT UNIQUE NOT NULL, display TEXT NOT NULL, role TEXT NOT NULL, ref TEXT NOT NULL,
  salt TEXT NOT NULL, hash TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE, must_change BOOLEAN NOT NULL DEFAULT TRUE, created BIGINT NOT NULL, last_login BIGINT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created BIGINT NOT NULL, expires BIGINT NOT NULL, ip TEXT, ua TEXT);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS login_fail(k TEXT NOT NULL, ts BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS login_fail_k ON login_fail(k, ts);
CREATE TABLE IF NOT EXISTS commands(id BIGSERIAL PRIMARY KEY, version BIGINT, ts BIGINT NOT NULL, user_id INTEGER, login TEXT, cmd TEXT NOT NULL, payload TEXT, ok BOOLEAN NOT NULL, error TEXT, ip TEXT);
CREATE INDEX IF NOT EXISTS commands_ts ON commands(ts);
CREATE TABLE IF NOT EXISTS snapshots(version BIGINT PRIMARY KEY, ts BIGINT NOT NULL, reason TEXT, data BYTEA NOT NULL);
CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, ts BIGINT NOT NULL, user_id INTEGER, mime TEXT NOT NULL, data BYTEA NOT NULL);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, type TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, period_from BIGINT NOT NULL, period_to BIGINT NOT NULL,
  generated BIGINT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, text_initial TEXT NOT NULL, text_current TEXT NOT NULL, actions TEXT, comment TEXT, writer TEXT, versions TEXT NOT NULL DEFAULT '[]',
  recipients TEXT NOT NULL DEFAULT '[]', parent TEXT, validated BIGINT, validated_by TEXT, shared BIGINT, shared_by TEXT);
CREATE TABLE IF NOT EXISTS report_reads(report_id TEXT NOT NULL, user_id INTEGER NOT NULL, sent BIGINT NOT NULL, read BIGINT, role TEXT, PRIMARY KEY(report_id, user_id));
CREATE TABLE IF NOT EXISTS report_runs(ts BIGINT NOT NULL, key TEXT, ok BOOLEAN NOT NULL, info TEXT);
CREATE TABLE IF NOT EXISTS bbl_meta(id INTEGER PRIMARY KEY CHECK(id=1), version BIGINT NOT NULL, layout JSON NOT NULL, next_key BIGINT NOT NULL, updated BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS bbl_docs(key TEXT PRIMARY KEY, data JSON);
CREATE TABLE IF NOT EXISTS bbl_rows(coll TEXT NOT NULL, k BIGINT NOT NULL, ord DOUBLE PRECISION NOT NULL, data JSON NOT NULL, PRIMARY KEY(coll, k));
CREATE INDEX IF NOT EXISTS bbl_rows_ord ON bbl_rows(coll, ord);
CREATE OR REPLACE VIEW v_ventes AS SELECT data->>'id' AS id, to_timestamp((data->>'ts')::double precision / 1000) AS date, data->>'seller' AS vendeur, data->>'buyer' AS acheteur,
  (data->>'amount')::numeric AS montant, (data->>'reversed')::numeric AS reverse, (data->>'packs')::numeric AS packs, data->>'status' AS statut, data->>'kind' AS type, data->>'deliv' AS livraison
  FROM bbl_rows WHERE coll = 'sales';
CREATE OR REPLACE VIEW v_mouvements AS SELECT data->>'id' AS id, to_timestamp((data->>'ts')::double precision / 1000) AS date, data->>'type' AS type, data->>'from' AS expediteur, data->>'to' AS destinataire,
  data->>'status' AS statut, data->>'sale' AS vente FROM bbl_rows WHERE coll = 'moves';
CREATE OR REPLACE VIEW v_versements AS SELECT data->>'id' AS id, to_timestamp((data->>'ts')::double precision / 1000) AS date, data->>'org' AS organisation, (data->>'amount')::numeric AS montant,
  (data->>'unallocated')::numeric AS non_affecte, data->>'status' AS statut, data->>'kind' AS type FROM bbl_rows WHERE coll = 'versements';
CREATE OR REPLACE VIEW v_commissions AS SELECT data->>'id' AS id, to_timestamp((data->>'ts')::double precision / 1000) AS date, data->>'ben' AS beneficiaire, data->>'type' AS type,
  data->>'sale' AS vente, (data->>'amount')::numeric AS montant, data->>'state' AS etat FROM bbl_rows WHERE coll = 'comm';
CREATE OR REPLACE VIEW v_grand_livre AS SELECT to_timestamp((data->>'ts')::double precision / 1000) AS date, data->>'loc' AS emplacement, data->>'sku' AS produit, (data->>'d')::numeric AS variation,
  data->>'b' AS compartiment, data->>'ref' AS reference, data->>'why' AS motif, data->>'by' AS par FROM bbl_rows WHERE coll = 'ledger';
`;

const CHUNK = 2000;

function createDb(opts) {
  /* sslmode=require (adresse Neon) : pg le traite aujourd'hui comme verify-full (certificat vérifié) mais l'affaiblira en v9 ;
     on l'écrit explicitement verify-full pour garder la vérification du certificat, sans avertissement. */
  const url = /[?&]uselibpqcompat=/.test(String(opts.url)) ? opts.url : String(opts.url || '').replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, '$1verify-full') || opts.url;
  const schema = opts.schema || null;
  if (schema && !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('DB_SCHEMA invalide (lettres minuscules, chiffres, _).');
  /* Neon (PostgreSQL hébergé) : l'adresse fournie contient sslmode=require (TLS, certificat vérifié par pg) et channel_binding=require.
     L'adresse « -pooler » passe par PgBouncer, qui refuse le paramètre de démarrage search_path : DB_SCHEMA exige l'adresse directe.
     Neon met la base en veille après quelques minutes d'inactivité : les connexions inactives coupées sont journalisées (pool.on('error'))
     et la requête suivante se reconnecte ; le délai de connexion couvre le réveil de la base. */
  if (schema && /-pooler\./.test(String(url))) throw new Error('DB_SCHEMA est incompatible avec l’adresse « -pooler » de Neon : utilisez l’adresse directe ou retirez DB_SCHEMA.');
  const pool = new pg.Pool({ connectionString: url, max: opts.max || 10, types, options: schema ? '-c search_path=' + schema : undefined,
    connectionTimeoutMillis: 30000, keepAlive: true, enableChannelBinding: /[?&]channel_binding=require\b/.test(String(url)),
    ssl: process.env.PGSSL === '1' ? { rejectUnauthorized: process.env.PGSSL_NO_VERIFY !== '1' } : undefined });
  pool.on('error', e => console.error(new Date().toISOString(), 'PostgreSQL (connexion inactive) :', e.message));

  const q = (sql, params) => pool.query(sql, params);
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0] || null;
  const all = async (sql, params) => (await pool.query(sql, params)).rows;
  async function tx(fn) {
    const c = await pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { try { await c.query('ROLLBACK'); } catch (x) { } throw e; }
    finally { c.release(); }
  }

  async function migrateSchema() {
    if (schema) await q('CREATE SCHEMA IF NOT EXISTS ' + schema);
    await q(SCHEMA_SQL);
  }
  async function dropSchema() { if (!schema) throw new Error('dropSchema : réservé aux schémas de test'); await q('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
  async function wipeState() { await tx(async c => { await c.query('TRUNCATE bbl_rows, bbl_docs, bbl_meta, snapshots, commands, sessions, login_fail, photos, reports, report_reads, report_runs'); await c.query('TRUNCATE users RESTART IDENTITY CASCADE'); }); }
  /* ---------- copie intégrale (comptes, photos, rapports, journal compris) et restauration de cette copie ---------- */
  const FULL_TABLES = ['users', 'commands', 'photos', 'reports', 'report_reads', 'report_runs', 'snapshots', 'bbl_meta', 'bbl_docs', 'bbl_rows'];
  const BYTEA = { photos: ['data'], snapshots: ['data'] }, JSONC = { bbl_meta: ['layout'], bbl_docs: ['data'], bbl_rows: ['data'] };
  async function exportAll() {
    const out = { app: 'bbl-energy', format: 'pg-1', exported: new Date().toISOString(), tables: {} };
    await tx(async c => { await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); // image cohérente de toutes les tables
      for (const t of FULL_TABLES) { const r = await c.query('SELECT * FROM ' + t); out.tables[t] = r.rows.map(row => { (BYTEA[t] || []).forEach(k => { if (row[k]) row[k] = row[k].toString('base64'); }); return row; }); } });
    return out;
  }
  async function importAll(dump) {
    if (!dump || dump.format !== 'pg-1' || !dump.tables) throw new Error('Copie intégrale illisible (format attendu : pg-1).');
    await tx(async c => {
      await c.query('TRUNCATE ' + FULL_TABLES.join(', ') + ', sessions, login_fail RESTART IDENTITY CASCADE');
      for (const t of FULL_TABLES) {
        const rows = dump.tables[t] || []; if (!rows.length) continue; const cols = Object.keys(rows[0]);
        for (let i = 0; i < rows.length; i += 500) { const part = rows.slice(i, i + 500); const vals = [], ph = [];
          part.forEach(row => { ph.push('(' + cols.map(col => { let v = row[col]; if ((BYTEA[t] || []).includes(col) && v != null) v = Buffer.from(v, 'base64'); else if ((JSONC[t] || []).includes(col)) v = JSON.stringify(v === undefined ? null : v); else if (v !== null && typeof v === 'object') v = JSON.stringify(v); vals.push(v); return '$' + vals.length; }).join(',') + ')'); });
          await c.query('INSERT INTO ' + t + '(' + cols.map(x => '"' + x + '"').join(',') + ') VALUES ' + ph.join(','), vals); }
      }
      await c.query("SELECT setval(pg_get_serial_sequence('users','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM users), 1))");
      await c.query("SELECT setval(pg_get_serial_sequence('commands','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM commands), 1))");
    });
  }

  /* ---------- état métier ---------- */
  async function loadState() {
    const meta = await one('SELECT version, layout, next_key FROM bbl_meta WHERE id=1'); if (!meta) return null;
    const docs = new Map((await all('SELECT key, data FROM bbl_docs')).map(r => [r.key, r.data]));
    const rows = await all('SELECT coll, k, ord, data FROM bbl_rows ORDER BY coll, ord, k');
    return { version: meta.version, layout: meta.layout, nextKey: meta.next_key, docs, rows };
  }
  async function insertRows(c, coll, rows) {
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      await c.query('INSERT INTO bbl_rows(coll, k, ord, data) SELECT $1::text, * FROM unnest($2::bigint[], $3::float8[], $4::json[]) ON CONFLICT (coll, k) DO UPDATE SET ord = excluded.ord, data = excluded.data',
        [coll, part.map(r => r.k), part.map(r => r.ord), part.map(r => JSON.stringify(r.data === undefined ? null : r.data))]);
    }
  }
  /* écrit un jeu de changements (tracker.commit / tracker.adopt) + la ligne de journal, dans UNE transaction */
  async function writeChanges(ch, version, nextKey, journal) {
    return tx(async c => {
      if (ch.full) {
        await c.query('DELETE FROM bbl_rows'); await c.query('DELETE FROM bbl_docs');
        for (const coll of Object.keys(ch.colls)) await insertRows(c, coll, ch.colls[coll]);
        for (const key of Object.keys(ch.docs)) await c.query('INSERT INTO bbl_docs(key, data) VALUES($1, $2)', [key, JSON.stringify(ch.docs[key] === undefined ? null : ch.docs[key])]);
      } else {
        for (const coll of Object.keys(ch.replace)) { await c.query('DELETE FROM bbl_rows WHERE coll=$1', [coll]); await insertRows(c, coll, ch.replace[coll]); }
        if (ch.deletes.length) {
          const byColl = new Map(); ch.deletes.forEach(d => { if (!byColl.has(d.coll)) byColl.set(d.coll, []); byColl.get(d.coll).push(d.k); });
          for (const [coll, ks] of byColl) for (let i = 0; i < ks.length; i += CHUNK) await c.query('DELETE FROM bbl_rows WHERE coll=$1 AND k = ANY($2::bigint[])', [coll, ks.slice(i, i + CHUNK)]);
        }
        if (ch.upserts.length) {
          const byColl = new Map(); ch.upserts.forEach(u => { if (!byColl.has(u.coll)) byColl.set(u.coll, []); byColl.get(u.coll).push(u); });
          for (const [coll, rows] of byColl) await insertRows(c, coll, rows);
        }
        for (const key of Object.keys(ch.docs)) {
          if (ch.docs[key] === undefined) await c.query('DELETE FROM bbl_docs WHERE key=$1', [key]);
          else await c.query('INSERT INTO bbl_docs(key, data) VALUES($1, $2) ON CONFLICT (key) DO UPDATE SET data = excluded.data', [key, JSON.stringify(ch.docs[key])]);
        }
      }
      const layout = ch.layout;
      if (layout) await c.query('INSERT INTO bbl_meta(id, version, layout, next_key, updated) VALUES(1, $1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET version=excluded.version, layout=excluded.layout, next_key=excluded.next_key, updated=excluded.updated',
        [version, JSON.stringify(layout), nextKey, Date.now()]);
      else { const r = await c.query('UPDATE bbl_meta SET version=$1, next_key=$2, updated=$3 WHERE id=1', [version, nextKey, Date.now()]); if (!r.rowCount) throw new Error('bbl_meta absente'); }
      if (journal) await c.query('INSERT INTO commands(version, ts, user_id, login, cmd, payload, ok, error, ip) VALUES($1,$2,$3,$4,$5,$6,TRUE,NULL,$7)',
        [version, Date.now(), journal.userId, journal.login, journal.cmd, journal.payload, journal.ip]);
    });
  }

  return { pool, q, one, all, tx, migrateSchema, dropSchema, wipeState, exportAll, importAll, loadState, writeChanges, close: () => pool.end() };
}

module.exports = { createDb };
