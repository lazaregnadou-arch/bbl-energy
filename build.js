/* Assemble l'application en un seul fichier HTML autonome : dist/BBL_Energy.html
   Usage : node build.js */
'use strict';
const fs = require('fs'), path = require('path');
const A = f => fs.readFileSync(path.join(__dirname, 'app', f), 'utf8');
const engine = A('engine.js'), ui0 = A('ui.js'), ui7 = A('ui_v7.js');
const BOOT = '/* ============ Démarrage ============ */';
if (ui0.indexOf(BOOT) < 0) { console.error('Repère de démarrage introuvable dans ui.js'); process.exit(1); }
const ui = ui0.replace(BOOT, () => ui7 + '\n' + BOOT); // module V7.0 inséré avant le démarrage, dans le même script
const version = (engine.match(/ENGINE_VERSION = (\d+)/) || [])[1] || '?';
for (const [n, src] of [['engine.js', engine], ['ui.js', ui]]) { try { new Function(src); } catch (e) { console.error('Erreur de syntaxe dans ' + n + ' : ' + e.message); process.exit(1); } }
if (/<\/script/i.test(engine + ui)) { console.error('Séquence </script interdite dans le code'); process.exit(1); }
const html = A('index.template.html')
  .replace('{{ICONS}}', () => A('head_icons.html'))
  .replace('{{CSS}}', () => A('styles.css'))
  .replace('{{LOGO}}', () => A('logo.b64.txt').trim())
  .replace('{{ENGINE}}', () => engine).replace('{{UI}}', () => ui)
  .replace('{{VERSION}}', version + '.0').replace('{{DATE}}', new Date().toISOString().slice(0, 16).replace('T', ' '));
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'BBL_Energy.html'), html);
console.log('dist/BBL_Energy.html généré (' + Math.round(html.length / 1024) + ' Ko, moteur v' + version + ')');
