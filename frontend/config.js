/* ============ BBL ENERGY — CONFIGURATION DU FRONTEND (fichier frontend/.env) ============
   Lue à la CONSTRUCTION (npm run build) et écrite dans la page : toutes ces valeurs sont PUBLIQUES,
   visibles par n'importe quel utilisateur de l'application. Jamais de mot de passe ni de clé ici :
   les secrets vont dans backend/.env.
   - Seules les variables préfixées BBL_ sont prises en compte ; les autres sont ignorées (avertissement).
   - Les variables déjà définies (hébergeur, ligne de commande) sont prioritaires sur le fichier.
   - Autre fichier : FRONTEND_ENV_FILE=/chemin/fichier.env ; aucun fichier : FRONTEND_ENV_FILE=aucun. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const SETTINGS = {
  BBL_APP_TITLE: { key: 'appTitle', def: 'BBL Energy — Application commerciale', check: v => v.length >= 2 && v.length <= 80 && !/[<>"&]/.test(v), hint: '2 à 80 caractères, sans < > " &' },
  BBL_API_URL: { key: 'apiUrl', def: 'api/', check: v => /^\/?([A-Za-z0-9_-]+\/)*api\/$/.test(v), hint: 'chemin de l’API sur le même site, terminé par « api/ » (ex. api/ ou /bbl/api/) : le service worker ne met jamais en cache les adresses contenant /api/' },
  BBL_SYNC_SECONDS: { key: 'syncSeconds', def: 20, int: [5, 600], hint: 'entier de 5 à 600' },
  BBL_RETRY_SECONDS: { key: 'retrySeconds', def: 15, int: [5, 600], hint: 'entier de 5 à 600' },
  BBL_GPS_TIMEOUT_SECONDS: { key: 'gpsTimeoutSeconds', def: 20, int: [5, 120], hint: 'entier de 5 à 120' },
  BBL_PAGE_SIZE: { key: 'pageSize', def: 10, int: [5, 100], hint: 'entier de 5 à 100' },
};

function loadConfig() {
  const choice = process.env.FRONTEND_ENV_FILE;
  const file = choice === 'aucun' ? null : path.resolve(__dirname, choice || '.env');
  let vars = {};
  if (file && fs.existsSync(file)) vars = parseEnv(fs.readFileSync(file, 'utf8'));
  else if (choice && choice !== 'aucun') throw new Error('Fichier de configuration du frontend introuvable : ' + file);
  const unknown = Object.keys(vars).filter(k => !SETTINGS[k]);
  if (unknown.length) console.warn('frontend/.env : variable(s) ignorée(s) ' + unknown.join(', ') + ' (seules ' + Object.keys(SETTINGS).join(', ') + ' sont lues ; aucun secret dans ce fichier).');
  const out = {}, errors = [];
  for (const [name, s] of Object.entries(SETTINGS)) {
    const raw = process.env[name] !== undefined ? process.env[name] : vars[name];
    if (raw === undefined || raw === '') { out[s.key] = s.def; continue; }
    const v = String(raw).trim();
    if (s.int) { const n = Number(v); if (!Number.isInteger(n) || n < s.int[0] || n > s.int[1]) errors.push(name + ' : ' + s.hint); else out[s.key] = n; }
    else if (!s.check(v)) errors.push(name + ' : ' + s.hint); else out[s.key] = v;
  }
  if (errors.length) throw new Error('Configuration du frontend invalide :\n  ' + errors.join('\n  '));
  return { config: out, file: file && fs.existsSync(file) ? file : null };
}

module.exports = { loadConfig, SETTINGS };
