/**
 * @file atelier/sheet-grid.js
 * @description An editable grid for many rows: the rows of a budget, a price list, an inventory. The person types,
 *   pastes from Excel, copies, fills and undoes, and the app hears of every finished change. In a narrow place
 *   each row is a card, and a press opens the row as a form.
 *
 *   BESIDE THE OTHERS: lineItems is a form of few rows that are saved together, where every cell is a field of its
 *   own. table, records and matrix show and do not take cells. This one is for many rows and for work that is
 *   otherwise done in Excel. `AIMEAT.atelier.sheet` is another thing: the dialog that rises from the bottom.
 *
 *   THE ROWS ARE PLAIN OBJECTS with an `id` that never changes. A field without a column stays in the row. The grid
 *   never changes a row it was given: a changed row is a new object.
 *   WHAT CANNOT BE READ STAYS AS IT WAS TYPED: the field then holds the text itself, the cell is marked and says
 *   why. Count only `typeof row.amount === 'number'`, or ask problems().
 *   A TEXT IN SEVERAL LANGUAGES (`languages`) is `{ fi, en }`. The cell shows the page's language. When that is empty
 *   it shows another one dimmed, and that text is written only if the person changes it.
 *
 *   HOW THE FILES SHARE THE WORK: one object `g` holds the state, and each file adds its functions to it.
 *   conf the spec · cols the columns · rows all rows · view the drawn lines · sel the choice, from (r, c) to (r2, c2),
 *   `whole` for rows chosen by their number · undos, redos · folded the closed groups · matched the ids a search found ·
 *   widths · groupBy · narrow cards instead of the grid · editing the open cell · entry the column a row was begun in ·
 *   note a line of the store's own under the rows · stamp grows when everything must be read again.
 * @parts sheetGrid root · bar · scroll · table · head · row · number · cell · group · new · total · handle · editor · cards · card · form · foot · said
 * @variants sheetGrid dense · plain
 * @tokens sheetGrid --ak-sheetgrid-height · --ak-sheetgrid-line · --ak-sheetgrid-row
 * @use sheetGrid edit · list · count · search
 * @fork sheetGrid Do not fork it for a calculated column, a sum or a value shown your way: `value`, `sum` and `format` of a column are functions of your own.
 * @structure sheetGrid(spec) → { el, set, sync, rows, finish, change, mark, note, problems, undo, redo, canUndo, canRedo, addRow, focus, layout, destroy } ·
 *   sheet-grid-values.js reads and shows a value · -rows.js changes the rows · -draw.js draws them · -edit.js the open cell and
 *   the keys · -pointer.js the mouse and the finger · -bar.js the bar and the menus · -form.js cards and the form ·
 *   -columns.js and model-sheet.js the app's data model
 * @usage
 *   const grid = AIMEAT.atelier.sheetGrid({ target: '#rows', label: 'Price list', rows: list,
 *     columns: [{ name: 'what', label: 'What', required: true }, { name: 'group', label: 'Group', type: 'choice', options: { wood: 'Wood', metal: 'Metal' } },
 *       { name: 'price', label: 'Price', type: 'money', currency: 'EUR', sum: true }],
 *     groupBy: 'group', onChange: (rows, what) => { list = rows; recount(); } });
 *   grid.finish();   // before the app saves: ends an open edit and answers the rows
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, resolve, uid } from './dom.js';
import { applyVariant, partEl } from './parts-model.js';
import { i18n } from './i18n.js';
import { id as newId } from '../_core/id.js';
import { ts } from './sheet-grid-i18n.js';
import { askAgain, byId, plain, same, words } from './sheet-grid-values.js';
import { rowChanges } from './sheet-grid-rows.js';
import { drawing, alignOf } from './sheet-grid-draw.js';
import { editing } from './sheet-grid-edit.js';
import { pointing } from './sheet-grid-pointer.js';
import { bar } from './sheet-grid-bar.js';
import { forms } from './sheet-grid-form.js';

/** The width of a column in px when nothing says it. @type {Record<string, number>} */
const WIDTH = { text: 170, longtext: 230, number: 92, money: 116, choice: 140, month: 96, date: 112, time: 80, yesno: 76 };
/** A place narrower than this many px shows cards. */
const CARDS_UNDER = 600;
const CLIPBOARD = ['copy', 'cut', 'paste'];

/**
 * @typedef {object} SheetColumn
 * @property {string} name  the field
 * @property {string|Record<string, string>} [label]  its heading, one text or one per language
 * @property {'text'|'longtext'|'number'|'money'|'choice'|'month'|'date'|'time'|'yesno'} [type]  a month is held as "2026-09", a date as
 *   "2026-09-01" and a time as "09:30"; they are read from what Excel and people write
 * @property {string[]} [languages]  a text in several languages, such as ['fi', 'en']; a plain text that is stored counts as the first
 * @property {any} [options]  the choices: [{ value, label, also }], { value: label }, or a function that answers them. A pasted label is
 *   found in every language, by the value itself and by the words in `also`
 * @property {string} [currency]
 * @property {string|Record<string, string>} [unit]  shown in the heading, and taken off a number that is pasted with it
 * @property {number} [min]
 * @property {number} [max]
 * @property {boolean} [whole]  whole numbers only
 * @property {boolean} [required]  an empty cell is marked, once the row holds something
 * @property {any} [empty]  what the field holds when the cell is emptied and in a new row
 * @property {(row: any, rows: any[]) => any} [value]  a calculated column, not typed into
 * @property {boolean} [readonly]  shown, not typed into
 * @property {(row: any) => boolean} [applies]  false: this row has no such value, and the cell is closed
 * @property {(value: any, row: any) => string} [format]  the text of the cell while it is not open
 * @property {boolean|((rows: any[]) => any)} [sum]  a sum at each group and, with `totals`, under the rows
 * @property {number} [width]  in px
 * @property {'start'|'end'|'center'} [align]
 * @property {string|Record<string, string>} [hint]  a sentence in the form of the row
 * @property {'title'|'aside'|'sub'|false} [card]  its place on a card; left out, the first text, the first money and the next filled fields take them
 */

/**
 * @param {{
 *   target?: string|Element, rows?: any[], columns: SheetColumn[]|(() => SheetColumn[]), label?: string|Record<string, string>,
 *   onChange?: (rows: any[], what: { kind: string, ids: string[] }) => void,
 *   newRow?: Record<string, any>|((beside: any) => Record<string, any>), newId?: () => string,
 *   editable?: boolean, add?: boolean, order?: boolean, locked?: (row: any) => boolean, mayRemove?: (row: any) => boolean,
 *   groupBy?: string|null, groups?: string[], folded?: string[], totals?: boolean, search?: boolean, history?: boolean,
 *   hint?: string|false|Record<string, string>, height?: string, view?: 'auto'|'grid'|'cards', cardsUnder?: number,
 *   widths?: Record<string, number>, onLayout?: (layout: { widths: Record<string, number>, groupBy: string|null, folded: string[] }) => void,
 *   variant?: 'dense'|'plain', look?: string,
 * }} spec  `onChange` gets all rows after each finished change; `what.kind` is edit, paste, cut, clear, fill, add, duplicate, move, remove, restore, undo, redo or
 *   the word given to change(). `add: false` takes no new rows, `order: false` does not let the person move them, `locked` closes a row. `groupBy` puts the rows with the
 *   same text under one heading, and `groups` are the columns its menu offers. `height` is the greatest height as CSS, 'none' for as tall as the rows. A row without an id gets one
 * @returns {{
 *   el: HTMLElement, set: (patch: Record<string, any>) => void, sync: (rows: any[]) => void, rows: () => any[], finish: () => any[],
 *   change: (rows: any[], kind?: string) => void, mark: (id: string, why: { field?: string, message: string }|null) => void,
 *   note: (note: { text: string, tone?: 'err', action?: { label: string, run: () => void } }|null) => void,
 *   problems: () => { id: string, name: string, label: string, text: string, reason: string }[],
 *   undo: () => boolean, redo: () => boolean, canUndo: () => boolean, canRedo: () => boolean,
 *   addRow: (values?: Record<string, any>) => string, focus: (id: string, name?: string) => void,
 *   layout: () => { widths: Record<string, number>, groupBy: string|null, folded: string[] }, destroy: () => void,
 * }}  `set({ rows })` shows other rows and starts Undo anew; `sync(rows)` shows the same rows as they are stored now and keeps Undo; `change(rows)` is one change the person
 *   can undo, such as an import; `mark` says at a cell why the app refused the row
 */
export function sheetGrid(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const keysId = uid('ak-sheetgrid');
  /** @type {any} */
  const g = {
    conf: conf, cols: [], rows: [], view: [], sel: { r: 0, c: 0, r2: 0, c2: 0, whole: false }, undos: [], redos: [],
    folded: new Set((conf.folded || []).map(plain)), matched: null, query: '', widths: Object.assign({}, conf.widths), groupBy: conf.groupBy || null,
    narrow: false, gone: false, editing: null, entry: null, note: null, stamp: 0, parts: {}, heads: [], colEls: [], tfoot: null,
    root: partEl('div', 'ak-root ak-sheetgrid', 'root'),
    bar: partEl('div', 'ak-sheetgrid__bar', 'bar'),
    scroll: partEl('div', 'ak-sheetgrid__scroll', 'scroll'),
    nothing: el('p', { class: 'ak-sheetgrid__none' }),
    cards: partEl('ul', 'ak-sheetgrid__cards', 'cards'),
    foot: partEl('div', 'ak-sheetgrid__foot', 'foot'),
    said: partEl('span', 'ak-sheetgrid__said', 'said', { role: 'status' }),
    handle: partEl('span', 'ak-sheetgrid__handle', 'handle', { 'aria-hidden': 'true' }),
  };
  const keys = el('p', { class: 'ak-sr-only', id: keysId });
  g.root.append(g.bar, g.scroll, g.nothing, g.cards, g.foot, keys);
  if (conf.look) g.root.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(g.root);

  // ── What the files ask of the grid ──────────────────────────────────────────────────────────
  Object.assign(g, {
    newId: function () { return conf.newId ? String(conf.newId()) : newId(); },
    may: function () { return conf.editable !== false; },
    mayAdd: function () { return g.may() && conf.add !== false; },
    mayRemove: function (/** @type {any} */ row) { return g.may() && !(conf.locked && conf.locked(row)) && !(conf.mayRemove && !conf.mayRemove(row)); },
    /** Whether a cell is closed. @param {any} col @param {any} row  null for the line of a new row */
    fixed: function (col, row) {
      if (col.value || col.readonly || !g.may()) return true;
      return !!row && ((!!conf.locked && conf.locked(row)) || (!!col.applies && !col.applies(row)));
    },
    colAt: function (/** @type {string} */ name) { return g.cols.findIndex(function (/** @type {any} */ c) { return c.name === name; }); },
    /** Whether the keyboard is in the grid. */
    has: function () { return !!g.table && g.table.contains(document.activeElement); },
    /** The choice with its corners in order. */
    box: function () {
      const s = g.sel;
      return { r1: Math.min(s.r, s.r2), r2: Math.max(s.r, s.r2), c1: Math.min(s.c, s.c2), c2: Math.max(s.c, s.c2) };
    },
    rowsIn: function (/** @type {number} */ a, /** @type {number} */ b) {
      return g.view.slice(Math.max(a, 0), b + 1).filter(function (/** @type {any} */ v) { return v.k === 'row'; }).map(function (/** @type {any} */ v) { return v.row; });
    },
    /** The chosen rows. */
    picked: function () { const b = g.box(); return g.rowsIn(b.r1, b.r2); },
    layoutChanged: function () { if (conf.onLayout) conf.onLayout(layout()); },
    addRow: addRow,
  });
  rowChanges(g);
  drawing(g);
  editing(g);
  pointing(g);
  bar(g);
  forms(g);

  const layout = function () { return { widths: Object.assign({}, g.widths), groupBy: g.groupBy, folded: Array.from(g.folded) }; };
  /** @param {any[]|undefined} list */
  const withIds = function (list) { return (list || []).map(function (r) { return r.id == null || r.id === '' ? Object.assign({}, r, { id: g.newId() }) : r; }); };

  // ── The frame ───────────────────────────────────────────────────────────────────────────────
  /** @param {any} c */
  function headingCell(c) {
    return el('th', { scope: 'col', 'data-align': alignOf(c), 'data-ak-part': 'head' }, [
      g.heading(c), c.languages ? el('span', { class: 'ak-sheetgrid__lang' }, ' (' + (c.languages.indexOf(i18n.lang()) >= 0 ? i18n.lang() : c.languages[0]) + ')') : null,
      el('span', { class: 'ak-sheetgrid__grip', 'aria-hidden': 'true' }),
    ]);
  }

  /** Everything again: the columns, the language or the kind of view has changed. */
  function frame() {
    const held = g.has(), name = conf.label ? words(conf.label) : ts('rows');
    g.forget(true);
    g.cols = ((typeof conf.columns === 'function' ? conf.columns() : conf.columns) || []).map(function (/** @type {any} */ c) { return Object.assign({ type: 'text' }, c); });
    g.root.dataset.view = g.narrow ? 'cards' : 'grid';
    g.root.toggleAttribute('data-readonly', !g.may());
    if (conf.height) g.root.style.setProperty('--ak-sheetgrid-height', conf.height);
    applyVariant(g.root, conf, ['dense', 'plain']);
    g.scroll.hidden = g.narrow;
    g.cards.hidden = !g.narrow;
    g.cards.setAttribute('aria-label', name);
    keys.textContent = ts('keys');
    g.heads = g.cols.map(headingCell);
    g.corner = el('th', { class: 'ak-sheetgrid__no', 'aria-hidden': 'true' });
    g.thead = el('thead', { on: { pointerdown: g.onHeadDown } }, el('tr', {}, [g.corner].concat(g.heads)));
    g.tbody = el('tbody', { on: { pointerdown: g.onDown, click: g.onClick, dblclick: g.onDouble, contextmenu: g.onContext } });
    g.colEls = g.cols.map(function (/** @type {any} */ c) { return el('col', { vars: { '--ak-sheetgrid-w': (g.widths[c.name] || c.width || WIDTH[c.type] || WIDTH.text) + 'px' } }); });
    g.tfoot = null;
    g.table = partEl('table', 'ak-sheetgrid__table', 'table', {
      role: 'grid', 'aria-multiselectable': 'true', 'aria-readonly': g.may() ? null : 'true', 'aria-label': name, 'aria-describedby': keysId, 'aria-colcount': String(g.cols.length), on: { keydown: g.onKey },
    });
    g.table.append(el('colgroup', {}, [el('col', { class: 'ak-sheetgrid__nocol' })].concat(g.colEls)), g.thead, g.tbody);
    g.scroll.replaceChildren(g.table);
    g.paintBar();
    g.refresh();
    if (held) g.focusCell();
  }

  /** Whether the place now asks for the other view. */
  function measure() {
    const w = g.root.clientWidth;
    const next = conf.view === 'cards' || (conf.view !== 'grid' && w > 0 && w < (conf.cardsUnder || CARDS_UNDER));
    if (next === g.narrow) return false;
    g.endEdit(true);
    g.narrow = next;
    return true;
  }

  // ── The clipboard, the language and the size ────────────────────────────────────────────────
  /** @param {any} e */
  function onClipboard(e) {
    if (g.editing || !g.has()) return;
    if (e.type === 'paste') { e.preventDefault(); g.paste(e.clipboardData.getData('text/plain')); return; }
    if (!g.picked().length) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', g.copyBlock());
    if (e.type === 'cut' && g.may()) g.clearCells('cut');
  }

  let lang = i18n.lang();
  const offLang = i18n.onChange(function () {
    if (g.gone || i18n.lang() === lang) return;
    // The closed groups stay closed under their new names. The open cell belongs to the language it was typed in.
    const closed = g.view.filter(function (/** @type {any} */ v) { return v.k === 'head' && !v.open; }).map(function (/** @type {any} */ v) { return v.group.rows[0].id; });
    g.endEdit(true);
    lang = i18n.lang();
    g.tell('');
    g.folded = new Set();
    frame();
    if (!closed.length) return;
    g.folded = new Set(g.rows.filter(function (/** @type {any} */ r) { return closed.indexOf(r.id) >= 0; }).map(g.groupOf));
    g.refresh();
  });

  CLIPBOARD.forEach(function (t) { document.addEventListener(t, onClipboard); });
  g.scroll.addEventListener('focusin', function () { g.root.dataset.used = ''; });
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(function () { if (!g.gone && measure()) frame(); }) : null;

  /** With values the row is added at the end; without them the line for a new row opens, or the form on a phone. @param {Record<string, any>} [values] */
  function addRow(values) {
    if (values) {
      const row = Object.assign(g.blankRow(null), values);
      if (!values.id) row.id = g.newId();
      g.commit(g.rows.concat(row), 'add', [row.id], { id: row.id, c: 0 });
      return row.id;
    }
    if (g.matched) { g.find(''); g.paintBar(); }
    if (g.narrow) g.openForm(null); else g.go(g.view.length - 1, 0);
    return '';
  }

  /** The rows of the store in place of those that are shown; a row that says the same stays the same object. @param {any[]} list */
  function sync(list) {
    const here = byId(g.rows);
    const next = withIds(list).map(function (r) { const was = here.get(String(r.id)); return was && same(was, r) ? was : r; });
    const asked = g.cols.some(function (/** @type {any} */ c) { return typeof c.options === 'function'; });
    if (asked) { g.cols.forEach(askAgain); g.forget(); }
    if (!asked && next.length === g.rows.length && next.every(function (r, i) { return r === g.rows[i]; })) return;
    g.rows = next;
    if (g.matched) g.matched = g.matching(g.query);
    g.refresh();
  }

  g.rows = withIds(conf.rows);
  measure();
  frame();
  if (watch) watch.observe(g.root);

  return {
    el: g.root,
    /** Any part of the spec. */
    set: function (patch) {
      const p = Object.assign({}, patch);
      const others = Object.keys(p).filter(function (k) { return k !== 'rows'; });
      if (others.length) g.endEdit(true);
      if (p.rows) {
        const next = withIds(p.rows);
        // The same rows again keep Undo; an open cell stays open over other rows.
        if (same(next, g.rows)) delete p.rows;
        else { g.rows = next; g.undos = []; g.redos = []; if (g.matched) g.matched = g.matching(g.query); }
      }
      Object.assign(conf, p);
      if ('groupBy' in p) { g.groupBy = p.groupBy || null; g.folded = new Set(); }
      if (p.folded) g.folded = new Set(p.folded.map(plain));
      if (p.widths) g.widths = Object.assign({}, p.widths);
      if (others.length) { measure(); frame(); } else if (p.rows) g.refresh();
    },
    sync: sync,
    /** All rows, without what is being typed. */
    rows: function () { return g.rows.slice(); },
    /** Ends an open edit, then all rows. Call it before saving. */
    finish: function () { g.endEdit(true); return g.rows.slice(); },
    change: function (next, kind) {
      g.endEdit(true);
      const list = withIds(next), was = byId(g.rows), now = byId(list);
      const gone = g.rows.filter(function (/** @type {any} */ r) { return !now.has(String(r.id)); });
      g.commit(list, kind || 'change', list.filter(function (r) { return was.get(String(r.id)) !== r; }).concat(gone).map(function (r) { return r.id; }));
    },
    mark: g.mark,
    note: function (note) { if (same(g.note, note) && !note) return; g.note = note; g.paintFoot(); },
    problems: g.problems,
    undo: g.undo,
    redo: g.redo,
    canUndo: function () { return g.undos.length > 0; },
    canRedo: function () { return g.redos.length > 0; },
    addRow: addRow,
    focus: g.focus,
    layout: layout,
    destroy: function () {
      if (g.gone) return;
      g.gone = true;
      g.editing = null;
      offLang();
      if (watch) watch.disconnect();
      CLIPBOARD.forEach(function (t) { document.removeEventListener(t, onClipboard); });
      g.dropMenus();
      g.root.remove();
    },
  };
}
