/**
 * @file atelier/model-sheet-store.js
 * @description How the rows of an editable grid (model-sheet.js) reach the app's data model and come back.
 *
 *   ONE WRONG CELL HOLDS BACK ITS OWN ROW ONLY. A row that the model or the store refuses stays on the screen as the
 *   person wrote it, marked at the cell with the reason, and the others are stored. It is tried again when it changes.
 *   THE PERSON'S CHANGE STAYS OVER WHAT COMES FROM ELSEWHERE. `base` is what the store had last and `want` what the grid
 *   shows, so the difference is what is not stored yet. Records that are read again bring in other people's
 *   changes, and the difference is laid over them (carried()).
 *   UNDO IS A CHANGE TOO: it is stored like any other, and a deleted record comes back with its own id.
 * @structure recordRows(conf) · lineRows(conf) — where the rows are · keeper(from, on) — what is stored and what waits · reasonOf(e)
 * @usage import { recordRows, keeper } from './model-sheet-store.js'; const keep = keeper(recordRows({ from: model.item }), { … }); keep.change(rows);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { ts } from './sheet-grid-i18n.js';
import { byId, carried, isBlank, isObject, same } from './sheet-grid-values.js';

/**
 * What a store hears of a row that was stored or refused. `away` is a row that was to be deleted.
 * @typedef {{ kept: (row: any, away?: boolean) => void, refused: (row: any, why: any, away?: boolean) => void, all: (rows: any[]) => void }} Say
 */
/**
 * Where the rows are.
 * @typedef {{ source: any, raw: Record<string, any>, order: boolean, read: () => any[]|null, rows: (stored: any[], shown: any[]) => any[],
 *   check: (row: any) => any, locked: (row: any) => boolean, mayRemove: (row: any) => boolean,
 *   store: (base: any[], rows: any[], held: (row: any) => boolean, say: Say) => Promise<void> }} RowSource
 */

/** A value as it goes to the store: an empty cell is null, and so is an empty language. @param {any} v */
function tidy(v) {
  if (!isObject(v)) return isBlank(v) ? null : v;
  const names = Object.keys(v);
  return names.length ? Object.fromEntries(names.map(function (k) { return [k, v[k] === '' ? null : v[k]]; })) : null;
}

/** A reason that says something to a person. @param {any} e @returns {string} */
export const reasonOf = (e) => (e && e.message ? String(e.message) : ts('failed'));

/** @param {any} a @param {any} b */
const equal = (a, b) => same(a, b) || (isBlank(a) && isBlank(b));

/** The rows are the records of the kind. @param {any} conf @returns {RowSource} */
export function recordRows(conf) {
  const col = conf.from;
  /** What a row may write: a text that is put together from other fields is not one of them. @param {string} n */
  const own = (n) => n === 'workspace' || (!!col.fields[n] && !col.fields[n].of);
  return {
    source: col,
    raw: col.raw.fields,
    order: false,
    read: function () { return col.items({ where: conf.where, sort: conf.sort }); },
    // The rows keep the places they have on the screen: a new value does not take a row away from the person's hands.
    rows: function (stored, shown) {
      const at = new Map(shown.map(function (r, i) { return [String(r.id), i]; }));
      const spot = function (/** @type {any} */ r) { const i = at.get(String(r.id)); return i === undefined ? shown.length : i; };
      return stored.slice().sort(function (a, b) { return spot(a) - spot(b); });
    },
    check: function (row) { return col.check(row); },
    locked: function (row) { return !!col.get(row.id) && !col.owns(row); },
    mayRemove: function (row) { return !col.mayRemove || !col.get(row.id) || col.mayRemove(row); },
    store: function (base, rows, held, say) {
      const was = byId(base), now = byId(rows);
      return col.together(async function () {
        for (const row of rows) {
          const old = was.get(String(row.id));
          if (old === row || held(row)) continue;
          const names = Object.keys(Object.assign({}, old, row)).filter(function (n) { return own(n) && !(old && equal(old[n], row[n])); });
          try {
            if (names.length) await col.save(Object.assign({ id: row.id }, Object.fromEntries(names.map(function (n) { return [n, tidy(row[n])]; }))));
            say.kept(row);
          } catch (e) { say.refused(row, e); }
        }
        for (const old of base) {
          if (now.has(String(old.id))) continue;
          try { await col.removeUnused(old); say.kept(old, true); } catch (e) { say.refused(old, e, true); }
        }
      });
    },
  };
}

/** The rows are the lines inside one record, which are stored together. @param {any} conf @returns {RowSource} */
export function lineRows(conf) {
  const col = conf.from, list = conf.list, id = conf.id;
  const inner = col.inner(list);
  const bare = col.fields[list].ids === false;
  /** For lines that are stored without an id: a line is known by its place. @type {any[]} */
  let known = [];
  return {
    source: inner,
    raw: col.raw.fields[list].fields,
    order: true,
    read: function () { const rec = col.get(id); return rec ? rec[list] || [] : null; },
    rows: function (stored) {
      if (bare) known = stored.map(function (l, i) { return Object.assign({}, l, { id: known[i] ? known[i].id : 'line' + i }); });
      return bare ? known : stored;
    },
    check: function (row) { return inner.check(row); },
    locked: function () { return false; },
    mayRemove: function () { return true; },
    store: async function (base, rows, held, say) {
      const was = byId(base);
      const wrong = new Set(rows.filter(function (r) {
        if (was.get(String(r.id)) === r) return false;
        if (held(r)) return true;
        const why = inner.check(r);
        if (why) say.refused(r, why);
        return !!why;
      }));
      // A line that is wrong is stored as it was before, and a new one waits.
      const send = rows.map(function (r) { return wrong.has(r) ? was.get(String(r.id)) : r; }).filter(Boolean);
      if (send.length === base.length && send.every(function (r, i) { return r === base[i]; })) return;
      const lines = send.map(function (r) {
        const line = Object.fromEntries(Object.keys(r).map(function (n) { return [n, inner.fields[n] ? tidy(r[n]) : r[n]]; }));
        if (bare) delete line.id;
        return line;
      });
      try { await col.save({ id: id, [list]: lines }); } catch (e) {
        const at = String((e && /** @type {any} */ (e).field) || '').split('.');
        const row = at[0] === list ? send[Number(at[1])] : null;
        // A line that was right before is wrong beside the new ones, and nothing says which one to hold back.
        if (!row || was.get(String(row.id)) === row) throw e;
        say.refused(row, { field: at[2], message: reasonOf(e) });
        return;
      }
      if (bare) known = send;
      say.all(send);
    },
  };
}

/**
 * What is stored and what waits, of one source of rows.
 * @param {RowSource} from
 * @param {{ show: (rows: any[]) => void, refused: (row: any, why: any) => void, stays: (row: any, why: any) => void,
 *   state: (s: { running: boolean, waiting: number, trouble: string }) => void, stored: () => void }} on  `show` hears the rows as they are now,
 *   `stays` a row that could not be deleted, `state` what the person should know, and `stored` that nothing waits
 */
export function keeper(from, on) {
  /** @type {any[]} */
  let base = [];
  /** @type {any[]} */
  let want = [];
  /** The rows that were refused, as they were then. @type {Map<string, any>} */
  let refused = new Map();
  /** New rows with nothing in them yet, which are not tried before the person writes into them. @type {Map<string, any>} */
  let quiet = new Map();
  /** @type {Promise<void>|null} */
  let running = null;
  let trouble = '';

  const heldIn = function (/** @type {Map<string, any>} */ map, /** @type {any} */ row) { const was = map.get(String(row.id)); return was !== undefined && same(was, row); };
  const held = function (/** @type {any} */ row) { return heldIn(refused, row) || heldIn(quiet, row); };
  const open = function () { const was = byId(base); return want.filter(function (r) { return was.get(String(r.id)) !== r && !heldIn(quiet, r); }); };
  const order = function (/** @type {any[]} */ list, /** @type {Map<string, any>} */ other) { return list.map(function (r) { return String(r.id); }).filter(function (id) { return other.has(id); }).join('\n'); };
  /** Whether rows were deleted, or put in another order. */
  const reshaped = function () {
    const now = byId(want);
    return base.some(function (r) { return !now.has(String(r.id)); }) || (from.order && order(base, now) !== order(want, byId(base)));
  };
  const tell = function () { on.state({ running: !!running, waiting: open().length, trouble: trouble }); };

  /** What the store has now, with this person's unsaved changes over it. */
  function take() {
    const stored = from.read();
    if (!stored) return false;
    const next = from.rows(stored, want);
    const shown = byId(want);
    // A row that says the same as before stays the same object, so nothing of it is drawn or stored again.
    want = carried(next, base, want).map(function (r) { const was = shown.get(String(r.id)); return was && same(was, r) ? was : r; });
    const now = byId(want);
    base = next.map(function (r) { const w = now.get(String(r.id)); return w && same(w, r) ? w : r; });
    on.show(want);
    return true;
  }

  /** @type {Say} */
  const say = {
    kept: function (row, away) {
      const id = String(row.id);
      const others = base.filter(function (r) { return String(r.id) !== id; });
      refused.delete(id);
      if (away) base = others;
      else base = others.length === base.length ? base.concat(row) : base.map(function (r) { return String(r.id) === id ? row : r; });
    },
    refused: function (row, why, away) {
      if (away) {
        // The record is still there, so it stands among the rows again.
        want = carried(want, base.filter(function (r) { return r !== row; }), base);
        on.show(want);
        on.stays(row, why);
        return;
      }
      refused.set(String(row.id), row);
      on.refused(row, why);
    },
    all: function (rows) { base = rows; rows.forEach(function (r) { if (!heldIn(refused, r)) refused.delete(String(r.id)); }); },
  };

  async function run() {
    do {
      try { await from.store(base, want, held, say); } catch (e) {
        console.error('aimeat-atelier: the rows of the grid were not saved', e);
        trouble = reasonOf(e);
        break;
      }
    } while (take() && (open().some(function (r) { return !held(r); }) || reshaped()));
  }
  function store() {
    if (running) return running;
    trouble = '';
    running = run().finally(function () {
      running = null;
      tell();
      if (!open().length && !trouble) on.stored();
    });
    tell();
    return running;
  }

  return {
    /** The rows as the store has them, to begin with. */
    start: function () { base = from.rows(from.read() || [], []); want = base; return want; },
    take: function () { if (!running) take(); },
    /** The rows after a change of the person. @param {any[]} rows @param {string[]} [added]  the rows that were only added */
    change: function (rows, added) {
      want = rows;
      const was = byId(base);
      rows.forEach(function (r) { if (added && added.indexOf(r.id) >= 0 && !was.has(String(r.id)) && from.check(r)) quiet.set(String(r.id), r); });
      store();
    },
    retry: function () { refused = new Map(); store(); },
    waiting: function () { return open().length; },
    done: async function () { if (running || open().length || reshaped()) await store(); return !open().length && !reshaped(); },
  };
}
