/* ============ BBL ENERGY — CONSTRUCTION DU FRONTEND ============
   Assemble l'interface en un seul fichier HTML autonome et copie les fichiers publics dans frontend/dist/ :
     BBL_Energy.html (interface + moteur partagé shared/engine.js), sw.js, manifest.webmanifest, icônes.
   Usage : npm run build (racine) ou node frontend/build.js. Réglages publics : frontend/.env (voir frontend/config.js).
   Le fichier BBL_Energy.html s'ouvre aussi seul dans Chrome ou Edge (démonstration sans serveur, données sur l'appareil). */
'use strict';
const fs = require('fs'), path = require('path');
const { loadConfig } = require('./config.js');
let CFG; try { CFG = loadConfig(); } catch (e) { console.error(e.message); process.exit(1); }
// FRONTEND_DIST_DIR : autre dossier de sortie (tests d'intégration : construction sans toucher à frontend/dist)
const SRC = path.join(__dirname, 'src'), PUB = path.join(__dirname, 'public'), DIST = process.env.FRONTEND_DIST_DIR ? path.resolve(process.env.FRONTEND_DIST_DIR) : path.join(__dirname, 'dist');
const A = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const engine = fs.readFileSync(path.join(__dirname, '..', 'shared', 'engine.js'), 'utf8'), ui0 = A('ui.js'), ui7 = A('ui_v7.js');
const BOOT = '/* ============ Démarrage ============ */';
if (ui0.indexOf(BOOT) < 0) { console.error('Repère de démarrage introuvable dans ui.js'); process.exit(1); }
const ui = ui0.replace(BOOT, () => ui7 + '\n' + A('carte.js') + '\n' + A('layout.js') + '\n' + BOOT); // module V7.0, cartes OpenStreetMap, mise en page (menu, pagination), avant le démarrage
const V = f => fs.readFileSync(path.join(__dirname, 'vendor', f), 'utf8'); // bibliothèques tierces intégrées (Leaflet, licence BSD-2 : vendor/leaflet/LICENSE)
const leafletJs = V('leaflet/leaflet.js').replace(/\/\/# sourceMappingURL=.*$/m, ''), leafletCss = V('leaflet/leaflet.css');
const version = (engine.match(/ENGINE_VERSION = (\d+)/) || [])[1] || '?';
for (const [n, src] of [['engine.js', engine], ['ui.js', ui], ['leaflet.js', leafletJs]]) { try { new Function(src); } catch (e) { console.error('Erreur de syntaxe dans ' + n + ' : ' + e.message); process.exit(1); } }
if (/<\/script/i.test(engine + ui + leafletJs) || /<\/style/i.test(leafletCss)) { console.error('Séquence </script interdite dans le code'); process.exit(1); }
const html = A('index.template.html')
  .replace('{{TITLE}}', () => CFG.config.appTitle)
  .replace('{{CONFIG}}', () => JSON.stringify(CFG.config))
  .replace('{{ICONS}}', () => A('head_icons.html'))
  .replace('{{CSS}}', () => leafletCss + '\n' + A('styles.css'))
  .replace('{{LEAFLET}}', () => leafletJs)
  .replace('{{LOGO}}', () => A('logo.b64.txt').trim())
  .replace('{{ENGINE}}', () => engine).replace('{{UI}}', () => ui)
  .replace('{{VERSION}}', version + '.0').replace('{{DATE}}', new Date().toISOString().slice(0, 16).replace('T', ' '));
fs.mkdirSync(DIST, { recursive: true });
// fichiers publics d'abord (icônes, service worker, manifeste), la page en dernier : le serveur recharge l'interface quand la page change
for (const f of ['sw.js', 'manifest.webmanifest']) fs.copyFileSync(path.join(PUB, f), path.join(DIST, f));
for (const f of fs.readdirSync(path.join(PUB, 'pwa'))) fs.copyFileSync(path.join(PUB, 'pwa', f), path.join(DIST, f));
fs.writeFileSync(path.join(DIST, 'BBL_Energy.html'), html);
console.log(path.relative(path.join(__dirname, '..'), path.join(DIST, 'BBL_Energy.html')).replace(/\\/g, '/') + ' généré (' + Math.round(html.length / 1024) + ' Ko, moteur v' + version + ', configuration ' + (CFG.file ? path.relative(path.join(__dirname, '..'), CFG.file) : 'par défaut') + ')');
