/* Aide aux tests : base PostgreSQL de test (TEST_DATABASE_URL) et un schéma jetable par serveur lancé.
   sqlite(schema) imite l'interface synchrone de node:sqlite (prepare(sql).get(...) / .all(...), paramètres « ? »)
   pour que les vérifications directes en base des tests restent lisibles ; chaque requête s'exécute dans un petit processus. */
'use strict';
// les serveurs lancés par les tests n'utilisent jamais le fichier backend/.env du poste : chaque test fixe lui-même sa configuration
process.env.ENV_FILE = 'aucun';
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..'); // racine du projet
/* dossiers temporaires des tests (bbl-…) : supprimés à la fin du fichier de test, même s'il échoue (sinon ils s'accumulent dans %TEMP%) */
{ const fs = require('node:fs'), os = require('node:os'); const made = []; const mk = fs.mkdtempSync;
  fs.mkdtempSync = function (prefix, opts) { const d = mk.call(fs, prefix, opts); if (path.basename(String(prefix)).startsWith('bbl-') && path.dirname(String(prefix)) === os.tmpdir()) made.push(d); return d; };
  process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* fichier encore verrouillé (Windows) : laissé */ } } }); }
// seule TEST_DATABASE_URL peut venir du fichier backend/.env (base de test du poste)
if (!process.env.TEST_DATABASE_URL) { try { const v = require('node:util').parseEnv(require('node:fs').readFileSync(path.join(__dirname, '..', '.env'), 'utf8')).TEST_DATABASE_URL; if (v) process.env.TEST_DATABASE_URL = v; } catch (e) { /* pas de fichier .env */ } }
const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/bbl_test';
const newSchema = tag => 'test_' + (tag ? tag + '_' : '') + process.pid + '_' + Math.floor(Math.random() * 1e6);
const pgEnv = schema => ({ DATABASE_URL, DB_SCHEMA: schema });
const CHILD = `const pg=require('pg');let s='';process.stdin.on('data',d=>s+=d).on('end',async()=>{const a=JSON.parse(s);
const c=new pg.Client({connectionString:a.url,types:{getTypeParser:(o,f)=>o===20?(v=>v===null?null:Number(v)):pg.types.getTypeParser(o,f)}});
await c.connect();try{if(a.schema)await c.query('SET search_path TO '+a.schema);const r=await c.query(a.sql,a.params);
process.stdout.write(JSON.stringify(r.rows.map(x=>{for(const k in x)if(Buffer.isBuffer(x[k]))x[k]=x[k].toString('base64');return x;})));}finally{await c.end();}});`;
function querySync(schema, sql, params) {
  return JSON.parse(execFileSync(process.execPath, ['-e', CHILD], { input: JSON.stringify({ url: DATABASE_URL, schema, sql, params: params || [] }), encoding: 'utf8', cwd: ROOT, env: Object.assign({}, process.env, { NODE_NO_WARNINGS: '1' }) }) || '[]');
}
function sqlite(schema) {
  return { prepare: sql => { let i = 0; const q = sql.replace(/\?/g, () => '$' + (++i));
    return { get: (...p) => querySync(schema, q, p)[0], all: (...p) => querySync(schema, q, p), run: (...p) => { querySync(schema, q, p); } }; }, close() { } };
}
const dropSchema = schema => { try { querySync(null, 'DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } catch (e) { /* base de test injoignable : rien à nettoyer */ } };
/* structure du schéma (tables et colonnes), pour vérifier qu'une opération ne la modifie pas */
const schemaOf = schema => JSON.stringify(querySync(schema, 'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema=current_schema() ORDER BY 1, 2'));
const schemaExists = schema => querySync(null, 'SELECT 1 FROM information_schema.schemata WHERE schema_name=$1', [schema]).length > 0;
module.exports = { DATABASE_URL, newSchema, pgEnv, querySync, sqlite, dropSchema, schemaOf, schemaExists };
