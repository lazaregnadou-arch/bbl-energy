/* Configuration de la base hébergée chez Neon : vérifications sans connexion réseau (pg ouvre ses connexions à la première requête). */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createDb } = require('../src/db.js');
const { parse } = require('pg-connection-string');
const ROOT = path.resolve(__dirname, '..', '..');
const NEON = 'postgresql://bbl_owner:secret@ep-calm-sky-a1b2c3d4-pooler.eu-central-1.aws.neon.tech/bbl?sslmode=require&channel_binding=require';

test('Neon : l’adresse fournie impose TLS (certificat vérifié) et la liaison de canal SCRAM', async () => {
  const c = parse(NEON); assert.ok(c.ssl, 'sslmode=require → TLS'); assert.notEqual(c.ssl.rejectUnauthorized, false, 'certificat vérifié');
  const db = createDb({ url: NEON }); try { assert.ok(db) } finally { await db.close(); }
});

test('Neon : sslmode=require est appliqué en verify-full (certificat toujours vérifié, même avec pg v9)', async () => {
  const seen = []; const pg = require('pg'); const Orig = pg.Pool;
  pg.Pool = function (cfg) { seen.push(cfg.connectionString); return new Orig(cfg); };
  try { const db = createDb({ url: NEON }); await db.close(); } finally { pg.Pool = Orig; }
  assert.match(seen[0], /sslmode=verify-full&channel_binding=require/);
});

test('Neon : DB_SCHEMA refusé avec l’adresse « -pooler » (PgBouncer ignore search_path), accepté avec l’adresse directe', async () => {
  assert.throws(() => createDb({ url: NEON, schema: 'bbl' }), /-pooler/);
  const db = createDb({ url: NEON.replace('-pooler', ''), schema: 'bbl' }); await db.close();
});

test('Render : la base n’est plus créée chez Render ; DATABASE_URL est un secret saisi à la main (Neon)', () => {
  for (const f of ['render.yaml', 'render-recette.yaml']) {
    const y = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(y, /^databases:/m, f + ' : plus de base PostgreSQL Render');
    assert.doesNotMatch(y, /fromDatabase/, f);
    assert.match(y, /- key: DATABASE_URL\n\s+sync: false/, f + ' : DATABASE_URL saisie dans Render');
  }
});
