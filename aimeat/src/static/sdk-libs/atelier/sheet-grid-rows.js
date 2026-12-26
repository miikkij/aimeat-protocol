/**
 * @file atelier/sheet-grid-rows.js
 * @description What the editable grid (sheet-grid.js) does to its rows: every change goes through commit(), so
 *   every change can be undone and the app hears of it once. Adding, copying, moving and removing rows, clearing
 *   cells, copy and paste as tab-separated text, and filling cells on from the chosen ones.
 *
 *   THE GRID NEVER CHANGES A ROW IT WAS GIVEN: a changed row is a new object and the others are the same ones as
 *   before. UNDO TAKES BACK A CHANGE, NOT A STATE: what the store brought after the change stays (carried()).
 * @structure rowChanges(g) — adds commit, put, blankRow, undo, redo, insert, duplicate, move, remove, clearCells,
 *   copyBlock, paste, menuPaste, menuCopy, fill, fillDown to the grid's shared object `g`
 * @usage import { rowChanges } from './sheet-grid-rows.js'; rowChanges(g); g.put(new Map([['r1', { amount: 5 }]]), 'edit');
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { copy } from './copy.js';
import { toast } from './parts-ui.js';
import { ts, many, combo } from './sheet-grid-i18n.js';
import { byId, carried, emptyOf, fillValue, isBlank, ownText, parseTable, readValue, same, tableText } from './sheet-grid-values.js';

/** How many changes can be undone. */
const UNDO_MAX = 200;

/** @typedef {{ id: string, c: number, c2?: number, rows?: number, whole?: boolean, own?: boolean }} Place  where the choice goes: a row, a column, and how much */

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function rowChanges(g) {
  /** The last block copied here: its text, and the values themselves. @type {{ text: string, cells: any[][] }|null} */
  let clip = null;

  const spot = function () { const v = g.view[g.sel.r]; return { id: v ? v.id : '', c: g.sel.c }; };
  /** @param {string} kind @param {string[]} ids */
  const tellApp = function (kind, ids) { if (g.conf.onChange) g.conf.onChange(g.rows.slice(), { kind: kind, ids: ids }); };

  /** One finished change. @param {any[]} next @param {string} kind @param {string[]} ids @param {Place|null} [to] */
  function commit(next, kind, ids, to) {
    g.undos.push({ from: g.rows, to: next, at: spot() });
    if (g.undos.length > UNDO_MAX) g.undos.shift();
    g.redos = [];
    g.rows = next;
    g.said.textContent = '';
    if (g.matched) ids.forEach(function (id) { g.matched.add(id); });
    g.refresh(to);
    tellApp(kind, ids);
  }

  /** Values into rows, and new rows at the end. @param {Map<string, Record<string, any>>} edits @param {string} kind @param {Place|null} [to] @param {any[]} [added] */
  function put(edits, kind, to, added) {
    /** @type {string[]} */
    const ids = [];
    const more = added || [];
    const next = g.rows.map(function (/** @type {any} */ r) {
      const p = edits.get(r.id);
      const names = p ? Object.keys(p).filter(function (n) { return !same(r[n], p[n]); }) : [];
      if (!p || !names.length) return r;
      ids.push(r.id);
      return Object.assign({}, r, Object.fromEntries(names.map(function (n) { return [n, p[n]]; })));
    });
    if (!ids.length && !more.length) { if (to) g.refresh(to); return false; }
    commit(next.concat(more), kind, ids.concat(more.map(function (r) { return r.id; })), to);
    return true;
  }

  /** @param {any} near  the row beside it, or null */
  function blankRow(near) {
    /** @type {any} */
    const out = {};
    g.cols.forEach(function (/** @type {any} */ c) {
      const v = c.languages && c.empty === undefined ? {} : emptyOf(c);
      if (!c.value && v !== undefined) out[c.name] = v;
    });
    Object.assign(out, typeof g.conf.newRow === 'function' ? g.conf.newRow(near || null) : g.conf.newRow);
    if (g.groupBy && near) out[g.groupBy] = near[g.groupBy];
    return Object.assign(out, { id: g.newId() });
  }

  /** @param {any[]} from @param {any[]} onto @param {'undo'|'redo'} kind */
  function step(from, onto, kind) {
    g.endEdit(true);
    const e = from.pop();
    if (!e) return false;
    const before = g.rows;
    const next = carried(before, e.to, e.from);
    onto.push({ from: before, to: next, at: e.at });
    const was = byId(before), now = byId(next);
    const ids = next.filter(function (r) { return was.get(r.id) !== r; }).concat(before.filter(function (/** @type {any} */ r) { return !now.has(r.id); })).map(function (r) { return r.id; });
    g.rows = next;
    if (g.matched) ids.forEach(function (id) { g.matched.add(id); });
    g.refresh(e.at);
    tellApp(kind, ids);
    return true;
  }

  /** @param {number} where  -1 above the choice, 1 below it */
  function insert(where) {
    const list = g.picked();
    const near = where < 0 ? list[0] : list[list.length - 1];
    const row = blankRow(near);
    const at = near ? g.rows.indexOf(near) + (where < 0 ? 0 : 1) : g.rows.length;
    commit(g.rows.slice(0, at).concat(row, g.rows.slice(at)), 'add', [row.id], { id: row.id, c: g.sel.whole ? 0 : g.sel.c });
  }

  /** @param {any[]} list */
  function duplicate(list) {
    if (!list.length) return;
    const copies = list.map(function (r) { return Object.assign({}, r, { id: g.newId() }); });
    const at = g.rows.indexOf(list[list.length - 1]) + 1;
    commit(g.rows.slice(0, at).concat(copies, g.rows.slice(at)), 'duplicate', copies.map(function (r) { return r.id; }), { id: copies[0].id, c: g.sel.c, rows: copies.length });
  }

  /** The rows change places with the one they pass; under a heading they stay in their group. @param {any[]} list @param {number} by */
  function move(list, by) {
    if (!list.length || g.conf.order === false) return;
    const ends = [list[0], list[list.length - 1]].map(function (r) { return g.view.findIndex(function (/** @type {any} */ v) { return v.row === r; }); });
    const past = g.view[by < 0 ? ends[0] - 1 : ends[1] + 1];
    if (!past || past.k !== 'row') return;
    const rest = g.rows.filter(function (/** @type {any} */ r) { return list.indexOf(r) < 0; });
    const at = rest.indexOf(past.row) + (by < 0 ? 0 : 1);
    commit(rest.slice(0, at).concat(list, rest.slice(at)), 'move', list.map(function (r) { return r.id; }), { id: list[0].id, c: g.sel.c, rows: list.length, whole: g.sel.whole });
  }

  /** @param {any[]} asked */
  function remove(asked) {
    const list = asked.filter(g.mayRemove);
    if (!list.length) return;
    const ids = list.map(function (r) { return r.id; });
    const places = list.map(function (r) { return g.rows.indexOf(r); });
    const last = g.view.findIndex(function (/** @type {any} */ v) { return v.row === list[list.length - 1]; });
    const after = g.view.slice(last + 1).find(function (/** @type {any} */ v) { return v.k !== 'head'; });
    const title = g.titleOf(list[0]);
    commit(g.rows.filter(function (/** @type {any} */ r) { return list.indexOf(r) < 0; }), 'remove', ids, { id: after ? after.id : '', c: g.sel.c });
    toast({ title: many('removed', list.length), sub: list.length === 1 ? title : undefined, action: { label: ts('undo'), onPick: function () {
      if (g.gone || g.rows.some(function (/** @type {any} */ r) { return r.id === ids[0]; })) return;
      const next = g.rows.slice();
      list.forEach(function (r, i) { next.splice(Math.min(places[i], next.length), 0, r); });
      commit(next, 'restore', ids, { id: ids[0], c: g.sel.c, rows: list.length });
    } } });
  }

  /** @param {string} [kind] */
  function clearCells(kind) {
    const b = g.box();
    const edits = new Map();
    g.picked().forEach(function (/** @type {any} */ r) {
      /** @type {any} */
      const p = {};
      for (let i = b.c1; i <= b.c2; i++) {
        const col = g.cols[i];
        if (g.fixed(col, r)) continue;
        // Another language that stands in for an empty text is not this cell's to clear.
        p[col.name] = col.languages && !ownText(col, r[col.name]) ? r[col.name] : readValue(col, '', r[col.name]).value;
      }
      edits.set(r.id, p);
    });
    put(edits, kind || 'clear');
  }

  // ── Copy, paste and fill ──
  function copyBlock() {
    const b = g.box();
    const from = g.cols.map(function (/** @type {any} */ c, /** @type {number} */ i) { return i; }).slice(b.c1, b.c2 + 1);
    const cells = g.picked().map(function (/** @type {any} */ r) {
      return from.map(function (/** @type {number} */ i) { return { col: g.cols[i], value: r[g.cols[i].name], text: g.openText(r, i) }; });
    });
    clip = { text: tableText(cells.map(function (/** @type {any[]} */ r) { return r.map(function (c) { return c.text; }); })), cells: cells };
    return clip.text;
  }

  /** The value itself goes on when it came from a column of the same kind here, so a copy keeps every language. @param {any} cell @param {any} col @param {any} old */
  function taken(cell, col, old) {
    const alike = cell.col && !cell.col.value && cell.col.type === col.type && !!cell.col.languages === !!col.languages && (col.type !== 'choice' || cell.col.name === col.name);
    return alike ? cell.value : readValue(col, cell.text, old).value;
  }

  /** @param {string} text */
  function paste(text) {
    if (!g.may() || !text) return;
    const own = clip && clip.text === String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '');
    /** @type {any[][]} */
    const block = own && clip ? clip.cells : parseTable(text).map(function (r) { return r.map(function (t) { return { text: t }; }); });
    const h = block.length;
    const w = Math.max.apply(null, block.map(function (r) { return r.length; }));
    if (!h || !(w > 0)) return;
    const b = g.box();
    const chosen = g.picked().length, wide = b.c2 - b.c1 + 1;
    // A larger choice that the block fits evenly is filled with it again and again, as in Excel.
    const H = chosen > h && chosen % h === 0 ? chosen : h;
    const W = wide > w && wide % w === 0 ? wide : w;
    const onto = g.rowsIn(b.r1, g.view.length).slice(0, H);
    const near = onto[onto.length - 1] || null;
    const edits = new Map();
    /** @type {any[]} */
    const added = [];
    for (let k = 0; k < H; k++) {
      const fresh = !onto[k];
      if (fresh && !g.mayAdd()) break;
      const row = onto[k] || blankRow(near);
      /** @type {any} */
      const p = {};
      for (let j = 0; j < W; j++) {
        const col = g.cols[b.c1 + j], cell = block[k % h][j % w];
        if (col && cell && !g.fixed(col, row)) p[col.name] = taken(cell, col, row[col.name]);
      }
      if (fresh) added.push(Object.assign(row, p)); else edits.set(row.id, p);
    }
    const first = onto[0] || added[0];
    if (!first) return;
    const n = onto.length + added.length;
    put(edits, 'paste', { id: first.id, c: b.c1, c2: Math.min(b.c1 + W, g.cols.length) - 1, rows: n }, added);
    g.tell(added.length ? ts('pastedNew', { n: n, m: added.length }) : ts('pasted', { n: n }));
  }

  function menuPaste() {
    const board = navigator.clipboard;
    const asked = board && board.readText ? board.readText() : Promise.reject(new Error('this browser has no clipboard to read'));
    asked.then(paste).catch(function (/** @type {any} */ e) {
      console.debug('aimeat-atelier: the grid could not read the clipboard', e);
      g.tell(ts('pasteBy', { key: combo('V') }));
    }).finally(function () { g.focusCell(); });
  }

  /** @param {boolean} cut */
  function menuCopy(cut) {
    copy(copyBlock());
    if (cut) clearCells('cut');
    g.tell(ts('copied'));
    g.focusCell();
  }

  /** Fill a box beside the chosen cells from them. @param {{ r1: number, r2: number, c1: number, c2: number }} to */
  function fill(to) {
    const b = g.box();
    const src = g.picked();
    if (!src.length) return;
    const edits = new Map();
    const set = function (/** @type {any} */ r, /** @type {any} */ col, /** @type {any} */ v) {
      if (!g.fixed(col, r)) edits.set(r.id, Object.assign(edits.get(r.id) || {}, { [col.name]: v }));
    };
    if (to.c1 === b.c1 && to.c2 === b.c2) {
      const back = to.r2 < b.r1;
      const onto = g.rowsIn(to.r1, to.r2);
      const from = back ? src.slice().reverse() : src;
      if (back) onto.reverse();
      for (let c = b.c1; c <= b.c2; c++) {
        const col = g.cols[c], values = from.map(function (/** @type {any} */ x) { return x[col.name]; });
        onto.forEach(function (/** @type {any} */ r, /** @type {number} */ k) { set(r, col, fillValue(col, values, k)); });
      }
    } else {
      const wide = b.c2 - b.c1 + 1;
      for (let c = to.c1; c <= to.c2; c++) {
        const col = g.cols[c], i = b.c1 + ((((c - b.c1) % wide) + wide) % wide);
        src.forEach(function (/** @type {any} */ r) { set(r, col, taken({ col: g.cols[i], value: r[g.cols[i].name], text: g.openText(r, i) }, col, r[col.name])); });
      }
    }
    const r1 = Math.min(b.r1, to.r1), r2 = Math.max(b.r2, to.r2);
    const list = g.rowsIn(r1, r2);
    put(edits, 'fill', { id: list[0].id, c: Math.min(b.c1, to.c1), c2: Math.max(b.c2, to.c2), rows: list.length });
  }

  /** The first chosen row into the others; one row takes the values of the row above it. */
  function fillDown() {
    const b = g.box();
    const isRow = function (/** @type {number} */ r) { return !!g.view[r] && g.view[r].k === 'row'; };
    if (g.picked().length < 2) {
      if (!isRow(b.r1 - 1) || !isRow(b.r1)) return;
      g.sel = Object.assign({}, g.sel, { r: b.r1 - 1, r2: b.r1 - 1 });
      fill({ r1: b.r1, r2: b.r1, c1: b.c1, c2: b.c2 });
      return;
    }
    let first = b.r1;
    while (!isRow(first)) first++;
    g.sel = { r: first, r2: first, c: b.c1, c2: b.c2, whole: false };
    fill({ r1: first + 1, r2: b.r2, c1: b.c1, c2: b.c2 });
  }

  /** A row is worth keeping when a person has put something into it. @param {any} row */
  const holds = function (row) { return g.cols.some(function (/** @type {any} */ c) { return !c.value && !isBlank(row[c.name]) && !same(row[c.name], emptyOf(c)); }); };

  Object.assign(g, {
    spot: spot, commit: commit, put: put, blankRow: blankRow, holds: holds, insert: insert, duplicate: duplicate, move: move, remove: remove,
    clearCells: clearCells, copyBlock: copyBlock, paste: paste, menuPaste: menuPaste, menuCopy: menuCopy, fill: fill, fillDown: fillDown,
    undo: function () { return step(g.undos, g.redos, 'undo'); },
    redo: function () { return step(g.redos, g.undos, 'redo'); },
  });
}
