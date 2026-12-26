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
 *   THE ROWS ARE THE PERSON'S. When another person, or nobody, is signed in, what was not stored yet is not
 *   stored any more: the next save would be in the next person's name. The grid is then made anew (moved()). `left`
 *   hears of those rows while nobody is signed in, and never when somebody else is.
 *   THE ROWS ARE THE WORKSPACE'S TOO. The data model saves into the workspace that is open now, so when the person
 *   opens another one, the rest is not stored either, and `left` hears which rows those were. A renewed session makes
 *   the model find the workspace again, and a save waits until it has.
 * @structure recordRows(conf) · lineRows(conf) — where the rows are · keeper(from, on) — what is stored and what waits · reasonOf(e)
 * @usage import { recordRows, keeper } from './model-sheet-store.js'; const keep = keeper(recordRows({ from: model.item }), { … }); keep.change(rows);
 * @version-history
 *   v0.84.0 — 2026-12-27 — `left` hears of rows that a sign-out left unsaved. A grid that is made again while its save runs
 *     keeps its rows (security review portion 84).
 *   v0.84.0 — 2026-12-26 — Unsaved rows are not stored as the next person's, nor in another workspace (security review portion 84).
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { ts } from './sheet-grid-i18n.js';
import { byId, carried, isBlank, isObject, same } from './sheet-grid-values.js';
import { accountNow } from '../_core/account-change.js';
import { say as modelText } from '../data/model-fields.js';

/**
 * What a store hears of a row that was stored or refused. `away` is a row that was to be deleted.
 * @typedef {{ kept: (row: any, away?: boolean) => void, refused: (row: any, why: any, away?: boolean) => void, all: (rows: any[]) => void }} Say
 */
/**
 * Asked before each further save. `ready` waits until it is known which workspace is open, and `over` says whether the
 * rows are of another person or workspace than the one that is open.
 * @typedef {{ ready: () => Promise<void>, over: () => boolean }} Still
 */
/**
 * Where the rows are. `at` is the workspaces they are read from (none for a kind that is not a team's, or while that is
 * not known), `find` has the data model look for them, and `name` is what a row is called.
 * @typedef {{ source: any, raw: Record<string, any>, order: boolean, read: () => any[]|null, rows: (stored: any[], shown: any[]) => any[],
 *   at: () => string[], find: () => Promise<void>, name: (row: any) => string,
 *   check: (row: any) => any, locked: (row: any) => boolean, mayRemove: (row: any) => boolean,
 *   store: (base: any[], rows: any[], held: (row: any) => boolean, say: Say, still: Still) => Promise<void> }} RowSource
 */

/** The workspaces a collection is read from, as the data model knows them now. @param {any} col @returns {string[]} */
function workspacesOf(col) {
  if (col.raw.store !== 'team' || !col.store) return [];
  if (col.place && col.place.many) return col.workspaces.map(function (/** @type {any} */ w) { return w.orgId + '/' + w.wsId; });
  const at = col.store.files().workspaceRef;
  return at ? [at] : [];
}

/** Have the workspace of a collection found again. @param {any} col */
async function findAgain(col) {
  await col.load();
  // An app that keeps its own copy of the kind reads no workspace, so its records are there without one.
  if (!workspacesOf(col).length && col.state !== 'ready') throw new Error(modelText('notReady'));
}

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
    at: function () { return workspacesOf(col); },
    find: function () { return findAgain(col); },
    name: function (row) { return col.text(row, col.title); },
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
    store: function (base, rows, held, say, still) {
      const was = byId(base), now = byId(rows);
      return col.together(async function () {
        for (const row of rows) {
          const old = was.get(String(row.id));
          if (old === row || held(row)) continue;
          await still.ready();
          if (still.over()) return;
          const names = Object.keys(Object.assign({}, old, row)).filter(function (n) { return own(n) && !(old && equal(old[n], row[n])); });
          // The only workspace of the place is named, so a new record does not go to the one that is found next.
          const only = !old && !row.workspace && col.workspaces && col.workspaces.length === 1 ? { workspace: col.workspaces[0].wsId } : null;
          try {
            if (names.length) await col.save(Object.assign({ id: row.id }, only, Object.fromEntries(names.map(function (n) { return [n, tidy(row[n])]; }))));
            say.kept(row);
          } catch (e) { say.refused(row, e); }
        }
        for (const old of base) {
          if (now.has(String(old.id))) continue;
          await still.ready();
          if (still.over()) return;
          try {
            const gone = await col.removeUnused(old);
            // Null is "no such record", which says nothing of this one once another workspace is open.
            if (gone || !still.over()) say.kept(old, true);
          } catch (e) { say.refused(old, e, true); }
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
    at: function () { return workspacesOf(col); },
    find: function () { return findAgain(col); },
    name: function (row) { return inner.text(row, inner.title); },
    read: function () { const rec = col.get(id); return rec ? rec[list] || [] : null; },
    rows: function (stored) {
      if (bare) known = stored.map(function (l, i) { return Object.assign({}, l, { id: known[i] ? known[i].id : 'line' + i }); });
      return bare ? known : stored;
    },
    check: function (row) { return inner.check(row); },
    locked: function () { return false; },
    mayRemove: function () { return true; },
    store: async function (base, rows, held, say, still) {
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
      await still.ready();
      if (still.over()) return;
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
 *   state: (s: { running: boolean, waiting: number, trouble: string }) => void, stored: () => void,
 *   left: (rows: any[], why: 'person'|'workspace') => void, gone: () => boolean }} on  `show` hears the rows as they are now,
 *   `stays` a row that could not be deleted, `state` what the person should know, `stored` that nothing waits, and `left` the
 *   rows whose change was not stored when another workspace was opened or the session ended; `gone` answers whether the grid was taken away for good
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
  /** Whose rows these are. */
  let by = accountNow();
  /** The workspaces they are in. */
  let at = from.at();
  /** One more each time the rows of another person or workspace begin: a save that runs for the one before is over. */
  let turn = 0;
  /** The rows the last run has stored. @type {Set<any>} */
  let sent = new Set();
  /**
   * What the rows are not of any more: the 'person' who is signed in, the 'workspace' that is open, or '' when they are
   * of both. A guest who signs in keeps theirs.
   */
  const moved = function () {
    const who = accountNow();
    if (!by) by = who;
    if (by !== who) return 'person';
    const now = from.at();
    if (!at.length) at = now;
    return now.length && !at.every(function (w) { return now.indexOf(w) >= 0; }) ? 'workspace' : '';
  };
  const ready = async function () { if (at.length && !from.at().length && by === accountNow()) await from.find(); };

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

  /**
   * Tell which rows were not stored before another workspace was opened or the session ended, once the save that was
   * on its way is answered. The next person on the page hears nothing of them.
   * @param {'person'|'workspace'} why
   */
  function leave(why) {
    const who = by, stored = sent, now = byId(want);
    const late = open().concat(base.filter(function (r) { return !now.has(String(r.id)); }));
    (running || Promise.resolve()).then(function () {
      const left = late.filter(function (r) { return !stored.has(r); });
      const here = accountNow();
      if (left.length && (who === here || (why === 'person' && !here))) on.left(left, why);
    });
  }

  /** @param {() => boolean} over */
  async function run(over) {
    /** @type {Set<any>} */
    const mine = new Set();
    sent = mine;
    /** What is answered to the person or in the workspace before is not of the rows that are here now. @type {Say} */
    const heard = {
      kept: function (row, away) { mine.add(row); if (!over()) say.kept(row, away); },
      refused: function (row, why, away) { if (!over()) say.refused(row, why, away); },
      all: function (rows) { rows.forEach(function (r) { mine.add(r); }); if (!over()) say.all(rows); },
    };
    do {
      try { await from.store(base, want, held, heard, { ready: ready, over: over }); } catch (e) {
        if (over()) return;
        console.error('aimeat-atelier: the rows of the grid were not saved', e);
        trouble = reasonOf(e);
        break;
      }
    } while (!over() && take() && (open().some(function (r) { return !held(r); }) || reshaped()));
  }
  function store() {
    if (moved()) return Promise.resolve();
    if (running) return running;
    trouble = '';
    const mine = turn;
    const over = function () { return mine !== turn || !!moved(); };
    /** @type {Promise<void>} */
    const now = run(over).finally(function () {
      if (running === now) running = null;
      if (over()) {
        // No grid begins anew here any more, so nothing else would tell.
        const why = mine === turn ? moved() : '';
        if (why === 'person' || (why === 'workspace' && on.gone())) leave(why);
        return;
      }
      tell();
      if (!open().length && !trouble) on.stored();
    });
    running = now;
    tell();
    return running;
  }

  return {
    /** The rows as the store has them, to begin with. For another person or workspace nothing of the one before is left. */
    start: function () {
      const why = moved();
      // The grid is made again while its save runs, as when the person signed out and in again: the save goes on.
      if (!why && running) return want;
      if (why) {
        if (why === 'workspace') leave(why);
        turn++;
        running = null;
        refused = new Map();
        quiet = new Map();
        trouble = '';
      }
      by = accountNow();
      at = from.at();
      base = from.rows(from.read() || [], []);
      want = base;
      return want;
    },
    /** 'person' or 'workspace' when the grid shows the rows of the one before: it is to be made anew, with start(). */
    moved: moved,
    take: function () { if (!running && !moved()) take(); },
    /** The rows after a change of the person. @param {any[]} rows @param {string[]} [added]  the rows that were only added */
    change: function (rows, added) {
      const why = moved();
      // An edit that was open when another workspace was opened is one of the rows that leave() tells of.
      if (why === 'workspace') want = rows;
      if (why) return;
      want = rows;
      const was = byId(base);
      rows.forEach(function (r) { if (added && added.indexOf(r.id) >= 0 && !was.has(String(r.id)) && from.check(r)) quiet.set(String(r.id), r); });
      store();
    },
    retry: function () { refused = new Map(); store(); },
    waiting: function () { return moved() ? 0 : open().length; },
    done: async function () {
      const mine = turn;
      if (running || open().length || reshaped()) await store();
      return mine === turn && !moved() && !open().length && !reshaped();
    },
  };
}
