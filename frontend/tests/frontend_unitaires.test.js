/* Tests unitaires du frontend : configuration (frontend/.env), sous-menus du DCM et de la direction, position des PDV sur la carte.
   Les fichiers du navigateur sont chargés dans un bac à sable (node:vm) avec un document minimal : ni navigateur ni serveur. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { loadConfig } = require('../config.js');
const SRC = path.join(__dirname, '..', 'src');

/* ---------- configuration ---------- */
const VARS = ['FRONTEND_ENV_FILE', 'BBL_APP_TITLE', 'BBL_API_URL', 'BBL_SYNC_SECONDS', 'BBL_RETRY_SECONDS', 'BBL_GPS_TIMEOUT_SECONDS', 'BBL_PAGE_SIZE'];
function withEnv(env, fileText, fn) {
  const saved = {}; VARS.forEach(k => { saved[k] = process.env[k]; delete process.env[k]; });
  let dir = null;
  try {
    if (fileText != null) { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbl-front-')); const f = path.join(dir, 'test.env'); fs.writeFileSync(f, fileText); process.env.FRONTEND_ENV_FILE = f; }
    else process.env.FRONTEND_ENV_FILE = 'aucun';
    Object.assign(process.env, env); return fn();
  } finally { VARS.forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
}

test('config : sans fichier, valeurs par défaut', () => {
  const { config, file } = withEnv({}, null, loadConfig);
  assert.equal(file, null);
  assert.deepEqual(config, { appTitle: 'BBL Energy — Application commerciale', apiUrl: 'api/', syncSeconds: 20, retrySeconds: 15, gpsTimeoutSeconds: 20, pageSize: 10 });
});

test('config : le fichier est lu, la variable d’environnement l’emporte', () => {
  const { config } = withEnv({ BBL_PAGE_SIZE: '25' }, 'BBL_APP_TITLE=BBL Recette\nBBL_PAGE_SIZE=15\nBBL_API_URL=/bbl/api/\n', loadConfig);
  assert.equal(config.appTitle, 'BBL Recette'); assert.equal(config.apiUrl, '/bbl/api/'); assert.equal(config.pageSize, 25);
});

test('config : valeurs invalides refusées avec un message clair', () => {
  const bad = { BBL_API_URL: 'https://autre-site.com/api/', BBL_SYNC_SECONDS: '2', BBL_PAGE_SIZE: 'dix', BBL_GPS_TIMEOUT_SECONDS: '500', BBL_APP_TITLE: '<script>' };
  assert.throws(() => withEnv(bad, null, loadConfig), e => ['BBL_API_URL', 'BBL_SYNC_SECONDS', 'BBL_PAGE_SIZE', 'BBL_GPS_TIMEOUT_SECONDS', 'BBL_APP_TITLE'].every(k => e.message.includes(k)));
  assert.throws(() => withEnv({ BBL_API_URL: 'api' }, null, loadConfig), /BBL_API_URL/);
  assert.throws(() => withEnv({ BBL_RETRY_SECONDS: '601' }, null, loadConfig), /BBL_RETRY_SECONDS/);
});

test('config : bornes acceptées', () => {
  const { config } = withEnv({ BBL_SYNC_SECONDS: '5', BBL_RETRY_SECONDS: '600', BBL_GPS_TIMEOUT_SECONDS: '120', BBL_PAGE_SIZE: '100' }, null, loadConfig);
  assert.deepEqual([config.syncSeconds, config.retrySeconds, config.gpsTimeoutSeconds, config.pageSize], [5, 600, 120, 100]);
});

test('config : variable inconnue (ex. un secret) ignorée et signalée, jamais écrite dans la page', () => {
  const warn = console.warn; const msgs = []; console.warn = m => msgs.push(m);
  try {
    const { config } = withEnv({}, 'DATABASE_URL=postgres://secret\nBBL_PAGE_SIZE=12\n', loadConfig);
    assert.equal(config.pageSize, 12); assert.ok(!JSON.stringify(config).includes('secret'));
    assert.match(msgs.join(' '), /DATABASE_URL/);
  } finally { console.warn = warn; }
});

test('config : fichier désigné mais absent → erreur', () => {
  assert.throws(() => withEnv({ FRONTEND_ENV_FILE: path.join(os.tmpdir(), 'nexiste-pas-bbl.env') }, null, loadConfig), /introuvable/);
});

/* ---------- menu (layout.js) ---------- */
function loadLayout() {
  const doc = { addEventListener() {}, getElementById: () => ({}), body: { classList: { toggle() {} }, insertAdjacentHTML() {} } };
  const ctx = { document: doc, CONFIG: { pageSize: 10 }, render() {}, renderSheet() {}, esc: s => String(s).replace(/[<>&"]/g, ''), window: {} };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(SRC, 'layout.js'), 'utf8'), ctx); return ctx;
}
const btn = (k, on, chips) => ({ html: '<b>' + k + '</b>', on: !!on, chips: chips || [] });

test('menu DCM : rubriques regroupées, groupe actif ouvert, Paramètres en bas', () => {
  const L = loadLayout();
  const order = ['mgr:dash', 'mgr:val', 'mgr:def', 'mgr:alerts', 'mgr:fin', 'mgr:comm', 'mgr:ctr', 'mgr:bi', 'mgr:net', 'mgr:map', 'mgr:cap', 'mgr:hours', 'mgr:stock', 'mgr:vis', 'mgr:rpt', 'mgr:par'];
  const b = {}; order.forEach(k => { b[k] = btn(k, k === 'mgr:comm'); });
  b['mgr:val'].chips = [{ n: 6, r: false }]; b['mgr:alerts'].chips = [{ n: 12, r: true }];
  const m = L.menuItems(order, b);
  // (le faux esc du bac à sable retire « & » : « Ventes & finances » devient « Ventes  finances »)
  ['À traiter', 'Ventes  finances', 'Terrain  réseau', 'Stocks  visibilité'].forEach(g => assert.ok(m.main.includes('data-menu-g="' + g + '"'), g));
  order.filter(k => k !== 'mgr:par').forEach(k => assert.ok(m.main.includes('<b>' + k + '</b>'), k + ' présent une seule fois'));
  assert.equal(m.main.split('<b>mgr:val</b>').length, 2);
  assert.equal(m.bottom, '<b>mgr:par</b>'); assert.ok(!m.main.includes('mgr:par'));
  assert.match(m.main, /<div class="mg open act"><button class="mgh" data-menu-g="Ventes  finances"/, 'le groupe de la page active est ouvert');
  assert.match(m.main, /data-menu-g="À traiter"[^>]*aria-expanded="false"[^>]*><span>À traiter<\/span><span class="chip r"[^>]*>18</, 'groupe fermé : pastilles additionnées, rouge si une est rouge');
});

test('menu : choix ouvert / fermé de l’utilisateur conservé ; groupe d’une seule rubrique affiché à plat', () => {
  const L = loadLayout(); L.LAYOUT.groups['À traiter'] = true;
  const order = ['mgr:dash', 'mgr:val', 'mgr:fin'];
  const b = { 'mgr:dash': btn('mgr:dash', true), 'mgr:val': btn('mgr:val'), 'mgr:fin': btn('mgr:fin') };
  const m = L.menuItems(order, b);
  assert.ok(!m.main.includes('class="mg'), 'groupes réduits à une rubrique : pas de sous-menu');
  const order2 = ['mgr:dash', 'mgr:val', 'mgr:def']; const b2 = { 'mgr:dash': btn('mgr:dash', true), 'mgr:val': btn('mgr:val'), 'mgr:def': btn('mgr:def') };
  assert.match(L.menuItems(order2, b2).main, /class="mg open"/, 'ouvert par l’utilisateur bien que non actif');
});

test('menu : profils sans regroupement (terrain, structures, PDV) gardent l’ordre d’origine', () => {
  const L = loadLayout(); const order = ['com:home', 'com:pdv', 'com:net'];
  const b = {}; order.forEach(k => { b[k] = btn(k); });
  assert.deepEqual({ ...L.menuItems(order, b) }, { main: '<b>com:home</b><b>com:pdv</b><b>com:net</b>', bottom: '' });
});

test('menu direction : sous-menus Performance et Terrain', () => {
  const L = loadLayout(); const order = ['nat:dash', 'nat:bi', 'nat:fin', 'nat:stock', 'nat:map', 'nat:vis', 'nat:hours', 'nat:rpt'];
  const b = {}; order.forEach(k => { b[k] = btn(k, k === 'nat:dash'); });
  const m = L.menuItems(order, b);
  assert.ok(m.main.includes('data-menu-g="Performance"') && m.main.includes('data-menu-g="Terrain"'));
  order.forEach(k => assert.equal(m.main.split('<b>' + k + '</b>').length, 2, k));
});

/* ---------- carte (carte.js) ---------- */
function loadCarte() {
  const ctx = { CITY_GPS: { Abidjan: [5.35, -4.0], Bouaké: [7.69, -5.03] }, CITIES: { Abidjan: [100, 200], Bouaké: [300, 100] } };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(SRC, 'carte.js'), 'utf8'), ctx); return ctx;
}

test('carte : GPS réel utilisé tel quel ; sinon position approchée autour de la ville ; ville inconnue → rien', () => {
  const C = loadCarte();
  assert.deepEqual(JSON.parse(JSON.stringify(C.pdvLatLng({ lat: 5.1, lng: -4.2, city: 'Abidjan' }))), { ll: [5.1, -4.2], approx: false });
  const a = C.pdvLatLng({ lat: 5.1, lng: -4.2, demoPos: true, city: 'Abidjan', x: 110, y: 190 });
  assert.equal(a.approx, true); assert.ok(Math.abs(a.ll[0] - (5.35 + 10 * 0.004)) < 1e-9); assert.ok(Math.abs(a.ll[1] - (-4.0 + 10 * 0.004)) < 1e-9);
  assert.deepEqual(Array.from(C.pdvLatLng({ city: 'Bouaké' }).ll), [7.69, -5.03]);
  assert.equal(C.pdvLatLng({ city: 'Atlantis' }), null);
});

test('carte : la signature change quand les points changent (la carte est redessinée)', () => {
  const C = loadCarte();
  assert.equal(C.hashStr('abc'), C.hashStr('abc')); assert.notEqual(C.hashStr('abc'), C.hashStr('abd'));
  assert.equal(C.OSM_TILES, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
});
