/* ============ Cartes OpenStreetMap (Leaflet, intégré à la page) ============
   Les écrans produisent un emplacement <div class="osm" data-map="clé"> et déposent les points dans CARTES[clé] ;
   la carte Leaflet est créée après le rendu (voir layout.js). Fond : tuiles OpenStreetMap (connexion nécessaire),
   les points restent affichés hors connexion. Le zoom et la position sont conservés tant que le filtre ne change pas. */
var CARTES = {}, CARTES_VUES = {};
var OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/* Position d'un PDV : GPS relevé si disponible, sinon position approchée autour de sa ville (démo, PDV non géolocalisé). */
function pdvLatLng(p) {
  if (p.lat != null && p.lng != null && !p.demoPos) return { ll: [p.lat, p.lng], approx: false };
  var c = CITY_GPS[p.city], xy = CITIES[p.city];
  if (!c) return null;
  var dx = xy && p.x != null ? +p.x - xy[0] : 0, dy = xy && p.y != null ? +p.y - xy[1] : 0;
  return { ll: [c[0] - dy * 0.004, c[1] + dx * 0.004], approx: true };
}
function hashStr(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

/* opts : { key, points: [{ id, ll, color, stroke, title, action, approx }], marks: [{ ll, label, color, title }], halos: [{ ll, m, color }], filtre, label } */
function osmMap(opts) {
  var sig = hashStr(JSON.stringify([opts.points, opts.marks || [], opts.halos || []]));
  CARTES[opts.key] = opts;
  var approx = opts.points.filter(function (p) { return p.approx; }).length;
  return '<div class="osm-wrap"><div class="osm" data-map="' + esc(opts.key) + '" data-sig="' + sig + '" role="region" aria-label="' + esc(opts.label || 'Carte') + '"></div></div>' +
    '<p class="xs muted mt8">Fond de carte © contributeurs <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' +
    (approx ? ' · ' + approx + ' point(s) en position approchée (PDV sans GPS relevé, placés autour de leur ville)' : '') + '.</p>';
}

function mountMaps(root) {
  if (typeof window.L === 'undefined' || !root) return;
  Array.prototype.forEach.call(root.querySelectorAll('.osm[data-map]'), function (el) {
    if (el.__map) return;
    var o = CARTES[el.dataset.map]; if (!o) return;
    var m = L.map(el, { zoomControl: true, attributionControl: false, scrollWheelZoom: false, tap: true });
    el.__map = m;
    L.tileLayer(OSM_TILES, { maxZoom: 19, minZoom: 5, referrerPolicy: 'strict-origin-when-cross-origin', crossOrigin: false }).addTo(m);
    m.on('focus click', function () { m.scrollWheelZoom.enable(); });
    m.on('mouseout blur', function () { m.scrollWheelZoom.disable(); });
    (o.halos || []).forEach(function (h) { L.circle(h.ll, { radius: h.m, color: h.color, weight: 0, fillOpacity: 0.18, interactive: false }).addTo(m); });
    var pts = [];
    o.points.forEach(function (p) {
      var c = L.circleMarker(p.ll, { radius: p.approx ? 6 : 7, color: p.stroke || '#fff', weight: 1.5, fillColor: p.color, fillOpacity: 0.95, dashArray: p.approx ? '2 2' : null });
      c.bindTooltip(esc(p.title), { direction: 'top', offset: [0, -6] });
      if (p.action) c.on('click', function () { var f = A[p.action]; if (!f) return; f(p.id); if (MODE === 'local') saveLocal(); render(); });
      c.addTo(m); pts.push(p.ll);
    });
    (o.marks || []).forEach(function (k) {
      L.marker(k.ll, { icon: L.divIcon({ className: 'osm-mark', html: '<span style="background:' + k.color + '">' + esc(k.label) + '</span>', iconSize: [22, 22], iconAnchor: [11, 11] }), keyboard: false })
        .bindTooltip(esc(k.title), { direction: 'top', offset: [0, -10] }).addTo(m);
    });
    var vk = o.key + '|' + (o.filtre || ''), v = CARTES_VUES[vk];
    if (v) m.setView(v.c, v.z);
    else if (pts.length) m.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 14 });
    else m.setView([7.54, -5.55], 6); // Côte d'Ivoire
    m.on('moveend zoomend', function () { CARTES_VUES[vk] = { c: m.getCenter(), z: m.getZoom() }; });
    setTimeout(function () { m.invalidateSize(); }, 50);
  });
}
