/* ============ BBL ENERGY — SYNCHRONISATION DES NAVIGATEURS PAR DIFFÉRENCES (v7.1) ============
   Vue complète : l'état visible par l'utilisateur (E.viewFor) + « idx » : pour chaque grande collection, [clé, rang] de chaque ligne.
   Différence : depuis la version du navigateur, seules les lignes ajoutées / modifiées / supprimées des grandes collections
   (filtrées par les règles du profil, E.viewParts) et la valeur entière des documents et petites collections modifiés.
   Le serveur renvoie la vue complète quand :
     - la version du navigateur est trop ancienne (journal en mémoire limité, ou serveur redémarré) ;
     - une opération a remplacé tout l'état (restauration, migration) ou modifié son organisation ;
     - le périmètre de l'utilisateur a changé (« scope » : rattachement, nouveau PDV, portefeuille…).
   Format : { v, from, delta: { colls: { coll: { up: [[clé, rang, ligne]], del: [clé] } | { all: [[clé, rang, ligne]] } }, docs: { clé: valeur }, gone: [clé] } }
*/
'use strict';
const crypto = require('node:crypto');

/* parties de la vue calculées les unes à partir des autres (fiches des structures et des personnes, portefeuilles, module visibilité :
   ex. un destinataire de dotation ajouté à la liste des personnes visibles) : si l'une change, toutes sont renvoyées entières.
   Les autres parties ne dépendent que d'elles-mêmes et du périmètre (« scope »). */
const SMALL = new Set(['orgs', 'users', 'portfolios', 'vis']);

function createSync(store, E, opts) {
  const MAX = (opts && opts.maxLog) || 2000; // versions gardées en mémoire
  const version = opts.version;
  const log = [];
  const hash = s => crypto.createHash('sha1').update(s).digest('base64url').slice(0, 16);

  /* ---------- journal des changements par version ---------- */
  function record(v, ch) {
    if (ch.full || ch.layout) return recordFull(v);
    const e = { v, colls: new Map(), docs: new Set(Object.keys(ch.docs)) };
    const get = c => { let x = e.colls.get(c); if (!x) { x = { keys: new Set(), fresh: new Set(), all: false }; e.colls.set(c, x); } return x; };
    Object.keys(ch.replace).forEach(c => { get(c).all = true; });
    ch.deletes.forEach(d => get(d.coll).keys.add(d.k));
    ch.upserts.forEach(u => { const x = get(u.coll); x.keys.add(u.k); if (u.fresh) x.fresh.add(u.k); });
    push(e);
  }
  function recordFull(v) { push({ v, full: true }); }
  function push(e) { log.push(e); if (log.length > MAX) log.splice(0, log.length - MAX); }

  const isColl = key => store.layout.some(l => l.key === key && l.kind === 'coll');
  const idxOf = rows => rows.map(o => [store.keyOf(o), store.ordOf(o)]);

  /* ---------- vue complète (identique à E.viewFor, vérifié par les tests) ---------- */
  function buildView(a) {
    const st = store.root, idx = {}, lim = {};
    const p = E.viewParts(st, a, true), v = p.v, R = p.R;
    if (!R) { for (const l of store.layout) if (l.kind === 'coll') idx[l.key] = idxOf(st[l.key]); return { state: st, idx, scope: '', lim }; }
    const out = Object.assign({}, v);
    for (const c of Object.keys(R.colls)) { const rule = R.colls[c], rows = E.ruleSrc(rule, st[c]); out[c] = rule.m ? rows.map(rule.m) : rows; idx[c] = idxOf(rows); if (rule.tail) lim[c] = rule.tail; }
    if (R.pass) for (const l of store.layout) if (l.kind === 'coll' && !R.colls[l.key]) idx[l.key] = idxOf(st[l.key]);
    return { state: out, idx, scope: hash(R.sig), lim };
  }
  let mgrCache = { v: -1 };
  function fullJSON(a) {
    const V = version();
    if (a.role === 'manager' && mgrCache.v === V) return mgrCache.json;
    const b = buildView(a);
    const json = '{"v":' + V + ',"state":' + JSON.stringify(b.state) + ',"idx":' + JSON.stringify(b.idx) + ',"scope":' + JSON.stringify(b.scope) + ',"lim":' + JSON.stringify(b.lim) + '}';
    if (a.role === 'manager') mgrCache = { v: V, json };
    return json;
  }

  /* ---------- différence depuis une version ; null = renvoyer la vue complète ---------- */
  function delta(since, a, scope) {
    const V = version(); since = +since;
    if (!Number.isInteger(since) || since <= 0 || since >= V) return null;
    const i0 = log.findIndex(e => e.v === since + 1); if (i0 < 0) return null;
    const entries = log.slice(i0); if (entries[entries.length - 1].v !== V) return null;
    if (entries.some(e => e.full)) return null;
    const st = store.root;
    const p = a.role === 'manager' ? { v: st, R: null } : E.viewParts(st, a, true), R = p.R, light = p.v;
    if (R && hash(R.sig) !== scope) return null;
    const colls = new Map(), keys = new Set();
    for (const e of entries) {
      e.docs.forEach(d => keys.add(d));
      for (const [c, x] of e.colls) { let m = colls.get(c); if (!m) { m = { keys: new Set(), fresh: new Set(), all: false }; colls.set(c, m); } if (x.all) m.all = true; x.keys.forEach(k => m.keys.add(k)); x.fresh.forEach(k => m.fresh.add(k)); }
    }
    const out = { colls: {}, docs: {}, gone: [] }, whole = new Set();
    const ALL = { f: () => true };
    for (const [c, x] of colls) {
      // règle du profil ; profils à vue nationale (manager, DG, DAF…) : collections sans règle transmises telles quelles ; sinon partie calculée de la vue
      const rule = !R ? ALL : R.colls[c] || (R.pass ? ALL : null);
      if (!rule) { whole.add(c); continue; }
      const line = o => [store.keyOf(o), store.ordOf(o), rule.m ? rule.m(o) : o];
      if (x.all || !isColl(c)) { out.colls[c] = { all: E.ruleSrc(rule, st[c]).map(line) }; continue; }
      const up = [], del = [];
      // ligne invisible pour ce profil : à retirer du navigateur, sauf si elle a été créée depuis sa version (il ne l'a jamais reçue)
      for (const k of x.keys) { const o = store.rowByKey(c, k); if (o && rule.f(o)) up.push(line(o)); else if (!x.fresh.has(k)) del.push(k); }
      up.sort((q, r) => q[1] - r[1]);
      // n dernières lignes seulement (ex. grand livre) : les ajouts sont absorbés par le navigateur (il ne garde que les n dernières) ;
      // une ligne retirée fait rentrer une ligne plus ancienne qu'il n'a pas → collection entière (rare : le grand livre ne fait que s'allonger)
      if (rule.tail && del.length && E.ruleSrc(rule, st[c]).length >= rule.tail) { out.colls[c] = { all: E.ruleSrc(rule, st[c]).map(line) }; continue; }
      if (up.length || del.length) out.colls[c] = { up, del }; // rien de visible pour ce profil : rien à envoyer
    }
    for (const k of keys) whole.add(k);
    if (R && !R.pass && [...whole].some(k => SMALL.has(k))) for (const k of SMALL) if (!R.colls[k] && k in light) whole.add(k);
    for (const k of whole) {
      const src = R ? light : st;
      if (Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined) out.docs[k] = src[k]; else if (!R || R.pass) out.gone.push(k);
    }
    if (!out.gone.length) delete out.gone;
    return { v: V, from: since, delta: out };
  }
  const deltaJSON = (since, a, scope) => { const d = delta(since, a, scope); return d ? JSON.stringify(d) : null; };

  return { record, recordFull, buildView, fullJSON, delta, deltaJSON, get logSize() { return log.length; } };
}

module.exports = { createSync, SMALL };
