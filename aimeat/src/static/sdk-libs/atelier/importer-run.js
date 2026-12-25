/**
 * @file atelier/importer-run.js
 * @description Stores the planned rows of an import and takes them back. Without a `save` of the kind's own
 *   the records go one by one through the collection, so every rule of the model holds for them.
 *
 *   A LOST CONNECTION STOPS THE IMPORT, and `rest` holds the rows that are not in, so the person goes on from
 *   there. So do several failures in a row that are not about the record: a right that ended would else be
 *   asked thousands of times.
 *
 *   UNDO ONLY TAKES BACK WHAT THIS IMPORT DID. A record it changed gets its earlier values in those fields
 *   alone, and a record it made for a name (a company) stays when something else points at it by then.
 * @structure newRun() · store(run, spec) · tryOut(kind, rows, twice) · undo(run, onProgress)
 * @usage
 *   const run = newRun();
 *   await store(run, { kind, rows: plan.rows, twice: 'skip', onProgress(done, total) {} });
 *   if (run.canUndo) await undo(run);
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { nameOnly } from '../data/model-rules.js';
import { isOffline } from '../data/model-trouble.js';

/** So many failures one after another that are not about the record end the import. */
const FAILS_IN_A_ROW = 5;

/** @typedef {import('./importer-map.js').PlannedRow} PlannedRow */

/**
 * @typedef {object} ImportRun  what an import has done so far
 * @property {number} created @property {number} updated @property {number} skipped
 * @property {{ line: number, message: string }[]} failed
 * @property {'offline'|'halted'|'refused'|null} stopped  why it ended before the last row
 * @property {string} why  the message of what stopped it
 * @property {PlannedRow[]} rest  the rows that are not in
 * @property {boolean} canUndo
 * @property {{ col: any, id: string, before: any, made?: boolean }[]} log
 * @property {(() => Promise<any>)[]} undos  what the kind's own save gave
 * @property {any} [kind]  whose records they are
 * @property {Map<string, string>} made a name to the id of the record made for it
 */

/**
 * @typedef {object} Trial  what the kind's own save says it would do
 * @property {number} created @property {number} updated @property {number} skipped
 * @property {{ line: number, message: string }[]} failed
 * @property {{ line: number, message?: string }[]} skips  the rows behind `skipped`, when the save names them
 */

/** @returns {ImportRun} */
export function newRun() {
  return { created: 0, updated: 0, skipped: 0, failed: [], stopped: null, why: '', rest: [], canUndo: false, log: [], undos: [], made: new Map() };
}

const lost = (/** @type {any} */ e) => (e && e.code === 'OFFLINE') || isOffline(e);
const says = (/** @type {any} */ e) => String((e && e.message) || e);
const count = (/** @type {any} */ n) => (Array.isArray(n) ? n.length : Number(n) || 0);

/** The values with the ids of the records they point at, which are made here when they are not there. @param {ImportRun} run @param {any} col @param {PlannedRow} row @param {any} values */
async function withMade(run, col, row, values) {
  const out = Object.assign({}, values);
  for (const field of Object.keys(row.names)) {
    if (!(field in out)) continue;
    const to = col.model[col.fields[field].to];
    const at = to.name + '\n' + nameOnly(row.names[field]);
    if (!run.made.has(at)) {
      const saved = await to.save({ [to.title]: row.names[field] });
      run.made.set(at, String(saved.id));
      run.log.push({ col: to, id: String(saved.id), before: null, made: true });
    }
    out[field] = run.made.get(at);
  }
  return out;
}

/** What the kind's own save gets for each row. @param {PlannedRow} row */
const given = (row) => (row.change ? Object.assign({}, row.change, { id: row.id }) : row.rec);

/** One call of the kind's own save, and its answer in one shape. @param {any} kind @param {any[]} recs @param {PlannedRow[]} rows @param {any} by */
async function ask(kind, recs, rows, by) {
  const a = (await kind.save(recs, Object.assign({ lines: rows.map(function (r) { return r.line; }) }, by))) || {};
  return { created: count(a.created), updated: count(a.updated), skipped: count(a.skipped), failed: a.failed || [], skips: a.skips || [], undo: typeof a.undo === 'function' ? a.undo : null };
}

/** @param {any} kind @param {PlannedRow[]} rows @returns {PlannedRow[][]} */
function parts(kind, rows) {
  const size = kind.size > 0 ? kind.size : rows.length || 1;
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

const goesIn = (/** @type {PlannedRow} */ r) => r.state === 'new' || r.state === 'update';

/** What the kind's own save says it would do, with nothing stored. A record that would be made first is given by its name. @param {any} kind @param {PlannedRow[]} rows @param {string} twice @returns {Promise<Trial>} */
export async function tryOut(kind, rows, twice) {
  /** @type {Trial} */
  const sum = { created: 0, updated: 0, skipped: 0, failed: [], skips: [] };
  for (const some of parts(kind, rows.filter(goesIn))) {
    const a = await ask(kind, some.map(function (r) { return Object.assign({}, given(r), r.names); }), some, { dryRun: true, onDuplicate: twice, progress: function () { /* a trial has no bar */ } });
    sum.created += a.created;
    sum.updated += a.updated;
    sum.skipped += a.skipped;
    sum.failed.push(...a.failed);
    sum.skips.push(...a.skips);
  }
  return sum;
}

/**
 * Store the rows that are new or change something. Goes on from an earlier stop when `run` is that one's.
 * @param {ImportRun} run
 * @param {{ kind: any, rows: PlannedRow[], twice: string, onProgress?: (done: number, total: number) => void, halted?: () => boolean }} spec
 * @returns {Promise<ImportRun>}
 */
export function store(run, spec) {
  return atOnce(spec.kind.from, function () { return storeRows(run, spec); });
}

/** Thousands of saves are one change to what shows the kind. @param {any} col @param {() => Promise<any>} work */
const atOnce = (col, work) => (col && col.together ? col.together(work) : work());

/** @param {ImportRun} run @param {any} spec @returns {Promise<ImportRun>} */
async function storeRows(run, spec) {
  const { kind } = spec;
  const col = kind.from;
  const rows = spec.rows.filter(goesIn);
  const tell = spec.onProgress || function () { /* nobody follows it */ };
  const halted = spec.halted || function () { return false; };
  run.kind = kind;
  run.stopped = null;
  run.why = '';
  run.rest = [];
  const stop = function (/** @type {'offline'|'halted'|'refused'} */ how, /** @type {PlannedRow[]} */ rest, /** @type {any} */ e) {
    run.stopped = how;
    run.why = e ? says(e) : '';
    run.rest = rest;
  };

  if (kind.save) {
    let done = 0;
    for (const some of parts(kind, rows)) {
      if (halted()) { stop('halted', rows.slice(done), null); break; }
      const from = done;
      try {
        const recs = [];
        for (const row of some) recs.push(await withMade(run, col, row, given(row)));
        const a = await ask(kind, recs, some, { dryRun: false, onDuplicate: spec.twice, progress: function (/** @type {number} */ n) { tell(from + Math.min(n, some.length), rows.length); } });
        run.created += a.created;
        run.updated += a.updated;
        run.skipped += a.skipped;
        run.failed.push(...a.failed);
        if (a.undo) run.undos.push(a.undo);
      } catch (e) {
        stop(lost(e) ? 'offline' : 'refused', rows.slice(from), e);
        break;
      }
      done += some.length;
      tell(done, rows.length);
    }
    // The collection did not see what the kind's own save stored.
    if (done && col.load) await col.load();
    // Without the kind's own undo its records cannot be taken back, so neither are the ones they point at.
    run.canUndo = run.undos.length > 0;
    return run;
  }

  let bad = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (halted()) { stop('halted', rows.slice(i), null); break; }
    try {
      const values = await withMade(run, col, row, row.change || row.rec);
      const saved = await col.save(row.change ? Object.assign(values, { id: row.id }) : values);
      run.log.push({ col: col, id: String(saved.id), before: row.change ? row.before : null });
      if (row.change) run.updated++; else run.created++;
      bad = 0;
    } catch (e) {
      if (lost(e)) { stop('offline', rows.slice(i), e); break; }
      run.failed.push({ line: row.line, message: says(e) });
      bad = /** @type {any} */ (e).code === 'INVALID_RECORD' ? 0 : bad + 1;
      if (bad >= FAILS_IN_A_ROW && i + 1 < rows.length) { stop('refused', rows.slice(i + 1), e); break; }
    }
    tell(i + 1, rows.length);
  }
  run.canUndo = run.log.length > 0;
  return run;
}

/** The ids of a kind that some record points at, read once. @param {any} col @returns {Set<string>} */
function pointedAt(col) {
  const out = new Set();
  col.users().forEach(function (/** @type {any} */ u) {
    u.from.items().forEach(function (/** @type {any} */ r) { u.by.forEach(function (/** @type {string} */ f) { if (r[f]) out.add(String(r[f])); }); });
  });
  return out;
}

/**
 * Take the import back, the last record first. What fails stays in `run`, so it can be tried again.
 * @param {ImportRun} run @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<{ undone: number, kept: number, failed: string[] }>}  `kept` are the made records something else uses
 */
export function undo(run, onProgress) {
  return atOnce(run.kind && run.kind.from, function () { return undoRows(run, onProgress); });
}

/** @param {ImportRun} run @param {(done: number, total: number) => void} [onProgress] */
async function undoRows(run, onProgress) {
  const out = { undone: 0, kept: 0, failed: /** @type {string[]} */ ([]) };
  const own = run.undos.length > 0;
  while (run.undos.length) {
    try { await run.undos[run.undos.length - 1](); } catch (e) { out.failed.push(says(e)); return out; }
    run.undos.pop();
    out.undone = run.created + run.updated;
  }
  // The records the kind's own undo took away still point at the ones made here until they are read again.
  if (own && run.kind) await run.kind.from.load();
  const total = run.log.length;
  // The records first, then those that were made for their names, which nothing of this import uses then.
  const steps = run.log.filter(function (s) { return !s.made; }).reverse().concat(run.log.filter(function (s) { return s.made; }).reverse());
  /** @type {typeof run.log} */
  const left = [];
  /** @type {Map<any, Set<string>>} */
  const used = new Map();
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    try {
      if (s.made) {
        if (!used.has(s.col)) used.set(s.col, pointedAt(s.col));
        if (/** @type {Set<string>} */ (used.get(s.col)).has(s.id)) { out.kept++; continue; }
        await s.col.remove(s.id);
        continue;
      }
      // A record that was deleted meanwhile must not be made again by putting its old values back.
      if (!s.before) { if (await s.col.remove(s.id)) out.undone++; } else if (s.col.get(s.id)) { await s.col.save(Object.assign({}, s.before, { id: s.id })); out.undone++; }
    } catch (e) {
      out.failed.push(says(e));
      if (lost(e)) { left.unshift(...steps.slice(i).reverse()); break; }
      left.unshift(s);
    }
    if (onProgress) onProgress(i + 1, total);
  }
  run.log = left;
  run.made.clear();
  run.canUndo = left.length > 0 || run.undos.length > 0;
  return out;
}
