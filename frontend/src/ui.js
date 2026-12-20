/* ============ BBL ENERGY — INTERFACE (v7.0) ============
   Deux modes de fonctionnement, détectés automatiquement :
   - MODE LOCAL  : fichier ouvert directement (démo / poste unique). Données dans le navigateur de CET appareil.
                   Le changement de profil est une démonstration : ce n'est PAS une sécurité.
   - MODE SERVEUR: application servie par le backend BBL (backend/src/server.js). Connexion par identifiant et mot de passe,
                   droits appliqués par le serveur, base de données centralisée, synchronisation entre appareils.
*/
'use strict';
var $ = function (s) { return document.querySelector(s); };
var MODE = 'local';
var ME = null;                       // utilisateur connecté (mode serveur)
var SV = { v: 0, online: true, busy: false, outbox: [], failed: [], lastSync: 0, idx: null, scope: '', lim: {} }; // idx/scope/lim : synchronisation par différences
var KEY = 'bbl_energy_v7', OLD_KEY = 'bbl_energy_demo_v6';
var STORAGE_OK = true;
var DEMO = function () { return MODE === 'local' || (S && S.demo); };
var ROLE = function () { return MODE === 'server' ? (ME ? ME.role : null) : S.role; };

/* ---------- Persistance locale (mode local uniquement) ---------- */
function loadLocal() {
  var raw = null, st = null;
  try { raw = localStorage.getItem(KEY); st = raw ? JSON.parse(raw) : null; } catch (e) { st = null; if (raw) safeBackup('corrompu', raw); }
  if (!st) { try { var old = localStorage.getItem(OLD_KEY); if (old) { safeBackup('v6', old); st = migrate(JSON.parse(old)); } } catch (e) { st = null; } }
  else if (st.v !== ENGINE_VERSION) { safeBackup('v' + st.v, raw); st = migrate(st); }
  if (!st) st = seed();
  bindState(st); if (!S.role) S.role = 'manager';
}
function safeBackup(tag, raw) { try { localStorage.setItem('bbl_backup_' + tag + '_' + Date.now(), raw); } catch (e) { /* place insuffisante */ } }
function saveLocal() {
  if (MODE !== 'local') return;
  try { localStorage.setItem(KEY, JSON.stringify(S)); if (!STORAGE_OK) { STORAGE_OK = true; renderTop(); } }
  catch (e) { STORAGE_OK = false; renderTop(); }
}
window.addEventListener('storage', function (e) { if (MODE === 'local' && e.key === KEY && e.newValue) { try { bindState(JSON.parse(e.newValue)); render(); toast('Données mises à jour depuis un autre onglet'); } catch (x) { } } });
function localActor() {
  var r = S.role, s = S.session;
  if (r === 'dg' || r === 'daf' || r === 'rcom') return { role: r, ref: r + '1' };
  if (r === 'gsenior') return { role: 'gsenior', ref: 'gs1' }; if (r === 'gest') return { role: 'gest', ref: s.gest || 'g1' };
  return r === 'manager' ? { role: 'manager', ref: 'mgr1' } : r === 'commercial' ? { role: 'commercial', ref: s.com } : r === 'distributeur' ? { role: 'distributeur', ref: s.org }
    : r === 'partenaire' ? { role: 'partenaire', ref: s.partner } : r === 'pdv' ? { role: 'pdv', ref: s.pdv } : { role: 'cdi', ref: s.cdi };
}

/* ---------- Exécution d'une opération (atomique dans les deux modes) ---------- */
var OFFLINE_OK = { visitStart: 1, visitFinish: 1, pdvCreate: 1 };
async function run(cmd, payload, opts) {
  opts = opts || {};
  if (SV.busy) return null;
  // identifiant unique d'opération : une retransmission (réseau coupé, réponse perdue) n'est appliquée qu'une fois par le serveur
  if (OFFLINE_OK[cmd] && !payload.opId) payload.opId = 'OP-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  if (MODE === 'local') {
    var snap = JSON.stringify(S);
    try { var r = runCommand(cmd, payload, localActor()); saveLocal(); if (r.msg && !r.quiet && !opts.silent) toast(r.msg); if (opts.close !== false) closeSheet(); return r; }
    catch (e) { bindState(JSON.parse(snap)); if (e.biz) { toast(e.message); return null; } console.error(e); toast('Erreur technique : ' + e.message + ' — opération annulée, données inchangées.'); return null; }
  }
  setBusy(true);
  try {
    var res = await api('cmd', cmdBody(cmd, payload));
    applyServer(res); if (res.result && res.result.msg && !res.result.quiet && !opts.silent) toast(res.result.msg); if (opts.close !== false) closeSheet(); return res.result || {};
  } catch (e) {
    if (e.offline && OFFLINE_OK[cmd]) { queueOffline(cmd, payload); if (opts.close !== false) closeSheet(); if (!opts.silent) toast('Hors connexion : opération gardée sur ce téléphone, envoi automatique au retour du réseau (heures réelles conservées).'); return { queued: true }; }
    if (!e.auth) toast(e.message); return null;
  } finally { setBusy(false); render(); }
}
function setBusy(b) { SV.busy = b; document.body.classList.toggle('busy', b); }

/* ---------- API serveur ---------- */
var API = CONFIG.apiUrl; // chemin de l'API (frontend/.env : BBL_API_URL)
async function api(path, body, method) {
  var r;
  try { r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: body ? { 'Content-Type': 'application/json', 'X-BBL': '1' } : { 'X-BBL': '1' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', cache: 'no-store' }); }
  catch (e) { SV.online = false; renderTop(); var er = new Error('Serveur injoignable : vérifiez la connexion réseau. Aucune donnée n’a été modifiée.'); er.offline = true; throw er; }
  if (!SV.online) { SV.online = true; renderTop(); }
  if (r.status === 401 && path !== 'login') { ME = null; renderLogin('Session expirée : reconnectez-vous.'); var ea = new Error('Session expirée'); ea.auth = true; throw ea; }
  if (r.status === 204) return null;
  var j = await r.json().catch(function () { return null; });
  if (!r.ok) throw new Error((j && j.error) || ('Erreur serveur (' + r.status + ')'));
  return j;
}
/* synchronisation par différences : le navigateur indique sa version ; le serveur renvoie seulement ce qui a changé
   (ou la vue complète si nécessaire). Sans idx (ancienne copie), on demande la vue complète. */
function cmdBody(cmd, payload) { return { cmd: cmd, payload: payload, since: SV.idx ? SV.v : 0, d: SV.idx ? 1 : 0, scope: SV.scope }; }
function applyServer(res) {
  if (!res) return;
  if (res.delta) {
    if (!SV.idx || res.from !== SV.v || !S) { SV.idx = null; setTimeout(function () { pull(true); }, 0); return; } // ne devrait pas arriver : resynchronisation complète
    try { applyDelta(S, SV.idx, SV.lim, res.delta); bindState(S); SV.v = res.v; }
    catch (e) { console.error(e); SV.idx = null; setTimeout(function () { pull(true); }, 0); return; }
  } else if (res.state) {
    bindState(res.state); SV.v = res.v; SV.idx = res.idx || null; SV.scope = res.scope || ''; SV.lim = res.lim || {};
  } else return;
  SV.lastSync = Date.now();
  if (ME && ME.role !== 'manager') { try { localStorage.setItem('bbl_cache_' + ME.login, JSON.stringify({ v: SV.v, state: S, idx: SV.idx, scope: SV.scope, lim: SV.lim, ts: Date.now() })); localStorage.setItem('bbl_last_me', JSON.stringify(ME)); } catch (e) { } }
  S.role = ME.role; S.session = { com: ME.role === 'commercial' ? ME.ref : null, org: ME.role === 'distributeur' ? ME.ref : null, partner: ME.role === 'partenaire' ? ME.ref : null, pdv: ME.role === 'pdv' ? ME.ref : null, cdi: ME.role === 'cdi' ? ME.ref : null };
}
async function pull(force) {
  if (MODE !== 'server' || !ME || SV.busy) return;
  if (!force && UI.sheet) return; // fenêtre de saisie ouverte : on synchronisera à sa fermeture
  try { var res = await api('state?since=' + (force ? 0 : SV.v) + (SV.idx && !force ? '&d=1&scope=' + encodeURIComponent(SV.scope || '') : '')); var before = unreadAll(); if (res) { applyServer(res); renderKeep(); var after = unreadAll(); if (after > before) systemNotify(after - before); } await flushOutbox(); }
  catch (e) { /* hors ligne : on réessaiera */ }
}
/* rafraîchit l'écran sans perdre ce que l'utilisateur est en train de saisir */
function renderKeep() {
  var keep = {}, act = document.activeElement, actId = act && act.id, sel = null;
  document.querySelectorAll('#view input[id], #view select[id], #view textarea[id]').forEach(function (e) { keep[e.id] = e.type === 'checkbox' ? e.checked : e.value; });
  try { if (actId && act.selectionStart != null) sel = [act.selectionStart, act.selectionEnd]; } catch (x) { }
  render();
  Object.keys(keep).forEach(function (id) { var e = document.getElementById(id); if (!e) return; if (e.type === 'checkbox') e.checked = keep[id]; else if (e.tagName !== 'SELECT' || Array.prototype.some.call(e.options, function (o) { return o.value === keep[id]; })) e.value = keep[id]; });
  if (actId) { var f = document.getElementById(actId); if (f) { f.focus(); try { if (sel) f.setSelectionRange(sel[0], sel[1]); } catch (x) { } } }
}
function unreadAll() { return S ? notifKeysOf({ role: ME.role, ref: ME.ref }).reduce(function (a, k) { return a + unread(k); }, 0) : 0; }
function systemNotify(n) { try { if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification('BBL Energy', { body: n + ' nouvelle(s) notification(s)' }); } catch (e) { } }
/* file d'attente hors connexion (visites et créations de PDV) */
function obKey() { return 'bbl_outbox_' + (ME ? ME.login : 'x'); }
function loadOutbox() { try { SV.outbox = JSON.parse(localStorage.getItem(obKey()) || '[]'); SV.failed = JSON.parse(localStorage.getItem(obKey() + '_ko') || '[]'); } catch (e) { SV.outbox = []; } }
function saveOutbox() { try { localStorage.setItem(obKey(), JSON.stringify(SV.outbox)); localStorage.setItem(obKey() + '_ko', JSON.stringify(SV.failed)); } catch (e) { toast('Mémoire du téléphone pleine : synchronisez dès que possible.'); } }
function queueOffline(cmd, payload) { payload.offline = true; payload.ts = payload.ts || Date.now(); payload.opId = payload.opId || 'OP-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); SV.outbox.push({ id: ref('Q'), cmd: cmd, payload: payload, ts: Date.now() }); saveOutbox(); renderTop(); }
async function flushOutbox() {
  if (!SV.outbox.length || SV.flushing) return; SV.flushing = true;
  try { while (SV.outbox.length) { var q = SV.outbox[0];
      try { var res = await api('cmd', cmdBody(q.cmd, q.payload)); applyServer(res); SV.outbox.shift(); saveOutbox(); toast('Synchronisé : ' + ((res.result && res.result.msg) || q.cmd)); }
      catch (e) { if (e.offline || e.auth) break; SV.failed.push({ q: q, err: e.message, ts: Date.now() }); SV.outbox.shift(); saveOutbox(); toast('Opération hors connexion refusée par le serveur : ' + e.message); } }
  } finally { SV.flushing = false; renderTop(); render(); }
}
window.addEventListener('online', function () { pull(true); });
document.addEventListener('visibilitychange', function () { if (!document.hidden) pull(); });

/* ---------- UI ---------- */
var UI = { pv: 'home', bi: 'wow', biMode: 'roll', mgr: 'dash', com: 'home', org: 'home', cdi: 'sell', sheet: null, visit: null, sell: null, mapLayer: 'statut', mapCity: null, period: 30, par: 'gen' };
var roleLabel = function () { return actorName(MODE === 'server' ? { role: ME.role, ref: ME.ref, name: ME.name } : localActor()); };
var toastT;
function toast(m) { var el = $('#toast'); if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = m; el.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(function () { el.style.display = 'none'; }, Math.min(9000, 2800 + m.length * 25)); }
function sheet(h) { UI.sheet = h; renderSheet(); }
function closeSheet() { var was = !!UI.sheet; UI.sheet = null; renderSheet(); if (was && MODE === 'server') setTimeout(function () { pull(); }, 50); }
function renderSheet() { var host = $('#sheet'); var html = UI.sheet ? '<div class="ov" data-a="ovclose"><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div><button data-a="closesheet" style="float:right;font-size:13px;color:#888;padding:2px 4px">Fermer ✕</button>' + (typeof UI.sheet === 'function' ? UI.sheet() : UI.sheet) + '</div></div>' : '';
  if (html !== renderSheet.last) { host.innerHTML = html; renderSheet.last = html; } }

var I = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/></svg>',
  box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h13v4"/><path d="M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2z"/><circle cx="16" cy="14.5" r="1.2" fill="currentColor"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.6-5.5 6.5-5.5s5.5 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .6 3.2 2.5 3.8 5.5"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="4"/></svg>',
  ret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>'
};
var ic = function (k, s) { s = s || 16; return I[k].replace('<svg', '<svg width="' + s + '" height="' + s + '"'); };
var evoTag = function (e) { return e === null ? '<span class="muted">—</span>' : '<b style="color:' + (e >= 0 ? '#2e7d32' : '#B83227') + '">' + (e >= 0 ? '▲' : '▼') + ' ' + Math.abs(e) + ' %</b>'; };

/* ---------- Export CSV (séparateur « ; », compatible Excel FR) ---------- */
function csv(name, rows) {
  var txt = '﻿' + rows.map(function (r) { return r.map(function (c) { var v = c == null ? '' : String(c); if (/^[=+\-@]/.test(v) && isNaN(Number(v))) v = "'" + v; return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'); }).join('\r\n');
  var b = new Blob([txt], { type: 'text/csv;charset=utf-8' }); var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name + '_' + new Date().toISOString().slice(0, 10) + '.csv'; document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500); toast('Fichier ' + a.download + ' téléchargé');
}
var dcsv = function (ts) { return ts ? new Date(ts).toLocaleString('fr-FR') : ''; };

/* ---------- Photo et GPS réels ---------- */
var hash = function (s) { var h = 0; for (var i = 0; i < s.length; i += 97) h = (h * 31 + s.charCodeAt(i)) | 0; return h.toString(16) + s.length; };
function readPhoto(file, label, cb) {
  if (!file || !/^image\//.test(file.type)) { toast('Fichier non reconnu comme photo.'); return; }
  var fr = new FileReader(); fr.onerror = function () { toast('Lecture de la photo impossible.'); };
  fr.onload = function () { var h = hash(fr.result); var img = new Image(); img.onerror = function () { toast('Photo illisible.'); };
    img.onload = function () { var ph = visualHash(img); var w = Math.min(1000, img.width), hh = Math.round(img.height * w / img.width); var c = document.createElement('canvas'); c.width = w; c.height = hh; var x = c.getContext('2d');
      x.drawImage(img, 0, 0, w, hh); x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(0, hh - 40, w, 40); x.fillStyle = '#E59A12'; x.font = 'bold 18px sans-serif';
      x.fillText(label + ' · ' + new Date().toLocaleString('fr-FR'), 12, hh - 14); cb(c.toDataURL('image/jpeg', .72), h, ph); }; img.src = fr.result; };
  fr.readAsDataURL(file);
}
/* empreinte visuelle 64 bits (« dHash ») calculée sur le téléphone, avant l'horodatage : deux photos de la même façade donnent des empreintes proches */
function visualHash(img) { try { var c = document.createElement('canvas'); c.width = 9; c.height = 8; var x = c.getContext('2d'); x.drawImage(img, 0, 0, 9, 8); var d = x.getImageData(0, 0, 9, 8).data; var bits = '';
  for (var y = 0; y < 8; y++) for (var i = 0; i < 8; i++) { var a = (y * 9 + i) * 4, b = a + 4; bits += (d[a] * .299 + d[a + 1] * .587 + d[a + 2] * .114) > (d[b] * .299 + d[b + 1] * .587 + d[b + 2] * .114) ? '1' : '0'; }
  var hex = ''; for (var k = 0; k < 64; k += 4) hex += parseInt(bits.substr(k, 4), 2).toString(16); return hex; } catch (e) { return ''; } }
function fakePhoto(label) {
  var c = document.createElement('canvas'); c.width = 640; c.height = 420; var x = c.getContext('2d');
  var g = x.createLinearGradient(0, 0, 640, 420); g.addColorStop(0, '#5a4a3a'); g.addColorStop(1, '#2b2b30'); x.fillStyle = g; x.fillRect(0, 0, 640, 420);
  for (var i = 0; i < 9; i++) { x.fillStyle = ['#E59A12', '#C0392B', '#2e7d32', '#f4d03f', '#ff8c42'][i % 5]; x.fillRect(70 + i * 56, 170, 40, 90); }
  x.fillStyle = '#ddd'; x.fillRect(50, 260, 540, 10); x.fillStyle = 'rgba(0,0,0,.55)'; x.fillRect(0, 370, 640, 50); x.fillStyle = '#E59A12'; x.font = 'bold 20px sans-serif';
  x.fillText(label + ' · ' + new Date().toLocaleString('fr-FR'), 14, 402); x.fillStyle = '#fff'; x.font = 'bold 15px sans-serif'; x.fillText('PHOTO FICTIVE — DÉMONSTRATION ' + Math.random().toString(36).slice(2, 6), 14, 30);
  return c.toDataURL('image/jpeg', .7);
}
function getGPS() {
  return new Promise(function (res) {
    if (!('geolocation' in navigator)) return res({ err: 'Géolocalisation non disponible sur cet appareil' });
    if (!window.isSecureContext) return res({ err: 'GPS bloqué : l’application doit être ouverte en HTTPS' });
    navigator.geolocation.getCurrentPosition(function (p) { res({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: Math.round(p.coords.accuracy), at: Date.now() }); },
      function (e) { res({ err: e.code === 1 ? 'Autorisation GPS refusée' : e.code === 3 ? 'GPS : délai dépassé' : 'Position indisponible' }); }, { enableHighAccuracy: true, timeout: CONFIG.gpsTimeoutSeconds * 1000, maximumAge: 30000 });
  });
}

/* ---------- Carte nationale (OpenStreetMap) ---------- */
function ciMap(opts) {
  opts = opts || {}; var layer = opts.layer || 'statut'; var list = opts.pdvs || S.pdvs;
  var openAl = {}; S.alerts.forEach(function (a) { if (a.status !== 'résolue') openAl[a.target] = 1; });
  var col = function (p) { var st = pdvStatus(p);
    if (layer === 'ruptures') return openAl[p.id] ? '#B83227' : '#c9c6be';
    if (layer === 'nouveaux') return st === 'Nouveau actif' || st === 'Réactivé' ? '#E59A12' : '#c9c6be';
    return st === 'Inactif' ? '#9a9a9a' : st === 'Créé' ? '#ffffff' : st === 'Nouveau actif' || st === 'Réactivé' ? '#E59A12' : '#1D1D22'; };
  var points = list.map(function (p) { var pos = pdvLatLng(p); if (!pos) return null; var c = col(p);
    return { id: p.id, ll: pos.ll, approx: pos.approx, color: c, stroke: c === '#ffffff' ? '#1D1D22' : '#fff', title: p.name + ' — ' + pdvStatus(p), action: 'pdv' }; }).filter(Boolean);
  var marks = S.orgs.filter(function (o) { return o.type !== 'BBL' && CITY_GPS[o.city]; }).map(function (o) { var g = CITY_GPS[o.city], d = o.type === 'Partenaire' ? 0.03 : -0.03;
    return { ll: [g[0] + 0.03, g[1] + d], label: o.type[0], color: o.type === 'Partenaire' ? '#E59A12' : '#1D1D22', title: o.type + ' · ' + shortName(o.id) }; });
  var halos = layer === 'ruptures' ? Object.keys(CITY_GPS).map(function (n) { var k = S.alerts.filter(function (a) { if (a.status === 'résolue') return false; var o = a.target.indexOf('org:') === 0 ? org(a.target.slice(4)) : null; var p = pdv(a.target); return (o && o.city === n) || (p && p.city === n); }).length;
    return k ? { ll: CITY_GPS[n], m: 4000 + k * 2500, color: '#B83227' } : null; }).filter(Boolean) : [];
  return osmMap({ key: 'ci', points: points, marks: marks, halos: halos, filtre: opts.filtre || '', label: 'Carte des points de vente' });
}
function bars(data, h, opt) {
  h = h || 120; opt = opt || {}; var w = 340, pad = 4, max = Math.max.apply(null, [1].concat(data.map(function (d) { return d.v; }))); var bw = (w - pad) / data.length;
  return '<svg class="chart" viewBox="0 0 ' + w + ' ' + (h + 16) + '">' + data.map(function (d, i) { var hh = Math.max(0, d.v) / max * (h - 8);
    return '<rect x="' + (pad + i * bw + bw * .15) + '" y="' + (h - hh) + '" width="' + (bw * .7) + '" height="' + hh + '" rx="3" fill="' + (d.c || (i === data.length - 1 ? '#E59A12' : '#1D1D22')) + '"><title>' + esc(d.l) + ' : ' + (opt.val ? opt.val(d.v) : d.v) + '</title></rect><text x="' + (pad + i * bw + bw / 2) + '" y="' + (h + 11) + '" font-size="8" text-anchor="middle" fill="#888">' + esc(d.l) + '</text>' + (opt.val ? '<text x="' + (pad + i * bw + bw / 2) + '" y="' + (h - hh - 3) + '" font-size="7.5" text-anchor="middle" fill="#555">' + opt.val(d.v) + '</text>' : ''); }).join('') + '</svg>';
}
var gauge = function (v, lbl) { return '<div><div class="row between small"><span>' + lbl + '</span><b>' + v + ' %</b></div><div class="bar mt8"><i style="width:' + Math.min(100, Math.max(0, v)) + '%;background:' + (v >= 100 ? '#1D1D22' : v >= 80 ? '#E59A12' : '#B83227') + '"></i></div></div>'; };

/* ============ Mouvements, validations, défectueux ============ */
var ST_CHIP = { 'en attente': 'y', 'approuvé': 'g', 'en transit': 'k', 'litige': 'r', 'refusé': 'r', 'annulé': 'n', 'clôturé': '' };
var mvLines = function (m) { return m.lines.map(function (l) { return m.type === T_ADJ ? P(l.sku).short + ' : ' + packs(l.before, l.sku) + ' → ' + packs(l.counted, l.sku) + ' compté' : P(l.sku).short + ' ' + packs(l.units, l.sku) + (l.received != null && l.received !== l.units ? ' (reçu ' + packs(l.received, l.sku) + ')' : ''); }).join(' · '); };
var canValidate = function (m) { return ROLE() === 'manager' || (!!m && ROLE() === 'gest' && m.from === myLoc() && m.type !== T_ADJ); }; // la gestionnaire valide les demandes adressées à son stock
var myLoc = function () { return actorLoc(MODE === 'server' ? { role: ME.role, ref: ME.ref } : localActor()); };
function moveRow(m, opts) {
  opts = opts || {}; var age = Math.max(1, Math.round((now() - m.ts) / HOUR));
  return '<div class="it" style="align-items:flex-start">' + (opts.check ? '<input type="checkbox" class="mvchk" aria-label="Sélectionner ' + m.id + '" data-x="' + m.id + '" ' + (UI.sel && UI.sel[m.id] ? 'checked' : '') + ' data-ch="mvsel" style="margin-top:4px;width:18px;height:18px">' : '') +
    '<div style="flex:1;cursor:pointer" data-a="mvsheet" data-x="' + m.id + '"><div class="t">' + (m.urgent ? '<span class="chip r" style="padding:1px 6px">URGENT</span> ' : '') + esc(m.type) + '</div>' +
    '<div class="xs muted">' + m.id + ' · ' + esc(locName(m.from)) + ' → ' + esc(m.to === m.from ? 'même stock' : locName(m.to)) + '</div><div class="xs">' + mvLines(m) + '</div><div class="xs muted">demandé par ' + esc(m.by) + ' · il y a ' + (age < 48 ? age + ' h' : Math.round(age / 24) + ' j') + '</div></div>' +
    '<span class="chip ' + (ST_CHIP[m.status] || '') + '">' + m.status + '</span></div>';
}
function moveSheet(id) {
  var m = S.moves.find(function (x) { return x.id === id; }); if (!m) return '<h3>Mouvement introuvable</h3><p class="small muted">Il a peut-être été modifié entre-temps.</p>';
  var v = m.lines.reduce(function (a, l) { return a + (l.units / PK) * (m.price ? m.price[l.sku] : P(l.sku).cess); }, 0);
  var mine = myLoc() === m.from || myLoc() === m.to;
  var credit = '';
  if (m.status === 'en attente' && m.to.indexOf('org:') === 0 && m.price && canValidate(m)) { var o = m.to.slice(4), c = contractOf(o); if (c) { var after = confiedOf(o) + dueOf(o) + v; credit = '<div class="note mt8' + (after > c.credit ? '" style="background:#FBE9E7;border-color:#B83227' : ' g') + '">Crédit après opération : <b>' + fmtM(after) + ' F</b> / plafond ' + fmtM(c.credit) + ' F' + (after > c.credit ? ' — <b>dépassement</b>' : '') + '</div>'; } }
  return '<h3>' + esc(m.type) + '</h3><div class="row wrap" style="gap:6px"><span class="chip ' + (ST_CHIP[m.status] || '') + '">' + m.status + '</span><span class="chip n">' + m.id + '</span>' + (m.urgent ? '<span class="chip r">urgent</span>' : '') + '</div>' +
    '<table class="tbl mt12"><tr><td class="muted">Expéditeur</td><td>' + esc(locName(m.from)) + '</td></tr><tr><td class="muted">Destinataire</td><td>' + esc(locName(m.to)) + '</td></tr>' +
    '<tr><td class="muted">Date et heure</td><td>' + dt(m.ts) + '</td></tr><tr><td class="muted">Produits</td><td>' + mvLines(m) + '</td></tr>' +
    (m.docRef ? '<tr><td class="muted">Document</td><td>' + esc(m.docRef) + '</td></tr>' : '') +
    (m.price && m.to.indexOf('org:') === 0 && contractOf(m.to.slice(4)) ? '<tr><td class="muted">Contrat applicable</td><td>' + contractOf(m.to.slice(4)).id + ' · ' + m.lines.map(function (l) { return P(l.sku).short + ' ' + fmt(m.price[l.sku]) + '/pk'; }).join(' · ') + '</td></tr>' : '') +
    '<tr><td class="muted">' + (m.from.indexOf('gst:') === 0 ? 'Validé par' : 'Manager validateur') + '</td><td>' + esc(m.validator || '— en attente') + '</td></tr>' + (m.type !== T_ADJ ? '<tr><td class="muted">Valeur</td><td>' + fmt(v) + (m.price ? ' (prix du contrat)' : '') + '</td></tr>' : '') +
    (m.sale ? '<tr><td class="muted">Vente liée</td><td>' + m.sale + '</td></tr>' : '') + (m.note ? '<tr><td class="muted">Motif</td><td>' + esc(m.note) + '</td></tr>' : '') + (m.reason ? '<tr><td class="muted">Motif du refus / annulation</td><td>' + esc(m.reason) + '</td></tr>' : '') + '</table>' + credit +
    '<div class="sec-t">Historique de validation</div><div class="list">' + (m.hist || []).map(function (h) { return '<div class="it" style="padding:6px 0"><div class="small" style="flex:1">' + esc(h.what) + '<div class="xs muted">' + dt(h.ts) + ' · ' + esc(h.who) + '</div></div></div>'; }).join('') + '</div>' +
    (m.status === 'en attente' ? (canValidate(m) ? '<label class="f" for="mv_r">Motif (obligatoire en cas de refus)</label><input id="mv_r" class="inp" placeholder="Ex. stock à réserver pour un autre client">' +
      '<div class="grid2 mt12"><button class="btn line" data-a="mvrefuse" data-x="' + m.id + '">Refuser</button><button class="btn gold" data-a="mvok" data-x="' + m.id + '">Approuver</button></div>' :
      '<div class="note mt12">Validation réservée ' + (m.from.indexOf('gst:') === 0 ? 'à la gestionnaire (' + esc(uname(m.from.slice(4))) + ')' : 'exclusivement au manager BBL compétent') + '.</div>' + (mine ? '<button class="btn line mt8" data-a="mvcancel" data-x="' + m.id + '">Annuler ma demande</button>' : '')) : '') +
    (m.status === 'litige' && canValidate() ? '<div class="note mt12" style="background:#FBE9E7;border-color:#B83227">Écart de ' + fmtN(m.gap / PK) + ' pack(s) entre expédié et reçu. Aucune correction sans votre décision.' + (m.sale ? ' En cas de perte, la vente liée est réduite d’autant.' : '') + '</div>' +
      '<div class="grid2 mt8"><button class="btn line sm" style="width:100%" data-a="litok" data-x="' + m.id + '|perte">Constater la perte</button><button class="btn sm" style="width:100%" data-a="litok" data-x="' + m.id + '|retrouvé">Quantité retrouvée</button></div>' : '');
}
/* actions possibles pour l'acteur connecté : expédier ce qu'il détient, réceptionner ce qu'il attend */
function myMoveCards(loc) {
  var toShip = S.moves.filter(function (m) { return m.from === loc && m.status === 'approuvé'; });
  var toRec = S.moves.filter(function (m) { return m.status === 'en transit' && (m.to === loc || (m.from === loc && isPdvLoc(m.to) && !(pdv(m.to) || {}).connected)); });
  return toRec.map(function (m) { return '<div class="card" style="border:2px solid var(--gold)"><div class="row between"><b>📦 ' + (isPdvLoc(m.to) ? 'Livraison PDV à constater' : 'À réceptionner') + '</b><span class="chip k">en transit</span></div>' +
    '<div class="xs muted">' + m.id + ' · ' + esc(m.type) + ' · ' + (m.from === 'ext' ? 'approuvé' : 'expédié') + ' le ' + dt(m.shipTs) + (isPdvLoc(m.to) ? ' · ' + esc(locName(m.to)) : '') + (m.docRef ? ' · ' + esc(m.docRef) : '') + '</div>' +
    '<div class="list mt8">' + m.lines.map(function (l, i) { return '<div class="it" style="padding:6px 0"><label class="small" style="flex:1" for="rc_' + m.id + '_' + i + '">' + P(l.sku).short + ' · attendu ' + packs(l.units, l.sku) + '</label><input class="inp" style="width:80px;padding:7px" inputmode="numeric" id="rc_' + m.id + '_' + i + '" value="' + (l.units / P(l.sku).upp) + '"> <span class="xs muted">pk</span></div>'; }).join('') + '</div>' +
    '<button class="btn gold mt8" data-a="receive" data-x="' + m.id + '">Confirmer la quantité reçue</button><p class="xs muted mt8">Comptez avant de confirmer. Un écart ouvre automatiquement un dossier de litige chez le manager.</p></div>'; }).join('') +
  toShip.map(function (m) { return '<div class="card" style="border:2px solid var(--green)"><div class="row between"><b>✅ Approuvé · à préparer et expédier</b><span class="chip g">réservé</span></div>' +
    '<div class="xs muted">' + m.id + ' · ' + esc(m.type) + ' → ' + esc(locName(m.to)) + '</div><div class="small mt8">' + mvLines(m) + '</div>' +
    '<button class="btn mt8" data-a="ship" data-x="' + m.id + '">Expédier (débit du stock et mise en transit)</button></div>'; }).join('');
}
function myRequests(loc) {
  var L = S.moves.filter(function (m) { return (m.from === loc || m.to === loc) && ['en attente', 'refusé', 'litige', 'annulé'].indexOf(m.status) >= 0 && now() - m.ts < 30 * DAY
    && !(loc.indexOf('gst:') === 0 && m.from === loc && m.status === 'en attente' && m.type !== T_ADJ); }) // gestionnaire : déjà dans « Demandes à traiter ».sort(function (a, b) { return b.ts - a.ts; });
  return L.length ? '<div class="sec-t">Mes demandes de mouvement</div><div class="card list">' + L.slice(0, 8).map(function (m) { return moveRow(m); }).join('') + '</div>' : '';
}
function stockStates(loc) {
  var n = function (k) { return fmtN(sumKey(k, loc) / PK); }; var tr = incoming(loc).reduce(function (a, m) { return a + m.lines.reduce(function (b, l) { return b + l.units; }, 0); }, 0);
  var dispo = PRODUCTS.reduce(function (a, p) { return a + avail(loc, p.sku); }, 0);
  return '<div class="grid3 mt8">' + [['Disponible', fmtN(dispo / PK)], ['Réservé', n('res')], ['En transit', fmtN(tr / PK)], ['Quarantaine', n('quar')], ['Défectueux', n('defst')], ['En litige', n('lit')]]
    .map(function (x) { return '<div class="kpi" style="box-shadow:none;background:var(--soft-g);padding:8px 10px"><div class="l">' + x[0] + '</div><div class="v" style="font-size:16px">' + x[1] + ' <span class="xs muted">pk</span></div></div>'; }).join('') + '</div>';
}
function exportMoves(L) { csv('mouvements', [['Référence', 'Date', 'Type', 'Expéditeur', 'Destinataire', 'Produit', 'Unités', 'Packs', 'Reçu (u)', 'Statut', 'Demandé par', 'Validateur', 'Motif']].concat(
  [].concat.apply([], L.map(function (m) { return m.lines.map(function (l) { return [m.id, dcsv(m.ts), m.type, locName(m.from), locName(m.to), P(l.sku).name, l.units, (l.units / P(l.sku).upp).toFixed(2).replace('.', ','), l.received == null ? '' : l.received, m.status, m.by, m.validator || '', m.reason || m.note || '']; }); })))); }

/* ---------- Espace manager : Validations de stock ---------- */
function mVal() {
  var P_ = S.moves.filter(function (m) { return m.status === 'en attente'; }).sort(function (a, b) { return b.urgent - a.urgent || a.ts - b.ts; });
  var tr = S.moves.filter(function (m) { return m.status === 'en transit'; }), late = tr.filter(function (m) { return now() - m.shipTs > 24 * HOUR; }), lit = S.moves.filter(function (m) { return m.status === 'litige'; });
  var defs = S.defects.filter(function (d) { return d.status === 'en quarantaine'; }), adj = P_.filter(function (m) { return m.type === T_ADJ; });
  var nSel = P_.filter(function (m) { return UI.sel && UI.sel[m.id]; }).length;
  var k = [['En attente', P_.length, 'y'], ['Urgentes', P_.filter(function (m) { return m.urgent; }).length, 'r'], ['En transit', tr.length, ''], ['Réceptions non confirmées', late.length, 'y'], ['Litiges', lit.length, 'r'], ['Défectueux à traiter', defs.length, 'y'], ['Ajustements', adj.length, '']];
  return (!canValidate() ? '<div class="note mb8" style="background:#FBE9E7;border-color:#B83227"><b>Lecture seule.</b> La validation est réservée au manager BBL compétent.</div>' : '<div class="note g mb8">Aucune sortie physique de marchandises sans votre approbation. Chaque approbation re-vérifie le stock réellement libre.</div>') +
    '<div class="grid3">' + k.map(function (x) { return '<div class="kpi" style="padding:9px 10px"><div class="l">' + x[0] + '</div><div class="v" style="font-size:20px;' + (x[1] && x[2] === 'r' ? 'color:#B83227' : '') + '">' + x[1] + '</div></div>'; }).join('') + '</div>' +
    '<div class="sec-t row between"><span>Demandes en attente</span>' + (canValidate() && P_.length ? '<button class="chip g" data-a="selall">' + (nSel === P_.length ? 'Tout désélectionner' : 'Tout sélectionner') + '</button>' : '') + '</div>' +
    '<div class="card list">' + (P_.map(function (m) { return moveRow(m, { check: canValidate() }); }).join('') || '<div class="small muted">Aucune demande en attente</div>') + '</div>' +
    (canValidate() && P_.length ? '<button class="btn gold" data-a="mvbatch" ' + (nSel ? '' : 'disabled') + '>Approuver la sélection (' + nSel + ')</button><p class="xs muted mt8">Validation groupée : chaque mouvement est contrôlé et conserve son propre historique ; un mouvement bloqué n’empêche pas les autres.</p>' : '') +
    (lit.length ? '<div class="sec-t">Litiges de quantité</div><div class="card list">' + lit.map(function (m) { return moveRow(m); }).join('') + '</div>' : '') +
    (defs.length ? '<div class="sec-t">Déclarations de produits défectueux</div><div class="card list">' + defs.map(defRow).join('') + '</div>' : '') +
    '<div class="sec-t">En transit</div><div class="card list">' + (tr.map(function (m) { return moveRow(m); }).join('') || '<div class="small muted">Aucun</div>') + '</div>' +
    myMoveCards('dir') +
    '<div class="sec-t">Historique récent</div><div class="card list">' + S.moves.filter(function (m) { return ['clôturé', 'refusé', 'annulé'].indexOf(m.status) >= 0; }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 8).map(function (m) { return moveRow(m); }).join('') + '</div>' +
    '<button class="btn line" data-a="csvmoves">Exporter tous les mouvements (CSV / Excel)</button>';
}

/* ---------- Module produits défectueux ---------- */
var DEF_CHIP = { 'en quarantaine': 'r', 'expertise': 'y', 'retour en cours': 'k', 'remplacement en cours': 'k', 'clôturé': '' };
var defRow = function (d) { return '<div class="it" data-a="defsheet" data-x="' + d.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + P(d.sku).short + ' · ' + packs(d.units, d.sku) + '</div>' +
  '<div class="xs muted">' + d.id + ' · ' + esc(d.motif) + ' · ' + esc(locName(d.loc)) + (d.lot ? ' · lot ' + esc(d.lot) : '') + '</div><div class="xs muted">' + dt(d.ts) + ' · valeur ' + fmt(defValue(d)) + '</div></div><span class="chip ' + (DEF_CHIP[d.status] || '') + '">' + d.status + '</span></div>'; };
function defSheet(id) {
  var d = S.defects.find(function (x) { return x.id === id; }); if (!d) return '<h3>Déclaration introuvable</h3>';
  var decs = Object.keys(DEC).filter(function (k) { return !(d.status === 'expertise' && k === 'expertise') && !(d.loc === 'dir' && (k === 'retour' || k === 'remplacement')); });
  return '<h3>Déclaration ' + d.id + '</h3><div class="row wrap" style="gap:6px"><span class="chip ' + (DEF_CHIP[d.status] || '') + '">' + d.status + '</span>' + (d.decision ? '<span class="chip n">' + DEC[d.decision] + '</span>' : '') + '</div>' +
    '<table class="tbl mt12"><tr><td class="muted">Produit</td><td>' + esc(P(d.sku).name) + '</td></tr><tr><td class="muted">Quantité</td><td>' + packs(d.units, d.sku) + ' (' + d.units + ' unités)</td></tr>' +
    '<tr><td class="muted">Lot</td><td>' + esc(d.lot || 'non disponible') + '</td></tr><tr><td class="muted">Constatation</td><td>' + dt(d.seen) + (d.by ? ' · ' + esc(d.by) : '') + '</td></tr><tr><td class="muted">Détenteur</td><td>' + esc(locName(d.loc)) + '</td></tr>' +
    '<tr><td class="muted">Lieu de stockage</td><td>' + esc(d.place) + '</td></tr><tr><td class="muted">Origine</td><td>' + esc(d.origin) + '</td></tr><tr><td class="muted">Motif</td><td>' + esc(d.motif) + '</td></tr>' +
    '<tr><td class="muted">Photos</td><td>' + (d.photoId && MODE === 'server' ? '<a href="' + API + 'photo/' + esc(d.photoId) + '" target="_blank" rel="noopener"><img src="' + API + 'photo/' + esc(d.photoId) + '" alt="Photo justificative" style="max-width:160px;border-radius:8px"></a>' : d.photo ? '✅ jointe(s)' + (MODE === 'local' ? ' <span class="xs muted">(non conservée en mode local)</span>' : '') : '—') + '</td></tr>' + (d.obs ? '<tr><td class="muted">Observations</td><td>' + esc(d.obs) + '</td></tr>' : '') +
    '<tr><td class="muted">Valeur concernée</td><td><b>' + fmt(defValue(d)) + '</b></td></tr>' + (d.lost ? '<tr><td class="muted">Perte définitive</td><td style="color:#B83227">' + fmt(defValue(d)) + '</td></tr>' : '') + (d.replaced ? '<tr><td class="muted">Remplacé</td><td>' + packs(d.replaced, d.sku) + '</td></tr>' : '') + (d.avoir ? '<tr><td class="muted">Impact créance</td><td>avoir ' + fmt(d.avoir) + ' (imputé)</td></tr>' : '') + '</table>' +
    '<div class="sec-t">Historique</div><div class="list">' + d.hist.map(function (h) { return '<div class="it" style="padding:6px 0"><div class="small" style="flex:1">' + esc(h.what) + '<div class="xs muted">' + dt(h.ts) + '</div></div></div>'; }).join('') + '</div>' +
    (['en quarantaine', 'expertise'].indexOf(d.status) >= 0 ? (canValidate() ? '<label class="f" for="df_d">Décision du manager</label><select id="df_d" class="inp">' + decs.map(function (k) { return '<option value="' + k + '">' + DEC[k] + '</option>'; }).join('') + '</select>' +
      (d.loc.indexOf('org:') === 0 ? '<label class="row small mt8" style="gap:8px"><input type="checkbox" id="df_av"> Émettre un avoir sur la créance (si le contrat le prévoit) — imputé automatiquement</label>' : '') +
      '<div class="note mt8">La déclaration n’annule ni dette ni commission : seules les conséquences du traitement validé s’appliquent. Les mouvements qui en découlent sont validés par vous.</div>' +
      '<button class="btn gold mt12" data-a="defdecide" data-x="' + d.id + '">Valider la décision</button>' : '<div class="note mt12">Traitement réservé au manager BBL.</div>') : '');
}
function defDeclareSheet() {
  var loc = UI.defLoc; var f = UI.dfp || {};
  return '<h3>Déclarer des produits défectueux</h3><div class="xs muted">Détenteur : ' + esc(locName(loc)) + '</div>' +
    '<label class="f" for="df_sku">Produit (format et parfum)</label><select id="df_sku" class="inp">' + PRODUCTS.map(function (p) { return '<option value="' + p.sku + '"' + (f.sku === p.sku ? ' selected' : '') + '>' + p.name + ' — dispo ' + packs(avail(loc, p.sku), p.sku) + '</option>'; }).join('') + '</select>' +
    '<div class="grid2"><div><label class="f" for="df_q">Quantité (packs)</label><input id="df_q" class="inp" inputmode="numeric" placeholder="Ex. 2" value="' + esc(f.q || '') + '"></div><div><label class="f" for="df_lot">N° de lot</label><input id="df_lot" class="inp" placeholder="si disponible" value="' + esc(f.lot || '') + '"></div></div>' +
    '<label class="f" for="df_m">Motif du défaut</label><select id="df_m" class="inp">' + MOTIFS.map(function (m) { return '<option' + (f.m === m ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select>' +
    '<div class="grid2"><div><label class="f" for="df_pl">Lieu de stockage</label><input id="df_pl" class="inp" value="' + esc(f.pl || 'Magasin principal') + '"></div><div><label class="f" for="df_or">Origine de l’appro.</label><input id="df_or" class="inp" value="' + esc(f.or || 'BL Dépôt BBL') + '"></div></div>' +
    '<label class="f" for="df_obs">Observations</label><input id="df_obs" class="inp" placeholder="Facultatif" value="' + esc(f.obs || '') + '">' +
    '<label class="photo-drop mt12" style="padding:12px">' + (f.photo ? '<img src="' + f.photo + '" alt="Photo jointe" style="width:100%;height:auto;border-radius:12px;border:0">' : ic('cam', 28) + '<div class="small"><b>Photo justificative (obligatoire)</b></div><div class="xs muted">Appareil photo du téléphone</div>') + '<input type="file" accept="image/*" capture="environment" class="hide" data-ch="dfphoto"></label>' +
    (DEMO() ? '<button class="xs muted mt8" style="width:100%" data-a="dffake">Photo fictive (démonstration uniquement)</button>' : '') +
    '<div class="note mt8">Les quantités passent immédiatement en quarantaine (retirées du stock vendable). Ce n’est pas une autorisation de transfert ou de destruction.</div>' +
    '<button class="btn gold mt12" data-a="dfgo">Envoyer la déclaration au manager</button>';
}
function keepDf() { UI.dfp = UI.dfp || {}; ['sku', 'q', 'lot', 'm', 'pl', 'or', 'obs'].forEach(function (k) { var e = document.getElementById('df_' + k); if (e) UI.dfp[k] = e.value; }); }
function mDef() {
  var F = UI.dff || (UI.dff = { per: 90, sku: '', motif: '', loc: '' });
  var f = function (d) { return now() - d.ts < F.per * DAY && (!F.sku || d.sku === F.sku) && (!F.motif || d.motif === F.motif) && (!F.loc || d.loc === F.loc); };
  var st = defStats(f); var L = S.defects.filter(f).sort(function (a, b) { return b.ts - a.ts; });
  var by = function (key) { var m = {}; L.forEach(function (d) { var k = key(d); m[k] = (m[k] || 0) + d.units; }); return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1]; }); };
  var locs = S.defects.map(function (d) { return d.loc; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
  var lotsRec = {}; S.defects.forEach(function (d) { if (d.lot) lotsRec[d.lot] = (lotsRec[d.lot] || 0) + 1; });
  return '<div class="row wrap" style="gap:6px"><select class="inp" aria-label="Période" style="flex:1;min-width:110px;padding:7px" data-ch="dff" data-x="per">' + [[7, '7 jours'], [30, '30 jours'], [90, '90 jours'], [365, '12 mois']].map(function (x) { return '<option value="' + x[0] + '" ' + (F.per == x[0] ? 'selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select>' +
    '<select class="inp" aria-label="Produit" style="flex:1;min-width:110px;padding:7px" data-ch="dff" data-x="sku"><option value="">Tous produits</option>' + PRODUCTS.map(function (p) { return '<option value="' + p.sku + '" ' + (F.sku === p.sku ? 'selected' : '') + '>' + p.short + '</option>'; }).join('') + '</select>' +
    '<select class="inp" aria-label="Motif" style="flex:1;min-width:110px;padding:7px" data-ch="dff" data-x="motif"><option value="">Tous motifs</option>' + MOTIFS.map(function (m) { return '<option ' + (F.motif === m ? 'selected' : '') + '>' + m + '</option>'; }).join('') + '</select>' +
    '<select class="inp" aria-label="Acteur" style="flex:1;min-width:110px;padding:7px" data-ch="dff" data-x="loc"><option value="">Tous acteurs</option>' + locs.map(function (l) { return '<option value="' + l + '" ' + (F.loc === l ? 'selected' : '') + '>' + esc(l.indexOf('org:') === 0 ? shortName(l.slice(4)) : locName(l)) + '</option>'; }).join('') + '</select></div>' +
    '<div class="grid3 mt8">' + [['Quantité défectueuse', fmtN(st.qty / PK) + ' pk'], ['Taux de défectuosité', st.taux + ' %'], ['Valeur concernée', fmtM(st.value) + ' F'], ['Valeur des pertes', fmtM(st.lost) + ' F'], ['En attente', st.pending], ['Délai moyen', st.delay === null ? '—' : st.delay.toFixed(1) + ' j'],
      ['Produits remplacés', fmtN(st.replaced / PK) + ' pk'], ['Valeur remplacée', fmtM(st.replacedV) + ' F'], ['Avoirs émis', fmtM(st.avoirs) + ' F']].map(function (x) { return '<div class="kpi" style="padding:9px 10px"><div class="l">' + x[0] + '</div><div class="v" style="font-size:16px">' + x[1] + '</div></div>'; }).join('') + '</div>' +
    '<p class="xs muted">Taux = quantité défectueuse ÷ quantité de référence (approvisionnements et ventes des 90 derniers jours) × 100. Pertes = quantité définitivement perdue × coût applicable.</p>' +
    '<div class="grid2"><div class="card"><b class="small">Par produit</b>' + (by(function (d) { return P(d.sku).short; }).map(function (x) { return '<div class="row between xs mt8"><span>' + x[0] + '</span><b>' + fmtN(x[1] / PK) + ' pk</b></div>'; }).join('') || '<div class="xs muted mt8">—</div>') + '</div>' +
    '<div class="card"><b class="small">Par lot</b>' + (by(function (d) { return d.lot || 'sans lot'; }).map(function (x) { return '<div class="row between xs mt8"><span>' + esc(x[0]) + '</span><b>' + fmtN(x[1] / PK) + ' pk</b></div>'; }).join('') || '<div class="xs muted mt8">—</div>') + '</div></div>' +
    '<div class="card"><b class="small">Par acteur</b>' + (by(function (d) { return d.loc.indexOf('org:') === 0 ? shortName(d.loc.slice(4)) : locName(d.loc); }).map(function (x) { return '<div class="row between xs mt8"><span>' + esc(x[0]) + '</span><b>' + fmtN(x[1] / PK) + ' pk</b></div>'; }).join('') || '<div class="xs muted mt8">—</div>') + '</div>' +
    Object.keys(lotsRec).filter(function (k) { return lotsRec[k] > 1; }).map(function (k) { return '<div class="note mb8" style="background:#FBE9E7;border-color:#B83227">Défaut récurrent détecté sur le lot <b>' + esc(k) + '</b> (' + lotsRec[k] + ' déclarations).</div>'; }).join('') +
    '<div class="card"><b class="small">Évolution des défectueux par semaine</b>' + bars(Array.from({ length: 8 }, function (_, i) { var w = weekWindow(7 - i); return { l: i === 7 ? 'S' : 'S-' + (7 - i), v: S.defects.filter(function (d) { return d.ts >= w[0] && d.ts < w[1] && (!F.sku || d.sku === F.sku) && (!F.motif || d.motif === F.motif) && (!F.loc || d.loc === F.loc); }).reduce(function (x, d) { return x + d.units / PK; }, 0) }; }), 80, { val: function (v) { return v ? fmtN(v) : ''; } }) + '<div class="xs muted">packs déclarés</div></div>' +
    '<div class="sec-t">Déclarations</div><div class="card list">' + (L.map(defRow).join('') || '<div class="small muted">Aucune déclaration</div>') + '</div>' +
    '<div class="grid2"><button class="btn line" data-a="dfform" data-x="dir">Déclarer au dépôt BBL</button><button class="btn line" data-a="csvdef">Exporter (CSV)</button></div>';
}
/* ---------- Demande de mouvement ---------- */
function reqOptions(loc) {
  var L = [], o = loc.indexOf('org:') === 0 ? org(loc.slice(4)) : null;
  if (loc === 'dir') { L.push(['BBL → Gestionnaire', 'dir', S.users.filter(function (u) { return u.role === 'GEST' && u.status !== 'inactif' && u.pf; }).map(function (u) { return 'gst:' + u.id; }), null]); L.push(['BBL → Commercial', 'dir', COMS().map(function (u) { return 'com:' + u.id; }), null]); L.push(['BBL → Partenaire / Distributeur', 'dir', ACTORS().map(function (a) { return 'org:' + a.id; }), null]);
    L.push([T_ENTRY, 'ext', ['dir'], T_ENTRY]); L.push([T_ADJ, 'dir', ['dir'], T_ADJ]); return L; }
  if (loc.indexOf('gst:') === 0) { // la gestionnaire : reçoit du Dépôt BBL, approvisionne son portefeuille
    var cl = clientsOf(loc); L.push(['Approvisionnement depuis le dépôt BBL', 'dir', [loc], 'Approvisionnement']);
    L.push(['Envoyer à un commercial BBL', loc, cl.filter(function (x) { return x.indexOf('com:') === 0; }), null]); L.push(['Envoyer à un distributeur / partenaire', loc, cl.filter(function (x) { return x.indexOf('org:') === 0; }), null]);
    L.push([T_RET, loc, ['dir'], T_RET]); L.push([T_ADJ, loc, [loc], T_ADJ]); return L.filter(function (x) { return x[2].length; }); }
  var sup = suppliersOf(loc); // circuit : c'est la gestionnaire qui approvisionne (le dépôt seulement si aucune gestionnaire)
  if (sup.length) sup.forEach(function (g) { L.push(['Approvisionnement auprès de ' + uname(g.slice(4)) + ' (gestionnaire)', g, [loc], 'Approvisionnement']); });
  else L.push(['Approvisionnement depuis le dépôt BBL', 'dir', [loc], 'Approvisionnement']);
  if (loc.indexOf('com:') === 0) L.push(['Commercial → Partenaire / Distributeur', loc, S.orgs.filter(function (x) { return x.com === loc.slice(4); }).map(function (x) { return 'org:' + x.id; }), null]);
  if (o && S.orgs.some(function (d) { return d.partner === o.id; })) L.push(['Partenaire → Distributeur rattaché', loc, S.orgs.filter(function (d) { return d.partner === o.id; }).map(function (d) { return 'org:' + d.id; }), null]);
  L.push([T_RET, loc, ['dir'], T_RET]); L.push([T_ADJ, loc, [loc], T_ADJ]);
  return L.filter(function (x) { return x[2].length; });
}
function reqSheet() {
  var f = UI.rq; var types = f.opts; var t = types.find(function (x) { return x[0] === f.kind; }) || types[0];
  var src = t[1], dst = t[2], isAdj = t[3] === T_ADJ, isEntry = t[3] === T_ENTRY;
  return '<h3>Demande de mouvement de stock</h3><label class="f" for="rq_kind">Type de mouvement</label><select id="rq_kind" class="inp" data-ch="rqkind">' + types.map(function (x) { return '<option value="' + esc(x[0]) + '" ' + (x[0] === t[0] ? 'selected' : '') + '>' + esc(x[0]) + '</option>'; }).join('') + '</select>' +
    (dst.length > 1 ? '<label class="f" for="rq_to">Destinataire</label><select id="rq_to" class="inp">' + dst.map(function (d) { return '<option value="' + d + '">' + esc(locName(d)) + '</option>'; }).join('') + '</select>' : '<input type="hidden" id="rq_to" value="' + dst[0] + '"><div class="small mt8">' + esc(locName(src)) + ' → <b>' + esc(locName(dst[0])) + '</b></div>') +
    '<div class="xs muted mt8">' + (isAdj ? 'Saisissez la quantité <b>comptée</b> (packs) uniquement pour les produits à corriger.' : 'Quantités en packs.') + '</div>' +
    PRODUCTS.map(function (p) { return '<div class="row between" style="padding:4px 0"><label class="small" for="rq_' + p.sku + '">' + p.short + ' <span class="xs muted">' + (isAdj ? 'système ' + packs(stockOf(src)[p.sku] || 0, p.sku) : isEntry || (src.indexOf('gst:') === 0 && src !== myLoc()) ? '' : 'dispo ' + Math.floor(avail(src, p.sku) / p.upp) + ' pk') + '</span></label><input class="inp" style="width:84px;padding:8px" inputmode="numeric" id="rq_' + p.sku + '" placeholder="' + (isAdj ? 'compté' : '0') + '"></div>'; }).join('') +
    (isEntry ? '<label class="f" for="rq_doc">N° bon de livraison / bon de production (obligatoire)</label><input id="rq_doc" class="inp" placeholder="Ex. BL-2026-0153">' : '') +
    (isAdj || t[3] === T_RET || isEntry ? '<label class="f" for="rq_note">Motif' + (isAdj ? ' (obligatoire)' : '') + '</label><input id="rq_note" class="inp" placeholder="' + (t[3] === T_RET ? 'Ex. invendus' : isEntry ? 'Ex. production du jour' : 'Ex. inventaire physique') + '">' : '') +
    '<label class="row small mt12" style="gap:8px"><input type="checkbox" id="rq_urg"> Demande urgente</label>' +
    '<div class="note mt8">' + (isEntry ? 'Après approbation, le stock du dépôt n’augmente qu’à la réception et au comptage physique.'
      : src === myLoc() && src.indexOf('gst:') === 0 && !isAdj ? 'Vous décidez de cet envoi : le stock est réservé tout de suite, puis vous l’expédiez ; le destinataire confirme la réception.'
      : src.indexOf('gst:') === 0 ? 'La demande sera transmise à votre gestionnaire (' + esc(uname(src.slice(4))) + '). Aucune sortie de marchandise avant son accord.'
      : 'La demande sera transmise au manager BBL. Aucune sortie de marchandise avant son approbation.') + '</div>' +
    '<button class="btn gold mt12" data-a="rqgo">' + (src === myLoc() && src.indexOf('gst:') === 0 && !isAdj && t[3] !== T_RET ? 'Enregistrer l’envoi' : 'Envoyer la demande') + '</button>';
}

/* ============ Espace Manager (administration + supervision) ============ */
var MGR_TABS = [['dash', 'Tableau de bord'], ['val', 'Validations'], ['def', 'Défectueux'], ['bi', 'WoW / MoM'], ['fin', 'Encaissements'], ['comm', 'Commissions'], ['ctr', 'Contrats'], ['net', 'Réseaux'], ['map', 'Carte'], ['cap', 'Conquête'], ['stock', 'Stocks'], ['vis', 'Visibilité'], ['hours', 'Horaires'], ['rpt', 'Rapports IA'], ['alerts', 'Alertes'], ['par', 'Paramètres']];
var brandHdr = function (sub, extra) { return '<div class="hdr"><div class="row"><img src="' + LOGO + '" alt="BBL" style="height:38px;width:auto"><div><div class="logo" style="font-size:17px">BBL ENERGY</div><div class="sub">' + sub + '</div></div><div class="sp"></div>' + (extra || '') + '</div></div>'; };
var bell = function (to) { var n = unread(to); return '<button class="icon-btn" aria-label="Notifications" data-a="notifs" data-x="' + to + '">' + I.bell + (n ? '<span class="badge">' + n + '</span>' : '') + '</button>'; };
function vManager() {
  var al = computeAlerts(); var pend = S.moves.filter(function (m) { return m.status === 'en attente'; }).length; var pv = S.versements.filter(function (v) { return v.status === 'à confirmer'; }).length;
  var tabs = '<div class="tabs" role="tablist">' + MGR_TABS.map(function (x) { var k = x[0]; return '<button role="tab" class="' + (UI.mgr === k ? 'on' : '') + '" data-a="tab" data-x="mgr:' + k + '">' + x[1] + (k === 'alerts' && al.length ? ' <span class="chip r" style="padding:2px 6px">' + al.length + '</span>' : '') + (k === 'val' && pend ? ' <span class="chip y" style="padding:2px 6px">' + pend + '</span>' : '') + (k === 'fin' && pv ? ' <span class="chip y" style="padding:2px 6px">' + pv + '</span>' : '') + '</button>'; }).join('') + '</div>';
  var V = { par: mPar, val: mVal, def: mDef, dash: mDash, bi: mBI, fin: mFin, comm: mComm, ctr: mCtr, net: mNet, map: mMap, cap: mCap, stock: mStock, alerts: mAlerts, vis: visModule, hours: function () { return hoursPanel(); }, rpt: reportsPanel }[UI.mgr] || mDash;
  return brandHdr('Espace DCM (Manager BBL) · administration et supervision', bell('mgr')) + '<main>' + tabs + V(al) + '</main>';
}
function weeklyEnc(n, filt) { n = n || 10; var C = cashVers(); return Array.from({ length: n }, function (_, i) { var w = weekWindow(n - 1 - i); return { l: i === n - 1 ? 'S' : 'S-' + (n - 1 - i), v: C.filter(function (v) { return v.ts >= w[0] && v.ts < w[1] && (!filt || filt(v)); }).reduce(function (x, v) { return x + v.amount; }, 0) }; }); }
function mDash(al) {
  var t = now(); var ca = caOf(function () { return true; }, 30); var enc = cashVers().filter(function (v) { return t - v.ts < 30 * DAY; }).reduce(function (a, v) { return a + v.amount; }, 0) + caOf(function (s) { return s.kind === 'directe'; }, 30);
  var com = S.comm.filter(function (c) { return t - c.ts < 30 * DAY; }).reduce(function (a, c) { return a + c.amount; }, 0); var act = S.pdvs.filter(isActive).length;
  var w0 = prodStats(null, weekWindow(0)), w1 = prodStats(null, weekWindow(1));
  var due = ACTORS().reduce(function (a, o) { return a + dueOf(o.id); }, 0), over = ACTORS().reduce(function (a, o) { return a + overdueOf(o.id); }, 0);
  var top = ACTORS().map(function (o) { return { o: o, ca: caOf(function (s) { return s.seller === 'org:' + o.id; }, 30), rec: recoveryRate(o.id) }; }).sort(function (a, b) { return b.ca - a.ca; });
  var d30 = defStats(function (d) { return now() - d.ts < 30 * DAY; });
  return '<div class="grid2 kpis"><div class="kpi dk"><div class="l">CA 30 JOURS</div><div class="v">' + fmtM(ca) + ' F</div><div class="xs" style="color:#C9C6BE">WoW ' + evoTag(evo(w0.ca, w1.ca)).replace(/color:#2e7d32/, 'color:#7CD992') + '</div></div>' +
    '<div class="kpi"><div class="l">Encaissements 30 j</div><div class="v">' + fmtM(enc) + ' F</div><div class="xs muted">recouvrement ' + recoveryRate() + ' %</div></div>' +
    '<div class="kpi"><div class="l">Commissions 30 j</div><div class="v">' + fmtM(com) + ' F</div><div class="xs muted">directes + indirectes</div></div>' +
    '<div class="kpi"><div class="l">PDV actifs</div><div class="v">' + act + '</div><div class="xs muted">' + S.pdvs.filter(function (p) { return pdvStatus(p) === 'Nouveau actif'; }).length + ' nouveaux</div></div></div>' +
    '<div class="grid2"><div class="kpi" data-a="tab" data-x="mgr:val" style="cursor:pointer"><div class="l">Mouvements en attente</div><div class="v" style="font-size:17px">' + S.moves.filter(function (m) { return m.status === 'en attente'; }).length + '</div><div class="xs muted">' + S.moves.filter(function (m) { return m.status === 'litige'; }).length + ' litige(s)</div></div>' +
    '<div class="kpi" data-a="tab" data-x="mgr:def" style="cursor:pointer"><div class="l">Défectueux 30 j</div><div class="v" style="font-size:17px">' + fmtN(d30.qty / PK) + ' pk</div><div class="xs muted">pertes ' + fmtM(d30.lost) + ' F</div></div></div>' +
    '<div class="card mt8"><div class="row between"><b class="small">Évolution hebdomadaire des encaissements</b><span class="xs muted">FCFA · fonds confirmés</span></div>' + bars(weeklyEnc(), 110, { val: function (v) { return fmtM(v); } }) + '</div>' +
    '<div class="grid2"><div class="kpi"><div class="l">Restant à reverser</div><div class="v" style="font-size:17px">' + fmtM(due) + ' F</div></div><div class="kpi"><div class="l">Créances échues (&gt; ' + S.params.retardDays + ' j)</div><div class="v" style="font-size:17px;color:#B83227">' + fmtM(over) + ' F</div></div></div>' +
    (al.length ? '<div class="card flat mt8" style="border-color:#f1c27a;background:#fff8ea"><b class="small">⚠️ ' + al.length + ' alerte(s) automatique(s)</b>' + al.slice(0, 4).map(function (a) { return '<div class="small mt8">• <b>' + esc(a.kind) + '</b> — ' + esc(a.who) + ' <span class="muted">(' + esc(a.notify) + ')</span></div>'; }).join('') + '<button class="chip y mt8" data-a="tab" data-x="mgr:alerts">Toutes les alertes ›</button></div>' : '') +
    '<div class="sec-t">Classement des acteurs · 30 jours</div>' +
    '<div class="card list">' + top.map(function (x, i) { return '<div class="it" data-a="actor" data-x="' + x.o.id + '" style="cursor:pointer"><span class="chip ' + (i ? 'n' : 'y') + '">' + (i + 1) + '</span><div style="flex:1"><div class="t">' + esc(shortName(x.o.id)) + '</div><div class="xs muted">' + x.o.type + (x.o.partner ? ' rattaché à ' + esc(shortName(x.o.partner)) : x.o.type === 'Distributeur' ? ' direct BBL' : '') + ' · recouvrement ' + x.rec + ' %</div></div><b class="small">' + fmtM(x.ca) + ' F</b></div>'; }).join('') + '</div>' +
    '<div class="grid2"><button class="btn line" data-a="report">Rapport hebdomadaire</button><button class="btn line" data-a="csvsales">Exporter les ventes (CSV)</button></div>';
}
function mBI() {
  var md = UI.biMode === 'cal' ? 'cal' : null;
  var W = UI.bi === 'wow' ? [weekWindow(0, md), weekWindow(1, md)] : [monthWindow(0, md), monthWindow(1, md)];
  var tot = prodStats(null, W[0]); var totP = prodStats(null, W[1]);
  var rows = PRODUCTS.map(function (p) { return { p: p, a: prodStats(p.sku, W[0]), b: prodStats(p.sku, W[1]) }; });
  var L = UI.bi === 'wow' ? (md ? ['Semaine à date', 'S-1 à date'] : ['7 j', '7 j préc.']) : (md ? ['Mois à date', 'M-1 à date'] : ['28 j', '28 j préc.']);
  var nets = [['Partenaires avec distributeurs', function (o) { return o.type === 'Partenaire' && S.orgs.some(function (d) { return d.partner === o.id; }); }], ['Partenaires sans distributeur', function (o) { return o.type === 'Partenaire' && !S.orgs.some(function (d) { return d.partner === o.id; }); }],
    ['Distributeurs directs BBL', function (o) { return o.type === 'Distributeur' && !o.partner; }], ['Distributeurs rattachés à un partenaire', function (o) { return o.type === 'Distributeur' && !!o.partner; }]];
  var trend = Array.from({ length: 8 }, function (_, i) { var k = 7 - i; var w = UI.bi === 'wow' ? weekWindow(k, md) : monthWindow(k, md); return { l: (UI.bi === 'wow' ? 'S' : 'M') + (k ? '-' + k : ''), v: prodStats(null, w).ca }; });
  return '<div class="seg mb8"><button class="' + (UI.bi === 'wow' ? 'on' : '') + '" data-a="bi" data-x="wow">WoW (semaine)</button><button class="' + (UI.bi === 'mom' ? 'on' : '') + '" data-a="bi" data-x="mom">MoM (mois)</button></div>' +
    '<div class="seg mb8" style="font-size:12px"><button class="' + (!md ? 'on' : '') + '" data-a="bimode" data-x="roll">Périodes glissantes</button><button class="' + (md ? 'on' : '') + '" data-a="bimode" data-x="cal">Calendaire à date équivalente</button></div>' +
    '<div class="xs muted mb8">Période : du ' + dt(W[0][0]) + ' au ' + dt(Math.min(now(), W[0][1])) + ' · comparée au ' + dt(W[1][0]) + ' – ' + dt(W[1][1]) + '</div>' +
    '<div class="grid2"><div class="kpi dk"><div class="l">CA ' + L[0].toUpperCase() + '</div><div class="v">' + fmtM(tot.ca) + ' F</div><div class="xs">' + evoTag(evo(tot.ca, totP.ca)).replace('#2e7d32', '#7CD992') + '</div></div><div class="kpi"><div class="l">Volume</div><div class="v">' + Math.round(tot.vol) + ' pk</div><div class="xs">' + evoTag(evo(tot.vol, totP.vol)) + '</div></div></div>' +
    '<div class="card mt8"><b class="small">Tendance du CA · 8 ' + (UI.bi === 'wow' ? 'semaines' : 'mois') + '</b>' + bars(trend, 90, { val: function (v) { return fmtM(v); } }) + '</div>' +
    '<div class="card mt8" style="padding:8px 10px;overflow-x:auto"><table class="tbl" style="white-space:nowrap"><tr><th>Produit</th><th style="text-align:right">Vol. ' + L[0] + '</th><th style="text-align:right">' + L[1] + '</th><th style="text-align:right">CA</th><th style="text-align:right">Var.</th><th style="text-align:right">Encaissé</th><th style="text-align:right">Contrib.</th><th style="text-align:right">PDV ach.</th><th style="text-align:right">Comm.</th></tr>' +
    rows.map(function (r) { return '<tr><td><b>' + r.p.short + '</b></td><td style="text-align:right">' + Math.round(r.a.vol) + '</td><td style="text-align:right" class="muted">' + Math.round(r.b.vol) + '</td><td style="text-align:right">' + fmtM(r.a.ca) + '</td><td style="text-align:right">' + evoTag(evo(r.a.ca, r.b.ca)) + '</td><td style="text-align:right">' + fmtM(r.a.enc) + '</td><td style="text-align:right">' + pct(r.a.ca, tot.ca) + ' %</td><td style="text-align:right">' + r.a.buyers + '</td><td style="text-align:right">' + fmtM(r.a.comm) + '</td></tr>'; }).join('') + '</table>' +
    '<p class="xs muted mt8">' + (UI.bi === 'wow' ? 'WoW = (S − S-1) ÷ S-1 × 100' : 'MoM = (M − M-1) ÷ M-1 × 100') + (md ? ' · calendaire : même nombre de jours écoulés dans la période précédente (comparaison juste en cours de période).' : ' · glissant : 7 / 28 derniers jours vs les 7 / 28 précédents.') + ' Contribution = CA produit ÷ CA total.</p></div>' +
    '<div class="sec-t">Performance par modèle de distribution</div>' +
    '<div class="card list">' + nets.map(function (n) { var ids = ACTORS().filter(n[1]).map(function (o) { return 'org:' + o.id; }); var a = prodStats(null, W[0], function (s) { return ids.indexOf(s.seller) >= 0; }), b = prodStats(null, W[1], function (s) { return ids.indexOf(s.seller) >= 0; });
      return '<div class="it"><div style="flex:1"><div class="t">' + n[0] + '</div><div class="xs muted">' + ids.length + ' acteur(s) · ' + Math.round(a.vol) + ' pk · commissions ' + fmtM(a.comm) + ' F</div></div><div style="text-align:right"><b class="small">' + fmtM(a.ca) + ' F</b><div class="xs">' + evoTag(evo(a.ca, b.ca)) + '</div></div></div>'; }).join('') + '</div>' +
    '<button class="btn line" data-a="csvbi">Exporter ce comparatif (CSV)</button>';
}
function mFin() {
  var t = now(); var C = cashVers(); var pend = S.versements.filter(function (v) { return v.status === 'à confirmer'; }).sort(function (a, b) { return a.ts - b.ts; });
  return (pend.length ? '<div class="sec-t" style="margin-top:4px">Versements à confirmer (' + pend.length + ')</div><div class="card list">' + pend.map(function (v) { return '<div class="it"><div style="flex:1"><div class="t">' + esc(shortName(v.org)) + ' · ' + fmt(v.amount) + '</div><div class="xs muted">' + dt(v.ts) + ' · ' + esc(v.mode) + (v.docRef ? ' · réf. ' + esc(v.docRef) : '') + ' · ' + v.id + '</div></div>' +
      '<div class="col" style="gap:4px"><button class="chip g" data-a="verok" data-x="' + v.id + '">Fonds reçus</button><button class="chip r" data-a="verko" data-x="' + v.id + '">Rejeter</button></div></div>'; }).join('') + '</div><p class="xs muted">Confirmez uniquement après vérification sur le relevé bancaire / Mobile Money. Le rapprochement et l’acquisition des commissions se font à la confirmation.</p>' : '') +
    '<div class="card mt8"><div class="row between"><b class="small">Encaissements hebdomadaires</b><span class="xs muted">fonds confirmés et rapprochés</span></div>' + bars(weeklyEnc(8), 100, { val: function (v) { return fmtM(v); } }) + '</div>' +
    '<div class="grid3"><div class="kpi"><div class="l">Aujourd’hui</div><div class="v" style="font-size:15px">' + fmtM(C.filter(function (v) { return t - v.ts < DAY; }).reduce(function (a, v) { return a + v.amount; }, 0)) + '</div></div>' +
    '<div class="kpi"><div class="l">7 jours</div><div class="v" style="font-size:15px">' + fmtM(C.filter(function (v) { return t - v.ts < 7 * DAY; }).reduce(function (a, v) { return a + v.amount; }, 0)) + '</div></div>' +
    '<div class="kpi"><div class="l">30 jours</div><div class="v" style="font-size:15px">' + fmtM(C.filter(function (v) { return t - v.ts < 30 * DAY; }).reduce(function (a, v) { return a + v.amount; }, 0)) + '</div></div></div>' +
    '<div class="sec-t">Versements et créances par acteur</div>' +
    '<div class="card" style="padding:8px 10px;overflow-x:auto"><table class="tbl" style="white-space:nowrap"><tr><th>Acteur</th><th style="text-align:right">Versé 30 j</th><th style="text-align:right">À reverser</th><th style="text-align:right">Échu</th><th style="text-align:right">Recouvr.</th></tr>' +
    ACTORS().map(function (o) { return '<tr data-a="actor" data-x="' + o.id + '" style="cursor:pointer"><td><b>' + esc(shortName(o.id)) + '</b><div class="xs muted">' + o.type + '</div></td><td style="text-align:right">' + fmtM(C.filter(function (v) { return v.org === o.id && t - v.ts < 30 * DAY; }).reduce(function (a, v) { return a + v.amount; }, 0)) + '</td><td style="text-align:right">' + fmtM(dueOf(o.id)) + '</td><td style="text-align:right;color:' + (overdueOf(o.id) ? '#B83227' : 'inherit') + '">' + fmtM(overdueOf(o.id)) + '</td><td style="text-align:right"><b>' + recoveryRate(o.id) + ' %</b></td></tr>'; }).join('') + '</table>' +
    '<p class="xs muted mt8">Taux de recouvrement = montants reversés ÷ montants des ventes (30 j, hors 3 derniers jours). Échu = non reversé depuis plus de ' + S.params.retardDays + ' jours. Les avoirs réduisent la créance mais ne sont pas des encaissements.</p></div>' +
    '<div class="sec-t">Derniers versements · rapprochement</div>' +
    '<div class="card list">' + S.versements.filter(function (v) { return v.status !== 'à confirmer'; }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 10).map(function (v) { return '<div class="it"><div style="flex:1"><div class="t">' + esc(shortName(v.org)) + ' · ' + fmt(v.amount) + (v.kind === 'avoir' ? ' <span class="chip n">avoir</span>' : '') + '</div><div class="xs muted">' + dt(v.ts) + ' · ' + esc(v.mode) + ' · ' + v.id + ' · affecté à ' + (v.alloc || []).length + ' vente(s)' + (v.reason ? ' · ' + esc(v.reason) : '') + '</div></div><span class="chip ' + (v.status === 'rapproché' || v.status === 'avoir affecté' ? '' : v.status === 'rejeté' ? 'r' : 'y') + '">' + v.status + '</span></div>'; }).join('') + '</div>' +
    '<button class="btn line" data-a="csvvers">Exporter les versements (CSV)</button>';
}
function mComm() {
  var bens = ACTORS();
  return '<div class="note mb8"><b>Théorique</b> = au prix de vente indicatif, avant encaissement · <b>Directe</b> = versements affectés − coût de cession · <b>Indirecte</b> = packs éligibles × taux du contrat, calculée une seule fois par vente.<br>Financement de l’indirecte : <b>' + (S.params.funding === 'BBL' ? 'supportée par BBL en supplément' : 'prélevée sur la marge du distributeur') + '</b> <button class="chip y" data-a="funding">Changer (à arbitrer)</button></div>' +
    bens.map(function (o) { var d = function (s) { return commSum(o.id, function (c) { return c.type === 'directe' && c.state === s; }); }, i = function (s) { return commSum(o.id, function (c) { return c.type === 'indirecte' && c.state === s; }); };
      var acq = commSum(o.id, function (c) { return c.state === 'acquise'; }), val = commSum(o.id, function (c) { return c.state === 'validée'; }), neg = S.comm.some(function (c) { return c.ben === o.id && c.amount < 0 && c.state !== 'réglée'; });
      var nAcq = S.comm.filter(function (c) { return c.ben === o.id && c.state === 'acquise'; }).length; var ct = contractOf(o.id) || {};
      return '<div class="card"><div class="row between"><b>' + esc(shortName(o.id)) + '</b><span class="chip n">' + (ct.period || '—') + '</span></div>' +
        '<div style="overflow-x:auto"><table class="tbl mt8" style="white-space:nowrap;font-size:12px"><tr><th></th><th style="text-align:right">Théorique</th><th style="text-align:right">Provisoire</th><th style="text-align:right">Acquise</th><th style="text-align:right">Validée</th><th style="text-align:right">Payée</th></tr>' +
        '<tr><td>Directe</td><td style="text-align:right" class="muted">' + fmtM(S.comm.filter(function (c) { return c.ben === o.id && c.type === 'directe'; }).reduce(function (a, c) { return a + (c.theo || 0); }, 0)) + '</td><td style="text-align:right">' + fmtM(d('provisoire')) + '</td><td style="text-align:right">' + fmtM(d('acquise')) + '</td><td style="text-align:right">' + fmtM(d('validée')) + '</td><td style="text-align:right">' + fmtM(d('réglée')) + '</td></tr>' +
        (S.orgs.some(function (x) { return x.partner === o.id; }) || S.comm.some(function (c) { return c.ben === o.id && c.type === 'indirecte'; }) ? '<tr><td>Indirecte</td><td style="text-align:right" class="muted">' + fmtM(commSum(o.id, function (c) { return c.type === 'indirecte'; })) + '</td><td style="text-align:right">' + fmtM(i('provisoire')) + '</td><td style="text-align:right">' + fmtM(i('acquise')) + '</td><td style="text-align:right">' + fmtM(i('validée')) + '</td><td style="text-align:right">' + fmtM(i('réglée')) + '</td></tr>' : '') + '</table></div>' +
        (neg ? '<div class="note mt8" style="background:#FBE9E7;border-color:#B83227">Commission négative détectée (versement inférieur au coût de cession ou régularisation) — alerte finance.</div>' : '') +
        '<div class="grid2 mt8"><button class="btn line sm" style="width:100%" data-a="cvalidate" data-x="' + o.id + '" ' + (nAcq ? '' : 'disabled') + '>Valider ' + fmtM(acq) + ' F</button><button class="btn sm" style="width:100%" data-a="cpay" data-x="' + o.id + '" ' + (val > 0 ? '' : 'disabled') + '>Régler ' + fmtM(val) + ' F</button></div></div>'; }).join('') +
    '<div class="sec-t">Règlements effectués</div><div class="card list">' + (S.payments.slice().reverse().slice(0, 8).map(function (p) { return '<div class="it"><div style="flex:1"><div class="t">' + esc(shortName(p.ben)) + ' · ' + fmt(p.amount) + '</div><div class="xs muted">' + p.ref + ' · ' + dt(p.ts) + ' · ' + esc(p.mode) + ' · justificatif : ' + esc(p.proof) + '</div></div></div>'; }).join('') || '<div class="small muted">Aucun règlement</div>') + '</div>' +
    '<button class="btn line" data-a="csvcomm">Exporter les commissions (CSV)</button>';
}
function mCtr() {
  return '<div class="note g mb8">Chaque acteur a un contrat personnalisé. Un avenant s’applique à partir de sa date : les ventes déjà réalisées gardent leur prix de cession.</div>' +
    S.contracts.map(function (c) { var o = org(c.org); if (!o) return ''; var exp = (c.end - now()) / DAY; return '<div class="card"><div class="row between"><div><b>' + esc(shortName(o.id)) + '</b><div class="xs muted">' + c.id + ' · ' + o.type + ' · du ' + dfull(c.start) + ' au ' + dfull(c.end) + '</div></div><span class="chip ' + (exp < 30 ? 'r' : '') + '">' + (exp < 0 ? 'expiré' : exp < 30 ? 'expire dans ' + Math.round(exp) + ' j' : c.status) + '</span></div>' +
      '<div style="overflow-x:auto"><table class="tbl mt8"><tr><th>Produit</th><th style="text-align:right">Cession / pack</th><th style="text-align:right">PV indicatif</th></tr>' + PRODUCTS.map(function (p) { return '<tr><td>' + p.short + '</td><td style="text-align:right"><b>' + fmt(cessPrice(o.id, p.sku)) + '</b></td><td style="text-align:right" class="muted">' + fmt(p.pv) + '</td></tr>'; }).join('') + '</table></div>' +
      '<div class="xs muted mt8">Plafond de crédit ' + fmtM(c.credit) + ' F · versement sous ' + c.delay + ' j · commissions ' + c.period + 's' + (c.indirect ? ' · <b>commission indirecte ' + c.indirect.rate + ' F/pack</b> au profit de ' + esc(shortName(c.indirect.partner)) : '') + '</div>' +
      ((c.avenants || []).length ? '<div class="xs mt8"><b>Avenants :</b> ' + c.avenants.map(function (a) { return esc(a.id) + ' · ' + P(a.sku).short + ' ' + fmtN(a.old || 0) + ' → ' + fmtN(a.price) + ' au ' + dfull(a.from); }).join(' · ') + '</div>' : '') +
      ((c.history || []).length ? '<div class="xs muted mt8">' + c.history.length + ' modification(s) historisée(s), dernière le ' + dt(c.history[c.history.length - 1].ts) + '</div>' : '') +
      '<div class="grid2 mt8"><button class="btn line sm" style="width:100%" data-a="avenant" data-x="' + c.id + '">Avenant de prix</button><button class="btn line sm" style="width:100%" data-a="ctredit" data-x="' + c.id + '">Échéance, crédit, conditions</button></div></div>'; }).join('');
}
function mNet() {
  var partners = ACTORS().filter(function (o) { return o.type === 'Partenaire'; }), direct = ACTORS().filter(function (o) { return o.type === 'Distributeur' && !o.partner; });
  var node = function (o, sub) { return '<div class="it" data-a="actor" data-x="' + o.id + '" style="cursor:pointer;' + (sub ? 'padding-left:22px' : '') + '"><span class="chip ' + (o.type === 'Partenaire' ? 'y' : 'k') + '">' + o.type[0] + '</span><div style="flex:1"><div class="t">' + esc(shortName(o.id)) + '</div><div class="xs muted">' + esc(o.city) + ' · commercial ' + esc(uname(o.com)) + ' · manager ' + esc(uname(o.mgr)) + '</div></div></div>'; };
  return '<div class="sec-t" style="margin-top:4px">Réseau indirect et partenaires</div>' +
    '<div class="card list">' + (partners.map(function (p) { return node(p) + S.orgs.filter(function (d) { return d.partner === p.id; }).map(function (d) { return node(d, true); }).join('') + (!S.orgs.some(function (d) { return d.partner === p.id; }) ? '<div class="xs muted" style="padding:0 0 8px 22px">Partenaire sans distributeur : gère directement ses ventes, stocks et commerciaux</div>' : ''); }).join('') || '<div class="small muted">Aucun partenaire</div>') + '</div>' +
    '<div class="sec-t">Réseau direct BBL</div><div class="card list">' + (direct.map(function (d) { return node(d); }).join('') || '<div class="small muted">Aucun distributeur direct</div>') + '</div>' +
    '<div class="card"><b class="small">Rattacher / détacher / transférer un distributeur</b>' +
    '<label class="f" for="tr_d">Distributeur</label><select id="tr_d" class="inp">' + ACTORS().filter(function (o) { return o.type === 'Distributeur'; }).map(function (o) { return '<option value="' + o.id + '">' + esc(shortName(o.id)) + (o.partner ? ' (actuel : ' + esc(shortName(o.partner)) + ')' : ' (direct)') + '</option>'; }).join('') + '</select>' +
    '<label class="f" for="tr_p">Nouveau rattachement</label><select id="tr_p" class="inp"><option value="">Direct BBL (aucun partenaire)</option>' + partners.map(function (p) { return '<option value="' + p.id + '">' + esc(shortName(p.id)) + '</option>'; }).join('') + '</select>' +
    '<label class="f" for="tr_r">Taux de commission indirecte (F / pack)</label><input id="tr_r" class="inp" inputmode="numeric" placeholder="100">' +
    '<button class="btn mt12" data-a="transfer">Appliquer (date d’effet : aujourd’hui)</button><p class="xs muted mt8">L’historique est conservé : les commissions passées restent attribuées à l’ancien rattachement.</p></div>' +
    '<div class="sec-t">Historique des rattachements</div><div class="card list">' + S.attachHist.slice().reverse().slice(0, 10).map(function (h) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">' + esc(shortName(h.org)) + ' → ' + (h.partner ? esc(shortName(h.partner)) : 'Direct BBL') + ' · commercial ' + esc(uname(h.com)) + '<div class="xs muted">du ' + dd(h.from) + (h.to ? ' au ' + dd(h.to) : ' · en cours') + '</div></div></div>'; }).join('') + '</div>' +
    '<button class="btn line" data-a="neworg">+ Créer un partenaire ou un distributeur</button>';
}
function actorSheet(id) {
  var o = org(id), loc = 'org:' + id; if (!o) return '<h3>Acteur introuvable</h3>'; var sf = function (s) { return s.seller === loc; };
  var W0 = prodStats(null, weekWindow(0), sf), W1 = prodStats(null, weekWindow(1), sf), M0 = prodStats(null, monthWindow(0), sf), M1 = prodStats(null, monthWindow(1), sf);
  var k = kpis(function (v) { return (pdv(v.pdv) || {}).org === id || v.org === id; }, 30); var t = S.targets[id] || {}; var ca = caOf(sf, 30);
  return '<h3>' + esc(o.name) + '</h3><div class="row wrap" style="gap:6px"><span class="chip">' + o.type + '</span><span class="chip n">' + (o.partner ? 'rattaché à ' + esc(shortName(o.partner)) : o.type === 'Distributeur' ? 'direct BBL' : S.orgs.some(function (d) { return d.partner === id; }) ? 'avec distributeurs' : 'sans distributeur') + '</span></div>' +
    '<table class="tbl mt12"><tr><td class="muted">Ventes 30 j</td><td style="text-align:right"><b>' + fmt(ca) + '</b> · R/O ' + pct(ca, t.ca) + ' % · gap ' + fmt(ca - (t.ca || 0)) + '</td></tr>' +
    '<tr><td class="muted">WoW / MoM</td><td style="text-align:right">' + evoTag(evo(W0.ca, W1.ca)) + ' / ' + evoTag(evo(M0.ca, M1.ca)) + '</td></tr>' +
    '<tr><td class="muted">Encaissements</td><td style="text-align:right">à reverser ' + fmt(dueOf(id)) + ' · échu ' + fmt(overdueOf(id)) + ' · recouvrement ' + recoveryRate(id) + ' %' + (pendingVersOf(id) ? ' · à confirmer ' + fmt(pendingVersOf(id)) : '') + '</td></tr>' +
    '<tr><td class="muted">Stock</td><td style="text-align:right">' + fmtN(totalUnits(loc) / PK) + ' pk · confié ' + fmtM(confiedOf(id)) + ' F · ' + PRODUCTS.filter(function (p) { return (stockOf(loc)[p.sku] || 0) === 0; }).length + ' rupture(s)</td></tr>' +
    '<tr><td class="muted">Visites 30 j</td><td style="text-align:right">' + k.visits + ' · transformation ' + k.transfo + ' %</td></tr>' +
    '<tr><td class="muted">PDV</td><td style="text-align:right">' + k.actives + ' actifs · ' + k.nouveaux + ' nouveaux · ' + k.inactive + ' inactifs</td></tr>' +
    '<tr><td class="muted">Commissions</td><td style="text-align:right">directes ' + fmtM(commSum(id, function (c) { return c.type === 'directe'; })) + ' F' + (o.partner ? ' · génère ' + fmtM(S.comm.filter(function (c) { return c.type === 'indirecte' && c.from === id; }).reduce(function (a, c) { return a + c.amount; }, 0)) + ' F d’indirectes pour ' + esc(shortName(o.partner)) : '') + (S.orgs.some(function (d) { return d.partner === id; }) ? ' · indirectes reçues ' + fmtM(commSum(id, function (c) { return c.type === 'indirecte'; })) + ' F' : '') + '</td></tr></table>' +
    (canValidate() ? '<label class="f" for="ra_c">Commercial BBL responsable</label><select id="ra_c" class="inp">' + COMS().map(function (u) { return '<option value="' + u.id + '"' + (u.id === o.com ? ' selected' : '') + '>' + esc(u.name) + '</option>'; }).join('') + '</select>' +
      '<label class="row small mt8" style="gap:8px"><input type="checkbox" id="ra_p" checked> Transférer aussi ses PDV au nouveau commercial</label><button class="btn line mt8" data-a="reassign" data-x="' + id + '">Changer le commercial responsable</button>' +
      '<div class="grid2 mt8"><div><label class="f" for="tg_vol">Objectif volume (pk / 28 j)</label><input id="tg_vol" class="inp" inputmode="numeric" value="' + (t.volume || '') + '"></div><div><label class="f" for="tg_ca">Objectif CA (F / 30 j)</label><input id="tg_ca" class="inp" inputmode="numeric" value="' + (t.ca || '') + '"></div></div><button class="btn line mt8" data-a="tgorg" data-x="' + id + '">Enregistrer les objectifs</button>' : '');
}
function mMap() {
  var L = UI.mapLayer, c = UI.mapCity; var list = c ? S.pdvs.filter(function (p) { return p.city === c; }) : S.pdvs; var st = {}; list.forEach(function (p) { var s = pdvStatus(p); st[s] = (st[s] || 0) + 1; });
  var q = (UI.q || '').toLowerCase(); var gpsN = list.filter(function (p) { return p.lat != null; }).length;
  return '<div class="seg mb8">' + [['statut', 'Statut PDV'], ['nouveaux', 'Conquête'], ['ruptures', 'Ruptures']].map(function (x) { return '<button class="' + (L === x[0] ? 'on' : '') + '" data-a="layer" data-x="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>' +
    ciMap({ layer: L, pdvs: list, filtre: c || '' }) + '<div class="row wrap mt8 xs muted" style="gap:10px"><span>● actif</span><span style="color:#E59A12">● nouveau / réactivé</span><span style="color:#9a9a9a">● inactif</span><span>○ créé</span><span>■ D / <span style="color:#E59A12">■</span> P</span><span>· touchez un point pour la fiche</span></div>' +
    '<div class="row wrap mt12" style="gap:6px"><button class="chip ' + (!c ? 'g' : 'n') + '" data-a="mapcity" data-x="">National</button>' + Object.keys(CITIES).map(function (n) { return '<button class="chip ' + (c === n ? 'g' : 'n') + '" data-a="mapcity" data-x="' + n + '">' + n + '</button>'; }).join('') + '</div>' +
    '<div class="card mt12"><b>' + (c || 'Côte d’Ivoire') + '</b> <span class="xs muted">· ' + list.length + ' PDV · ' + gpsN + ' géolocalisé(s)</span><div class="grid3 mt8">' + ['Actif', 'Nouveau actif', 'Réactivé', 'Inactif', 'Créé'].map(function (s) { return '<div class="kpi" style="box-shadow:none;background:var(--soft-g)"><div class="l">' + s + '</div><div class="v" style="font-size:17px">' + (st[s] || 0) + '</div></div>'; }).join('') + '</div></div>' +
    '<label class="f" for="q">Rechercher un PDV</label><input class="inp" id="q" placeholder="Nom, code, commune ou téléphone" data-ch="search" value="' + esc(UI.q || '') + '">' +
    (q ? '<div class="card list mt8">' + (S.pdvs.filter(function (p) { return (p.name + p.code + p.phone + p.commune).toLowerCase().indexOf(q) >= 0; }).slice(0, 12).map(function (p) { return '<div class="it" data-a="pdv" data-x="' + p.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(p.name) + '</div><div class="xs muted">' + p.code + ' · ' + esc(p.commune) + ' · ' + esc(shortName(p.org)) + '</div></div><span class="chip ' + (isActive(p) ? '' : 'n') + '">' + pdvStatus(p) + '</span></div>'; }).join('') || '<div class="small muted">Aucun résultat</div>') + '</div>' : '') +
    '<button class="btn line mt12" data-a="csvpdv">Exporter les PDV (CSV)</button>';
}
function pdvSheet(id) {
  var p = pdv(id); if (!p) return '<h3>PDV introuvable</h3>'; var sales = S.sales.filter(function (s) { return s.buyer === id; }).sort(function (a, b) { return b.ts - a.ts; }); var vis = S.visits.filter(function (v) { return v.pdv === id; }).sort(function (a, b) { return b.ts - a.ts; });
  return '<h3>' + esc(p.name) + '</h3><div class="row wrap" style="gap:6px"><span class="chip">' + pdvStatus(p) + '</span><span class="chip n">Classe ' + p.classe + '</span><span class="chip n">' + esc(p.type) + '</span>' + (p.alc ? '<span class="chip n">licence alcool</span>' : '') + (p.connected ? '<span class="chip g">compte PDV actif</span>' : '') + '</div>' +
    '<table class="tbl mt12"><tr><td class="muted">Code</td><td>' + p.code + '</td></tr><tr><td class="muted">Zone</td><td>' + esc(p.commune) + ', ' + esc(p.city) + '</td></tr><tr><td class="muted">Structure</td><td>' + esc(shortName(p.org)) + ' · ' + esc(uname(p.com)) + '</td></tr>' +
    '<tr><td class="muted">Téléphone</td><td>' + esc(p.phone) + '</td></tr>' +
    '<tr><td class="muted">GPS</td><td>' + (p.lat != null ? p.lat.toFixed(5) + ', ' + p.lng.toFixed(5) + (p.gpsAcc ? ' (±' + p.gpsAcc + ' m)' : '') + ' · <a href="https://www.google.com/maps?q=' + p.lat + ',' + p.lng + '" target="_blank" rel="noopener">Itinéraire</a>' : p.demoPos ? 'position fictive (démo)' : 'non enregistré — sera fixé à la prochaine visite géolocalisée') + '</td></tr><tr><td class="muted">Fréquence d’achat</td><td>' + sales.filter(function (s) { return now() - s.ts < 30 * DAY; }).length + ' achat(s) sur 30 j</td></tr></table>' +
    '<div class="sec-t">Historique d’achat</div><div class="list">' + (sales.slice(0, 5).map(function (s) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">' + dt(s.ts) + ' · ' + s.lines.map(function (l) { return P(l.sku).short + ' ' + packs(l.units, l.sku); }).join(', ') + (s.deliv ? '<div class="xs muted">livraison ' + esc(s.deliv) + '</div>' : '') + '</div><b class="small">' + fmt(s.amount) + '</b></div>'; }).join('') || '<div class="small muted">Aucun achat</div>') + '</div>' +
    '<div class="sec-t">Visites</div><div class="list">' + (vis.slice(0, 4).map(function (v) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">' + dt(v.ts) + ' · ' + esc(uname(v.by)) + '<div class="xs muted">' + esc(v.result) + (v.flags && v.flags.length ? ' · à vérifier : ' + esc(v.flags.join(', ')) : '') + (v.gps && v.gps.dist != null ? ' · ' + v.gps.dist + ' m du PDV' : '') + '</div></div>' + (v.photoId && MODE === 'server' ? '<a class="chip n" href="' + API + 'photo/' + esc(v.photoId) + '" target="_blank" rel="noopener">photo</a>' : '') + '</div>'; }).join('') || '<div class="small muted">Aucune visite</div>') + '</div>';
}
function mCap() {
  var rows = COMS().map(function (u) { return { n: u.name, id: u.id, k: kpis(function (v) { return v.by === u.id; }, 30), t: S.targets[u.id] || { visites: 0 } }; });
  var line = function (l, f) { return '<tr><td class="muted">' + l + '</td>' + rows.map(function (r) { return '<td style="text-align:right"><b>' + f(r.k) + '</b></td>'; }).join('') + '</tr>'; };
  var stag = rows.filter(function (r) { return r.t.visites && r.k.visits >= .8 * r.t.visites && r.k.conquete < S.params.stagnationConquete; });
  return '<div class="note g mb8">La croissance vient-elle de nouveaux PDV ou seulement des PDV existants ?</div>' +
    (rows.length ? '<div class="card" style="padding:8px 10px;overflow-x:auto"><table class="tbl" style="white-space:nowrap"><tr><th>30 jours</th>' + rows.map(function (r) { return '<th style="text-align:right">' + esc(r.n.split(' ')[0]) + '</th>'; }).join('') + '</tr>' +
    line('Visites réalisées', function (k) { return k.visits; }) + line('PDV uniques', function (k) { return k.uniques; }) + line('Visites avec vente', function (k) { return Math.round(k.visits * k.transfo / 100); }) + line('Taux de transformation', function (k) { return k.transfo + ' %'; }) +
    line('PDV créés', function (k) { return k.created; }) + line('Nouveaux PDV activés', function (k) { return k.activated; }) + line('PDV réactivés', function (k) { return k.reactivated; }) + line('Taux de revisite', function (k) { return k.revisite + ' %'; }) + line('Taux de conquête', function (k) { return k.conquete + ' %'; }) + line('PDV inactifs', function (k) { return k.inactive; }) + '</table></div>' : '<div class="card small muted">Aucun commercial BBL : créez-en un dans Paramètres.</div>') +
    stag.map(function (r) { return '<div class="card flat" style="border-color:#f1c27a;background:#fff8ea"><b class="small">⚠️ ' + esc(r.n) + '</b><div class="small mt8">' + r.k.visits + ' visites mais conquête ' + r.k.conquete + ' % : visites répétées sans développement du portefeuille.</div></div>'; }).join('') +
    '<div class="sec-t">Visites à vérifier</div><div class="card list">' + (S.visits.filter(function (v) { return v.status === 'à vérifier'; }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 10).map(function (v) { return '<div class="it" data-a="pdv" data-x="' + v.pdv + '" style="cursor:pointer"><div style="flex:1" class="small">' + esc((pdv(v.pdv) || {}).name || v.pdv) + ' · ' + esc(uname(v.by)) + '<div class="xs muted">' + dt(v.ts) + ' · ' + esc((v.flags || []).join(', ')) + '</div></div></div>'; }).join('') || '<div class="small muted">Aucune</div>') + '</div>' +
    '<button class="btn line" data-a="csvvisits">Exporter les visites (CSV)</button>';
}
function mStock() {
  var locs = ['dir'].concat(S.users.filter(function (u) { return u.role === 'GEST' && u.status !== 'inactif'; }).map(function (u) { return 'gst:' + u.id; })).concat(COMS().map(function (u) { return 'com:' + u.id; })).concat(ACTORS().map(function (o) { return 'org:' + o.id; }));
  return '<div class="card" style="background:var(--green);color:#fff"><div class="xs" style="color:var(--gold);font-weight:600">STOCK DÉPÔT DIRECTION</div><div class="pop" style="font-size:26px;font-weight:700">' + fmtN(totalUnits('dir') / PK) + ' packs</div><div class="xs" style="color:#C9C6BE">valeur au prix de cession ' + fmtM(stockValue('dir')) + ' F</div>' +
    '<div class="grid2 mt12"><button class="btn gold sm" style="width:100%" data-a="rqform" data-x="dir">Sortie / transfert</button><button class="btn sm" style="width:100%;background:rgba(255,255,255,.14)" data-a="rqform" data-x="dir|' + T_ENTRY + '">Entrée usine / fournisseur</button></div><div class="xs mt8" style="color:#C9C6BE">Toute sortie du dépôt passe par une demande validée ; toute entrée est comptée à la réception.</div></div>' +
    stockStates('dir') + myMoveCards('dir') +
    '<div class="sec-t">Stocks du réseau</div><div class="card list">' + locs.map(function (l) { var z = PRODUCTS.filter(function (p) { return avail(l, p.sku) / p.upp < S.params.lowPacks; }).length; var q = sumKey('quar', l), li = sumKey('lit', l);
      return '<div class="it" data-a="stockdetail" data-x="' + l + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(l.indexOf('org:') === 0 ? shortName(l.slice(4)) : locName(l)) + '</div><div class="xs muted">' + fmtN(totalUnits(l) / PK) + ' pk' + (l.indexOf('org:') === 0 ? ' · confié ' + fmtM(confiedOf(l.slice(4))) + ' F' : '') + (q ? ' · ' + fmtN(q / PK) + ' pk en quarantaine' : '') + (li ? ' · ' + fmtN(li / PK) + ' pk en litige' : '') + '</div></div>' + (z ? '<span class="chip y">' + z + ' faible(s)</span>' : '<span class="chip">OK</span>') + '</div>'; }).join('') + '</div>' +
    '<div class="grid2"><button class="btn line" data-a="csvstock">Exporter les stocks (CSV)</button><button class="btn line" data-a="csvledger" data-x="">Grand livre des stocks (CSV)</button></div>';
}
function stockSheet(l) {
  var st = stockOf(l); var led = (S.ledger || []).filter(function (e) { return e.loc === l; }).slice(-15).reverse();
  return '<h3>' + esc(locName(l)) + '</h3>' + stockStates(l) + '<div style="overflow-x:auto"><table class="tbl mt8" style="white-space:nowrap"><tr><th>Produit</th><th style="text-align:right">Physique</th><th style="text-align:right">Dispo</th><th style="text-align:right">Réservé</th><th style="text-align:right">Quar.</th><th style="text-align:right">Couv.</th></tr>' +
    PRODUCTS.map(function (p) { var u = st[p.sku] || 0, a = avail(l, p.sku), c = coverage(l, p.sku); return '<tr><td>' + p.short + '</td><td style="text-align:right">' + fmtN(u / p.upp) + '</td><td style="text-align:right"><b style="color:' + (a === 0 ? '#B83227' : a / p.upp < S.params.lowPacks ? '#B87A0A' : 'inherit') + '">' + fmtN(a / p.upp) + '</b></td><td style="text-align:right" class="muted">' + fmtN(qOf('res', l, p.sku) / p.upp) + '</td><td style="text-align:right" class="muted">' + fmtN(qOf('quar', l, p.sku) / p.upp) + '</td><td style="text-align:right" class="muted">' + (c === null ? '—' : c + ' j') + '</td></tr>'; }).join('') + '</table></div><p class="xs muted mt8">En packs. Dispo = physique − réservé − demandes en attente.</p>' +
    (l.indexOf('org:') === 0 ? '<p class="small mt8">Réappro. suggéré (14 j de ventes) : ' + (PRODUCTS.map(function (p) { var v = vmj(l, p.sku) * 14 - (st[p.sku] || 0); return v > 0 ? p.short + ' ' + Math.ceil(v / p.upp) + ' pk' : null; }).filter(Boolean).join(' · ') || 'aucun') + '</p>' : '') +
    (canValidate() && sumKey('quar', l) && !isPdvLoc(l) ? '<div class="card flat mt8"><b class="small">Sortie de quarantaine</b><div class="xs muted">Produits défectueux en quarantaine chez ce détenteur (hors déclarations en cours).</div><div class="grid2"><div><label class="f" for="qd_s">Produit</label><select id="qd_s" class="inp">' + PRODUCTS.filter(function (p) { return qOf('quar', l, p.sku); }).map(function (p) { return '<option value="' + p.sku + '">' + p.short + ' (' + packs(qOf('quar', l, p.sku), p.sku) + ')</option>'; }).join('') + '</select></div><div><label class="f" for="qd_q">Packs</label><input id="qd_q" class="inp" inputmode="numeric"></div></div>' +
      '<div class="grid2 mt8"><button class="btn line sm" style="width:100%" data-a="qdgo" data-x="' + l + '|regul">Régulariser (perte)</button><button class="btn red sm" style="width:100%" data-a="qdgo" data-x="' + l + '|destruction">Détruire</button></div></div>' : '') +
    '<div class="sec-t">Derniers mouvements physiques (grand livre)</div><div class="list">' + (led.map(function (e) { return '<div class="it" style="padding:5px 0"><div class="xs" style="flex:1">' + dt(e.ts) + ' · ' + P(e.sku).short + ' · ' + esc(e.why) + ' <span class="muted">' + esc(e.ref) + (e.b !== 'stock' ? ' · ' + e.b : '') + '</span></div><b class="xs" style="color:' + (e.d < 0 ? '#B83227' : '#2e7d32') + '">' + (e.d > 0 ? '+' : '') + fmtN(e.d) + ' u</b></div>'; }).join('') || '<div class="xs muted">Aucun mouvement enregistré</div>') + '</div>' +
    '<button class="btn line mt8" data-a="csvledger" data-x="' + l + '">Grand livre de ce stock (CSV)</button>';
}
function mAlerts(L) {
  L = L || computeAlerts();
  return '<div class="note mb8">Alertes calculées automatiquement à chaque ouverture ; seuils configurables dans Paramètres (retard de versement : ' + S.params.retardDays + ' j, baisse WoW : −' + (S.params.wowDrop || 20) + ' %, baisse MoM : −' + (S.params.momDrop || 10) + ' %).</div>' +
    '<div class="card list">' + (L.map(function (a) { return '<div class="it"><span class="chip ' + (a.prio === 'P1' ? 'r' : a.prio === 'P2' ? 'y' : 'n') + '">' + a.prio + '</span><div style="flex:1;' + (a.go ? 'cursor:pointer' : '') + '"' + (a.go ? ' data-a="tab" data-x="' + a.go + '"' : '') + '><div class="t">' + esc(a.kind) + '</div><div class="xs muted">' + esc(a.who) + ' · notifié : ' + esc(a.notify) + '</div></div>' + (a.alertId ? '<button class="chip g" data-a="alok" data-x="' + a.alertId + '">Traitée</button>' : a.go ? '<span class="xs muted">›</span>' : '') + '</div>'; }).join('') || '<div class="small muted">Aucune alerte</div>') + '</div>' +
    '<p class="xs muted">Les notifications sont internes à l’application (cloche). L’envoi par SMS / WhatsApp / e-mail nécessite un fournisseur externe (voir documentation).</p>';
}

/* ---------- Paramètres et administration ---------- */
function mPar() {
  var pr = S.params; var t = UI.par;
  var sub = '<div class="seg mb8" style="font-size:12px;flex-wrap:wrap">' + [['gen', 'Général'], ['team', 'Équipe & catalogue'], ['pf', 'Portefeuilles'], ['log', 'Journal']].concat(MODE === 'server' ? [['acc', 'Comptes'], ['bak', 'Sauvegardes']] : [['bak', 'Sauvegarde']]).map(function (x) { return '<button class="' + (t === x[0] ? 'on' : '') + '" data-a="partab" data-x="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>';
  if (t === 'team') return sub + parTeam();
  if (t === 'pf') return sub + parPortfolios();
  if (t === 'log') return sub + parLog();
  if (t === 'acc') return sub + parAccounts();
  if (t === 'bak') return sub + parBackup();
  var issues = integrityCheck();
  return sub + '<div class="card"><b class="small">Seuils et alertes</b>' +
    '<div class="grid2"><div><label class="f" for="pa_low">Stock faible (packs)</label><input class="inp" inputmode="numeric" id="pa_low" value="' + pr.lowPacks + '"></div><div><label class="f" for="pa_ret">Retard de versement (j)</label><input class="inp" inputmode="numeric" id="pa_ret" value="' + pr.retardDays + '"></div>' +
    '<div><label class="f" for="pa_wow">Alerte baisse WoW (%)</label><input class="inp" inputmode="numeric" id="pa_wow" value="' + (pr.wowDrop || 20) + '"></div><div><label class="f" for="pa_mom">Alerte baisse MoM (%)</label><input class="inp" inputmode="numeric" id="pa_mom" value="' + (pr.momDrop || 10) + '"></div>' +
    '<div><label class="f" for="pa_gps">Distance GPS max (m)</label><input class="inp" inputmode="numeric" id="pa_gps" value="' + (pr.gpsMaxDist || 100) + '"></div><div><label class="f" for="pa_stag">Conquête mini (%)</label><input class="inp" inputmode="numeric" id="pa_stag" value="' + pr.stagnationConquete + '"></div></div>' +
    '<label class="f">Fenêtre d’activité d’un PDV (jours)</label><input class="inp" value="' + KA + '" disabled>' +
    '<label class="row small mt12" style="gap:8px"><input type="checkbox" id="pa_vv" ' + (pr.versementValidation ? 'checked' : '') + '> Les versements déclarés doivent être confirmés par le manager avant rapprochement (recommandé)</label>' +
    '<button class="btn mt12" data-a="parsave">Enregistrer</button></div>' +
    '<div class="card"><b class="small">Commission indirecte</b><div class="small mt8">Financement : <b>' + (pr.funding === 'BBL' ? 'supplément supporté par BBL' : 'prélèvement sur la marge du distributeur') + '</b></div><button class="chip y mt8" data-a="funding">Changer (à définir contractuellement)</button></div>' +
    '<div class="card"><b class="small">Contrôle d’intégrité des données</b><div class="small mt8">' + (issues.length ? '<span style="color:#B83227">' + issues.length + ' incohérence(s) :</span><div class="xs">' + issues.slice(0, 10).map(esc).join('<br>') + '</div>' : '✅ Aucun stock négatif, réservations cohérentes avec les mouvements approuvés, aucun double comptage de vente, versements équilibrés.') + '</div>' +
    ((S.anomalies || []).length ? '<div class="xs muted mt8">' + S.anomalies.length + ' correction(s) automatique(s) enregistrée(s) : ' + esc(S.anomalies.slice(-3).map(function (a) { return a.what; }).join(' | ')) + '</div>' : '') + '</div>' +
    '<div class="card"><b class="small">Catégories de défectueux</b><div class="row wrap mt8" style="gap:6px">' + MOTIFS.map(function (m) { return '<span class="chip n">' + m + '</span>'; }).join('') + '</div></div>' +
    '<button class="btn line" data-a="neworg">+ Créer un partenaire ou un distributeur</button>';
}
function parTeam() {
  return '<div class="card"><b class="small">Managers et périmètres</b>' + S.users.filter(function (u) { return u.role === 'MGR'; }).map(function (u) { return '<div class="it" style="padding:7px 0"><div class="av sm">' + ini(u.name) + '</div><div style="flex:1"><div class="t">' + esc(u.name) + '</div><div class="xs muted">Périmètre national · validation des mouvements · administration</div></div></div>'; }).join('') + '</div>' +
    '<div class="card"><b class="small">Commerciaux BBL et objectifs mensuels</b>' + COMS().map(function (u) { var t = S.targets[u.id] || {}; return '<div class="it" style="padding:8px 0;flex-wrap:wrap"><div style="flex:1;min-width:140px"><div class="t">' + esc(u.name) + '</div><div class="xs muted">' + u.id + ' · ' + esc(u.city || '') + (u.zone ? ' · zone : ' + esc(u.zone) : '') + ' · ' + S.orgs.filter(function (o) { return o.com === u.id; }).length + ' structure(s) supervisée(s) · ' + S.pdvs.filter(function (p) { return p.com === u.id; }).length + ' PDV</div></div>' +
      '<div class="row" style="gap:4px;flex-wrap:wrap">' + [['visites', 'Visites'], ['uniques', 'Uniques'], ['nouveaux', 'Nouveaux'], ['ca', 'CA']].map(function (x) { return '<input class="inp" style="width:' + (x[0] === 'ca' ? 96 : 64) + 'px;padding:6px" inputmode="numeric" id="tg_' + u.id + '_' + x[0] + '" title="' + x[1] + '" aria-label="' + x[1] + ' ' + esc(u.name) + '" value="' + (t[x[0]] || '') + '">'; }).join('') + '<button class="chip g" data-a="tgcom" data-x="' + u.id + '">OK</button></div></div>'; }).join('') + '<div class="xs muted mt8">Ordre : visites · PDV uniques · nouveaux PDV · CA (F) par mois.</div>' +
    (MODE === 'server' ? '<div class="note g mt8">Un nouveau commercial BBL se crée dans <b>Paramètres › Comptes</b> (profil Commercial BBL) : il apparaît ici automatiquement, avec ses objectifs.</div><button class="btn line mt8" data-a="partab" data-x="acc">Ouvrir les comptes</button></div>'
      : '<div class="hr"></div><b class="small">Nouveau commercial BBL</b><div class="grid2"><div><label class="f" for="nc_n">Nom</label><input id="nc_n" class="inp"></div><div><label class="f" for="nc_c">Ville</label><select id="nc_c" class="inp">' + Object.keys(CITIES).map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select></div></div><label class="f" for="nc_t">Téléphone</label><input id="nc_t" class="inp" inputmode="tel"><button class="btn line mt8" data-a="newcom">Créer le commercial</button></div>') +
    '<div class="card"><b class="small">Catalogue — prix de base par pack</b><div class="xs muted">Le prix de cession de base sert aux ventes directes et à la valorisation ; les contrats existants conservent leurs prix.</div>' + PRODUCTS.map(function (p) { return '<div class="row between mt8" style="flex-wrap:wrap;gap:6px"><span class="xs" style="flex:1;min-width:150px">' + p.sku + ' · ' + esc(p.name) + ' · ' + p.upp + ' u/pack</span><span class="row" style="gap:4px"><input class="inp" style="width:78px;padding:6px" inputmode="numeric" id="pc_' + p.sku + '" value="' + p.cess + '" aria-label="Cession ' + esc(p.short) + '" title="Cession"><input class="inp" style="width:78px;padding:6px" inputmode="numeric" id="pv_' + p.sku + '" value="' + p.pv + '" aria-label="PV ' + esc(p.short) + '" title="PV indicatif"><button class="chip g" data-a="prodsave" data-x="' + p.sku + '">OK</button></span></div>'; }).join('') + '<div class="xs muted mt8">Colonnes : cession · prix de vente indicatif.</div></div>';
}
function parLog() {
  var q = (UI.logq || '').toLowerCase(); var L = S.audit.filter(function (a) { return !q || (a.what + ' ' + a.who).toLowerCase().indexOf(q) >= 0; });
  return '<div class="note g mb8">Journal d’activité : chaque opération métier est enregistrée (date, auteur, action).' + (MODE === 'server' ? ' Le journal technique du serveur (adresse IP, compte) est disponible dans « Sauvegardes ».' : '') + '</div>' +
    '<label class="f" for="logq">Rechercher</label><input id="logq" class="inp" data-ch="logq" placeholder="Référence, acteur, action…" value="' + esc(UI.logq || '') + '">' +
    '<div class="card list mt8">' + (L.slice(0, 80).map(function (a) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">' + esc(a.what) + '<div class="xs muted">' + dt(a.ts) + ' · ' + esc(a.who) + '</div></div></div>'; }).join('') || '<div class="small muted">Aucune entrée</div>') + '</div><div class="xs muted">' + L.length + ' entrée(s)' + (L.length > 80 ? ' — 80 affichées, export complet ci-dessous' : '') + '</div>' +
    '<button class="btn line mt8" data-a="csvaudit">Exporter le journal (CSV)</button>';
}
function parBackup() {
  if (MODE === 'local') return '<div class="note mb8" style="background:#FBE9E7;border-color:#B83227"><b>Mode local :</b> les données sont enregistrées uniquement dans le navigateur de cet appareil. Elles ne sont ni partagées, ni synchronisées, et peuvent être perdues si le cache du navigateur est vidé. Exportez régulièrement une sauvegarde.' + (!STORAGE_OK ? '<br><b>Attention : la dernière sauvegarde automatique a échoué (mémoire du navigateur pleine).</b>' : '') + '</div>' +
    '<div class="card"><b class="small">Sauvegarde manuelle</b><button class="btn mt8" data-a="exportjson">Télécharger une sauvegarde (fichier JSON)</button><label class="btn line mt8" style="cursor:pointer">Restaurer une sauvegarde…<input type="file" accept="application/json,.json" class="hide" data-ch="importjson"></label><p class="xs muted mt8">La restauration remplace les données de cet appareil (une copie de sécurité est faite avant).</p></div>' +
    '<div class="card"><b class="small">Démonstration</b><button class="btn red mt8" data-a="reset">Réinitialiser les données de démonstration</button></div>';
  var B = UI.bak;
  if (!B) { loadAdmin('bak'); return '<div class="card small muted">Chargement…</div>'; }
  return '<div class="card"><b class="small">Sauvegardes du serveur</b><div class="xs muted mt8">Base : ' + esc(B.db) + ' · version des données ' + B.v + ' · ' + B.commands + ' opérations journalisées · sauvegarde automatique toutes les ' + B.autoHours + ' h (conservées : ' + B.keep + ').</div>' +
    '<a class="btn mt8" href="' + API + 'admin/backup" download>Télécharger une sauvegarde des données (JSON)</a>' +
    '<a class="btn line mt8" href="' + API + 'admin/backup-db" download>Télécharger la copie intégrale de la base (photos, rapports et comptes compris)</a>' +
    '<div class="xs muted mt8">Copies intégrales quotidiennes sur le serveur : ' + esc((B.dbBackups || []).slice(0, 3).join(', ') || 'aucune') + '</div>' +
    '<label class="btn line mt8" style="cursor:pointer">Restaurer depuis un fichier…<input type="file" accept="application/json,.json" class="hide" data-ch="srvrestore"></label>' +
    '<p class="xs muted mt8">Toute restauration crée une nouvelle version : l’état précédent reste récupérable.</p></div>' +
    '<div class="card"><b class="small">Points de restauration</b>' + (B.snapshots.map(function (s) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">Version ' + s.version + ' · ' + dt(s.ts) + '<div class="xs muted">' + esc(s.reason) + ' · ' + Math.round(s.size / 1024) + ' Ko</div></div><button class="chip y" data-a="snaprestore" data-x="' + s.version + '">Restaurer</button></div>'; }).join('') || '<div class="xs muted mt8">Aucun</div>') + '</div>' +
    '<div class="card"><b class="small">Journal technique (dernières opérations)</b>' + B.history.map(function (h) { return '<div class="it" style="padding:6px 0"><div class="xs" style="flex:1"><b>' + esc(h.cmd) + '</b> · ' + esc(h.login) + ' · v' + h.version + (h.ok ? '' : ' · <span style="color:#B83227">refusée : ' + esc(h.error) + '</span>') + '<div class="muted">' + dt(h.ts) + ' · ' + esc(h.ip || '') + '</div></div></div>'; }).join('') + '<button class="btn line sm mt8" data-a="bakreload">Actualiser</button></div>';
}
var ROLE_LBL = { manager: 'DCM — Manager BBL', dg: 'Directeur Général', daf: 'DAF', rcom: 'Directrice Communication', gsenior: 'Gestionnaire Senior', gest: 'Gestionnaire', commercial: 'Commercial BBL', distributeur: 'Distributeur', partenaire: 'Partenaire', pdv: 'Point de vente', cdi: 'Commercial externe (partenaire / distributeur)' };
function refOptions(role) {
  if (role === 'manager') return S.users.filter(function (u) { return u.role === 'MGR'; }).map(function (u) { return [u.id, u.name]; });
  if (role === 'dg' || role === 'daf' || role === 'rcom') return S.users.filter(function (u) { return u.role === role.toUpperCase(); }).map(function (u) { return [u.id, u.name]; });
  if (role === 'gsenior') return S.users.filter(function (u) { return u.role === 'GSEN'; }).map(function (u) { return [u.id, u.name]; });
  if (role === 'gest') return S.users.filter(function (u) { return u.role === 'GEST'; }).map(function (u) { return [u.id, u.name + ' · ' + (((S.portfolios || []).find(function (p) { return p.id === u.pf; }) || {}).name || 'sans portefeuille')]; });
  if (role === 'commercial') return COMS().map(function (u) { return [u.id, u.name]; });
  if (role === 'distributeur' || role === 'partenaire') return ACTORS().filter(function (o) { return o.type === (role === 'distributeur' ? 'Distributeur' : 'Partenaire'); }).map(function (o) { return [o.id, shortName(o.id)]; });
  if (role === 'cdi') return S.users.filter(function (u) { return u.role === 'CDI'; }).map(function (u) { return [u.id, u.name + ' · ' + shortName(u.org)]; });
  if (role === 'pdv') return S.pdvs.map(function (p) { return [p.id, p.name + ' · ' + p.code]; });
  return [];
}
function parAccounts() { return accountsPage(); } // écran des comptes : module V7 (ui_v7.js) — création avec tous les paramètres, fiche détaillée, suppression
async function loadAdmin(what) {
  if (loadAdmin.busy) return; loadAdmin.busy = true;
  try { if (what === 'acc') UI.acc = (await api('admin/users')).users; else UI.bak = await api('admin/info'); render(); }
  catch (e) { toast(e.message); } finally { loadAdmin.busy = false; }
}

/* ============ Espace Commercial BBL ============ */
function vCommercial() {
  var me = user(S.session.com); if (!me) return brandHdr('Commercial BBL') + '<main><div class="card">Profil commercial introuvable.</div></main>';
  var body = UI.visit ? cVisit(visitCtx()) : ({ home: cHome, pdv: cPdvs, net: cNet, stock: cStock, vis: function () { return visModule(); }, res: function (m) { return cResults(m) + hoursPanel(null, 'Horaires d’activité — moi et mon réseau'); }, rpt: function () { return reportsPanel(); } }[UI.com] || cHome)(me);
  var nav = UI.visit ? '' : '<nav class="nav">' + [['home', I.home, 'Accueil'], ['pdv', I.pin, 'PDV'], ['net', I.users, 'Réseau'], ['stock', I.box, 'Stock'], ['vis', I.eye, 'Visibilité'], ['res', I.chart, 'Résultats'], ['rpt', I.doc, 'Rapports']].map(function (x) { return '<button class="' + (UI.com === x[0] ? 'on' : '') + '" data-a="tab" data-x="com:' + x[0] + '">' + x[1] + x[2] + '</button>'; }).join('') + '</nav>';
  return brandHdr(esc(me.name) + ' · Commercial BBL', bell(me.id)) + '<main>' + body + '</main>' + nav;
}
var myPdvs = function (me) { return S.pdvs.filter(function (p) { return p.com === me.id; }); };
function monthKpi(me) {
  var t = S.targets[me.id] || {}; var d0 = new Date(); var day = d0.getDate(); var dim = new Date(d0.getFullYear(), d0.getMonth() + 1, 0).getDate();
  var from = new Date(d0.getFullYear(), d0.getMonth(), 1).getTime();
  var V = S.visits.filter(function (v) { return v.by === me.id && v.ts >= from; });
  var ca = S.sales.filter(function (s) { return s.by === me.id && s.ts >= from; }).reduce(function (a, s) { return a + s.amount; }, 0);
  var nouveaux = myPdvs(me).filter(function (p) { return p.created >= from && p.firstSale; }).length;
  var uniques = V.map(function (v) { return v.pdv; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).length;
  return { t: t, day: day, dim: dim, visits: V.length, ca: ca, nouveaux: nouveaux, uniques: uniques, prorata: day / dim };
}
function cHome(me) {
  var m = monthKpi(me); var t0 = new Date(); t0.setHours(0, 0, 0, 0);
  var today = S.visits.filter(function (v) { return v.by === me.id && v.ts >= t0.getTime(); }).length;
  var al = S.alerts.filter(function (a) { return a.status !== 'résolue' && ((pdv(a.target) && pdv(a.target).com === me.id) || (a.target.indexOf('org:') === 0 && (org(a.target.slice(4)) || {}).com === me.id)); });
  var openAl = {}; al.forEach(function (a) { openAl[a.target] = 1; });
  var toVisit = myPdvs(me).slice().sort(function (a, b) { return ((openAl[b.id] || 0) - (openAl[a.id] || 0)) || (a.lastVisit || 0) - (b.lastVisit || 0); }).slice(0, 5);
  var tr = incoming('com:' + me.id); var ro = function (r, o) { return o ? Math.round(r / o * 100) : 0; };
  return '<div class="grid2"><div class="kpi dk"><div class="l">VISITES DU JOUR</div><div class="v">' + today + '</div><div class="xs" style="color:#C9C6BE">objectif ≈ ' + Math.round((m.t.visites || 0) / 25) + '</div></div>' +
    '<div class="kpi"><div class="l">R/O CA du mois</div><div class="v">' + ro(m.ca, m.t.ca) + ' %</div><div class="xs muted">à date : ' + ro(m.ca, (m.t.ca || 0) * m.prorata) + ' %</div></div></div>' +
    '<div class="card mt8 col" style="gap:12px">' + gauge(ro(m.visits, m.t.visites), 'Visites ' + m.visits + ' / ' + (m.t.visites || 0)) + gauge(ro(m.uniques, m.t.uniques), 'PDV uniques ' + m.uniques + ' / ' + (m.t.uniques || 0)) + gauge(ro(m.nouveaux, m.t.nouveaux), 'Nouveaux PDV activés ' + m.nouveaux + ' / ' + (m.t.nouveaux || 0)) + gauge(ro(m.ca, m.t.ca), 'CA ' + fmtM(m.ca) + ' / ' + fmtM(m.t.ca || 0)) +
    '<div class="xs muted">Gap CA : ' + fmt(Math.max(0, (m.t.ca || 0) - m.ca)) + ' · reste à faire ≈ ' + fmt(Math.max(0, (m.t.ca || 0) - m.ca) / Math.max(1, m.dim - m.day)) + ' par jour</div></div>' +
    (tr.length ? '<div class="card flat" style="border-color:#f1c27a;background:#fff8ea"><b class="small">📦 ' + tr.length + ' livraison(s) à réceptionner</b><button class="btn gold sm mt8" style="width:100%" data-a="tab" data-x="com:stock">Voir</button></div>' : '') +
    (MODE === 'server' && SV.outbox.length ? '<div class="note mb8">' + SV.outbox.length + ' opération(s) enregistrée(s) hors connexion, en attente d’envoi.</div>' : '') +
    (al.length ? '<div class="sec-t">Ruptures de mon portefeuille</div><div class="card list">' + al.map(function (a) { return '<div class="it"><span class="chip ' + (a.prio === 'P1' ? 'r' : a.prio === 'P2' ? 'y' : 'n') + '">' + a.prio + '</span><div style="flex:1"><div class="t">' + P(a.sku).short + '</div><div class="xs muted">' + esc(locName(a.target)) + ' · ' + esc(a.kind) + '</div></div>' + (pdv(a.target) ? '<button class="chip g" data-a="alok" data-x="' + a.id + '">Traitée</button>' : '') + '</div>'; }).join('') + '</div>' : '') +
    '<div class="sec-t">À visiter en priorité</div>' +
    '<div class="card list">' + (toVisit.map(function (p) { return '<div class="it" data-a="startvisit" data-x="' + p.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(p.name) + '</div><div class="xs muted">' + esc(p.commune) + ' · dernière visite ' + (p.lastVisit ? dd(p.lastVisit) : 'jamais') + '</div></div>' + (openAl[p.id] ? '<span class="chip r">Rupture</span>' : '<span class="chip n">' + pdvStatus(p) + '</span>') + '</div>'; }).join('') || '<div class="small muted">Aucun PDV pour l’instant : ils s’enregistrent pendant vos visites.</div>') + '</div>' +
    '<button class="btn gold" data-a="startvisit">' + ic('cam', 18) + ' Démarrer une visite</button><p class="xs muted mt8">Nouveau ou ancien point de vente : l’application le reconnaît (photo, position, nom, téléphone) et le crée si besoin.</p>';
}
function cPdvs(me) {
  var L = myPdvs(me).slice().sort(function (a, b) { return b.created - a.created; });
  return '<button class="btn gold mb8" data-a="startvisit">' + ic('cam', 18) + ' Démarrer une visite</button><p class="xs muted mb8">Un nouveau point de vente s’enregistre pendant la visite : photo, position, nom et téléphone. L’application reconnaît seule un PDV déjà enregistré (pas de doublon).</p>' +
    '<div class="card list">' + (L.map(function (p) { return '<div class="it" data-a="pdv" data-x="' + p.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(p.name) + '</div><div class="xs muted">' + p.code + ' · ' + esc(p.commune) + ' · ' + esc(shortName(p.org)) + (p.lat == null ? ' · sans GPS' : '') + '</div></div><span class="chip ' + (isActive(p) ? '' : pdvStatus(p) === 'Inactif' ? 'n' : 'y') + '">' + pdvStatus(p) + '</span></div>'; }).join('') || '<div class="small muted">Aucun PDV</div>') + '</div>';
}
function newPdvSheet() {
  var f = UI.np || {};
  if (f.dups) return '<h3>Doublon possible</h3><p class="small muted">Des PDV proches portent un nom similaire. Vérifiez avant de créer :</p>' +
    '<div class="list mt8">' + f.dups.map(function (p) { return '<div class="it"><div style="flex:1"><div class="t">' + esc(p.name) + '</div><div class="xs muted">' + p.code + ' · ' + (p.d != null ? 'à ' + Math.round(p.d) + ' m · ' : '') + esc(p.commune) + '</div></div><button class="chip" data-a="npuse" data-x="' + p.id + '">C’est lui</button></div>'; }).join('') + '</div>' +
    '<button class="btn line mt12" data-a="npforce">Non, créer un nouveau PDV</button>';
  var so = f.sellOrg ? org(f.sellOrg) : null; // création depuis le formulaire de vente d'une structure
  var city = f.city || (so ? so.city : (user(S.session.com) || {}).city) || 'Abidjan'; if (!CITIES[city]) city = 'Abidjan';
  return '<h3>Nouveau point de vente</h3>' + (so ? '<p class="xs muted">Rattaché à ' + esc(so.name) + '. Votre commercial BBL est prévenu et le vérifiera à sa prochaine visite. La vente continue ensuite sur ce PDV.</p>' : '') + '<label class="f" for="np_name">Nom commercial</label><input id="np_name" class="inp" value="' + esc(f.name || '') + '" placeholder="Ex. Maquis Le Baobab">' +
    '<div class="grid2"><div><label class="f" for="np_type">Type</label><select id="np_type" class="inp">' + PDV_TYPES.map(function (t) { return '<option' + (f.type === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></div><div><label class="f" for="np_cls">Classe</label><select id="np_cls" class="inp">' + ['A', 'B', 'C'].map(function (c) { return '<option' + ((f.classe || 'C') === c ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></div></div>' +
    '<div class="grid2"><div><label class="f" for="np_city">Ville</label><select id="np_city" class="inp" data-ch="npcity">' + Object.keys(CITIES).map(function (c) { return '<option' + (city === c ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></div><div><label class="f" for="np_com">Commune / quartier</label><input id="np_com" class="inp" list="np_coms" value="' + esc(f.commune || '') + '"><datalist id="np_coms">' + (city === 'Abidjan' ? COMMUNES : [city]).map(function (c) { return '<option value="' + c + '">'; }).join('') + '</datalist></div></div>' +
    '<label class="f" for="np_tel">Téléphone du responsable</label><input id="np_tel" class="inp" inputmode="tel" placeholder="07 00 00 00 00" value="' + esc(f.tel || '') + '">' +
    (so ? '' : '<label class="f" for="np_org">Rattachement</label><select id="np_org" class="inp">' + S.orgs.filter(function (o) { return o.com === S.session.com; }).map(function (o) { return '<option value="' + o.id + '"' + (f.org === o.id ? ' selected' : '') + '>' + esc(o.name) + '</option>'; }).join('') + '</select>') +
    '<label class="row small mt12" style="gap:8px"><input type="checkbox" id="np_alc" ' + (f.alc ? 'checked' : '') + '> Licence de vente d’alcool vérifiée</label>' +
    '<div class="card flat mt12"><div class="row between"><span class="small">Position GPS</span><b class="small">' + (f.gps ? (f.gps.err ? '<span style="color:#B83227">' + esc(f.gps.err) + '</span>' : f.gps.lat.toFixed(5) + ', ' + f.gps.lng.toFixed(5) + ' (±' + f.gps.acc + ' m)') : 'non capturée') + '</b></div><button class="btn line sm mt8" style="width:100%" data-a="npgps">📍 Capturer ma position (devant le PDV)</button></div>' +
    '<button class="btn gold mt16" data-a="npgo">Enregistrer le PDV</button>';
}
function keepNp() { var f = UI.np = UI.np || {}; [['name', 'np_name'], ['type', 'np_type'], ['classe', 'np_cls'], ['city', 'np_city'], ['commune', 'np_com'], ['tel', 'np_tel'], ['org', 'np_org']].forEach(function (x) { var e = document.getElementById(x[1]); if (e) f[x[0]] = e.value; }); var a = document.getElementById('np_alc'); if (a) f.alc = a.checked; return f; }

/* ----- Visite terrain ----- */
/* contexte de visite : commercial BBL (vente directe possible) ou acteur de structure (vente depuis le stock de la structure) */
function visitCtx() { if (ROLE() === 'commercial') { var me = user(S.session.com); return { pdvs: myPdvs(me), direct: 'com:' + me.id, me: me }; }
  var o = curOrg(); return { pdvs: o ? S.pdvs.filter(function (p) { return p.org === o.id; }) : [], direct: null, me: null }; }
function cVisit(ctx) {
  var V = UI.visit; var steps = ['PDV', 'Démarrage', 'Photo + GPS', 'Disponibilité', 'Visibilité', 'Vente', 'Résultat'];
  var bar = '<div class="steps">' + steps.map(function (s, i) { return '<i class="' + (i <= V.step ? 'on' : '') + '"></i>'; }).join('') + '</div><div class="row between mb8"><b class="pop">' + steps[V.step] + (V.startTs ? ' <span class="xs muted">· démarrée à ' + hhmm(minOfDay(V.startTs)) + '</span>' : '') + '</b><button class="xs muted" data-a="vcancel">' + (V.started ? 'Quitter (visite non terminée)' : 'Annuler la visite') + '</button></div>';
  var p = V.pdv && pdv(V.pdv);
  if (V.step === 1) return bar + '<div class="card"><b>' + esc(p.name) + '</b><div class="xs muted">' + esc(p.code + ' · ' + p.commune) + '</div></div><button class="btn gold" style="padding:22px" data-a="vstartgo">' + ic('clock', 20) + ' Démarrer la visite</button><p class="xs muted mt8">La date et l’heure réelles de début sont enregistrées automatiquement (y compris hors connexion), avec votre identifiant et le PDV. Aucun horaire n’est imposé.</p>';
  if (V.step === 4) return bar + visitVisStep(V) + '<button class="btn mt12" data-a="vnext">Continuer</button>';
  if (V.step === 0) return bar + (ROLE() === 'commercial' ? visitIdent(V) + '<div class="sec-t">Ou choisissez dans vos PDV</div>' : '') + '<input class="inp mb8" id="vq" placeholder="Rechercher…" data-ch="vq" value="' + esc(UI.vq || '') + '"><div class="card list">' + ctx.pdvs.filter(function (x) { return !UI.vq || (x.name + x.commune).toLowerCase().indexOf(UI.vq.toLowerCase()) >= 0; }).sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (x) { return '<div class="it" data-a="vpdv" data-x="' + x.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(x.name) + '</div><div class="xs muted">' + esc(x.commune) + '</div></div>›</div>'; }).join('') + '</div>';
  if (V.step === 2) { var g = V.gps; var dist = g && !g.err && p.lat != null ? Math.round(haversine(p.lat, p.lng, g.lat, g.lng)) : (g && g.dist != null ? g.dist : null);
    return bar + '<div class="card"><b>' + esc(p.name) + '</b><div class="xs muted">' + p.code + (p.lat == null ? ' · position de référence non enregistrée (sera fixée par cette visite si le GPS est précis)' : '') + '</div></div>' +
    '<label class="photo-drop" style="' + (V.photo ? 'padding:8px' : '') + '">' + (V.photo ? '<img src="' + V.photo + '" alt="Photo du PDV" style="width:100%;height:auto;border-radius:12px;border:0">' : '<div>' + ic('cam', 42) + '</div><b>Prendre la photo du point de vente</b><div class="xs muted">Caméra arrière · photo horodatée automatiquement</div>') +
      '<input type="file" accept="image/*" capture="environment" class="hide" data-ch="vphoto"></label>' +
    '<div class="card mt12"><div class="row between"><span class="small">Position GPS</span><b class="small">' + (!g ? '<span class="pulse">capture en cours…</span>' : g.err ? '<span style="color:#B83227">' + esc(g.err) + '</span>' : '±' + g.acc + ' m' + (dist != null ? ' · ' + dist + ' m du PDV' : '') + (g.demo ? ' (simulé)' : '')) + '</b></div>' +
      (dist != null && dist > (S.params.gpsMaxDist || 100) ? '<div class="note mt8" style="background:#FBE9E7;border-color:#B83227">Position éloignée du PDV : la visite sera marquée « à vérifier » (pas une sanction automatique).</div>' : '') +
      (g && g.err ? '<div class="note mt8">Sans GPS, la visite sera marquée « à vérifier ».</div>' : '') +
      '<button class="btn line sm mt8" style="width:100%" data-a="vgps">Recapturer la position</button>' + (DEMO() ? '<button class="xs muted mt8" data-a="vfar">Simuler une position éloignée (démo)</button>' : '') + '</div>' +
    (DEMO() ? '<button class="xs muted mt8" style="width:100%" data-a="vfakephoto">Utiliser une photo fictive (démonstration uniquement)</button>' : '') +
    '<button class="btn mt12" data-a="vnext" ' + (V.photo && g ? '' : 'disabled') + '>Continuer</button>'; }
  if (V.step === 3) return bar + '<p class="small muted mb8">Touchez chaque produit : présent → absent → non contrôlé.</p>' +
    '<div class="grid2">' + PRODUCTS.map(function (x) { var s = V.avail[x.sku]; return '<button class="opt ' + (s === 'present' ? 'on' : '') + '" style="' + (s === 'absent' ? 'border-color:#B83227;background:#FBE9E7' : '') + '" data-a="vavail" data-x="' + x.sku + '"><span class="ic" style="width:30px;height:30px;font-size:13px">' + (s === 'present' ? '✓' : s === 'absent' ? '✗' : '?') + '</span><span class="small"><b>' + x.short + '</b>' + (x.alc ? '<br><span class="xs muted">18 % alc.</span>' : '') + '</span></button>'; }).join('') + '</div>' +
    '<p class="xs muted mt8">Un produit « absent » crée automatiquement une alerte de rupture confirmée.</p><button class="btn mt12" data-a="vnext">Continuer</button>';
  if (V.step === 5) { var o = org(p.org) || { type: 'distributeur', name: p.org }; var tot = Object.keys(V.lines).reduce(function (a, k) { return a + V.lines[k] * P(k).pv; }, 0);
    return bar + (ctx.direct ? '<div class="seg mb8"><button class="' + (V.mode !== 'direct' ? 'on' : '') + '" data-a="vmode" data-x="org">Commande pour ' + esc(o.type.toLowerCase()) + '</button><button class="' + (V.mode === 'direct' ? 'on' : '') + '" data-a="vmode" data-x="direct">Vente directe</button></div>' : '') +
      '<div class="note ' + (V.mode === 'direct' ? '' : 'g') + ' mb8">' + (V.mode === 'direct' ? 'Vente directe BBL → PDV depuis votre stock. La livraison est soumise à la validation du manager BBL.' : 'Commande livrée depuis le stock de <b>' + esc(o.name) + '</b> après validation du mouvement par le manager BBL.') + '</div>' +
      '<div class="card list">' + PRODUCTS.map(function (x) { var src = V.mode === 'direct' && ctx.direct ? ctx.direct : 'org:' + p.org; var av = Math.floor(avail(src, x.sku) / x.upp); var n = V.lines[x.sku] || 0; var blocked = x.alc && !p.alc;
        return '<div class="it" style="padding:8px 0"><div style="flex:1"><div class="t">' + x.short + '</div><div class="xs muted">' + fmt(x.pv) + ' / pack · dispo ' + av + ' pk' + (blocked ? ' · <span style="color:#B83227">PDV sans licence alcool</span>' : '') + '</div></div>' +
        '<div class="row" style="gap:6px"><button class="icon-btn" aria-label="Moins" style="background:var(--soft-g);color:var(--green);width:32px;height:32px" data-a="vqty" data-x="' + x.sku + '|-1">−</button><b style="min-width:22px;text-align:center">' + n + '</b><button class="icon-btn" aria-label="Plus" style="background:var(--gold);color:var(--green);width:32px;height:32px" data-a="vqty" data-x="' + x.sku + '|1" ' + (n >= av || blocked ? 'disabled' : '') + '>+</button></div></div>'; }).join('') + '</div>' +
      '<div class="card"><div class="row between"><span>Total</span><b class="pop" style="font-size:20px">' + fmt(tot) + '</b></div>' +
      '<label class="f" for="v_pay">Paiement</label><select id="v_pay" class="inp">' + ['Espèces', 'Orange Money', 'MTN MoMo', 'Wave', 'Crédit autorisé'].map(function (m) { return '<option' + (V.pay === m ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
      '<button class="btn mt8" data-a="vnext">' + (tot ? 'Continuer' : 'Pas de vente — continuer') + '</button>'; }
  var hasSale = Object.keys(V.lines).some(function (k) { return V.lines[k] > 0; });
  return bar + '<div class="col">' + (hasSale ? ['Vente réalisée', 'Commande prise'] : ['Stock suffisant', 'Rupture — réappro. demandé', 'Refus d’achat', 'PDV fermé']).map(function (r) { return '<button class="opt ' + (V.result === r ? 'on' : '') + '" data-a="vres" data-x="' + r + '">' + r + '</button>'; }).join('') + '</div>' +
    '<label class="f" for="v_com">Commentaire</label><input id="v_com" class="inp" placeholder="Facultatif" value="' + esc(V.comment || '') + '">' +
    '<button class="btn gold mt16" data-a="vfinish" ' + (V.result ? '' : 'disabled') + '>' + ic('clock', 18) + ' Terminer la visite</button><p class="xs muted mt8">L’heure réelle de fin est enregistrée au moment où vous touchez ce bouton.</p>' +
    '<p class="xs muted mt8">' + (MODE === 'server' ? 'Sans réseau, la visite est gardée sur le téléphone et envoyée automatiquement au retour de la connexion.' : 'Mode local : la visite est enregistrée sur cet appareil uniquement.') + '</p>';
}
function cStock(me) {
  var loc = 'com:' + me.id;
  return myMoveCards(loc) + '<div class="card" style="background:var(--green);color:#fff"><div class="xs" style="color:var(--gold);font-weight:600">MON STOCK (PROPRIÉTÉ BBL)</div><div class="pop" style="font-size:24px;font-weight:700">' + fmtN(totalUnits(loc) / PK) + ' packs</div>' +
    '<div class="grid2 mt12"><button class="btn gold sm" style="width:100%" data-a="rqform" data-x="' + loc + '|Commercial → Partenaire / Distributeur">Livrer un acteur (demande)</button><button class="btn sm" style="width:100%;background:rgba(255,255,255,.14)" data-a="rqform" data-x="' + loc + '">Demander du stock</button></div>' +
    '<div class="xs mt8" style="color:#C9C6BE">Vous pouvez demander des transferts, jamais les approuver.</div></div>' + stockStates(loc) +
    '<div class="card list mt8">' + PRODUCTS.map(function (p) { var u = avail(loc, p.sku); return '<div class="it" style="padding:8px 0"><div style="flex:1" class="small">' + p.short + '</div><b class="small" style="color:' + (u / p.upp < 5 ? '#B83227' : 'inherit') + '">' + packs(u, p.sku) + '</b></div>'; }).join('') + '</div>' +
    '<button class="btn line" data-a="dfform" data-x="' + loc + '">⚠️ Déclarer des produits défectueux</button>' + myRequests(loc);
}
function cResults(me) {
  var k = kpis(function (v) { return v.by === me.id; }, 30); var m = monthKpi(me);
  return '<div class="grid3"><div class="kpi"><div class="l">Visites 30 j</div><div class="v">' + k.visits + '</div></div><div class="kpi"><div class="l">PDV uniques</div><div class="v">' + k.uniques + '</div></div><div class="kpi"><div class="l">Conquête</div><div class="v">' + k.conquete + ' %</div></div>' +
    '<div class="kpi"><div class="l">Revisite</div><div class="v">' + k.revisite + ' %</div></div><div class="kpi"><div class="l">Transfo.</div><div class="v">' + k.transfo + ' %</div></div><div class="kpi"><div class="l">Activés</div><div class="v">' + k.activated + '</div></div></div>' +
    '<div class="card mt8"><b class="small">Objectifs du mois</b><table class="tbl mt8"><tr><th>Indicateur</th><th style="text-align:right">Obj.</th><th style="text-align:right">Réalisé</th><th style="text-align:right">R/O</th><th style="text-align:right">Gap</th></tr>' +
    [['Visites', m.t.visites || 0, m.visits], ['PDV uniques', m.t.uniques || 0, m.uniques], ['Nouveaux PDV', m.t.nouveaux || 0, m.nouveaux], ['CA (F)', m.t.ca || 0, m.ca]].map(function (x) { return '<tr><td>' + x[0] + '</td><td style="text-align:right">' + fmtN(x[1]) + '</td><td style="text-align:right"><b>' + fmtN(x[2]) + '</b></td><td style="text-align:right">' + pct(x[2], x[1]) + ' %</td><td style="text-align:right">' + fmtN(Math.max(0, x[1] - x[2])) + '</td></tr>'; }).join('') + '</table>' +
    '<p class="xs muted mt8">R/O = réalisé ÷ objectif · Gap = objectif − réalisé · prorata du mois : ' + Math.round(m.prorata * 100) + ' %.</p></div>' +
    '<div class="card list">' + S.visits.filter(function (v) { return v.by === me.id; }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 8).map(function (v) { return '<div class="it" style="padding:8px 0"><div class="small" style="flex:1">' + esc((pdv(v.pdv) || {}).name || v.pdv) + '<div class="xs muted">' + dt(v.ts) + ' · ' + esc(v.result) + '</div></div>' + (v.status !== 'valide' ? '<span class="chip y">' + v.status + '</span>' : '') + '</div>'; }).join('') + '</div>';
}

/* ============ Espaces Distributeur / Partenaire ============ */
var curOrg = function () { if (ROLE() === 'cdi') { var u = user(S.session.cdi); return u ? org(u.org) : null; } return org(ROLE() === 'partenaire' ? S.session.partner : S.session.org); };
function vOrg() {
  var o = curOrg(); if (!o) return brandHdr('Espace acteur') + '<main><div class="card">Organisation introuvable.</div></main>';
  var loc = 'org:' + o.id; var hasNet = S.orgs.some(function (d) { return d.partner === o.id; });
  var sw = '';
  if (MODE === 'local') { var opts = S.orgs.filter(function (x) { return x.type === o.type; }); sw = '<div class="seg mb8" style="font-size:12px">' + opts.map(function (x) { return '<button class="' + (x.id === o.id ? 'on' : '') + '" data-a="actorsw" data-x="' + x.id + '">' + esc(shortName(x.id).split(' ').slice(0, 2).join(' ')) + '<br><span style="font-size:10px;opacity:.75">' + (x.type === 'Partenaire' ? (S.orgs.some(function (d) { return d.partner === x.id; }) ? 'avec distributeurs' : 'sans distributeur') : x.partner ? 'sous partenaire' : 'direct BBL') + '</span></button>'; }).join('') + '</div>'; }
  var tabs = [['home', I.home, 'Accueil'], ['stock', I.box, 'Stock'], ['sell', I.pin, 'Ventes'], ['vis', I.eye, 'Visibilité'], ['vers', I.wallet, 'Versements'], ['comm', I.chart, 'Commissions'], ['team', I.users, hasNet ? 'Réseau' : 'Équipe']];
  if (UI.org === 'net') UI.org = 'team';
  var body = UI.visit ? cVisit(visitCtx()) : ({ home: function (a, b) { return '<button class="btn gold mb8" data-a="startvisit">' + ic('cam', 18) + ' Démarrer une visite</button>' + oHome(a, b); }, stock: oStock, sell: oSell, vis: function () { return visModule(); }, vers: oVers, comm: oComm,
    team: function (a, b) { return oTeam(a, b) + hoursPanel(null, 'Horaires d’activité — ma structure et mes commerciaux') + '<div class="sec-t">Rapports reçus</div>' + reportsPanel(); } }[UI.org] || oHome)(o, loc);
  if (UI.visit) return brandHdr(esc(shortName(o.id)) + ' · visite terrain', bell(loc)) + '<main>' + body + '</main>';
  var nav = '<nav class="nav">' + tabs.map(function (x) { return '<button class="' + (UI.org === x[0] ? 'on' : '') + '" data-a="tab" data-x="org:' + x[0] + '">' + x[1] + x[2] + '</button>'; }).join('') + '</nav>';
  return brandHdr(esc(shortName(o.id)) + ' · ' + o.type + (o.partner ? ' rattaché à ' + esc(shortName(o.partner)) : ''), bell(loc)) + '<main>' + sw + body + '</main>' + nav;
}
function oHome(o, loc) {
  var t = S.targets[o.id] || { volume: 500, ca: 3e6 }; var a = monthWindow(0)[0];
  var sales = S.sales.filter(function (s) { return s.seller === loc && s.ts >= a; }); var vol = sales.reduce(function (x, s) { return x + s.packs; }, 0), ca = sales.reduce(function (x, s) { return x + s.amount; }, 0);
  var low = PRODUCTS.filter(function (p) { return avail(loc, p.sku) / p.upp < S.params.lowPacks; }); var pend = S.moves.filter(function (m) { return (m.from === loc || m.to === loc) && m.status === 'en attente'; }).length; var c = contractOf(o.id) || { id: '—', period: '—', credit: 0 };
  var tr = incoming(loc); var w0 = prodStats(null, weekWindow(0), function (s) { return s.seller === loc; }), w1 = prodStats(null, weekWindow(1), function (s) { return s.seller === loc; });
  var exp = c.end ? (c.end - now()) / DAY : 999;
  return '<div class="grid2"><div class="kpi dk"><div class="l">MES COMMISSIONS ACQUISES</div><div class="v">' + fmt(commSum(o.id, function (x) { return ['acquise', 'validée'].indexOf(x.state) >= 0; })) + '</div><div class="xs" style="color:#C9C6BE">provisoires : ' + fmt(commSum(o.id, function (x) { return x.state === 'provisoire'; })) + '</div></div>' +
    '<div class="kpi"><div class="l">Reste à reverser</div><div class="v">' + fmtM(dueOf(o.id)) + '</div><div class="xs" style="color:' + (overdueOf(o.id) ? '#B83227' : '#6a6a6a') + '">' + (overdueOf(o.id) ? 'échu : ' + fmt(overdueOf(o.id)) : 'aucun retard') + '</div></div></div>' +
    '<div class="card mt8 col" style="gap:12px">' + gauge(pct(vol, t.volume), 'Volume (28 j) ' + Math.round(vol) + ' / ' + t.volume + ' packs') + gauge(pct(ca, t.ca), 'Ventes (28 j) ' + fmtM(ca) + ' / ' + fmtM(t.ca) + ' · gap ' + fmtM(ca - t.ca)) +
    '<div class="row between small"><span class="muted">Évolution semaine (WoW)</span>' + evoTag(evo(w0.ca, w1.ca)) + '</div></div>' +
    '<div class="card"><div class="row between"><b class="small">Mon contrat ' + c.id + '</b><span class="chip ' + (exp < 30 ? 'r' : 'n') + '">' + (exp < 0 ? 'expiré' : exp < 30 ? 'expire dans ' + Math.round(exp) + ' j' : c.period) + '</span></div>' +
    '<div class="small mt8">Marchandise confiée : <b>' + fmt(confiedOf(o.id)) + '</b> · plafond ' + fmtM(c.credit) + ' F</div>' + gauge(pct(confiedOf(o.id) + dueOf(o.id), c.credit), 'Utilisation du crédit') + '</div>' +
    (tr.length ? '<div class="card flat" style="border-color:#f1c27a;background:#fff8ea"><b class="small">📦 ' + tr.length + ' livraison(s) à réceptionner</b><button class="btn gold sm mt8" style="width:100%" data-a="tab" data-x="org:stock">Réceptionner</button></div>' : '') +
    (pend ? '<div class="note">' + pend + ' demande(s) de mouvement en attente de validation par le manager BBL.</div>' : '') + (low.length ? '<div class="sec-t">Stocks faibles et ruptures</div><div class="card list">' + low.map(function (p) { var u = avail(loc, p.sku); return '<div class="it"><span class="chip ' + (u ? 'y' : 'r') + '">' + (u ? 'Faible' : 'Rupture') + '</span><div style="flex:1" class="t">' + p.short + '</div><b class="small">' + packs(u, p.sku) + '</b></div>'; }).join('') + '</div><button class="btn ghost" data-a="rqform" data-x="' + loc + '">Demander un réapprovisionnement</button>' : '');
}
function oStock(o, loc) {
  var D = S.defects.filter(function (d) { return d.loc === loc; }).sort(function (a, b) { return b.ts - a.ts; });
  return myMoveCards(loc) + stockStates(loc) +
    '<div class="card mt8" style="overflow-x:auto"><table class="tbl" style="white-space:nowrap"><tr><th>Produit</th><th style="text-align:right">Dispo</th><th style="text-align:right">Quar.</th><th style="text-align:right">Cession</th><th style="text-align:right">Couv.</th></tr>' +
    PRODUCTS.map(function (p) { var u = avail(loc, p.sku), c = coverage(loc, p.sku); return '<tr><td>' + p.short + '</td><td style="text-align:right"><b style="color:' + (u === 0 ? '#B83227' : u / p.upp < S.params.lowPacks ? '#B87A0A' : 'inherit') + '">' + packs(u, p.sku) + '</b></td><td style="text-align:right" class="muted">' + fmtN(qOf('quar', loc, p.sku) / p.upp) + '</td><td style="text-align:right" class="muted">' + fmtN(cessPrice(o.id, p.sku)) + '</td><td style="text-align:right" class="muted">' + (c === null ? '—' : c + ' j') + '</td></tr>'; }).join('') + '</table>' +
    '<p class="xs muted mt8">Dispo = stock − réservé − demandes en attente. Le stock confié reste suivi par BBL jusqu’au reversement.</p></div>' +
    (ROLE() !== 'cdi' ? '<div class="grid2"><button class="btn line" data-a="rqform" data-x="' + loc + '">Demander un mouvement</button><button class="btn line" data-a="dfform" data-x="' + loc + '">⚠️ Déclarer des défectueux</button></div>' + myRequests(loc) +
    (D.length ? '<div class="sec-t">Mes produits défectueux</div><div class="card list">' + D.slice(0, 6).map(defRow).join('') + '</div>' : '') : '');
}
/* choix du PDV de la vente : saisie au clavier (nom, quartier, ville, code ou téléphone), suggestions à toucher */
function pdvMatchQ(p, q) { var n = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); };
  var t = n(q).trim(); if (!t) return false; var digits = t.replace(/\D/g, '');
  return t.split(/\s+/).every(function (w) { return n(p.name + ' ' + p.commune + ' ' + p.city + ' ' + p.code).indexOf(w) >= 0; }) || (digits.length >= 4 && String(p.phone || '').replace(/\D/g, '').indexOf(digits) >= 0); }
function sellPdvField(f, pdvs) {
  var sel = f.pdv && pdv(f.pdv);
  if (sel) return '<label class="f">PDV</label><div class="row between card flat" style="gap:8px;padding:10px 12px"><div><div class="t">' + esc(sel.name) + '</div><div class="xs muted">' + esc([sel.commune, sel.city, sel.code].filter(Boolean).join(' · ')) + '</div></div><button class="btn line sm" data-a="sellpdvclear">Changer</button></div>';
  var q = UI.sellq || '', hits = q.trim() ? pdvs.filter(function (p) { return pdvMatchQ(p, q); }).sort(function (a, b) { return a.name.localeCompare(b.name); }) : [];
  var create = '<button class="btn ' + (hits.length ? 'line sm' : 'gold') + ' mt8" style="width:100%" data-a="sellnewpdv">＋ Créer le point de vente « ' + esc(q.trim()) + ' »</button>';
  return '<label class="f" for="sellq">PDV</label><input id="sellq" class="inp" data-ch="sellq" autocomplete="off" value="' + esc(q) + '" placeholder="Tapez le nom, le quartier ou le téléphone du PDV" aria-describedby="sellq_h">' +
    (!q.trim() ? '<div class="xs muted mt8" id="sellq_h">' + pdvs.length + ' PDV rattachés à votre structure</div>'
      : !hits.length ? '<div id="sellq_h"><div class="xs mt8" style="color:#B83227">Aucun de vos PDV ne correspond à « ' + esc(q) + ' ».</div>' + create + '</div>'
      : '<div id="sellq_h"><div class="list mt8" role="listbox" aria-label="PDV correspondants">' + hits.slice(0, 8).map(function (p) { return '<div class="it" role="option" tabindex="0" data-a="sellpdvpick" data-x="' + p.id + '" style="cursor:pointer"><div style="flex:1"><div class="t">' + esc(p.name) + '</div><div class="xs muted">' + esc([p.commune, p.city].filter(Boolean).join(' · ')) + '</div></div>›</div>'; }).join('') +
        (hits.length > 8 ? '<div class="xs muted" style="padding:6px 0">' + (hits.length - 8) + ' autre(s) : précisez la saisie</div>' : '') + '</div>' +
        '<div class="xs muted mt8">Ce n’est aucun de ceux-là ?</div>' + create + '</div>');
}
function oSell(o, loc) {
  var f = UI.sell || (UI.sell = { pdv: null, lines: {}, price: {} }); UI.sellOrg = o.id;
  var pdvs = S.pdvs.filter(function (p) { return p.org === o.id; });
  var L = Object.keys(f.lines).filter(function (k) { return f.lines[k] > 0; });
  var tot = L.reduce(function (a, k) { return a + f.lines[k] * (f.price[k] || P(k).pv); }, 0), cost = L.reduce(function (a, k) { return a + f.lines[k] * cessPrice(o.id, k); }, 0);
  var ctr = contractOf(o.id) || {}; var ind = ctr.indirect && o.partner ? L.reduce(function (a, k) { return a + f.lines[k]; }, 0) * ctr.indirect.rate : 0;
  var recent = S.sales.filter(function (s) { return s.seller === loc && (ROLE() !== 'cdi' || s.agent === S.session.cdi); }).sort(function (a, b) { return b.ts - a.ts; }).slice(0, 6);
  var showMoney = ROLE() !== 'cdi';
  return (ROLE() !== 'cdi' ? orgOrders(o) : '') + '<div class="card"><b>Vente à un point de vente</b>' + sellPdvField(f, pdvs) +
    (f.pdv && pdv(f.pdv) ? '<div class="list mt8">' + PRODUCTS.map(function (x) { var av = Math.floor(avail(loc, x.sku) / x.upp), n = f.lines[x.sku] || 0; var blocked = x.alc && !pdv(f.pdv).alc;
      return '<div class="it" style="padding:7px 0"><div style="flex:1"><div class="t">' + x.short + '</div><div class="xs muted">' + (showMoney ? 'cession ' + fmtN(cessPrice(o.id, x.sku)) + ' · ' : '') + 'dispo ' + av + ' pk' + (blocked ? ' · <span style="color:#B83227">PDV sans licence alcool</span>' : '') + '</div>' +
        (n ? '<div class="row xs" style="gap:4px;margin-top:4px">Prix réel <input class="inp" style="width:78px;padding:4px 6px;font-size:12px" inputmode="numeric" id="pr_' + x.sku + '" aria-label="Prix réel ' + x.short + '" data-ch="sprice" data-x="' + x.sku + '" value="' + (f.price[x.sku] || x.pv) + '"> F/pk</div>' : '') + '</div>' +
        '<div class="row" style="gap:6px"><button class="icon-btn" aria-label="Moins" style="background:var(--soft-g);color:var(--green);width:32px;height:32px" data-a="sqty" data-x="' + x.sku + '|-1">−</button><b style="min-width:22px;text-align:center">' + n + '</b><button class="icon-btn" aria-label="Plus" style="background:var(--gold);color:var(--green);width:32px;height:32px" data-a="sqty" data-x="' + x.sku + '|1" ' + (n >= av || blocked ? 'disabled' : '') + '>+</button></div></div>'; }).join('') + '</div>' +
      '<div class="hr"></div><div class="row between"><span>Montant de la vente</span><b class="pop" style="font-size:20px">' + fmt(tot) + '</b></div>' +
      (showMoney ? '<div class="row between small"><span class="muted">Coût de cession</span><span>' + fmt(cost) + '</span></div>' +
      '<div class="row between small"><span class="muted">Commission directe prévisionnelle</span><b style="color:' + (tot - cost < 0 ? '#B83227' : '#B87A0A') + '">' + fmt(tot - cost - (S.params.funding === 'marge' ? ind : 0)) + '</b></div>' +
      (ind ? '<div class="row between small"><span class="muted">Indirecte générée pour ' + esc(shortName(o.partner)) + '</span><span>' + fmt(ind) + '</span></div>' : '') : '') +
      '<label class="f" for="s_enc">Montant encaissé auprès du PDV</label><input id="s_enc" class="inp" inputmode="numeric" placeholder="' + tot + '">' +
      '<label class="f" for="s_pay">Paiement</label><select id="s_pay" class="inp">' + ['Espèces', 'Orange Money', 'MTN MoMo', 'Wave', 'Crédit PDV'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select>' +
      '<button class="btn gold mt12" data-a="sellgo" ' + (tot ? '' : 'disabled') + '>Enregistrer la vente</button>' +
      '<p class="xs muted mt8">La livraison au PDV crée un mouvement de stock soumis à la validation du manager BBL. Si la livraison est refusée, la vente est annulée automatiquement. La commission reste provisoire jusqu’au reversement.</p>' : '') + '</div>' +
    '<div class="sec-t">Dernières ventes</div><div class="card list">' + (recent.map(function (s) { return '<div class="it" style="padding:8px 0"><div class="small" style="flex:1">' + esc((pdv(s.buyer) || {}).name || '') + '<div class="xs muted">' + dt(s.ts) + (s.discount ? ' · réduction ' + fmt(s.discount) : '') + (s.deliv ? ' · livraison ' + esc(s.deliv) : '') + (s.agent ? ' · ' + esc(uname(s.agent)) : '') + '</div></div><div style="text-align:right"><b class="small">' + fmt(s.amount) + '</b><div><span class="chip ' + (s.status === 'soldée' ? '' : 'y') + '" style="padding:2px 6px">' + s.status + '</span></div></div></div>'; }).join('') || '<div class="small muted">Aucune vente</div>') + '</div>';
}
function oVers(o) {
  var L = S.versements.filter(function (v) { return v.org === o.id; }).sort(function (a, b) { return b.ts - a.ts; });
  var open = S.sales.filter(function (s) { return s.seller === 'org:' + o.id && s.status !== 'soldée'; }).sort(function (a, b) { return a.ts - b.ts; }); var pv = pendingVersOf(o.id); var ct = contractOf(o.id) || { delay: 7 };
  return '<div class="card" style="background:var(--green);color:#fff"><div class="xs" style="color:var(--gold);font-weight:600">RESTE À REVERSER À BBL</div><div class="pop" style="font-size:26px;font-weight:700">' + fmt(dueOf(o.id)) + '</div>' +
    '<div class="xs" style="color:#C9C6BE">' + open.length + ' vente(s) non soldée(s) · échu ' + fmt(overdueOf(o.id)) + ' · versement sous ' + ct.delay + ' j' + (pv ? ' · ' + fmt(pv) + ' déclarés en attente de confirmation BBL' : '') + '</div></div>' +
    '<div class="card"><b class="small">Déclarer un versement</b><div class="grid2"><div><label class="f" for="vr_a">Montant</label><input id="vr_a" class="inp" inputmode="numeric" placeholder="' + Math.max(0, Math.round(dueOf(o.id) - pv)) + '"></div>' +
    '<div><label class="f" for="vr_m">Mode</label><select id="vr_m" class="inp">' + ['Virement', 'Orange Money', 'MTN MoMo', 'Wave', 'Espèces déposées'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select></div></div>' +
    '<label class="f" for="vr_r">Référence de la transaction</label><input id="vr_r" class="inp" placeholder="N° de transaction / bordereau">' +
    '<button class="btn gold mt12" data-a="versgo">Enregistrer le versement</button><p class="xs muted mt8">' + (S.params.versementValidation ? 'BBL confirme la réception des fonds, puis le rapprochement se fait automatiquement sur les ventes les plus anciennes.' : 'Rapprochement automatique sur les ventes les plus anciennes.') + ' Une vente entièrement reversée rend sa commission acquise.</p></div>' +
    '<div class="sec-t">Ventes en attente de reversement</div><div class="card list">' + (open.slice(0, 8).map(function (s) { return '<div class="it" style="padding:7px 0"><div class="small" style="flex:1">' + s.id + ' · ' + esc((pdv(s.buyer) || {}).name || '') + '<div class="xs muted">' + dt(s.ts) + '</div></div><b class="small">' + fmt(s.amount - s.reversed) + '</b></div>'; }).join('') || '<div class="small muted">Tout est reversé</div>') + '</div>' +
    '<div class="sec-t">Historique des versements</div><div class="card list">' + (L.slice(0, 10).map(function (v) { return '<div class="it"><div style="flex:1"><div class="t">' + fmt(v.amount) + (v.kind === 'avoir' ? ' <span class="chip n">avoir</span>' : '') + '</div><div class="xs muted">' + dt(v.ts) + ' · ' + esc(v.mode) + ' · ' + (v.alloc || []).length + ' vente(s)' + (v.reason ? ' · ' + esc(v.reason) : '') + '</div></div><span class="chip ' + (v.status === 'rapproché' || v.status === 'avoir affecté' ? '' : v.status === 'rejeté' ? 'r' : 'y') + '">' + v.status + '</span></div>'; }).join('') || '<div class="small muted">Aucun versement</div>') + '</div>';
}
function oComm(o) {
  var L = S.comm.filter(function (c) { return c.ben === o.id; }).sort(function (a, b) { return b.ts - a.ts; }); var st = function (s) { return commSum(o.id, function (c) { return c.state === s; }); };
  return '<div class="card" style="background:var(--green);color:#fff"><div class="xs" style="color:var(--gold);font-weight:600">MES COMMISSIONS</div>' +
    '<div class="grid2 mt8">' + [['Provisoires', 'provisoire'], ['Acquises', 'acquise'], ['Validées', 'validée'], ['Payées', 'réglée']].map(function (x) { return '<div><div class="xs" style="color:#C9C6BE">' + x[0] + '</div><div class="pop" style="font-size:19px;font-weight:700">' + fmt(st(x[1])) + '</div></div>'; }).join('') + '</div>' +
    '<div class="xs mt8" style="color:#C9C6BE">Théorique (au prix indicatif) : ' + fmt(S.comm.filter(function (c) { return c.ben === o.id && c.type === 'directe'; }).reduce(function (x, c) { return x + (c.theo || 0); }, 0)) + '</div>' +
    '<div class="xs mt12" style="color:#C9C6BE">Directe = montant reversé − coût de cession. ' + (S.orgs.some(function (d) { return d.partner === o.id; }) ? 'Indirecte = packs vendus par vos distributeurs × taux contractuel. ' : '') + 'Règlement ' + ((contractOf(o.id) || {}).period || '') + ' après validation.</div></div>' +
    '<div class="card list">' + (L.slice(0, 30).map(function (c) { var s = S.sales.find(function (x) { return x.id === c.sale; });
      return '<div class="it" style="padding:8px 0"><div style="flex:1"><div class="small">' + (c.regul ? 'Régularisation · ' + esc(c.regul) : c.type === 'indirecte' ? 'Indirecte · ' + esc(shortName(c.from)) + ' · ' + Math.round(c.packs) + ' pk × ' + c.rate + ' F' : esc((pdv(s && s.buyer) || {}).name || '')) + '</div><div class="xs muted">' + dt(c.ts) + ' · ' + c.sale + (c.type === 'directe' && s && !c.regul ? ' · ' + fmtN(s.reversed) + ' reversé − ' + fmtN(s.cost) + ' coût' : '') + '</div></div>' +
      '<div style="text-align:right"><b class="small" style="color:' + (c.amount < 0 ? '#B83227' : 'inherit') + '">' + fmt(c.amount) + '</b><div><span class="chip ' + (c.state === 'réglée' ? '' : c.state === 'provisoire' ? 'n' : 'y') + '" style="padding:2px 6px">' + c.state + '</span></div></div></div>'; }).join('') || '<div class="small muted">Aucune commission</div>') + '</div>' +
    '<div class="sec-t">Règlements reçus</div><div class="card list">' + (S.payments.filter(function (p) { return p.ben === o.id; }).slice().reverse().slice(0, 6).map(function (p) { return '<div class="it"><div style="flex:1"><div class="t">' + fmt(p.amount) + '</div><div class="xs muted">' + p.ref + ' · ' + dt(p.ts) + ' · ' + esc(p.mode) + ' · ' + esc(p.proof) + '</div></div></div>'; }).join('') || '<div class="small muted">Aucun règlement</div>') + '</div>';
}
function oTeam(o, loc) {
  var ds = S.orgs.filter(function (d) { return d.partner === o.id; }); var team = S.users.filter(function (u) { return u.role === 'CDI' && u.org === o.id; }); var T = (S.targets[o.id] || { volume: 500 }).volume;
  var a0 = monthWindow(0)[0];
  var net = ds.length ? '<div class="note g mb8">Vous voyez uniquement les distributeurs rattachés à votre réseau. Leurs ventes génèrent votre commission indirecte.</div>' +
    '<button class="btn line mb8" data-a="rqform" data-x="' + loc + '|Partenaire → Distributeur rattaché">Transférer du stock à un distributeur (demande)</button>' +
    ds.map(function (d) { var l = 'org:' + d.id; var w0 = prodStats(null, weekWindow(0), function (s) { return s.seller === l; }), w1 = prodStats(null, weekWindow(1), function (s) { return s.seller === l; }); var ctr = contractOf(d.id) || {};
      var ind = S.comm.filter(function (c) { return c.type === 'indirecte' && c.from === d.id && now() - c.ts < 30 * DAY; }).reduce(function (a, c) { return a + c.amount; }, 0); var rup = PRODUCTS.filter(function (p) { return !avail(l, p.sku); }).length; var df = S.defects.filter(function (x) { return x.loc === l && now() - x.ts < 30 * DAY; }).reduce(function (a, x) { return a + x.units; }, 0); var e = evo(w0.ca, w1.ca);
      return '<div class="card"><div class="row between"><b>' + esc(shortName(d.id)) + '</b>' + evoTag(e) + '</div><div class="xs muted">' + esc(d.city) + ' · taux indirect ' + (ctr.indirect ? ctr.indirect.rate + ' F/pack' : '—') + '</div>' +
        '<div class="grid3 mt8"><div><div class="xs muted">Ventes sem.</div><b class="small">' + fmtM(w0.ca) + '</b></div><div><div class="xs muted">Recouvrement</div><b class="small">' + recoveryRate(d.id) + ' %</b></div><div><div class="xs muted">Indirecte 30 j</div><b class="small">' + fmtM(ind) + '</b></div></div>' +
        '<div class="xs muted mt8">Stock ' + fmtN(totalUnits(l) / PK) + ' pk · créance ' + fmtM(dueOf(d.id)) + ' F · défectueux 30 j : ' + fmtN(df / PK) + ' pk</div>' + (rup ? '<div class="xs mt8" style="color:#B83227">' + rup + ' produit(s) en rupture</div>' : '') + (e !== null && e < -20 ? '<div class="note mt8">Baisse marquée cette semaine : alerte transmise au manager BBL.</div>' : '') + '</div>'; }).join('') : '';
  return net + '<div class="sec-t">Mon équipe commerciale interne</div><div class="card">' + (team.length ? team.map(function (u) { var v = S.sales.filter(function (s) { return s.agent === u.id && s.ts >= a0; }).reduce(function (a, s) { return a + s.packs; }, 0);
      return '<div class="it" style="padding:8px 0"><div class="av sm">' + ini(u.name) + '</div><div style="flex:1"><div class="t">' + esc(u.name) + (u.status === 'inactif' ? ' <span class="chip r">inactif</span>' : '') + '</div><div class="xs muted">28 j : ' + Math.round(v) + ' pk vendus · objectif ' + (u.target || 0) + ' pk</div></div>' +
      (u.status !== 'inactif' ? '<input class="inp" style="width:80px;padding:6px" inputmode="numeric" id="tgi_' + u.id + '" aria-label="Objectif ' + esc(u.name) + '" value="' + (u.target || '') + '">' : '') + '<button class="chip n" data-a="cditoggle" data-x="' + u.id + '">' + (u.status === 'inactif' ? 'Réactiver' : 'Désactiver') + '</button></div>'; }).join('') +
      '<p class="xs muted mt8">Répartition de l’objectif BBL (' + T + ' packs) : la somme doit être comprise entre 100 % et 150 % de l’objectif.</p><button class="btn line mt8" data-a="savetargets">Enregistrer la répartition</button>' : '<div class="small muted">Aucun commercial interne.</div>') +
    '<div class="hr"></div><label class="f" for="nu_name">Nouveau commercial interne</label><input id="nu_name" class="inp" placeholder="Nom et prénom"><label class="f" for="nu_tel">Téléphone</label><input id="nu_tel" class="inp" inputmode="tel"><button class="btn line mt8" data-a="newuser">Créer</button>' +
    (MODE === 'server' ? '<p class="xs muted mt8">Pour qu’un commercial interne se connecte, demandez à BBL de lui créer un compte (profil « Commercial interne »).</p>' : '') + '</div>';
}
/* ============ Espace Commercial interne (distributeur / partenaire) ============ */
function vCdi() {
  var u = user(S.session.cdi), o = curOrg(); if (!u || !o) return brandHdr('Commercial interne') + '<main><div class="card">Profil introuvable.</div></main>';
  var loc = 'org:' + o.id;
  var sw = MODE === 'local' ? '<div class="seg mb8" style="font-size:12px">' + S.users.filter(function (x) { return x.role === 'CDI'; }).map(function (x) { return '<button class="' + (x.id === u.id ? 'on' : '') + '" data-a="cdisw" data-x="' + x.id + '">' + esc(x.name.split(' ')[0]) + '<br><span style="font-size:10px;opacity:.75">' + esc(shortName(x.org).split(' ')[0]) + '</span></button>'; }).join('') + '</div>' : '';
  if (UI.visit) return brandHdr(esc(u.name) + ' · visite terrain', bell(u.id)) + '<main>' + cVisit(visitCtx()) + '</main>';
  var body = UI.cdi === 'stock' ? oStock(o, loc) : UI.cdi === 'res' ? cdiRes(u, o) + hoursPanel(null, 'Mes horaires d’activité') : UI.cdi === 'visit' ? '<button class="btn gold mb8" data-a="startvisit">' + ic('cam', 18) + ' Démarrer une visite</button>' + visModule() : oSell(o, loc);
  var nav = '<nav class="nav">' + [['sell', I.pin, 'Ventes'], ['visit', I.eye, 'Visites'], ['stock', I.box, 'Stock'], ['res', I.chart, 'Résultats']].map(function (x) { return '<button class="' + (UI.cdi === x[0] ? 'on' : '') + '" data-a="tab" data-x="cdi:' + x[0] + '">' + x[1] + x[2] + '</button>'; }).join('') + '</nav>';
  return brandHdr(esc(u.name) + ' · Commercial interne · ' + esc(shortName(o.id)), bell(u.id)) + '<main>' + sw + body + '</main>' + nav;
}
function cdiRes(u, o) {
  var a0 = monthWindow(0)[0]; var L = S.sales.filter(function (s) { return s.agent === u.id; }); var m = L.filter(function (s) { return s.ts >= a0; });
  var vol = m.reduce(function (a, s) { return a + s.packs; }, 0), ca = m.reduce(function (a, s) { return a + s.amount; }, 0);
  return '<div class="grid2"><div class="kpi dk"><div class="l">VOLUME 28 J</div><div class="v">' + Math.round(vol) + ' pk</div><div class="xs" style="color:#C9C6BE">objectif ' + (u.target || 0) + ' pk</div></div><div class="kpi"><div class="l">Ventes 28 j</div><div class="v">' + fmtM(ca) + ' F</div><div class="xs muted">' + m.length + ' vente(s)</div></div></div>' +
    '<div class="card mt8">' + gauge(pct(vol, u.target || 0), 'Réalisation de mon objectif') + '</div>' +
    '<div class="card list">' + (L.sort(function (a, b) { return b.ts - a.ts; }).slice(0, 10).map(function (s) { return '<div class="it" style="padding:8px 0"><div class="small" style="flex:1">' + esc((pdv(s.buyer) || {}).name || '') + '<div class="xs muted">' + dt(s.ts) + ' · livraison ' + esc(s.deliv || '') + '</div></div><b class="small">' + fmt(s.amount) + '</b></div>'; }).join('') || '<div class="small muted">Aucune vente</div>') + '</div>';
}

/* ============ Espace Point de vente ============ */
var curPdv = function () { return pdv(S.session.pdv); };
function vPdv() {
  var p = curPdv(); if (!p) return brandHdr('Espace point de vente') + '<main><div class="card">Aucun PDV connecté.</div></main>';
  var sw = MODE === 'local' ? '<div class="seg mb8" style="font-size:12px">' + S.pdvs.filter(function (x) { return x.connected; }).map(function (x) { return '<button class="' + (x.id === p.id ? 'on' : '') + '" data-a="pdvsw" data-x="' + x.id + '">' + esc(x.name) + '<br><span style="font-size:10px;opacity:.75">' + esc(x.commune) + '</span></button>'; }).join('') + '</div>' : '';
  var body = ({ home: pHome, rec: pRec, hist: pHist }[UI.pv] || pHome)(p);
  var nrec = S.moves.filter(function (m) { return m.to === p.id && m.status === 'en transit'; }).length;
  var nav = '<nav class="nav">' + [['home', I.home, 'Commander'], ['rec', I.box, 'Réceptions' + (nrec ? ' (' + nrec + ')' : '')], ['hist', I.chart, 'Historique']].map(function (x) { return '<button class="' + (UI.pv === x[0] ? 'on' : '') + '" data-a="tab" data-x="pv:' + x[0] + '">' + x[1] + x[2] + '</button>'; }).join('') + '</nav>';
  return brandHdr(esc(p.name) + ' · Espace point de vente', bell(p.id)) + '<main>' + sw + body + '</main>' + nav;
}
function pHome(p) {
  var sup = 'org:' + p.org; var f = UI.po || (UI.po = {}); var tot = Object.keys(f).reduce(function (a, k) { return a + f[k] * P(k).pv; }, 0);
  var mine = S.orders.filter(function (o) { return o.pdv === p.id && now() - o.ts < 30 * DAY; }).sort(function (a, b) { return b.ts - a.ts; });
  return '<div class="note g mb8">Fournisseur : <b>' + esc(shortName(p.org)) + '</b> · commercial ' + esc(uname(p.com)) + '</div>' +
    '<div class="card"><b>Produits disponibles</b><div class="list mt8">' + PRODUCTS.filter(function (x) { return !x.alc || p.alc; }).map(function (x) { var av = Math.floor(avail(sup, x.sku) / x.upp), n = f[x.sku] || 0;
      return '<div class="it" style="padding:7px 0"><div style="flex:1"><div class="t">' + x.short + '</div><div class="xs muted">' + fmt(x.pv) + '/pack indicatif · ' + (av ? 'disponible' : '<span style="color:#B83227">indisponible</span>') + '</div></div>' +
      '<div class="row" style="gap:6px"><button class="icon-btn" aria-label="Moins" style="background:var(--soft-g);color:var(--green);width:32px;height:32px" data-a="poqty" data-x="' + x.sku + '|-1">−</button><b style="min-width:22px;text-align:center">' + n + '</b><button class="icon-btn" aria-label="Plus" style="background:var(--gold);color:var(--green);width:32px;height:32px" data-a="poqty" data-x="' + x.sku + '|1" ' + (n >= av ? 'disabled' : '') + '>+</button></div></div>'; }).join('') + '</div>' +
    '<div class="hr"></div><div class="row between"><span>Montant indicatif</span><b class="pop" style="font-size:20px">' + fmt(tot) + '</b></div>' +
    '<button class="btn gold mt12" data-a="pogo" ' + (tot ? '' : 'disabled') + '>Passer la commande</button><p class="xs muted mt8">Le prix final est fixé par votre fournisseur. La livraison est soumise à la validation du manager BBL.</p></div>' +
    '<button class="btn line" data-a="pvrupt">Signaler une rupture</button>' +
    (mine.length ? '<div class="sec-t">Mes commandes (30 j)</div><div class="card list">' + mine.map(function (o) { return '<div class="it"><div style="flex:1"><div class="t">' + o.id + '</div><div class="xs muted">' + dt(o.ts) + ' · ' + o.lines.map(function (l) { return P(l.sku).short + ' ' + packs(l.units, l.sku); }).join(', ') + (o.reason ? ' · ' + esc(o.reason) : '') + '</div></div><span class="chip ' + (o.status === 'transmise' ? 'y' : /refus/.test(o.status) ? 'r' : '') + '">' + o.status + '</span></div>'; }).join('') + '</div>' : '');
}
function pRec(p) {
  var L = S.moves.filter(function (m) { return m.to === p.id && m.status === 'en transit'; });
  var W = S.moves.filter(function (m) { return m.to === p.id && ['en attente', 'approuvé'].indexOf(m.status) >= 0; });
  return (L.map(function (m) { return '<div class="card" style="border:2px solid var(--gold)"><div class="row between"><b>📦 Livraison à confirmer</b><span class="chip k">en transit</span></div><div class="xs muted">' + m.id + ' · depuis ' + esc(locName(m.from)) + ' · ' + dt(m.shipTs) + '</div>' +
    '<div class="list mt8">' + m.lines.map(function (l, i) { return '<div class="it" style="padding:6px 0"><label style="flex:1" class="small" for="rc_' + m.id + '_' + i + '">' + P(l.sku).short + ' · livré ' + packs(l.units, l.sku) + '</label><input class="inp" style="width:80px;padding:7px" inputmode="numeric" id="rc_' + m.id + '_' + i + '" value="' + (l.units / P(l.sku).upp) + '"> <span class="xs muted">pk</span></div>'; }).join('') + '</div>' +
    '<button class="btn gold mt8" data-a="receive" data-x="' + m.id + '">Confirmer la réception</button></div>'; }).join('') || '<div class="card small muted">Aucune livraison à confirmer.</div>') +
    (W.length ? '<div class="sec-t">Livraisons en préparation</div><div class="card list">' + W.map(function (m) { return '<div class="it"><div style="flex:1"><div class="t">' + m.id + '</div><div class="xs muted">' + mvLines(m) + '</div></div><span class="chip ' + ST_CHIP[m.status] + '">' + (m.status === 'en attente' ? 'validation manager' : 'approuvée') + '</span></div>'; }).join('') + '</div>' : '');
}
function pHist(p) {
  var L = S.sales.filter(function (s) { return s.buyer === p.id; }).sort(function (a, b) { return b.ts - a.ts; });
  return '<div class="grid2"><div class="kpi"><div class="l">Achats 30 j</div><div class="v">' + fmtM(L.filter(function (s) { return now() - s.ts < 30 * DAY; }).reduce(function (a, s) { return a + s.amount; }, 0)) + ' F</div></div><div class="kpi"><div class="l">Commandes 30 j</div><div class="v">' + L.filter(function (s) { return now() - s.ts < 30 * DAY; }).length + '</div></div></div>' +
    '<div class="card list mt8">' + (L.slice(0, 15).map(function (s) { return '<div class="it" style="padding:8px 0"><div class="small" style="flex:1">' + dt(s.ts) + ' · ' + s.lines.map(function (l) { return P(l.sku).short + ' ' + packs(l.units, l.sku); }).join(', ') + '<div class="xs muted">' + s.id + (s.deliv ? ' · livraison ' + esc(s.deliv) : '') + '</div></div><b class="small">' + fmt(s.amount) + '</b></div>'; }).join('') || '<div class="small muted">Aucun achat</div>') + '</div>';
}
function orgOrders(o) {
  var L = S.orders.filter(function (x) { return x.org === o.id && x.status === 'transmise'; });
  return L.length ? '<div class="card" style="border:2px solid var(--gold)"><b class="small">🛒 ' + L.length + ' commande(s) passée(s) par des PDV</b>' + L.map(function (x) { return '<div class="it" style="padding:8px 0"><div style="flex:1"><div class="t">' + esc((pdv(x.pdv) || {}).name || x.pdv) + '</div><div class="xs muted">' + x.id + ' · ' + dt(x.ts) + ' · ' + x.lines.map(function (l) { return P(l.sku).short + ' ' + packs(l.units, l.sku); }).join(', ') + '</div></div>' +
    '<div class="col" style="gap:4px"><button class="chip g" data-a="ordok" data-x="' + x.id + '">Accepter</button><button class="chip r" data-a="ordko" data-x="' + x.id + '">Refuser</button></div></div>'; }).join('') + '</div>' : '';
}

/* ============ Écran de connexion (mode serveur) ============ */
function renderLogin(msg) {
  closeSheet(); $('#topbar').innerHTML = ''; $('#topbar').classList.add('hide');
  $('#view').innerHTML = '<div class="hero" style="min-height:100vh"><div class="row" style="position:relative;z-index:1;gap:12px"><img src="' + LOGO + '" alt="BBL Energy" style="height:56px;width:auto"><div class="logo">BBL <b>ENERGY</b></div></div><h1 style="margin-top:22px">Application<br><b>commerciale</b></h1><p>Connectez-vous avec l’identifiant fourni par BBL Energy.</p>' +
    (SV.env === 'recette' ? '<div class="note" style="background:#B83227;color:#fff;border-color:#B83227;position:relative;z-index:1"><b>ENVIRONNEMENT DE RECETTE</b> — données de test, ce n’est pas la production.' + (SV.storage === 'temporaire' ? '<br>Stockage temporaire (offre gratuite) : toutes les saisies sont effacées à chaque mise en veille ou redéploiement, et les données fictives sont recréées.' : '') + '</div>' : '') +
    '<form class="card" id="loginf" style="color:var(--ink)" autocomplete="on"><label class="f" for="lg_u">Identifiant</label><input id="lg_u" class="inp" autocomplete="username" autocapitalize="none" required>' +
    '<label class="f" for="lg_p">Mot de passe</label><input id="lg_p" type="password" class="inp" autocomplete="current-password" required>' +
    (msg ? '<div class="note mt12" style="background:#FBE9E7;border-color:#B83227">' + esc(msg) + '</div>' : '') + '<button class="btn gold mt16" type="submit">Se connecter</button></form>' +
    '<p class="xs" style="color:#C9C6BE;position:relative;z-index:1">Mot de passe oublié : contactez le manager BBL qui peut le réinitialiser.</p></div>';
  $('#loginf').onsubmit = async function (e) { e.preventDefault(); var b = e.target.querySelector('button'); b.disabled = true; var r;
    // 1. authentification : seul un refus du serveur à cette étape est un échec de connexion
    try { r = await api('login', { login: val('lg_u'), password: $('#lg_p').value }); }
    catch (er) { renderLogin(er.message); b.disabled = false; return; }
    ME = r.user;
    // 2. chargement de l'espace : une erreur ici n'est PAS un mot de passe refusé (message distinct, signalée au journal du serveur)
    await openSpace('connexion');
  };
}
/* ouvre l'espace de l'utilisateur authentifié ; en cas d'échec du chargement, écran dédié (identifiants corrects) au lieu du formulaire */
async function openSpace(stage) {
  try { await afterLogin(); }
  catch (er) { if (er && er.auth) return; // session expirée : le formulaire de connexion est déjà affiché
    reportLoadError(stage, er); renderLoadError(er); }
}
function reportLoadError(stage, er) { try { fetch(API + 'client-error', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BBL': '1' }, credentials: 'same-origin',
  body: JSON.stringify({ stage: stage, message: String((er && er.message) || er || '').slice(0, 220) + (er && er.stack ? ' @ ' + String(er.stack).split('\n').slice(1, 2).join('').trim().slice(0, 120) : '') }) }).catch(function () { }); } catch (x) { } }
function renderLoadError(er) {
  closeSheet(); $('#topbar').innerHTML = ''; $('#topbar').classList.add('hide');
  $('#view').innerHTML = '<div class="hero" style="min-height:100vh"><div class="row" style="position:relative;z-index:1;gap:12px"><img src="' + LOGO + '" alt="BBL Energy" style="height:56px;width:auto"><div class="logo">BBL <b>ENERGY</b></div></div>' +
    '<div class="card mt16" id="loaderr" style="color:var(--ink)"><b>Connexion réussie' + (ME ? ' (' + esc(ME.login) + ')' : '') + ', mais votre espace n’a pas pu être chargé.</b>' +
    '<p class="small mt8" style="color:var(--ink);opacity:1">Votre identifiant et votre mot de passe sont <b>corrects</b> : ne les ressaisissez pas et ne demandez pas de réinitialisation. L’incident a été signalé.</p>' +
    '<div class="note mt8" style="background:#FBE9E7;border-color:#B83227">' + esc((er && er.offline) ? 'Serveur injoignable : vérifiez la connexion réseau.' : 'Détail : ' + String((er && er.message) || er || 'erreur inconnue').slice(0, 200)) + '</div>' +
    '<button class="btn gold mt16" id="le_retry" type="button">Réessayer</button> <button class="btn ghost mt16" id="le_out" type="button">Se déconnecter</button></div></div>';
  $('#le_retry').onclick = function () { openSpace('nouvel essai'); };
  $('#le_out').onclick = function () { A.logout(); };
}
async function afterLogin() {
  $('#topbar').classList.remove('hide'); loadOutbox();
  if (!SV.timer) SV.timer = setInterval(pull, CONFIG.syncSeconds * 1000); // synchronisation automatique, quel que soit le mode de connexion
  if (ME.mustChange) { await loadState(); render(); return sheet(pwSheet(true)); }
  await loadState(); render(); flushOutbox();
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { }
}
async function loadState() { var res = await api('state?since=0'); applyServer(res); }
var pwSheet = function (forced) { return '<h3>' + (forced ? 'Choisissez votre mot de passe' : 'Changer mon mot de passe') + '</h3>' + (forced ? '<p class="small muted">Votre mot de passe provisoire doit être remplacé avant de continuer.</p>' : '') +
  '<label class="f" for="pw_o">Mot de passe actuel</label><input id="pw_o" type="password" class="inp" autocomplete="current-password"><label class="f" for="pw_n">Nouveau mot de passe (10 caractères minimum)</label><input id="pw_n" type="password" class="inp" autocomplete="new-password"><label class="f" for="pw_c">Confirmation</label><input id="pw_c" type="password" class="inp" autocomplete="new-password">' +
  '<button class="btn gold mt12" data-a="pwgo">Enregistrer</button>'; };

/* ============ Rendu ============ */
var ROLES = [['manager', 'DCM'], ['dg', 'DG'], ['daf', 'DAF'], ['rcom', 'Communication'], ['gsenior', 'Gest. Senior'], ['gest', 'Gestionnaire'], ['commercial', 'Commercial'], ['distributeur', 'Distrib.'], ['partenaire', 'Partenaire'], ['cdi', 'Com. externe'], ['pdv', 'PDV']];
function renderTop() {
  var el = $('#topbar'); if (!el || !S) return;
  if (MODE === 'server') { if (!ME) return;
    el.innerHTML = (SV.env === 'recette' ? '<span class="tag" style="background:#B83227;color:#fff" title="Environnement de recette : données de test, pas la production">RECETTE' + (SV.storage === 'temporaire' ? ' · TEMPORAIRE' : '') + '</span>' : '') + '<span class="tag" style="background:' + (SV.online ? 'var(--gold)' : '#B83227;color:#fff') + '">' + (SV.online ? '● EN LIGNE' : '○ HORS LIGNE') + '</span><div class="roles"><span style="color:#cfd8d2;font-size:12.5px;white-space:nowrap;padding:6px 4px">' + esc(ME.name) + ' · ' + (ROLE_LBL[ME.role] || '') + (SV.outbox.length ? ' · ' + SV.outbox.length + ' en attente' : '') + (S.demo ? ' · DONNÉES DE DÉMO' : '') + '</span></div>' +
      '<button class="rst" data-a="sync" title="Synchroniser" aria-label="Synchroniser">⟳</button><button class="rst" data-a="account" title="Mon compte" aria-label="Mon compte">⚙</button>'; return; }
  el.innerHTML = '<span class="tag" title="Mode local : données sur cet appareil uniquement">DÉMO LOCALE</span><div class="roles" id="roles">' + ROLES.map(function (x) { return '<button class="' + (S.role === x[0] ? 'on' : '') + '" data-a="role" data-x="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div><button class="rst" data-a="localmenu" title="Sauvegarde et réinitialisation" aria-label="Menu">⋯</button>' +
    (!STORAGE_OK ? '<div style="position:absolute;left:0;right:0;top:100%;background:#B83227;color:#fff;font-size:12px;padding:6px 10px">Sauvegarde automatique impossible (mémoire du navigateur pleine) : exportez vos données (menu ⋯).</div>' : '');
}
function render() {
  if (MODE === 'server' && !ME) return;
  renderTop();
  var r = ROLE();
  var html = r === 'manager' ? vManager() : (r === 'dg' || r === 'daf' || r === 'rcom') ? vNational() : (r === 'gsenior' || r === 'gest') ? vGest() : r === 'pdv' ? vPdv() : r === 'commercial' ? vCommercial() : r === 'cdi' ? vCdi() : vOrg();
  if (html !== render.last) { $('#view').innerHTML = html; render.last = html; }
  renderSheet();
}
var val = function (id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; };
var num = function (id) { return Math.max(0, Math.round(parseFloat(val(id).replace(/\s/g, '').replace(',', '.')) || 0)); };
function photoPayload(dataUrl) { return MODE === 'server' && dataUrl && dataUrl.indexOf('data:image/') === 0 ? dataUrl : undefined; }

/* ============ Actions ============ */
var A = {
  role: function (x) { S.role = x; UI.visit = null; closeSheet(); window.scrollTo(0, 0); },
  localmenu: function () { UI.par = 'bak'; sheet(function () { return '<h3>Données de cet appareil</h3>' + parBackup(); }); },
  reset: function () { sheet('<h3>Réinitialiser la démo ?</h3><p class="small muted">Toutes les données de cet appareil reviennent à l’état de démonstration. Une sauvegarde est conservée dans le navigateur.</p><div class="grid2 mt16"><button class="btn line" data-a="closesheet">Annuler</button><button class="btn red" data-a="resetgo">Réinitialiser</button></div>'); },
  resetgo: function () { safeBackup('avant_reinit', JSON.stringify(S)); bindState(seed()); UI.visit = null; UI.sell = null; closeSheet(); saveLocal(); toast('Démo réinitialisée'); },
  exportjson: function () { var b = new Blob([JSON.stringify(S)], { type: 'application/json' }); var a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'BBL_sauvegarde_' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.json'; document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 300); toast('Sauvegarde téléchargée'); },
  tab: function (x) { var p = x.split(':'); UI[p[0]] = p[1]; if (p[0] === 'mgr' && p[1] !== 'par') { UI.acc = null; UI.bak = null; } closeSheet(); window.scrollTo(0, 0); },
  partab: function (x) { UI.par = x; UI.acc = null; UI.bak = null; },
  ovclose: function () { if (MODE === 'server' && ME && ME.mustChange) return; closeSheet(); }, closesheet: function () { if (MODE === 'server' && ME && ME.mustChange) return; closeSheet(); },
  notifs: function (x) { var L = S.notifs.filter(function (n) { return n.to === x; });
    sheet('<h3>Notifications</h3><div class="list">' + (L.slice(0, 60).map(function (n) { return '<div class="it"><div style="flex:1"><div class="t">' + (n.read ? '' : '● ') + esc(n.title) + '</div><div class="small muted">' + esc(n.body) + '</div><div class="xs muted">' + dt(n.ts) + '</div></div></div>'; }).join('') || '<div class="empty">Aucune notification</div>') + '</div>');
    if (L.some(function (n) { return !n.read; })) return run('notifRead', { to: x }, { close: false }); },
  layer: function (x) { UI.mapLayer = x; }, mapcity: function (x) { UI.mapCity = x || null; },
  pdv: function (x) { sheet(pdvSheet(x)); },
  stockdetail: function (x) { sheet(function () { return stockSheet(x); }); },
  qdgo: function (x) { var p = x.split('|'); return run('quarDispose', { loc: p[0], sku: val('qd_s'), packs: val('qd_q'), mode: p[1] }, { close: false }); },
  mvsheet: function (x) { sheet(function () { return moveSheet(x); }); },
  mvok: function (x) { return run('mvApprove', { id: x }); },
  mvrefuse: function (x) { var r = val('mv_r'); if (!r) return toast('Le motif du refus est obligatoire'); return run('mvRefuse', { id: x, reason: r }); },
  mvcancel: function (x) { return run('mvCancel', { id: x, reason: 'Annulée par le demandeur' }); },
  selall: function () { var P_ = S.moves.filter(function (m) { return m.status === 'en attente'; }); var all = P_.every(function (m) { return UI.sel && UI.sel[m.id]; }); UI.sel = {}; if (!all) P_.forEach(function (m) { UI.sel[m.id] = true; }); },
  mvbatch: function () { var ids = S.moves.filter(function (m) { return m.status === 'en attente' && UI.sel && UI.sel[m.id]; }).map(function (m) { return m.id; }); UI.sel = {}; return run('mvBatch', { ids: ids }); },
  litok: function (x) { var p = x.split('|'); return run('litResolve', { id: p[0], how: p[1] }); },
  ship: function (x) { return run('mvShip', { id: x }); },
  receive: function (x) { var m = S.moves.find(function (z) { return z.id === x; }); if (!m) return; var got = m.lines.map(function (l, i) { return Math.round(parseFloat((val('rc_' + x + '_' + i) || '0').replace(',', '.')) * P(l.sku).upp) || 0; }); return run('mvReceive', { id: x, got: got }); },
  rqform: function (x) { var p = (x || '').split('|'); UI.rq = { from: p[0], opts: reqOptions(p[0]), kind: p[1] || null }; sheet(reqSheet); },
  rqgo: function () { var f = UI.rq; var t = f.opts.find(function (o) { return o[0] === f.kind; }) || f.opts[0]; var isAdj = t[3] === T_ADJ;
    var lines = PRODUCTS.map(function (p) { var raw = val('rq_' + p.sku); if (raw === '') return null; var u = Math.round(parseFloat(raw.replace(',', '.')) * p.upp); if (isNaN(u) || u < 0) return { bad: p.short };
      return isAdj ? { sku: p.sku, counted: u } : (u ? { sku: p.sku, units: u } : null); }).filter(Boolean);
    var bad = lines.find(function (l) { return l.bad; }); if (bad) return toast('Quantité invalide : ' + bad.bad); if (!lines.length) return toast('Saisissez au moins une quantité');
    return run('mvRequest', { type: t[3], from: t[1], to: val('rq_to'), lines: lines, urgent: $('#rq_urg') && $('#rq_urg').checked, note: val('rq_note'), docRef: val('rq_doc') }); },
  csvmoves: function () { exportMoves(S.moves.slice().sort(function (a, b) { return b.ts - a.ts; })); },
  dfform: function (x) { UI.defLoc = x; UI.dfp = {}; sheet(defDeclareSheet); },
  dffake: function () { keepDf(); UI.dfp.photo = fakePhoto('Défectueux'); UI.dfp.hash = 'demo' + Math.random(); sheet(defDeclareSheet); },
  dfgo: function () { keepDf(); var f = UI.dfp; var q = num('df_q'); if (!q) return toast('Quantité obligatoire'); if (!f.photo) return toast('Photo justificative obligatoire');
    return run('defDeclare', { loc: UI.defLoc, sku: val('df_sku'), packs: q, lot: val('df_lot'), motif: val('df_m'), place: val('df_pl'), origin: val('df_or'), obs: val('df_obs'), photo: true, photoData: photoPayload(f.photo) }); },
  defsheet: function (x) { sheet(function () { return defSheet(x); }); },
  defdecide: function (x) { return run('defDecide', { id: x, dec: val('df_d'), avoir: !!($('#df_av') && $('#df_av').checked) }); },
  csvdef: function () { csv('defectueux', [['Référence', 'Date', 'Détenteur', 'Produit', 'Unités', 'Lot', 'Motif', 'Statut', 'Décision', 'Valeur (F)', 'Perte (u)', 'Remplacé (u)', 'Avoir (F)']].concat(S.defects.map(function (d) { return [d.id, dcsv(d.ts), locName(d.loc), P(d.sku).name, d.units, d.lot, d.motif, d.status, d.decision ? DEC[d.decision] : '', defValue(d), d.lost || 0, d.replaced || 0, d.avoir || 0]; }))); },
  pdvsw: function (x) { S.session.pdv = x; UI.po = {}; },
  cdisw: function (x) { S.session.cdi = x; UI.sell = null; },
  poqty: function (x) { var p = x.split('|'); UI.po[p[0]] = Math.max(0, (UI.po[p[0]] || 0) + +p[1]); },
  pogo: async function () { var lines = Object.keys(UI.po).filter(function (k) { return UI.po[k] > 0; }).map(function (k) { return { sku: k, packs: UI.po[k] }; }); var r = await run('orderCreate', { lines: lines }); if (r) UI.po = {}; },
  pvrupt: function () { sheet('<h3>Signaler une rupture</h3><label class="f" for="pr_s">Produit</label><select id="pr_s" class="inp">' + PRODUCTS.map(function (x) { return '<option value="' + x.sku + '">' + x.short + '</option>'; }).join('') + '</select><button class="btn gold mt12" data-a="pvruptgo">Envoyer</button>'); },
  pvruptgo: function () { return run('ruptureReport', { sku: val('pr_s') }); },
  ordok: function (x) { return run('orderAccept', { id: x }); },
  ordko: function (x) { sheet('<h3>Refuser la commande ' + esc(x) + '</h3><label class="f" for="ok_r">Motif (communiqué au PDV)</label><input id="ok_r" class="inp" placeholder="Ex. produit indisponible cette semaine"><button class="btn red mt12" data-a="ordkogo" data-x="' + esc(x) + '">Refuser</button>'); },
  ordkogo: function (x) { return run('orderRefuse', { id: x, reason: val('ok_r') }); },
  parsave: function () { return run('paramsSave', { lowPacks: val('pa_low'), retardDays: val('pa_ret'), wowDrop: val('pa_wow'), momDrop: val('pa_mom'), gpsMaxDist: val('pa_gps'), stagnationConquete: val('pa_stag'), versementValidation: $('#pa_vv').checked }, { close: false }); },
  funding: function () { return run('funding', {}, { close: false }); },
  cvalidate: function (x) { return run('commValidate', { org: x }); },
  cpay: function (x) { var amt = commSum(x, function (c) { return c.state === 'validée'; }); sheet('<h3>Régler les commissions · ' + esc(shortName(x)) + '</h3><div class="pass mt8"><div class="n">MONTANT VALIDÉ</div><div class="p">' + fmt(amt) + '</div></div><label class="f" for="cp_m">Mode de paiement</label><select id="cp_m" class="inp">' + ['Virement', 'Orange Money', 'MTN MoMo', 'Wave', 'Chèque'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select>' +
    '<label class="f" for="cp_p">Référence du justificatif (obligatoire)</label><input id="cp_p" class="inp" placeholder="N° d’ordre de virement / transaction"><div class="note mt8">Enregistrez le règlement après avoir effectué le paiement : l’application ne déclenche aucun virement.</div><button class="btn gold mt12" data-a="cpaygo" data-x="' + x + '">Enregistrer le règlement</button>'); },
  cpaygo: function (x) { return run('commPay', { org: x, mode: val('cp_m'), proof: val('cp_p') }); },
  csvcomm: function () { csv('commissions', [['Référence', 'Date', 'Bénéficiaire', 'Type', 'Vente', 'Montant (F)', 'État', 'Règlement', 'Régularisation']].concat(S.comm.map(function (c) { return [c.id, dcsv(c.ts), shortName(c.ben), c.type, c.sale, c.amount, c.state, c.pay || '', c.regul || '']; }))); },
  actor: function (x) { sheet(function () { return actorSheet(x); }); }, bi: function (x) { UI.bi = x; }, bimode: function (x) { UI.biMode = x; },
  csvbi: function () { var md = UI.biMode === 'cal' ? 'cal' : null; var W = UI.bi === 'wow' ? [weekWindow(0, md), weekWindow(1, md)] : [monthWindow(0, md), monthWindow(1, md)];
    csv('comparatif_' + UI.bi, [['Produit', 'Volume période (pk)', 'Volume préc. (pk)', 'CA période (F)', 'CA préc. (F)', 'Variation CA (%)', 'Encaissé (F)', 'PDV acheteurs', 'Commissions (F)']].concat(PRODUCTS.map(function (p) { var a = prodStats(p.sku, W[0]), b = prodStats(p.sku, W[1]); return [p.name, Math.round(a.vol), Math.round(b.vol), Math.round(a.ca), Math.round(b.ca), evo(a.ca, b.ca) == null ? '' : String(evo(a.ca, b.ca)).replace('.', ','), Math.round(a.enc), a.buyers, Math.round(a.comm)]; }))); },
  actorsw: function (x) { if (S.role === 'partenaire') S.session.partner = x; else S.session.org = x; UI.sell = null; },
  avenant: function (x) { var c = S.contracts.find(function (z) { return z.id === x; }); UI.av = x;
    sheet('<h3>Avenant · ' + esc(shortName(c.org)) + '</h3><label class="f" for="av_s">Produit</label><select id="av_s" class="inp">' + PRODUCTS.map(function (p) { return '<option value="' + p.sku + '">' + p.short + ' (actuel ' + fmtN(cessPrice(c.org, p.sku)) + ')</option>'; }).join('') + '</select>' +
    '<label class="f" for="av_p">Nouveau prix de cession par pack</label><input id="av_p" class="inp" inputmode="numeric" placeholder="Ex. 7800"><label class="f" for="av_d">Date d’effet</label><input id="av_d" type="date" class="inp" value="' + new Date().toISOString().slice(0, 10) + '"><div class="note mt8">Non rétroactif : applicable aux ventes à partir de la date d’effet.</div><button class="btn gold mt12" data-a="avgo">Enregistrer l’avenant</button>'); },
  avgo: function () { var d = val('av_d'); var from = d ? new Date(d + 'T00:00:00').getTime() : now(); return run('avenant', { ctr: UI.av, sku: val('av_s'), price: val('av_p'), from: from }); },
  ctredit: function (x) { var c = S.contracts.find(function (z) { return z.id === x; }); UI.ctr = x;
    sheet('<h3>Contrat ' + esc(c.id) + '</h3><div class="xs muted">' + esc(shortName(c.org)) + '</div><label class="f" for="ce_e">Date de fin (renouvellement / prolongation)</label><input id="ce_e" type="date" class="inp" value="' + new Date(c.end).toISOString().slice(0, 10) + '">' +
    '<div class="grid2"><div><label class="f" for="ce_c">Plafond de crédit (F)</label><input id="ce_c" class="inp" inputmode="numeric" value="' + c.credit + '"></div><div><label class="f" for="ce_d">Délai de versement (j)</label><input id="ce_d" class="inp" inputmode="numeric" value="' + c.delay + '"></div></div>' +
    '<label class="f" for="ce_p">Périodicité des commissions</label><select id="ce_p" class="inp">' + ['hebdomadaire', 'mensuelle'].map(function (p) { return '<option' + (c.period === p ? ' selected' : '') + '>' + p + '</option>'; }).join('') + '</select>' +
    (c.indirect ? '<label class="f" for="ce_r">Taux de commission indirecte (F/pack)</label><input id="ce_r" class="inp" inputmode="numeric" value="' + c.indirect.rate + '">' : '') +
    '<div class="note mt8">Les conditions précédentes sont historisées.</div><button class="btn gold mt12" data-a="ctrgo">Enregistrer</button>'); },
  ctrgo: function () { var e = val('ce_e'); return run('contractUpdate', { ctr: UI.ctr, end: e ? new Date(e + 'T23:59:59').getTime() : 0, credit: val('ce_c'), delay: val('ce_d'), period: val('ce_p'), rate: $('#ce_r') ? val('ce_r') : undefined }); },
  transfer: function () { return run('transfer', { org: val('tr_d'), partner: val('tr_p') || null, rate: val('tr_r') }, { close: false }); },
  reassign: function (x) { return run('reassign', { org: x, com: val('ra_c'), withPdv: $('#ra_p') && $('#ra_p').checked }); },
  tgorg: function (x) { return run('targetsSet', { id: x, volume: val('tg_vol'), ca: val('tg_ca') }); },
  tgcom: function (x) { return run('targetsSet', { id: x, visites: val('tg_' + x + '_visites'), uniques: val('tg_' + x + '_uniques'), nouveaux: val('tg_' + x + '_nouveaux'), ca: val('tg_' + x + '_ca') }, { close: false }); },
  newcom: function () { return run('commercialCreate', { name: val('nc_n'), city: val('nc_c'), phone: val('nc_t') }, { close: false }); },
  prodsave: function (x) { return run('productUpdate', { sku: x, cess: val('pc_' + x), pv: val('pv_' + x) }, { close: false }); },
  report: function () { var w0 = prodStats(null, weekWindow(0)), w1 = prodStats(null, weekWindow(1)); var al = computeAlerts();
    var txt = 'Rapport hebdomadaire BBL Energy — ' + dfull(now()) + (S.demo ? ' (données de démonstration)' : '') + '\nCA 7 jours : ' + fmt(w0.ca) + ' (WoW ' + (evo(w0.ca, w1.ca) == null ? '—' : evo(w0.ca, w1.ca) + ' %') + ')\nVolume : ' + Math.round(w0.vol) + ' packs\nEncaissé sur ces ventes : ' + fmt(w0.enc) +
      '\nRestant à reverser : ' + fmt(ACTORS().reduce(function (a, o) { return a + dueOf(o.id); }, 0)) + '\nMouvements en attente : ' + S.moves.filter(function (m) { return m.status === 'en attente'; }).length + '\nAlertes : ' + al.length + (al.length ? '\n- ' + al.slice(0, 8).map(function (a) { return a.prio + ' ' + a.kind + ' : ' + a.who; }).join('\n- ') : '');
    sheet('<h3>Rapport hebdomadaire</h3><textarea class="inp" id="rep_t" rows="12">' + esc(txt) + '</textarea><div class="grid2 mt8"><button class="btn line" data-a="repcopy">Copier</button><button class="btn line" data-a="csvsales">Ventes détaillées (CSV)</button></div><p class="xs muted mt8">L’envoi automatique par e-mail nécessite un service de messagerie externe (voir documentation).</p>'); },
  repcopy: function () { var t = $('#rep_t'); try { navigator.clipboard.writeText(t.value).then(function () { toast('Rapport copié'); }, function () { t.select(); toast('Sélectionnez puis copiez le texte'); }); } catch (e) { t.select(); } },
  csvsales: function () { csv('ventes', [['Vente', 'Date', 'Vendeur', 'PDV', 'Produit', 'Packs', 'Prix/pack (F)', 'Montant (F)', 'Coût cession (F)', 'Reversé (F)', 'Statut', 'Livraison', 'Commercial']].concat([].concat.apply([], S.sales.slice().sort(function (a, b) { return b.ts - a.ts; }).map(function (s) { return s.lines.map(function (l) { return [s.id, dcsv(s.ts), locName(s.seller), (pdv(s.buyer) || {}).name || s.buyer, P(l.sku).name, (l.units / P(l.sku).upp).toString().replace('.', ','), l.price, l.total, Math.round(l.units / P(l.sku).upp * (l.cost || 0)), Math.round(s.amount ? s.reversed * l.total / s.amount : 0), s.status, s.deliv || '', uname(s.agent || s.by)]; }); })))); },
  csvvers: function () { csv('versements', [['Référence', 'Date', 'Acteur', 'Type', 'Montant (F)', 'Mode', 'Réf. transaction', 'Statut', 'Affecté (F)', 'Non affecté (F)']].concat(S.versements.map(function (v) { return [v.id, dcsv(v.ts), shortName(v.org), v.kind || 'versement', v.amount, v.mode, v.docRef || '', v.status, (v.alloc || []).reduce(function (a, x) { return a + x.x; }, 0), v.unallocated || 0]; }))); },
  csvstock: function () { var locs = ['dir'].concat(S.users.filter(function (u) { return u.role === 'GEST' && u.status !== 'inactif'; }).map(function (u) { return 'gst:' + u.id; })).concat(COMS().map(function (u) { return 'com:' + u.id; })).concat(ACTORS().map(function (o) { return 'org:' + o.id; }));
    csv('stocks', [['Emplacement', 'Produit', 'Physique (u)', 'Réservé (u)', 'En attente (u)', 'Disponible (u)', 'Quarantaine (u)', 'Expertise (u)', 'Litige (u)', 'Disponible (pk)']].concat([].concat.apply([], locs.map(function (l) { return PRODUCTS.map(function (p) { return [locName(l), p.name, stockOf(l)[p.sku] || 0, qOf('res', l, p.sku), pendingOut(l, p.sku), avail(l, p.sku), qOf('quar', l, p.sku), qOf('defst', l, p.sku), qOf('lit', l, p.sku), (avail(l, p.sku) / p.upp).toFixed(1).replace('.', ',')]; }); })))); },
  csvledger: function (x) { csv('grand_livre_stock' + (x ? '_' + x.replace(':', '-') : ''), [['Date', 'Emplacement', 'Produit', 'Variation (u)', 'Compartiment', 'Référence', 'Motif', 'Auteur']].concat((S.ledger || []).filter(function (e) { return !x || e.loc === x; }).map(function (e) { return [dcsv(e.ts), locName(e.loc), P(e.sku).name, e.d, e.b, e.ref, e.why, e.by]; }))); },
  csvpdv: function () { csv('pdv', [['Code', 'Nom', 'Type', 'Classe', 'Ville', 'Commune', 'Structure', 'Commercial', 'Statut', 'Licence alcool', 'Latitude', 'Longitude', 'Créé le', 'Dernière vente', 'Dernière visite']].concat(S.pdvs.map(function (p) { return [p.code, p.name, p.type, p.classe, p.city, p.commune, shortName(p.org), uname(p.com), pdvStatus(p), p.alc ? 'oui' : 'non', p.lat == null ? '' : String(p.lat).replace('.', ','), p.lng == null ? '' : String(p.lng).replace('.', ','), dcsv(p.created), dcsv(p.lastSale), dcsv(p.lastVisit)]; }))); },
  csvvisits: function () { csv('visites', [['Visite', 'Date', 'Commercial', 'PDV', 'Résultat', 'Statut', 'Contrôles', 'Précision GPS (m)', 'Distance PDV (m)', 'Commentaire']].concat(S.visits.map(function (v) { return [v.id, dcsv(v.ts), uname(v.by), (pdv(v.pdv) || {}).name || v.pdv, v.result, v.status, (v.flags || []).join(', '), v.gps && v.gps.acc != null ? v.gps.acc : '', v.gps && v.gps.dist != null ? v.gps.dist : '', v.comment || '']; }))); },
  csvaudit: function () { csv('journal_activite', [['Date', 'Auteur', 'Profil', 'Action']].concat(S.audit.map(function (a) { return [dcsv(a.ts), a.who, a.role || '', a.what]; }))); },
  versgo: function () { var a = num('vr_a'); if (!a) return toast('Montant obligatoire'); return run('versementDeclare', { amount: a, mode: val('vr_m'), docRef: val('vr_r') }); },
  verok: function (x) { return run('versementConfirm', { id: x }); },
  verko: function (x) { sheet('<h3>Rejeter le versement ' + esc(x) + '</h3><label class="f" for="vk_r">Motif (communiqué à l’acteur)</label><input id="vk_r" class="inp" placeholder="Ex. fonds non reçus sur le compte"><button class="btn red mt12" data-a="verkogo" data-x="' + esc(x) + '">Rejeter</button>'); },
  verkogo: function (x) { return run('versementReject', { id: x, reason: val('vk_r') }); },
  neworg: function () { if (MODE === 'server') { UI.mgr = 'par'; UI.par = 'acc'; UI.acc = null; UI.accF = { role: 'distributeur', ref: 'new' }; toast('Un distributeur ou un partenaire se crée avec son compte, rattachements compris'); return; } // un seul chemin de création (plus de doublon)
    sheet('<h3>Nouvelle organisation</h3><label class="f" for="no_n">Raison sociale</label><input id="no_n" class="inp"><div class="grid2"><div><label class="f" for="no_t">Type</label><select id="no_t" class="inp"><option>Distributeur</option><option>Partenaire</option></select></div><div><label class="f" for="no_c">Ville</label><select id="no_c" class="inp">' + Object.keys(CITIES).map(function (c) { return '<option>' + c + '</option>'; }).join('') + '</select></div></div>' +
    '<label class="f" for="no_m">Commercial BBL (supervise son activité)</label><select id="no_m" class="inp">' + optList(comList(), '', '— choisir —') + '</select>' +
    '<label class="f" for="no_g">Gestionnaire (lui fournit le stock)</label><select id="no_g" class="inp">' + optList(gestList(), '', '— choisir —') + '</select>' +
    '<div class="grid2"><div><label class="f" for="no_cr">Plafond de crédit (F)</label><input id="no_cr" class="inp" inputmode="numeric" value="3000000"></div><div><label class="f" for="no_a">Écart prix de cession / base (F/pk)</label><input id="no_a" class="inp" inputmode="numeric" value="200"></div></div>' +
    '<div class="grid2"><div><label class="f" for="no_v">Objectif volume (pk / 28 j)</label><input id="no_v" class="inp" inputmode="numeric" value="300"></div><div><label class="f" for="no_ca">Objectif CA (F / 30 j)</label><input id="no_ca" class="inp" inputmode="numeric" value="2000000"></div></div>' +
    '<label class="f" for="no_tel">Téléphone</label><input id="no_tel" class="inp" inputmode="tel"><button class="btn gold mt16" data-a="neworggo">Créer</button>'); },
  neworggo: function () { return run('orgCreate', { name: val('no_n'), type: val('no_t'), city: val('no_c'), com: val('no_m'), gest: val('no_g'), credit: val('no_cr'), adj: val('no_a'), volume: val('no_v'), ca: val('no_ca'), phone: val('no_tel') }); },
  alok: function (x) { return run('alertResolve', { id: x }, { close: false }); },
  /* commercial */
  startvisit: function (x) { UI.vq = ''; UI.visit = { step: x ? 1 : 0, pdv: x || null, avail: {}, lines: {}, mode: 'org', vis: { has: null, state: null, deployed: null, items: {}, needs: [] }, ident: {} }; window.scrollTo(0, 0);
    if (!x && ROLE() === 'commercial') captureVisitGPS(); }, // identification du PDV : position capturée dès l'ouverture
  vpdv: function (x) { UI.visit.pdv = x; UI.visit.step = 1; },
  vgps: function () { UI.visit.gps = null; captureVisitGPS(); },
  vcancel: function () { if (UI.visit && UI.visit.started) toast('Visite quittée sans fin : elle apparaîtra comme « visite non terminée » (fin manquante).'); UI.visit = null; },
  vnext: function () { var V = UI.visit; if (V.step === 4) { keepNeeds(); var er = visitVisCheck(V); if (er) return toast(er); } if (V.step === 5) V.pay = val('v_pay') || V.pay; V.step++; window.scrollTo(0, 0); },
  vfar: function () { var p = pdv(UI.visit.pdv); UI.visit.gps = p.lat != null ? { lat: p.lat + 0.004, lng: p.lng, acc: ri(15, 40), demo: true } : { acc: ri(15, 40), dist: ri(300, 600), demo: true }; },
  vfakephoto: function () { UI.visit.photo = fakePhoto(pdv(UI.visit.pdv).name); UI.visit.photoHash = 'demo' + Math.random().toString(36).slice(2); if (!UI.visit.gps || UI.visit.gps.err) UI.visit.gps = { acc: ri(4, 22), dist: ri(3, 45), demo: true }; },
  vavail: function (x) { var v = UI.visit.avail; v[x] = !v[x] ? 'present' : v[x] === 'present' ? 'absent' : undefined; if (!v[x]) delete v[x]; },
  vmode: function (x) { UI.visit.mode = x; UI.visit.lines = {}; },
  vqty: function (x) { var p = x.split('|'); var L = UI.visit.lines; L[p[0]] = Math.max(0, (L[p[0]] || 0) + +p[1]); UI.visit.pay = val('v_pay') || UI.visit.pay; },
  vres: function (x) { UI.visit.comment = val('v_com'); UI.visit.result = x; },
  vfinish: async function () { var V = UI.visit; var lines = Object.keys(V.lines).filter(function (k) { return V.lines[k] > 0; }).map(function (k) { return { sku: k, packs: V.lines[k] }; });
    var er = visitVisCheck(V); if (er) { V.step = 4; return toast(er); }
    var vv = V.vis; var items = Object.keys(vv.items).filter(function (k) { return vv.items[k] > 0; }).map(function (k) { return { ref: k, qty: vv.items[k] }; });
    var r = await run('visitFinish', { vid: V.vid, pdv: V.pdv, gps: V.gps, photo: true, photoHash: V.photoHash, phash: V.phash, photoData: photoPayload(V.photo), avail: V.avail, lines: lines, mode: V.mode, pay: V.pay || 'Espèces', result: V.result, comment: val('v_com'),
      ts: V.startTs, startTs: V.startTs, endTs: Date.now(), opId: 'OP-' + V.vid + '-F',
      vis: { has: vv.has, state: vv.has === 'oui' ? vv.state : null, deployed: vv.deployed, items: vv.deployed === 'oui' ? items : [], needs: vv.needs },
      depPhoto: vv.deployed === 'oui' && !!V.depPhoto, depPhotoHash: V.depHash, depPhotoData: vv.deployed === 'oui' ? photoPayload(V.depPhoto) : undefined });
    if (r) UI.visit = null; },
  newpdv: function () { UI.np = null; sheet(newPdvSheet); },
  npgps: async function () { var f = keepNp(); toast('Capture de la position…'); f.gps = await getGPS(); if (f.gps.err) toast(f.gps.err); sheet(newPdvSheet); },
  npgo: function (force) { var f = force === true ? UI.np : keepNp(); if (!f.name) return toast('Nom obligatoire'); if (!f.commune) return toast('Commune / quartier obligatoire');
    if (force !== true) { var STOP = ['boutique', 'maquis', 'kiosque', 'supérette', 'station', 'grossiste', 'chez', 'bar'];
      var words = f.name.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 3 && STOP.indexOf(w) < 0; }); var g = f.gps && !f.gps.err ? f.gps : null;
      var d = S.pdvs.map(function (p) { var dist = g && p.lat != null ? haversine(g.lat, g.lng, p.lat, p.lng) : null; return { p: p, d: dist }; })
        .filter(function (x) { var near = x.d != null ? x.d < 150 : (x.p.commune || '').toLowerCase() === f.commune.toLowerCase(); return near && words.some(function (w) { return x.p.name.toLowerCase().indexOf(w) >= 0; }); });
      if (d.length) { f.dups = d.slice(0, 3).map(function (x) { return { id: x.p.id, name: x.p.name, code: x.p.code, commune: x.p.commune, d: x.d }; }); UI.np = f; sheet(newPdvSheet); return; } }
    var g2 = f.gps && !f.gps.err ? f.gps : {}; var payload = { name: f.name, type: f.type, classe: f.classe, city: f.city, commune: f.commune, tel: f.tel, org: f.org, alc: !!f.alc, lat: g2.lat, lng: g2.lng, acc: g2.acc };
    if (f.sellOrg) { payload.org = f.sellOrg; payload.confirmNew = force === true; }
    return run('pdvCreate', payload).then(function (r) { if (!r) return; if (f.sellOrg && r.id) { UI.sell = { pdv: r.id, lines: {}, price: {} }; UI.sellq = ''; } UI.np = null; }); },
  npforce: function () { UI.np.dups = null; return A.npgo(true); },
  npuse: function (x) { var f = UI.np || {}; UI.np = null; closeSheet();
    if (f.sellOrg && pdv(x) && pdv(x).org === f.sellOrg) { UI.sell = { pdv: x, lines: {}, price: {} }; UI.sellq = ''; toast('PDV existant choisi pour la vente : pas de doublon créé'); }
    else toast('PDV existant conservé : pas de doublon créé'); },
  sellnewpdv: function () { var q = document.getElementById('sellq'); UI.np = { name: (UI.sellq || (q ? q.value : '')).trim(), sellOrg: UI.sellOrg }; sheet(newPdvSheet); },
  sellpdvpick: function (x) { UI.sell = { pdv: x, lines: {}, price: {} }; UI.sellq = ''; },
  sellpdvclear: function () { UI.sell = { pdv: null, lines: {}, price: {} }; UI.sellq = ''; setTimeout(function () { var q = document.getElementById('sellq'); if (q) q.focus(); }, 0); },
  sqty: function (x) { var p = x.split('|'); var L = UI.sell.lines; L[p[0]] = Math.max(0, (L[p[0]] || 0) + +p[1]); },
  sellgo: async function () { var f = UI.sell; var lines = Object.keys(f.lines).filter(function (k) { return f.lines[k] > 0; }).map(function (k) { return { sku: k, packs: f.lines[k], price: f.price[k] || P(k).pv }; });
    var r = await run('sale', { pdv: f.pdv, lines: lines, pay: val('s_pay'), encaisse: val('s_enc') }); if (r) UI.sell = { pdv: null, lines: {}, price: {} }; },
  savetargets: function () { var o = curOrg(); var vals = {}; S.users.filter(function (u) { return u.role === 'CDI' && u.org === o.id && u.status !== 'inactif'; }).forEach(function (u) { vals[u.id] = val('tgi_' + u.id); }); return run('targetsSave', { values: vals }, { close: false }); },
  newuser: function () { return run('cdiCreate', { name: val('nu_name'), phone: val('nu_tel') }, { close: false }); },
  cditoggle: function (x) { return run('cdiToggle', { id: x }, { close: false }); },
  /* mode serveur */
  sync: function () { toast('Synchronisation…'); return pull(true); },
  account: function () { sheet('<h3>' + esc(ME.name) + '</h3><div class="small muted">' + esc(ME.login) + ' · ' + (ROLE_LBL[ME.role] || '') + '</div><div class="xs muted mt8">Dernière synchronisation : ' + (SV.lastSync ? dt(SV.lastSync) : '—') + ' · version des données ' + SV.v + '</div>' +
    (SV.failed.length ? '<div class="note mt8" style="background:#FBE9E7;border-color:#B83227">' + SV.failed.length + ' opération(s) hors connexion refusée(s) par le serveur :<br>' + SV.failed.slice(-5).map(function (f) { return esc(f.q.cmd + ' · ' + f.err); }).join('<br>') + '</div><button class="btn line sm mt8" data-a="clearfailed">Effacer cette liste</button>' : '') +
    '<button class="btn line mt12" data-a="pwform">Changer mon mot de passe</button><button class="btn red mt8" data-a="logout">Se déconnecter</button>'); },
  clearfailed: function () { SV.failed = []; saveOutbox(); closeSheet(); },
  pwform: function () { sheet(pwSheet(false)); },
  pwgo: async function () { var n = $('#pw_n').value, c = $('#pw_c').value; if (n.length < 10) return toast('10 caractères minimum'); if (n !== c) return toast('La confirmation ne correspond pas');
    try { await api('password', { old: $('#pw_o').value, password: n }); ME.mustChange = false; closeSheet(); toast('Mot de passe modifié'); } catch (e) { toast(e.message); } },
  logout: async function () { try { await api('logout', {}); } catch (e) { } try { if (ME) { localStorage.removeItem('bbl_cache_' + ME.login); localStorage.removeItem('bbl_last_me'); } } catch (e) { } ME = null; S = null; closeSheet(); renderLogin(); },
  accnew: async function () { var f = keepAccF(); var role = f.role; var ref = f.ac_ref || (PERSO_FICHE[role] || role === 'distributeur' || role === 'partenaire' ? 'new' : '');
    var fiche = { name: role === 'distributeur' || role === 'partenaire' ? f.ac_fn : f.ac_d, city: f.ac_city, zone: f.ac_zone, phone: f.ac_tel, pf: f.ac_pf, com: f.ac_com, gest: f.ac_gest, partner: f.ac_pt };
    try { var r = await api('admin/users', { action: 'create', login: f.ac_l, display: f.ac_d, role: role, ref: ref, fiche: fiche }); UI.acc = r.users; UI.accF = { role: role, ref: 'new' }; if (r.state) applyServer(r);
      sheet('<h3>Compte créé</h3><p class="small">Transmettez ces informations à <b>' + esc(r.created.display) + '</b> par un canal sûr. Le mot de passe ne sera plus affiché.</p><div class="pass mt12"><div class="n">IDENTIFIANT</div><div class="p">' + esc(r.created.login) + '</div><div class="n mt8">MOT DE PASSE PROVISOIRE</div><div class="p" style="letter-spacing:.06em">' + esc(r.password) + '</div></div>'); }
    catch (e) { toast(e.message); } },
  accpw: async function (x) { try { var r = await api('admin/users', { action: 'reset', id: +x }); UI.acc = r.users; sheet('<h3>Mot de passe réinitialisé</h3><div class="pass mt12"><div class="n">NOUVEAU MOT DE PASSE PROVISOIRE</div><div class="p">' + esc(r.password) + '</div></div><p class="xs muted mt8">Toutes les sessions de ce compte ont été fermées.</p>'); } catch (e) { toast(e.message); } },
  acctoggle: async function (x) { try { var r = await api('admin/users', { action: 'toggle', id: +x }); UI.acc = r.users; if (r.state) applyServer(r); toast('Compte mis à jour'); } catch (e) { toast(e.message); } },
  bakreload: function () { UI.bak = null; },
  snaprestore: function (x) { sheet('<h3>Restaurer la version ' + esc(x) + ' ?</h3><p class="small muted">Les données reviennent à cet état pour tous les utilisateurs. L’état actuel est conservé comme point de restauration.</p><div class="grid2 mt16"><button class="btn line" data-a="closesheet">Annuler</button><button class="btn red" data-a="snapgo" data-x="' + esc(x) + '">Restaurer</button></div>'); },
  snapgo: async function (x) { try { var r = await api('admin/restore', { version: +x }); applyServer(r); UI.bak = null; closeSheet(); toast('Données restaurées (nouvelle version ' + r.v + ')'); } catch (e) { toast(e.message); } }
};
function captureVisitGPS() { var V = UI.visit; getGPS().then(function (g) { if (UI.visit === V) { V.gps = g; render(); } }); }

document.addEventListener('click', async function (e) {
  var el = e.target.closest('[data-a]'); if (!el || el.disabled) return;
  if (el.dataset.a === 'ovclose' && e.target !== el) return;
  var f = A[el.dataset.a]; if (!f) return;
  if (el.tagName === 'A' && el.getAttribute('href')) return;
  e.preventDefault();
  try { var r = f(el.dataset.x, el); if (r && typeof r.then === 'function') await r; }
  catch (er) { console.error(er); toast('Erreur : ' + er.message); }
  if (MODE === 'local') saveLocal(); render();
});
document.addEventListener('change', function (e) {
  var el = e.target, k = el.dataset && el.dataset.ch; if (!k) return;
  if (k === 'sprice') { var v = num(el.id); if (v > 0) UI.sell.price[el.dataset.x] = v; }
  if (k === 'vdepphoto' && el.files[0]) { readPhoto(el.files[0], 'Support installé · ' + pdv(UI.visit.pdv).name, function (d, h) { UI.visit.depPhoto = d; UI.visit.depHash = h; render(); }); return; }
  if (k === 'vmf') { UI.vmf = UI.vmf || {}; UI.vmf[el.dataset.x] = el.value; }
  if (k === 'gf') { UI.gf = UI.gf || {}; UI.gf[el.dataset.x] = el.value; }
  if (k === 'accedrole') { UI.accEdit.role = el.value; renderSheet(); return; }
  if (k === 'hf') UI.hf = el.value; if (k === 'hdate') { UI.hfrom = val('h_from'); UI.hto = val('h_to'); }
  if (k === 'rptf') { UI.rptf = UI.rptf || {}; UI.rptf[el.dataset.x] = el.value; }
  if (k === 'vphoto' && el.files[0]) { readPhoto(el.files[0], pdv(UI.visit.pdv).name, function (d, h, ph) { UI.visit.photo = d; UI.visit.photoHash = h; UI.visit.phash = ph; render(); }); return; }
  if (k === 'vidphoto' && el.files[0]) { keepIdent(); readPhoto(el.files[0], 'Nouveau point de vente', function (d, h, ph) { var V = UI.visit; V.photo = d; V.photoHash = h; V.phash = ph; V.match = null; render(); }); return; }
  if (k === 'dfphoto' && el.files[0]) { keepDf(); readPhoto(el.files[0], 'Défectueux · ' + locName(UI.defLoc), function (d, h) { UI.dfp.photo = d; UI.dfp.hash = h; sheet(defDeclareSheet); }); return; }
  if (k === 'mvsel') { UI.sel = UI.sel || {}; UI.sel[el.dataset.x] = el.checked; }
  if (k === 'rqkind') { UI.rq.kind = el.value; renderSheet(); return; }
  if (k === 'dff') { UI.dff[el.dataset.x] = el.dataset.x === 'per' ? +el.value : el.value; }
  if (k === 'npcity') { keepNp(); sheet(newPdvSheet); return; }
  if (k === 'accrole') { var af = keepAccF(); af.role = el.value; af.ref = 'new'; af.ac_ref = ''; }
  if (k === 'accref') { var af2 = keepAccF(); af2.ref = el.value; }
  if (k === 'importjson' && el.files[0]) { var fr = new FileReader(); fr.onload = function () { try { var st = migrate(JSON.parse(fr.result)); if (!st || !st.moves) throw new Error('format'); safeBackup('avant_import', JSON.stringify(S)); bindState(st); saveLocal(); closeSheet(); render(); toast('Sauvegarde restaurée'); } catch (x) { toast('Fichier de sauvegarde invalide'); } }; fr.readAsText(el.files[0]); return; }
  if (k === 'srvrestore' && el.files[0]) { var fr2 = new FileReader(); fr2.onload = async function () { try { var j = JSON.parse(fr2.result); var r = await api('admin/restore', { data: j.state || j }); applyServer(r); UI.bak = null; render(); toast('Données restaurées (version ' + r.v + ')'); } catch (x) { toast(x.message || 'Fichier invalide'); } }; fr2.readAsText(el.files[0]); return; }
  if (MODE === 'local') saveLocal(); render();
});
/* clavier : Entrée dans la saisie du PDV choisit la première suggestion ; Entrée ou Espace sur une suggestion la choisit */
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' && e.key !== ' ') return; var t = e.target;
  if (t.id === 'sellq' && e.key === 'Enter') { var first = document.querySelector('#sellq_h [data-a="sellpdvpick"]') || document.querySelector('#sellq_h [data-a="sellnewpdv"]'); if (first) { e.preventDefault(); first.click(); } return; }
  if (t.getAttribute && t.getAttribute('role') === 'option' && t.dataset.a) { e.preventDefault(); t.click(); }
});
document.addEventListener('input', function (e) { var k = e.target.dataset && e.target.dataset.ch;
  if (k === 'search' || k === 'logq' || k === 'vq' || k === 'sellq') { UI[k === 'search' ? 'q' : k] = e.target.value; var id = e.target.id, pos = e.target.selectionStart; render(); var q = document.getElementById(id); if (q) { q.focus(); q.setSelectionRange(pos, pos); } } });

/* ============ Démarrage ============ */
(async function boot() {
  var offlineBoot = false;
  if (/^https?:/.test(location.protocol)) { try { var r = await fetch(API + 'health', { cache: 'no-store' }); var hj = r.ok ? await r.json() : {}; if (hj.app === 'bbl') { MODE = 'server'; SV.env = hj.env; SV.storage = hj.storage; if (hj.env === 'recette') document.title = 'RECETTE — ' + document.title; } }
    catch (e) { try { var lm = JSON.parse(localStorage.getItem('bbl_last_me') || 'null'); if (lm && localStorage.getItem('bbl_cache_' + lm.login)) { MODE = 'server'; offlineBoot = lm; } } catch (x) { } } }
  if (MODE === 'server' && 'serviceWorker' in navigator && window.isSecureContext) { try { navigator.serviceWorker.register('sw.js'); } catch (e) { } }
  if (offlineBoot) { // ouverture sans réseau : dernière copie des données de CET utilisateur, opérations terrain mises en file d'attente
    document.body.classList.add('srv'); ME = offlineBoot; SV.online = false; loadOutbox(); var c = JSON.parse(localStorage.getItem('bbl_cache_' + ME.login));
    bindState(c.state); SV.v = c.v; SV.idx = c.idx || null; SV.scope = c.scope || ''; SV.lim = c.lim || {}; S.role = ME.role; S.session = { com: ME.role === 'commercial' ? ME.ref : null, org: ME.role === 'distributeur' ? ME.ref : null, partner: ME.role === 'partenaire' ? ME.ref : null, pdv: ME.role === 'pdv' ? ME.ref : null, cdi: ME.role === 'cdi' ? ME.ref : null };
    render(); toast('Hors connexion : données du ' + dt(c.ts) + '. Les visites seront envoyées au retour du réseau.');
    var retry = setInterval(async function () { try { var me = await api('me'); if (me && me.user) { clearInterval(retry); ME = me.user; await afterLogin(); } else if (me) { clearInterval(retry); ME = null; renderLogin(); } } catch (e) { } }, CONFIG.retrySeconds * 1000);
    return;
  }
  if (MODE === 'server') {
    document.body.classList.add('srv');
    try { var me = await api('me'); ME = me.user; } catch (e) { ME = null; }
    if (!ME) return renderLogin();
    await openSpace('réouverture de session'); // une erreur de chargement n'affiche plus une page vide ni le formulaire de connexion
  } else { loadLocal(); saveLocal(); render(); }
})();
