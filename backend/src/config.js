/* ============ BBL ENERGY — CONFIGURATION DU BACKEND (fichier .env) ============
   Charge backend/.env (modèle : backend/.env.exemple) AVANT toute lecture de process.env.
   - Les variables déjà définies (hébergeur, systemd, ligne de commande) sont PRIORITAIRES : le fichier ne les remplace jamais.
   - Autre fichier : ENV_FILE=/chemin/vers/fichier.env ; aucun fichier : ENV_FILE=aucun (utilisé par les tests automatisés).
   - Aucune dépendance : lecture par util.parseEnv (Node ≥ 22). Le fichier .env contient des secrets : il est exclu de Git. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const BACKEND_DIR = path.resolve(__dirname, '..');
const choice = process.env.ENV_FILE;
const file = choice === 'aucun' ? null : path.resolve(BACKEND_DIR, choice || '.env');
let loaded = null;
if (file && fs.existsSync(file)) {
  const vars = parseEnv(fs.readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(vars)) if (process.env[k] === undefined) process.env[k] = v;
  loaded = file;
} else if (choice && choice !== 'aucun') { console.error('Fichier de configuration introuvable : ' + file); process.exit(1); }

module.exports = {
  envFile: loaded,
  BACKEND_DIR,
  ROOT: path.resolve(BACKEND_DIR, '..'),
  FRONTEND_DIST: path.resolve(BACKEND_DIR, process.env.FRONTEND_DIST || '../frontend/dist'),
};
