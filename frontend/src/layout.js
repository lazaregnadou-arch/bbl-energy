/* ============ Mise en page : menu burger (mobile), barre latérale (ordinateur), pagination des longs tableaux ============
   Appliquée après chaque rendu, sans modifier les écrans : la navigation principale de l'écran (barre du bas ou onglets
   du haut) est reprise dans un menu ; les tableaux et listes de plus de CONFIG.pageSize lignes sont découpés en pages. */
var LAYOUT = { pages: {}, open: false };
var PAGE_SIZE = CONFIG.pageSize || 10;

/* ---------- navigation principale ---------- */
function mainNav(view) {
  var n = view.querySelector('nav.nav'); if (n) return n;
  var t = view.querySelector('main > .tabs'); // onglets de premier niveau (direction, gestionnaires, DCM)
  return t && t.querySelector('[data-a="tab"]') ? t : null;
}
/* Sous-menus : rubriques regroupées par thème (profils à menu long). Une rubrique absente du profil est ignorée ;
   un groupe réduit à une rubrique s'affiche à plat ; une rubrique non classée garde sa place à la fin. */
var MENU_GROUPS = {
  mgr: { main: ['mgr:dash', ['À traiter', ['mgr:val', 'mgr:def', 'mgr:alerts']], ['Ventes & finances', ['mgr:fin', 'mgr:comm', 'mgr:ctr', 'mgr:bi']],
    ['Terrain & réseau', ['mgr:net', 'mgr:map', 'mgr:cap', 'mgr:hours']], ['Stocks & visibilité', ['mgr:stock', 'mgr:vis']], 'mgr:rpt'], bottom: ['mgr:par'] },
  nat: { main: ['nat:dash', ['Performance', ['nat:bi', 'nat:fin']], ['Terrain', ['nat:map', 'nat:vis', 'nat:hours']], 'nat:stock', 'nat:rpt'], bottom: [] }
};
LAYOUT.groups = {};
function menuItems(order, btns) {
  var spec = MENU_GROUPS[(order[0] || '').split(':')[0]];
  if (!spec) return { main: order.map(function (k) { return btns[k].html; }).join(''), bottom: '' };
  var used = {}, take = function (k) { if (!btns[k] || used[k]) return null; used[k] = 1; return k; };
  var main = spec.main.map(function (e) {
    if (typeof e === 'string') { var k = take(e); return k ? btns[k].html : ''; }
    var ks = e[1].map(take).filter(Boolean); if (!ks.length) return ''; if (ks.length === 1) return btns[ks[0]].html;
    var active = ks.some(function (k) { return btns[k].on; }), st = LAYOUT.groups[e[0]], open = st == null ? active : st;
    var n = 0, red = false; ks.forEach(function (k) { btns[k].chips.forEach(function (c) { n += c.n; red = red || c.r; }); });
    var id = 'mg-' + e[0].normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase();
    return '<div class="mg' + (open ? ' open' : '') + (active ? ' act' : '') + '"><button class="mgh" data-menu-g="' + esc(e[0]) + '" aria-expanded="' + open + '" aria-controls="' + id + '">' +
      '<span>' + esc(e[0]) + '</span>' + (n && !open ? '<span class="chip ' + (red ? 'r' : 'y') + '" style="padding:2px 6px">' + n + '</span>' : '') + '<i aria-hidden="true">›</i></button>' +
      '<div class="mgb" id="' + id + '">' + ks.map(function (k) { return btns[k].html; }).join('') + '</div></div>';
  }).join('') + order.filter(function (k) { return !used[k] && spec.bottom.indexOf(k) < 0; }).map(function (k) { return btns[k].html; }).join('');
  var bottom = spec.bottom.map(function (k) { return btns[k] ? btns[k].html : ''; }).join('');
  return { main: main, bottom: bottom };
}
document.addEventListener('click', function (e) {
  var g = e.target.closest('[data-menu-g]'); if (!g) return;
  e.preventDefault(); e.stopPropagation();
  var box = g.parentElement, open = !box.classList.contains('open');
  LAYOUT.groups[g.dataset.menuG] = open; box.classList.toggle('open', open); g.setAttribute('aria-expanded', open);
  var chip = g.querySelector('.chip'); if (chip) chip.style.display = open ? 'none' : '';
  var menu = document.getElementById('menu'); if (menu) menu.__html = null; // l'état ouvert / fermé est repris au prochain rendu
}, true);
function buildMenu(view) {
  var nav = mainNav(view), menu = document.getElementById('menu');
  document.body.classList.toggle('has-menu', !!nav);
  if (!nav) { if (menu) menu.innerHTML = ''; return; }
  nav.classList.add('nav-src');
  if (!menu) { menu = document.createElement('aside'); menu.id = 'menu'; menu.setAttribute('aria-label', 'Menu principal'); document.body.appendChild(menu); }
  var btns = {}, order = [];
  Array.prototype.forEach.call(nav.querySelectorAll('button[data-a="tab"]'), function (b) {
    var c = b.cloneNode(true), on = b.classList.contains('on'); c.className = 'mi' + (on ? ' on' : ''); c.removeAttribute('role');
    if (on) c.setAttribute('aria-current', 'page');
    btns[b.dataset.x] = { html: c.outerHTML, on: on, chips: Array.prototype.map.call(b.querySelectorAll('.chip'), function (s) { return { n: parseInt(s.textContent, 10) || 0, r: s.classList.contains('r') }; }) };
    order.push(b.dataset.x);
  });
  var items = menuItems(order, btns);
  var who = MODE === 'server' && ME ? '<div class="mwho"><b>' + esc(ME.name) + '</b><span>' + esc(ROLE_LBL[ME.role] || '') + '</span></div>' : '';
  var html = '<div class="mhead"><img src="' + LOGO + '" alt="BBL"><span>BBL ENERGY</span><button class="mclose" data-menu="close" aria-label="Fermer le menu">✕</button></div>' + who +
    '<nav class="mlist">' + items.main + '</nav>' +
    (items.bottom || (MODE === 'server' && ME) ? '<div class="mfoot">' + items.bottom + (MODE === 'server' && ME ? '<button class="mi" data-a="sync">⟳ Synchroniser</button><button class="mi" data-a="account">⚙ Mon compte</button>' : '') + '</div>' : '');
  if (menu.__html !== html) { menu.innerHTML = html; menu.__html = html; }
  var row = view.querySelector('.hdr .row');
  if (row && !row.querySelector('.burger')) row.insertAdjacentHTML('afterbegin', '<button class="burger" data-menu="open" aria-label="Ouvrir le menu" aria-controls="menu"><span></span><span></span><span></span></button>');
}
function setMenu(open) {
  LAYOUT.open = open; document.body.classList.toggle('menu-open', open);
  var b = document.querySelector('.burger'); if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
}
document.addEventListener('click', function (e) {
  var m = e.target.closest('[data-menu]');
  if (m) { e.preventDefault(); setMenu(m.dataset.menu === 'open'); return; }
  if (LAYOUT.open && (e.target.id === 'menu-ov' || e.target.closest('#menu [data-a]'))) setMenu(false);
}, true);
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && LAYOUT.open) setMenu(false); });

/* ---------- pagination ---------- */
function pageKey(root, kind, i, el) {
  var head = kind === 't' ? (el.rows[0] ? el.rows[0].textContent : '') : '';
  return root.id + '|' + JSON.stringify([UI.mgr, UI.com, UI.org, UI.cdi, UI.pv, UI.nat, UI.gst, UI.vt, UI.par]) + '|' + kind + i + '|' + head.slice(0, 60);
}
function paginate(root) {
  if (!root) return;
  Array.prototype.forEach.call(root.querySelectorAll('.pager'), function (p) { p.remove(); });
  var groups = [];
  Array.prototype.forEach.call(root.querySelectorAll('table.tbl'), function (t, i) {
    var rows = [];
    Array.prototype.forEach.call(t.rows, function (r) {
      if (r.querySelector('th') || /^\s*total/i.test(r.cells[0] ? r.cells[0].textContent : '')) return;
      // ligne de détail sur toute la largeur (colspan) : reste sur la même page que la ligne qu'elle complète
      if (rows.length && r.cells[0] && r.cells[0].colSpan > 1) rows[rows.length - 1].push(r); else rows.push([r]);
    });
    groups.push({ el: t, rows: rows, key: pageKey(root, 't', i, t), after: t.parentElement && t.parentElement.style.overflowX === 'auto' && t.parentElement.children.length === 1 ? t.parentElement : t });
  });
  Array.prototype.forEach.call(root.querySelectorAll('.list'), function (l, i) {
    groups.push({ el: l, rows: Array.prototype.filter.call(l.children, function (c) { return c.classList.contains('it'); }).map(function (c) { return [c]; }), key: pageKey(root, 'l', i, l), after: l });
  });
  groups.forEach(function (g) {
    var n = g.rows.length; if (n <= PAGE_SIZE + 2) { g.rows.forEach(function (u) { u.forEach(function (r) { r.classList.remove('pg-off'); }); }); return; }
    var pages = Math.ceil(n / PAGE_SIZE), p = Math.min(Math.max(LAYOUT.pages[g.key] || 0, 0), pages - 1);
    LAYOUT.pages[g.key] = p;
    g.rows.forEach(function (u, j) { u.forEach(function (r) { r.classList.toggle('pg-off', Math.floor(j / PAGE_SIZE) !== p); }); });
    var from = p * PAGE_SIZE + 1, to = Math.min(n, (p + 1) * PAGE_SIZE);
    var bar = document.createElement('div'); bar.className = 'pager'; bar.setAttribute('role', 'navigation'); bar.setAttribute('aria-label', 'Pagination');
    bar.innerHTML = '<button data-pg="-1"' + (p === 0 ? ' disabled' : '') + ' aria-label="Page précédente">‹ Précédent</button>' +
      '<span>' + from + '–' + to + ' sur ' + n + ' · page ' + (p + 1) + ' / ' + pages + '</span>' +
      '<button data-pg="1"' + (p === pages - 1 ? ' disabled' : '') + ' aria-label="Page suivante">Suivant ›</button>';
    bar.__group = g; g.after.insertAdjacentElement('afterend', bar);
  });
}
document.addEventListener('click', function (e) {
  var b = e.target.closest('[data-pg]'); if (!b || b.disabled) return;
  e.preventDefault(); e.stopPropagation();
  var bar = b.closest('.pager'), g = bar && bar.__group; if (!g) return;
  LAYOUT.pages[g.key] = (LAYOUT.pages[g.key] || 0) + Number(b.dataset.pg);
  var root = bar.closest('#view, #sheet'); paginate(root);
  var top = g.el.getBoundingClientRect().top; if (top < 70 && root && root.id === 'view') window.scrollBy(0, top - 90);
}, true);

/* ---------- branchement sur le rendu existant ---------- */
var renderBase = render, renderSheetBase = renderSheet;
render = function () {
  renderBase.apply(this, arguments);
  var view = document.getElementById('view'); if (!view) return;
  if (view.__done !== view.firstElementChild) { view.__done = view.firstElementChild; buildMenu(view); paginate(view); mountMaps(view); }
};
renderSheet = function () {
  renderSheetBase.apply(this, arguments);
  var host = document.getElementById('sheet'); if (host && host.__done !== host.firstElementChild) { host.__done = host.firstElementChild; paginate(host); }
};
if (!document.getElementById('menu-ov')) document.body.insertAdjacentHTML('beforeend', '<div id="menu-ov"></div>');
