/**
 * @file atelier/model-sheet.js
 * @description The editable grid (sheet-grid.js) from the app's data model. The rows are the records of a kind,
 *   or with `id` and `list` the things inside one record, such as the rows of a budget. The model gives the
 *   columns, and every finished change is stored by itself (model-sheet-store.js).
 * @structure boundSheetGrid(spec, plain)
 * @usage
 *   import { boundSheetGrid } from './model-sheet.js';
 *   sheetGrid({ target: '#prices', from: model.item, columns: ['name', 'group', { name: 'price', sum: true }] });
 *   sheetGrid({ target: '#rows', from: model.plan, id: plan.id, list: 'items', groupBy: 'group' });
 * @version-history
 *   v0.84.0 — 2026-12-27 — Says how many rows were not stored when the session ended, and names none of them, because the
 *     next person may read the page (security review portion 84).
 *   v0.84.0 — 2026-12-26 — The grid begins anew, Undo too, when another person signs in or another workspace is opened,
 *     and names the rows that were not stored before the workspace changed (security review portion 84).
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { drawn } from './model-host.js';
import { toast } from './parts-ui.js';
import { ts, many } from './sheet-grid-i18n.js';
import { columnsFrom, kindsPointedAt } from './sheet-grid-columns.js';
import { recordRows, lineRows, keeper, reasonOf } from './model-sheet-store.js';

/** What decides which rows there are: with another one the grid begins anew. */
const SOURCE = ['id', 'list', 'where', 'sort'];
/** What the grid itself is not given. */
const OWN = SOURCE.concat(['from', 'with', 'target', 'empty', 'look', 'onSaved']);
/** How many rows are named that were not stored: ten names are read at a glance, and the sentence gives the number of all. */
const NAMED = 10;

/**
 * The editable grid of a kind. `from` alone: a row is a record, and a new row is a new record. With `id` and `list`: a row
 * is one line of that record's `lines` field, and the person may also move the lines. Every finished change is stored, and a row
 * that is refused stays on the screen, marked with the reason. Every other option is the grid's own.
 * @param {{
 *   from: any, id?: string, list?: string, where?: any, sort?: any, with?: any[],
 *   columns?: (string|Record<string, any>)[], onSaved?: () => void, empty?: any, target?: string|Element,
 * }} spec  `columns` are the fields by name, or `{ name, … }` with what the model does not know, such as `width`, `sum` or `card`; left out, every field that fits. One with
 *   `value` is a calculated column of the app's own. `where` and `sort` choose the records and their first order; give a new record what `where` asks with `newRow`
 * @param {(spec: any) => any} plain  the grid that takes its rows
 * @returns {any} the grid's own handle without `sync`, `mark` and `note`, and `unsaved()` → how many rows wait, `saved()` → a promise of true when everything is stored
 */
export function boundSheetGrid(spec, plain) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const col = conf.from;
  /** The rows of the source that is shown now, with the grid that shows them. @type {ReturnType<typeof sitting>} */
  let now = sitting();
  let ended = false;

  /** One source of rows and its grid. Its last save goes on after the grid has gone. */
  function sitting() {
    const from = conf.list ? lineRows(conf) : recordRows(conf);
    /** @type {any} */
    let grid = null;
    let could = col.canWrite;

    const keep = keeper(from, {
      show: function (rows) { if (grid) grid.sync(rows); },
      refused: function (row, why) { if (grid) grid.mark(row.id, { field: why && why.field, message: reasonOf(why) }); },
      stays: function (row, why) { if (grid) toast({ title: ts('kept'), sub: reasonOf(why), tone: 'err' }); },
      state: function (s) {
        if (!grid) return;
        const retry = { label: ts('retry'), run: keep.retry };
        if (s.running) grid.note({ text: ts('saving') });
        else if (s.waiting || s.trouble) grid.note({ text: [s.waiting ? many('unsaved', s.waiting) : '', s.trouble].filter(Boolean).join(' '), tone: 'err', action: retry });
        else grid.note(null);
      },
      stored: function () { if (conf.onSaved) conf.onSaved(); },
      left: function (rows, why) {
        if (why === 'person') { toast({ title: many('ended', rows.length) + '.', tone: 'err' }); return; }
        const names = rows.map(from.name).filter(Boolean);
        const text = many('lost', rows.length) + (names.length ? ': ' + names.slice(0, NAMED).join(', ') + (names.length > NAMED ? '…' : '.') : '.');
        if (grid) grid.note({ text: text, tone: 'err' });
        else toast({ title: text, tone: 'err', ttl: 0, action: { label: ts('done'), onPick: function () { /* the press closes it */ } } });
      },
      gone: function () { return ended || now !== self; },
    });

    /** What the grid is given beside its rows. */
    const options = function () {
      const o = Object.assign({}, conf);
      OWN.forEach(function (k) { delete o[k]; });
      return Object.assign(o, {
        columns: function () { return columnsFrom(from.source, from.raw, conf.columns); },
        order: from.order && conf.order !== false,
        editable: conf.editable !== false && col.canWrite !== false,
        locked: function (/** @type {any} */ row) { return (!!conf.locked && conf.locked(row)) || from.locked(row); },
        mayRemove: function (/** @type {any} */ row) { return (!conf.mayRemove || conf.mayRemove(row)) && from.mayRemove(row); },
        newRow: function (/** @type {any} */ beside) { return Object.assign({}, from.source.fresh({}), typeof conf.newRow === 'function' ? conf.newRow(beside) : conf.newRow); },
        onChange: function (/** @type {any[]} */ rows, /** @type {any} */ what) {
          keep.change(rows, what.kind === 'add' ? what.ids : []);
          if (conf.onChange) conf.onChange(rows, what);
        },
      });
    };

    const self = {
      read: from.read,
      keep: keep,
      options: options,
      grid: function () { return grid; },
      make: function (/** @type {HTMLElement} */ box) {
        const begin = function () { grid = plain(Object.assign(options(), { target: box, rows: keep.start() })); };
        begin();
        return {
          set: function () {
            const why = keep.moved();
            if (why) {
              // The steps of Undo go with the rows. An open edit goes with its person; of another workspace it is told.
              const g = grid;
              if (why === 'workspace') g.finish();
              grid = null;
              g.destroy();
              could = col.canWrite;
              begin();
              return;
            }
            // Whether the person may write here is known only after the records are there.
            if (col.canWrite !== could) { could = col.canWrite; grid.set({ editable: options().editable }); }
            keep.take();
          },
          destroy: function () { const g = grid; if (!g) return; g.finish(); grid = null; g.destroy(); },
        };
      },
    };
    return self;
  }

  const host = drawn(conf, [col].concat(kindsPointedAt(conf.list ? col.inner(conf.list) : col, conf.columns)), {
    read: function () { return now.read(); },
    make: function (rows, box) { return now.make(box); },
  });

  /** A call of the grid's own handle, while there is a grid. @param {string} name @param {any} [other] */
  const pass = function (name, other) { return function (/** @type {any[]} */ ...args) { const grid = now.grid(); return grid ? grid[name].apply(grid, args) : other; }; };
  return {
    el: host.el,
    /** Any part of the spec but `from`. Another `id`, `list`, `where` or `sort` begins anew. */
    set: function (/** @type {Record<string, any>} */ patch) {
      const p = Object.assign({}, patch);
      if ('from' in p && p.from !== col) throw new Error('sheetGrid: another kind needs another grid. Destroy this one and make a new one.');
      if (SOURCE.some(function (k) { return k in p; })) {
        const grid = now.grid();
        if (grid) grid.finish();
        Object.assign(conf, p);
        now = sitting();
        host.set({});
        return;
      }
      Object.assign(conf, p);
      const grid = now.grid();
      if (!grid) return;
      const o = /** @type {any} */ (now.options());
      grid.set(Object.fromEntries(Object.keys(p).filter(function (k) { return OWN.indexOf(k) < 0; }).map(function (k) { return [k, o[k]]; })));
    },
    rows: pass('rows', []), finish: pass('finish', []), change: pass('change'), problems: pass('problems', []), undo: pass('undo', false), redo: pass('redo', false),
    canUndo: pass('canUndo', false), canRedo: pass('canRedo', false), addRow: pass('addRow', ''), focus: pass('focus'), layout: pass('layout', null),
    /** How many rows are not stored yet. */
    unsaved: function () { return now.keep.waiting(); },
    /** Ends an open edit and waits for the store. Answers whether everything is stored. @returns {Promise<boolean>} */
    saved: function () { const grid = now.grid(); if (grid) grid.finish(); return now.keep.done(); },
    destroy: function () { ended = true; host.destroy(); },
  };
}
