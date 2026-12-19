/* ============ BBL ENERGY — SYNCHRONISATION DES NAVIGATEURS PAR DIFFÉRENCES (v7.1) ============
   Vue complète : l'état visible par l'utilisateur + « idx » : pour chaque collection, [clé, rang] de chaque ligne.
   Différence : depuis la version du navigateur, seules les lignes ajoutées / modifiées / supprimées (filtrées par les
   droits de l'utilisateur) et les documents modifiés. Le serveur renvoie la vue complète quand :
     - la version du navigateur est trop ancienne (journal en mémoire limité, ou serveur redémarré) ;
     - une opération a remplacé tout l'état (restauration, migration) ou une collection entière ;
     - le périmètre de l'utilisateur a changé (« scope » : rattachement, nouveau PDV, nouvel utilisateur…).
   Format d'une différence : { v, from, delta: { colls: { coll: { up: [[clé, rang, ligne]], del: [clé] } | { all: [[clé, rang, ligne]] } }, docs: { clé: valeur } } }
*/
'use strict';
const crypto = require('node:crypto');

function createSync(store, E, opts) {
  const MAX = (opts && opts.maxLog) || 2000; // versions gardées en mémoire
  const version = opts.version;
  let log = [];
  const hash = s => crypto.createHash('sha1').update(s).digest('base64url').slice(0, 16);

  /* ---------- journal des changements par version ---------- */
  function record(v, ch) {
    if (ch.full || ch.layout) return recordFull(v);
    const e = { v, colls: new Map(), docs: new Set(Object.keys(ch.docs)) };
    const get = c => { let x = e.colls.get(c); if (!x) { x = { keys: new Set(), all: false }; e.colls.set(c, x); } return x; };
    Object.keys(ch.replace).forEach(c => { get(c).all = true; });
    ch.deletes.forEach(d => get(d.coll).keys.add(d.k));
    ch.upserts.forEach(u => get(u.coll).keys.add(u.k));
    push(e);
  }
  function recordFull(v) { push({ v, full: true }); }
  function push(e) { log.push(e); if (log.length > MAX) log.splice(0, log.length - MAX); }

  /* ---------- vue complète ---------- */
  const idxOf = rows => rows.map(o => [store.keyOf(o), store.ordOf(o)]);
  function rowsFor(rule, arr) {
    let rows = []; for (const o of arr || []) if (rule.f(o)) rows.push(o);
    if (rule.tail && rows.length > rule.tail) rows = rows.slice(rows.length - rule.tail);
    return rows;
  }
  /* même résultat que E.viewFor (vérifié par les tests), avec les clés et rangs des lignes */
  function buildView(a) {
    const st = store.root;
    if (a.role === 'manager') {
      const idx = {}; for (const l of store.layout) if (l.kind === 'coll') idx[l.key] = idxOf(st[l.key]);
      return { state: st, idx, scope: '', lim: {} };
    }
    const R = E.viewRules(st, a); const v = R.blank, idx = {}, lim = {};
    for (const key of Object.keys(v)) {
      const rule = R.colls[key];
      if (rule) { const rows = rowsFor(rule, st[key]); v[key] = rule.m ? rows.map(rule.m) : rows; idx[key] = idxOf(rows); if (rule.tail) lim[key] = rule.tail; }
      else if (R.docs[key]) v[key] = R.docs[key](st);
      else if (Array.isArray(v[key])) idx[key] = [];
    }
    v.session = {}; v.role = a.role;
    return { state: v, idx, scope: hash(R.sig), lim };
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
    const R = a.role === 'manager' ? null : E.viewRules(store.root, a);
    if (R && hash(R.sig) !== scope) return null;
    const colls = new Map(), docs = new Set();
    for (const e of entries) {
      e.docs.forEach(d => docs.add(d));
      for (const [c, x] of e.colls) { let m = colls.get(c); if (!m) { m = { keys: new Set(), all: false }; colls.set(c, m); } if (x.all) m.all = true; x.keys.forEach(k => m.keys.add(k)); }
    }
    const st = store.root, out = { colls: {}, docs: {} };
    for (const [c, x] of colls) {
      const rule = R ? R.colls[c] : { f: () => true };
      if (!rule) continue; // collection jamais visible pour ce profil
      const line = o => [store.keyOf(o), store.ordOf(o), rule.m ? rule.m(o) : o];
      if (x.all) { out.colls[c] = { all: rowsFor(rule, st[c]).map(line) }; continue; }
      const up = [], del = [];
      for (const k of x.keys) { const o = store.rowByKey(c, k); if (o && rule.f(o)) up.push(line(o)); else del.push(k); }
      up.sort((p, q) => p[1] - q[1]);
      out.colls[c] = { up, del };
    }
    for (const key of docs) {
      if (R) { const fn = R.docs[key]; if (fn) out.docs[key] = fn(st); }
      else { if (st[key] === undefined) return null; out.docs[key] = st[key]; }
    }
    return { v: V, from: since, delta: out };
  }
  const deltaJSON = (since, a, scope) => { const d = delta(since, a, scope); return d ? JSON.stringify(d) : null; };

  return { record, recordFull, buildView, fullJSON, delta, deltaJSON, get logSize() { return log.length; } };
}

module.exports = { createSync };
