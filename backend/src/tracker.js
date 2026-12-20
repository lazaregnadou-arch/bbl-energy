/* ============ BBL ENERGY — SUIVI DES MODIFICATIONS DE L'ÉTAT MÉTIER (v7.1) ============
   Le moteur (shared/engine.js) modifie l'état en mémoire. Au lieu de copier tout l'état avant chaque
   opération (coûteux quand les données grossissent), le serveur fait travailler le moteur sur un
   « proxy » qui :
     - note, au premier changement de chaque objet, sa valeur d'origine (journal d'annulation) ;
     - note QUELLES lignes ont changé (ventes, mouvements, documents…) pour n'écrire qu'elles en base.
   En cas d'erreur, rollback() remet l'état exactement comme avant ; sinon commit() renvoie le
   jeu de changements à enregistrer dans PostgreSQL.

   Organisation de l'état :
     - « collections » : tableaux d'objets au premier niveau (sales, moves, ledger…) → 1 ligne par élément ;
     - « documents »   : tout le reste (stock, params, products, targets…) → 1 ligne par clé.
*/
'use strict';

/* tableaux de premier niveau stockés d'un seul bloc (petits, ou éléments non objets) */
const DOC_ARRAYS = new Set(['products', 'photoHashes']);
const isObj = v => v !== null && typeof v === 'object';
const isIndex = p => typeof p === 'string' && /^(0|[1-9]\d*)$/.test(p);

function createStore() {
  const KEYS = new WeakMap();   // objet ligne → clé (bigint en base, Number ici)
  const ORDS = new WeakMap();   // objet ligne → ordre (float)
  const BYKEY = new Map();      // collection → Map(clé → objet ligne) : retrouver une ligne modifiée (envoi des différences)
  const index = (coll, arr) => { const m = new Map(); for (const o of arr) if (isObj(o) && KEYS.has(o)) m.set(KEYS.get(o), o); BYKEY.set(coll, m); };
  let nextKey = 1;
  let root = null;              // état brut (jamais un proxy)
  let layout = [];              // [{ key, kind: 'coll' | 'doc' }] dans l'ordre des clés de l'état

  /* ---------- classement des clés de premier niveau ---------- */
  const kindOf = (key, value) => (Array.isArray(value) && !DOC_ARRAYS.has(key) && value.every(isObj)) ? 'coll' : 'doc';
  function computeLayout(st) { return Object.keys(st).map(k => ({ key: k, kind: kindOf(k, st[k]) })); }
  const layoutKind = key => { const l = layout.find(x => x.key === key); return l ? l.kind : null; };

  /* ---------- chargement depuis la base ---------- */
  function load(lay, docs, rows) {
    // lay : [{key, kind}] ; docs : Map key → valeur ; rows : [{coll, k, ord, data}] triées par coll, ord
    const st = {}; layout = lay.slice(); nextKey = 1;
    const byColl = new Map(); lay.forEach(l => { if (l.kind === 'coll') byColl.set(l.key, []); });
    for (const r of rows) {
      let arr = byColl.get(r.coll); if (!arr) { arr = []; byColl.set(r.coll, arr); layout.push({ key: r.coll, kind: 'coll' }); }
      const o = r.data; KEYS.set(o, r.k); ORDS.set(o, r.ord); arr.push(o); if (r.k >= nextKey) nextKey = r.k + 1;
    }
    for (const l of layout) st[l.key] = l.kind === 'coll' ? byColl.get(l.key) : docs.get(l.key);
    BYKEY.clear(); for (const [c, arr] of byColl) index(c, arr);
    root = st; return st;
  }
  /* état complet remplacé (initialisation, restauration) : tout est à réécrire */
  function adopt(st) {
    root = st; layout = computeLayout(st);
    const colls = {}; const docs = {};
    for (const l of layout) {
      if (l.kind === 'coll') colls[l.key] = st[l.key].map((o, i) => { const k = nextKey++; KEYS.set(o, k); ORDS.set(o, i + 1); return { k, ord: i + 1, data: o }; });
      else docs[l.key] = st[l.key];
    }
    BYKEY.clear(); for (const l of layout) if (l.kind === 'coll') index(l.key, st[l.key]);
    return { full: true, layout: layout.slice(), colls, docs };
  }
  const setNextKey = n => { if (n > nextKey) nextKey = n; };

  /* ---------- transaction ---------- */
  let tx = null;
  function begin() {
    if (tx) throw new Error('Transaction déjà ouverte');
    tx = { undo: [], touched: new Set(), rows: new Map(), colls: new Map(), rootKeys: new Set(), docs: new Set(), layoutChanged: false, proxies: new WeakMap() };
    return wrap(root, { t: 'root', id: 'root' });
  }
  function saveForUndo(target) {
    if (tx.touched.has(target)) return;
    tx.touched.add(target);
    if (Array.isArray(target)) { const orig = target.slice(); tx.undo.push({ target, orig, run: () => { target.length = 0; for (const x of orig) target.push(x); } }); }
    else { const orig = Object.assign({}, target); tx.undo.push({ target, orig, run: () => { for (const k of Object.keys(target)) delete target[k]; Object.assign(target, orig); } }); }
  }
  /* point de sauvegarde à l'intérieur d'une opération (validation groupée : un élément en échec n'annule pas les autres) */
  const savepoint = () => tx.undo.length;
  function rollbackTo(sp) { while (tx.undo.length > sp) { const u = tx.undo.pop(); u.run(); tx.touched.delete(u.target); } }
  function rollback() { if (!tx) return; rollbackTo(0); if (tx.layoutChanged) layout = computeLayout(root); tx = null; }

  /* ---------- proxy ---------- */
  const RAW = Symbol('bbl.raw');
  const unwrap = v => (isObj(v) && v[RAW]) || v;
  /* une valeur écrite dans l'état ne doit jamais contenir de proxy (ex. { sale: s } où s vient de S.sales) */
  function unwrapDeep(v, seen) {
    if (!isObj(v)) return v; const raw = v[RAW]; if (raw) return raw;
    seen = seen || new Set(); if (seen.has(v)) return v; seen.add(v);
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = unwrapDeep(v[i], seen); }
    else for (const k of Object.keys(v)) v[k] = unwrapDeep(v[k], seen);
    return v;
  }
  function childCtx(ctx, target, prop, value) {
    if (ctx.t === 'root') { if (Array.isArray(value) && layoutKind(prop) !== 'doc' && !DOC_ARRAYS.has(prop)) return { t: 'coll', id: 'c:' + prop, coll: prop }; return { t: 'doc', id: 'd:' + prop, key: prop }; }
    if (ctx.t === 'coll') { if (isIndex(prop)) return { t: 'row', id: 'r:' + ctx.coll, coll: ctx.coll, row: value }; return ctx; }
    return ctx; // à l'intérieur d'une ligne ou d'un document : même contexte
  }
  function wrap(target, ctx) {
    // un même objet atteint par deux chemins différents reçoit deux proxys (l'attribution des changements reste juste)
    let m = tx.proxies.get(target); if (!m) { m = new Map(); tx.proxies.set(target, m); }
    const cacheKey = ctx.t === 'row' ? ctx.row : ctx.id; // même objet + même chemin → même proxy (indexOf, ===)
    let p = m.get(cacheKey); if (p) return p;
    p = new Proxy(target, handler(ctx)); m.set(cacheKey, p); return p;
  }
  function markDirty(ctx, target, prop, oldValue, newValue) {
    if (ctx.t === 'root') { tx.rootKeys.add(prop); tx.layoutChanged = true; } // clé de premier niveau remplacée, ajoutée ou supprimée (rare)
    else if (ctx.t === 'doc') tx.docs.add(ctx.key);
    else if (ctx.t === 'coll') { if (!tx.colls.has(ctx.coll)) tx.colls.set(ctx.coll, tx.undo.find(u => u.target === target).orig); }
    else if (ctx.t === 'row') { let s = tx.rows.get(ctx.coll); if (!s) { s = new Set(); tx.rows.set(ctx.coll, s); } s.add(ctx.row); }
  }
  function handler(ctx) {
    return {
      get(target, prop) {
        if (prop === RAW) return target;
        const v = target[prop];
        if (!isObj(v) || typeof prop === 'symbol') return v;
        return wrap(v, childCtx(ctx, target, prop, v));
      },
      set(target, prop, value) {
        value = unwrapDeep(value);
        const old = target[prop];
        if (Object.is(old, value) && (prop in target)) return true; // ex. S.ledger = S.ledger || [] : aucun changement
        if (!tx) { target[prop] = value; return true; }
        saveForUndo(target); target[prop] = value; markDirty(ctx, target, prop, old, value); return true;
      },
      deleteProperty(target, prop) {
        if (!(prop in target)) return true;
        if (!tx) { delete target[prop]; return true; }
        saveForUndo(target); const old = target[prop]; delete target[prop]; markDirty(ctx, target, prop, old, undefined); return true;
      },
      defineProperty(target, prop, desc) {
        if (!tx) return Reflect.defineProperty(target, prop, desc);
        saveForUndo(target); const old = target[prop]; const ok = Reflect.defineProperty(target, prop, desc); markDirty(ctx, target, prop, old, target[prop]); return ok;
      }
    };
  }

  /* ---------- validation : calcul du jeu de changements ---------- */
  function commit() {
    const t = tx; tx = null;
    if (t.layoutChanged) layout = computeLayout(root);
    const out = { full: false, layout: t.layoutChanged ? layout.slice() : null, upserts: [], deletes: [], replace: {}, docs: {} };
    // collections remplacées entièrement (S.x = nouveau tableau) ou contenant des éléments non objets
    const fullColl = coll => {
      const arr = root[coll]; if (!Array.isArray(arr)) return;
      out.replace[coll] = arr.map((o, i) => { const k = nextKey++; if (isObj(o)) { KEYS.set(o, k); ORDS.set(o, i + 1); } return { k, ord: i + 1, data: o }; });
    };
    const handled = new Set();
    for (const key of t.rootKeys) {
      handled.add(key);
      if (!Object.prototype.hasOwnProperty.call(root, key)) { out.replace[key] = []; out.docs[key] = undefined; continue; } // clé supprimée
      if (layoutKind(key) === 'coll') { fullColl(key); out.docs[key] = undefined; } else { out.replace[key] = []; out.docs[key] = root[key]; }
    }
    // collections dont la composition a changé (push, unshift, splice, length…)
    for (const [coll, orig] of t.colls) {
      if (handled.has(coll)) continue; handled.add(coll);
      const arr = root[coll]; if (!Array.isArray(arr) || !arr.every(isObj)) { fullColl(coll); continue; }
      const cur = new Set(arr);
      for (const o of orig) if (!cur.has(o) && KEYS.has(o)) out.deletes.push({ coll, k: KEYS.get(o) });
      // ordre : les éléments existants gardent leur rang ; les nouveaux s'intercalent entre leurs voisins
      let ordered = true, last = -Infinity;
      for (const o of arr) { if (origHas(orig, o)) { const r = ORDS.get(o); if (!(r > last)) { ordered = false; break; } last = r; } }
      if (!ordered) { // ordre modifié (rare) : renumérotation complète
        arr.forEach((o, i) => { const fresh = !KEYS.has(o); if (fresh) KEYS.set(o, nextKey++); ORDS.set(o, i + 1); out.upserts.push({ coll, k: KEYS.get(o), ord: i + 1, data: o, fresh }); });
        continue;
      }
      for (let i = 0; i < arr.length; i++) {
        const o = arr[i]; if (KEYS.has(o) && ORDS.has(o) && origHas(orig, o)) continue;
        let prev = null, next = null;
        for (let j = i - 1; j >= 0; j--) if (ORDS.has(arr[j]) && KEYS.has(arr[j])) { prev = ORDS.get(arr[j]); break; }
        for (let j = i + 1; j < arr.length; j++) if (ORDS.has(arr[j]) && KEYS.has(arr[j]) && origHas(orig, arr[j])) { next = ORDS.get(arr[j]); break; }
        const ord = prev === null && next === null ? i + 1 : prev === null ? next - 1 : next === null ? prev + 1 : (prev + next) / 2;
        const fresh = !KEYS.has(o); if (fresh) KEYS.set(o, nextKey++); ORDS.set(o, ord);
        out.upserts.push({ coll, k: KEYS.get(o), ord, data: o, fresh }); // fresh : ligne créée par cette opération
      }
    }
    // lignes modifiées sur place
    const seenUp = new Set(out.upserts.map(u => u.coll + '|' + u.k));
    for (const [coll, set] of t.rows) {
      if (out.replace[coll] || t.rootKeys.has(coll)) continue;
      const members = t.colls.has(coll) ? new Set(root[coll]) : null;
      for (const o of set) {
        if (members && !members.has(o)) continue; // ligne retirée entre-temps
        if (!KEYS.has(o)) continue;
        const id = coll + '|' + KEYS.get(o); if (seenUp.has(id)) continue; seenUp.add(id);
        out.upserts.push({ coll, k: KEYS.get(o), ord: ORDS.get(o), data: o });
      }
    }
    for (const key of t.docs) if (!t.rootKeys.has(key)) out.docs[key] = Object.prototype.hasOwnProperty.call(root, key) ? root[key] : undefined;
    // index clé → ligne
    for (const c of Object.keys(out.replace)) { if (Array.isArray(root[c])) index(c, root[c]); else BYKEY.delete(c); }
    for (const d of out.deletes) { const m = BYKEY.get(d.coll); if (m) m.delete(d.k); }
    for (const u of out.upserts) { let m = BYKEY.get(u.coll); if (!m) { m = new Map(); BYKEY.set(u.coll, m); } m.set(u.k, u.data); }
    return out;
  }
  // appartenance à l'état d'origine (Set construit à la demande)
  const origSets = new WeakMap();
  function origHas(orig, o) { let s = origSets.get(orig); if (!s) { s = new Set(orig); origSets.set(orig, s); } return s.has(o); }

  const rowByKey = (coll, k) => { const m = BYKEY.get(coll); return m ? m.get(k) : undefined; };
  const keyOf = o => KEYS.get(o), ordOf = o => ORDS.get(o);
  return { rowByKey, keyOf, ordOf, load, adopt, begin, commit, rollback, savepoint, rollbackTo, setNextKey, unwrap, get root() { return root; }, get nextKey() { return nextKey; }, get layout() { return layout.slice(); }, get inTx() { return !!tx; } };
}

module.exports = { createStore, DOC_ARRAYS };
