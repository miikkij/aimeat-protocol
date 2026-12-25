/**
 * @file atelier/line-items.js
 * @description The rows inside one record: the lines of a quote, the steps of a recipe, the hours of a day.
 *   The person adds, changes, moves and removes rows, and all of them are saved together.
 *
 *   NOTHING IS STORED BEFORE SAVE. The part says that changes are not saved, and offers to undo them. A sum
 *   and a calculated column follow the typing at once.
 *
 *   THE PERSON'S CHANGES WIN OVER NEW STORED ROWS. When `set({ items })` brings other rows while there are
 *   unsaved changes, the changes stay and a line says that the stored rows have changed. Made read-only, the
 *   part shows what is stored and keeps the changes until it may be edited again.
 *
 *   A REFUSAL STANDS AT ITS FIELD: onSave throws `{ line, field, message }`, `line` being the row's place in
 *   what it was given, from 0. Without `line` the field is one of `extra`.
 * @parts lineItems root · reason · changed · table · row · number · cell · input · value · calculated · acts · up · down · remove · empty · more · adder · add · extra · totals · bar · refusal · said
 * @variants lineItems dense · plain
 * @tokens lineItems --ak-lineitems-gap
 * @use lineItems edit · list · count
 * @fork lineItems Do not fork it for one more column or sum: a column with `value` and `totals` are functions of your own.
 * @structure lineItems(spec) → { el, rows, extra, dirty, set, destroy }
 * @usage
 *   AIMEAT.atelier.lineItems({ target: '#lines', items: quote.lines,
 *     columns: [{ name: 'what', label: 'What', type: 'text', required: true }, { name: 'n', label: 'Quantity', type: 'number' },
 *       { name: 'price', label: 'Price', type: 'money', currency: 'EUR' }, { name: 'sum', label: 'Total', type: 'money', currency: 'EUR', value: (r) => r.n * r.price }],
 *     totals: (rows) => [{ label: 'Total', value: rows.reduce((s, r) => s + r.sum, 0), type: 'money', strong: true }],
 *     onSave: (rows) => model.quote.save({ id: quote.id, lines: rows }) });
 * @version-history
 *   v0.83.0 — 2026-12-25 — `onChange` of a column fills other cells of the row, and `value` gets the fields under the rows.
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear, resolve, uid, whileBusy } from './dom.js';
import { partEl, applyVariant } from './parts-model.js';
import { toast } from './parts-ui.js';
import { i18n } from './i18n.js';
import { isCollection, follow } from './model-bind.js';
import { partOf, moreButton } from './model-more.js';
import { sourceChoice } from './source-choice.js';
import { extraFields } from './line-extra.js';
import { NUMERIC, isBlank, makeCell, headingOf, textOf, readNumber, showNumber, widthOf } from './line-cells.js';
import { compile } from '../validate/core.js';
import { schemaFromFields } from './form-check.js';
import { tl } from './line-items-i18n.js';

/** How many rows are drawn at first; the rest come with the button under them. */
const DRAWN = 100;

/** @typedef {{ key: string, data: Record<string, any>, node: HTMLElement|null, cells: Map<string, import('./line-cells.js').Cell>, busy: any, fresh?: boolean, told: Record<string, any> }} Row  `told` is what each onChange knew last */

/**
 * @param {{
 *   target?: string|Element, items: any[], label?: string,
 *   columns: { name: string, label: string, type: 'text'|'longtext'|'number'|'money'|'choice'|'yesno'|'date', options?: any, currency?: string,
 *     min?: number, max?: number, step?: number, width?: 'short'|'date'|'medium'|'long'|'full', required?: boolean, readonly?: boolean,
 *     value?: (row: any, all: any[], extra: Record<string, any>) => any, onChange?: (value: any, row: any) => Record<string, any>|void }[],
 *   products?: { from: any, label?: (rec: any) => string, values: (rec: any) => Record<string, any> },
 *   totals?: (rows: any[], extra: Record<string, any>) => { label: string, value: any, type?: string, currency?: string, strong?: boolean }[],
 *   extra?: any[], editable?: boolean, reason?: string,
 *   onSave?: (rows: any[], extra: Record<string, any>) => any, onChange?: (rows: any[], extra: Record<string, any>) => void,
 *   add?: false|string|{ label?: string, values?: Record<string, any>|(() => Record<string, any>) }, variant?: 'dense'|'plain', layout?: 'table'|'cards', look?: string,
 * }} spec  `layout: 'cards'` gives every row its own block with the labels in it, for a row of eight fields or more; a column with `value` is calculated from the row, in the order of the columns, and its value is in the
 *   rows that `totals`, onSave and rows() get. `onChange` of a column answers what its new value changes in the
 *   row, once the person has left the field or made the choice: a product brings its price. `add: false` takes no new rows; a text is the button's label
 * @returns {{ el: HTMLElement, rows: () => any[], extra: () => Record<string, any>, dirty: () => boolean, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function lineItems(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = partEl('div', 'ak-root ak-lineitems', 'root');
  const reason = partEl('p', 'ak-lineitems__reason', 'reason');
  const changedLine = partEl('p', 'ak-lineitems__changed', 'changed', { role: 'status' });
  const scroll = el('div', { class: 'ak-lineitems__scroll' });
  const empty = partEl('p', 'ak-lineitems__empty', 'empty');
  const more = moreButton(function () { shown += DRAWN; paint(); });
  const adder = partEl('div', 'ak-lineitems__adder', 'adder');
  const under = el('div', { class: 'ak-lineitems__under' });
  const extraBox = partEl('div', 'ak-lineitems__extra', 'extra');
  const totalsBox = partEl('dl', 'ak-lineitems__totals', 'totals');
  const refusal = partEl('p', 'ak-form__error', 'refusal', { role: 'alert' });
  const said = partEl('p', 'ak-lineitems__said', 'said', { role: 'status' });
  const bar = partEl('div', 'ak-lineitems__bar', 'bar');
  under.append(extraBox, totalsBox);
  root.append(reason, changedLine, scroll, empty, more.el, adder, under, refusal, bar, said);
  refusal.hidden = true;
  if (conf.target) resolve(conf.target).appendChild(root);

  let gone = false;
  let shown = DRAWN;
  /** @type {Row[]} */
  let rows = [];
  /** The rows as they are stored. @type {any[]} */
  let stored = [];
  /** The fields under the rows as they are stored. @type {Record<string, any>} */
  let storedExtra = {};
  let conflict = false;
  /** While a save is on its way: what set() brought meanwhile. @type {{ patch: any }|null} */
  let saving = null;
  /** Unsaved changes of a part that was made read-only: it shows what is stored, and they come back with the right to edit. @type {{ rows: Row[], extra: any }|null} */
  let aside = null;
  /** @type {HTMLElement|null} */
  let body = null;
  /** @type {any} */
  let checker = null;
  /** @type {(() => void)[]} */
  let offs = [];
  /** @type {{ close: () => void }[]} */
  let toasts = [];

  const editable = () => conf.editable !== false;
  const columns = () => /** @type {any[]} */ (conf.columns || []);
  const askedColumns = () => columns().filter(function (c) { return !c.value && !c.readonly; });

  // ── What the rows hold ──────────────────────────────────────────────────────────────────────
  /** Each row with its numbers as numbers and with the calculated columns. A number that is empty or cannot be
   *  read is null, which counts as 0 in a product or a sum, so one new row does not take the whole sum away. @param {any[]} list */
  function viewsOf(list) {
    const cols = columns();
    const all = list.map(function (data) {
      const v = Object.assign({}, data);
      cols.forEach(function (c) {
        if (c.value || NUMERIC.indexOf(c.type) < 0) return;
        const n = readNumber(v[c.name]);
        v[c.name] = Number.isNaN(n) ? null : n;
      });
      return v;
    });
    const counted = cols.filter(function (c) { return c.value; });
    const under = counted.length ? extra.read() : {};
    all.forEach(function (v) { counted.forEach(function (c) { v[c.name] = c.value(v, all, under); }); });
    return all;
  }
  const datas = () => rows.map(function (r) { return r.data; });
  const views = () => viewsOf(datas());

  /** A row as text, to compare: without what is calculated and what is empty. @param {any} data @param {boolean} [noId] */
  function stampOf(data, noId) {
    const counted = columns().filter(function (c) { return c.value; }).map(function (c) { return c.name; });
    return JSON.stringify(Object.keys(data).filter(function (k) { return !isBlank(data[k]) && counted.indexOf(k) < 0 && !(noId && k === 'id'); }).sort()
      .map(function (k) { return [k, Number.isNaN(data[k]) ? 'unread' : data[k]]; }));
  }
  const stampAll = function (/** @type {any[]} */ list) { return list.map(function (d) { return stampOf(d); }).join('\n'); };
  const extra = extraFields(extraBox, changed);
  const extraChanged = () => JSON.stringify(extra.raw()) !== JSON.stringify(storedExtra);
  const dirty = () => (editable() ? stampAll(datas()) !== stampAll(stored) || extraChanged() : !!aside);

  const copyOf = function (/** @type {any[]} */ list) { return (list || []).map(function (x) { return Object.assign({}, x); }); };
  /** @param {any} data @param {boolean} [fresh] @returns {Row} */
  const rowOf = function (data, fresh) { return { key: uid('ak-line'), data: data, node: null, cells: new Map(), busy: null, fresh: !!fresh, told: Object.assign({}, data) }; };

  /** Show these rows. One that says the same as before keeps its place on the page, and the keyboard with it. @param {any[]} list */
  function load(list) {
    const before = rows;
    rows = copyOf(list).map(function (data, i) {
      const old = before[i];
      if (!old || stampOf(old.data, true) !== stampOf(data, true)) return rowOf(data);
      old.data = data;
      old.told = Object.assign({}, data);
      old.cells.forEach(function (c) { c.mark(''); });
      return old;
    });
  }
  function closeToasts() { toasts.forEach(function (t) { t.close(); }); toasts = []; }
  function offerUndo(/** @type {string} */ title, /** @type {string} */ sub, /** @type {() => void} */ undo) {
    toasts.push(toast({ title: title, sub: sub || undefined, action: { label: tl('undo'), onPick: function () { if (!gone) { undo(); changed(); paint(); } } } }));
  }

  // ── What the person does ────────────────────────────────────────────────────────────────────
  function changed() {
    said.textContent = '';
    refusal.hidden = true;
    const now = views();
    paintCounted(now);
    paintBar();
    if (conf.onChange) conf.onChange(now, extra.read());
  }
  function typed(/** @type {Row} */ row, /** @type {any} */ col, /** @type {any} */ value, /** @type {boolean} */ left) {
    const other = left && col.onChange && !Number.isNaN(value) && (row.told[col.name] ?? null) !== (value ?? null) ? col.onChange(value, Object.assign({}, row.data, { [col.name]: value })) : null;
    row.data[col.name] = value;
    if (left) row.told[col.name] = value;
    if (other) {
      Object.assign(row.data, other);
      Object.keys(other).forEach(function (n) { const c = row.cells.get(n); if (c) { c.show(other[n]); c.mark(''); } row.told[n] = other[n]; });
    }
    const cell = row.cells.get(col.name);
    // Nothing is said while a field is written the first time; a sentence that is there follows the typing.
    if (cell && (left || cell.input.hasAttribute('aria-invalid'))) cell.mark(problemsOf(row)[col.name] || '');
    changed();
  }
  /** What is wrong in one row, by column. @param {Row} row @returns {Record<string, string>} */
  function problemsOf(row) {
    const asked = askedColumns();
    if (!checker) {
      checker = compile(schemaFromFields(asked.map(function (c) {
        return { name: c.name, label: c.label, type: NUMERIC.indexOf(c.type) >= 0 ? 'number' : c.type === 'yesno' ? 'checkbox' : 'text', required: !!c.required && c.type !== 'yesno', min: c.min, max: c.max };
      })));
    }
    /** @type {Record<string, any>} */
    const given = {};
    /** @type {Record<string, string>} */
    const out = {};
    asked.forEach(function (c) {
      const v = row.data[c.name];
      const numeric = NUMERIC.indexOf(c.type) >= 0;
      const n = numeric ? readNumber(v) : null;
      if (Number.isNaN(n)) out[c.name] = tl('number', { example: showNumber(12.5, true) });
      given[c.name] = c.type === 'yesno' ? !!v : isBlank(v) ? null : numeric ? n : String(v);
    });
    const found = checker.check(given, { lang: i18n.lang() }).fields;
    Object.keys(found).forEach(function (n) { if (!out[n]) out[n] = found[n].message; });
    return out;
  }

  function focusIn(/** @type {Row} */ row, /** @type {string} */ part) {
    const node = row.node && /** @type {HTMLElement|null} */ (row.node.querySelector('[data-ak-part="' + part + '"]'));
    if (node) node.focus();
  }
  function move(/** @type {Row} */ row, /** @type {number} */ by) {
    const at = rows.indexOf(row);
    if (at < 0 || !rows[at + by]) return;
    rows.splice(at, 1);
    rows.splice(at + by, 0, row);
    changed();
    paint();
    // A row that moved on the page has lost the keyboard, and the button at the end of the way is off.
    const first = at + by === 0;
    const last = at + by === rows.length - 1;
    focusIn(row, by < 0 ? (first ? 'down' : 'up') : (last ? 'up' : 'down'));
  }
  function remove(/** @type {Row} */ row) {
    const at = rows.indexOf(row);
    if (at < 0) return;
    const title = columns().map(function (c) { return c.value || c.type === 'yesno' ? '' : textOf(c, row.data[c.name]); }).find(Boolean) || '';
    rows.splice(at, 1);
    offerUndo(tl('removed'), title, function () { rows.splice(Math.min(at, rows.length), 0, row); });
    changed();
    paint();
    const next = rows[at] || rows[at - 1];
    if (next && next.node) focusIn(next, 'remove');
    else { const b = /** @type {HTMLElement|null} */ (adder.querySelector('[data-ak-part="add"]')); if (b) b.focus(); }
  }
  function addRow() {
    const own = conf.add && typeof conf.add === 'object' ? conf.add.values : null;
    const product = conf.products ? products.rec() : null;
    const data = Object.assign({}, typeof own === 'function' ? own() : own, product ? conf.products.values(product) : null);
    const row = rowOf(data, true);
    rows.push(row);
    products.set('');
    changed();
    paint();
    if (row.node) focusIn(row, 'input');
  }
  function reset() {
    const held = rows;
    const heldExtra = extra.raw();
    closeToasts();
    conflict = false;
    rows = [];
    load(stored);
    extra.write(storedExtra);
    shown = DRAWN;
    changed();
    paint();
    offerUndo(tl('wasReset'), '', function () { rows = held; extra.write(heldExtra); });
  }

  // ── Saving ──────────────────────────────────────────────────────────────────────────────────
  /** Draw a row that is further down than what is drawn. @param {Row} row */
  function reach(row) { if (!row.node || !row.node.isConnected) { row.fresh = true; paint(); } }

  /** Show every problem, and answer whether there is none. */
  function right() {
    /** @type {any} */
    let first = null;
    rows.forEach(function (row) {
      const wrong = problemsOf(row);
      const names = Object.keys(wrong);
      if (names.length && !first) { reach(row); first = (row.cells.get(names[0]) || { input: null }).input; }
      row.cells.forEach(function (cell, name) { cell.mark(wrong[name] || ''); });
    });
    const under = extra.wrong();
    const at = first || under;
    if (at) at.focus();
    return !at;
  }
  function refuse(/** @type {any} */ e, /** @type {Row[]} */ sent) {
    const message = (e && e.message) || (typeof e === 'string' && e) || tl('failed');
    const line = e && e.line != null && e.line !== '' ? sent[Number(e.line)] : null;
    if (line && rows.indexOf(line) >= 0) {
      reach(line);
      const cell = line.cells.get(e.field);
      if (cell) { cell.mark(message); if (cell.input) cell.input.focus(); else focusIn(line, 'input'); return; }
    } else if (e && e.field && (e.line == null || e.line === '') && extra.refuse(e.field, message)) return;
    refusal.textContent = (line ? tl('row', { n: rows.indexOf(line) + 1 }) + ': ' : '') + message;
    refusal.hidden = false;
  }
  async function save(/** @type {HTMLElement} */ button) {
    refusal.hidden = true;
    if (saving || !right()) return;
    const sent = rows.slice();
    const held = copyOf(datas());
    const heldExtra = extra.raw();
    const wait = { patch: /** @type {any} */ (null) };
    saving = wait;
    paintBar();
    /** @type {any} */
    let failed = null;
    let done = false;
    const given = /** @type {[any[], Record<string, any>]} */ ([views(), extra.read()]);
    try {
      done = (await whileBusy(button, Promise.resolve().then(function () { return conf.onSave(given[0], given[1]); }))) !== false;
    } catch (e) { failed = { e: e }; }
    saving = null;
    if (gone) return;
    if (done) {
      stored = held;
      storedExtra = heldExtra;
      conf.extra = conf.extra && conf.extra.map(function (/** @type {any} */ f) { return f.name in given[1] ? Object.assign({}, f, { value: given[1][f.name] }) : f; });
      conflict = false;
      closeToasts();
    }
    if (wait.patch) handle.set(wait.patch);
    paintBar();
    if (failed) { refuse(failed.e, sent); return; }
    if (done && !dirty()) { said.textContent = tl('saved'); keepKeyboard(); }
  }
  /** The Save button is gone after a save; the keyboard goes on from the part itself. */
  function keepKeyboard() {
    const at = document.activeElement;
    if (at && at !== document.body && at.isConnected && !bar.contains(at)) return;
    root.setAttribute('tabindex', '-1');
    root.focus({ preventScroll: true });
  }

  // ── Drawing ─────────────────────────────────────────────────────────────────────────────────
  /** @param {Row} row */
  function build(row) {
    const tr = partEl('tr', 'ak-lineitems__row', 'row');
    tr.appendChild(partEl('th', 'ak-lineitems__no', 'number', { scope: 'row' }));
    row.cells = new Map();
    columns().forEach(function (col) {
      const cell = makeCell(col, row.key + '-' + uid('c'), row.data[col.name], editable() ? function (v, left) { typed(row, col, v, left); } : null);
      row.cells.set(col.name, cell);
      tr.appendChild(cell.td);
    });
    if (editable()) {
      const act = function (/** @type {string} */ part, /** @type {string} */ sign, /** @type {() => void} */ run) {
        return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-lineitems__act', 'data-ak-part': part, 'data-ak-noguard': true, on: { click: run } }, el('span', { 'aria-hidden': 'true' }, sign));
      };
      tr.appendChild(partEl('td', 'ak-lineitems__acts', 'acts')).append(
        act('up', '↑', function () { move(row, -1); }), act('down', '↓', function () { move(row, 1); }), act('remove', '✕', function () { remove(row); }));
    }
    row.node = tr;
  }
  /** The whole table again, after another set of columns or another language. */
  function rebuild() {
    checker = null;
    rows.forEach(function (r) { r.node = null; });
    clear(scroll);
    const label = conf.label || tl('rows');
    body = el('tbody');
    scroll.appendChild(partEl('table', 'ak-lineitems__table', 'table', { 'aria-label': label })).append(el('thead', {}, el('tr', {}, [
      el('th', { scope: 'col', class: 'ak-lineitems__no' }, el('span', { class: 'ak-sr-only' }, tl('no'))),
    ].concat(columns().map(function (c) {
      return el('th', { scope: 'col', 'data-ak-w': widthOf(c), class: NUMERIC.indexOf(c.type) >= 0 ? 'ak-lineitems__cell--num' : null }, [headingOf(c), c.required && editable() ? el('span', { class: 'ak-form__req', 'aria-hidden': 'true' }, '*') : null]);
    }), editable() ? [el('th', { scope: 'col' }, el('span', { class: 'ak-sr-only' }, tl('acts')))] : []))), body);
    // A table with no fields in it is scrolled with the keyboard only when the box itself takes it.
    if (editable()) ['tabindex', 'role', 'aria-label'].forEach(function (a) { scroll.removeAttribute(a); });
    else { scroll.setAttribute('tabindex', '0'); scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', label); }
  }
  /** Rows, buttons and sums as they are now. */
  function paint() {
    const host = /** @type {HTMLElement} */ (body);
    const part = partOf(rows, shown, function (r) { return !!r.fresh; });
    const nodes = new Set(part.rows.map(function (r) { return r.node; }));
    Array.from(host.children).forEach(function (n) { if (!nodes.has(/** @type {HTMLElement} */ (n))) n.remove(); });
    part.rows.forEach(function (row, i) {
      if (!row.node) build(row);
      const node = /** @type {HTMLElement} */ (row.node);
      // Only what is out of its place is moved, so the field the person is in keeps the keyboard.
      if (host.children[i] !== node) host.insertBefore(node, host.children[i] || null);
    });
    const place = new Map(rows.map(function (r, i) { return [r, i]; }));
    part.rows.forEach(function (row) {
      const at = Number(place.get(row));
      const node = /** @type {HTMLElement} */ (row.node);
      /** @type {HTMLElement} */ (node.firstChild).textContent = String(at + 1);
      if (!editable()) return;
      /** @type {[string, boolean][]} */ ([['up', at === 0], ['down', at === rows.length - 1], ['remove', false]]).forEach(function (one) {
        const b = /** @type {HTMLButtonElement} */ (node.querySelector('[data-ak-part="' + one[0] + '"]'));
        b.setAttribute('aria-label', tl(one[0], { n: at + 1 }));
        b.disabled = one[1];
      });
    });
    more.set(part.left);
    scroll.hidden = !rows.length;
    empty.hidden = !!rows.length;
    empty.textContent = tl('none');
    paintCounted(views());
    paintBar();
  }
  /** The calculated columns and the sums. @param {any[]} now */
  function paintCounted(now) {
    const counted = columns().filter(function (c) { return c.value; });
    rows.forEach(function (row, i) {
      if (row.node) counted.forEach(function (c) { const cell = row.cells.get(c.name); if (cell) cell.show(now[i][c.name]); });
    });
    const list = conf.totals ? conf.totals(now, extra.read()) || [] : [];
    const currency = (columns().find(function (c) { return c.type === 'money' && c.currency; }) || {}).currency;
    clear(totalsBox);
    totalsBox.hidden = !list.length;
    list.forEach(function (/** @type {any} */ t) {
      totalsBox.appendChild(el('div', { class: 'ak-lineitems__total', 'data-ak-strong': !!t.strong }, [el('dt', {}, t.label), el('dd', {}, textOf(Object.assign({ currency: currency }, t), t.value))]));
    });
  }
  /** The bar stands only while there is something to save. */
  function paintBar() {
    const open = editable() && dirty();
    if (!open && !aside) conflict = false;
    bar.hidden = !(open && conf.onSave);
    changedLine.hidden = !conflict && !aside;
    if (aside) { clear(changedLine); changedLine.append(el('span', {}, tl('aside'))); } else if (conflict && !changedLine.firstChild) {
      changedLine.append(el('span', {}, tl('changed')), el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-act': 'stored', 'data-ak-noguard': true, on: { click: reset } }, tl('showStored')));
    } else if (!conflict) clear(changedLine);
    if (!bar.firstChild) {
      const saveButton = el('button', { type: 'button', class: 'ak-btn ak-btn--primary', 'data-ak-act': 'save', 'data-ak-noguard': true }, tl('save'));
      saveButton.addEventListener('click', function () { save(saveButton); });
      bar.append(el('p', { class: 'ak-lineitems__unsaved', role: 'status' }), el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-act': 'reset', 'data-ak-noguard': true, on: { click: reset } }, tl('reset')), saveButton);
    }
    const note = /** @type {HTMLElement} */ (bar.firstChild);
    // The words come when the bar does, so a screen reader reads them once.
    const text = bar.hidden ? '' : tl('unsaved');
    if (note.textContent !== text) note.textContent = text;
    /** @type {HTMLButtonElement} */ (bar.children[1]).disabled = !!saving;
  }

  const productBox = el('div', { class: 'ak-lineitems__products' });
  const products = sourceChoice({ target: productBox, label: function () { return tl('product'); }, first: function () { return tl('own'); }, hint: function () { return tl('pickOwn'); }, labelOf: function () { return conf.products && conf.products.label; }, onPick: function () { /* the row is made by the button, so the arrow keys can go through the list */ } });
  function paintProducts() { productBox.hidden = !conf.products; if (conf.products) products.paint(conf.products.from); }
  function paintAdder() {
    adder.hidden = !editable() || conf.add === false;
    clear(adder);
    const label = typeof conf.add === 'string' ? conf.add : (conf.add && conf.add.label) || tl('add');
    adder.append(productBox, el('button', { type: 'button', class: 'ak-btn', 'data-ak-part': 'add', 'data-ak-noguard': true, on: { click: addRow } }, label));
    paintProducts();
  }

  /** Everything that does not come from the rows. */
  function frame() {
    root.removeAttribute('data-ak-rows');
    if (conf.layout === 'cards') root.setAttribute('data-ak-rows', 'cards');
    root.removeAttribute('data-ak-variant');
    applyVariant(root, conf, ['dense', 'plain']);
    if (conf.look) root.setAttribute('data-ak-look', conf.look); else root.removeAttribute('data-ak-look');
    root.toggleAttribute('data-ak-readonly', !editable());
    reason.textContent = conf.reason || '';
    reason.hidden = editable() || !conf.reason;
    clear(bar);
    clear(changedLine);
    rebuild();
    paintAdder();
  }
  function followAll() {
    offs.forEach(function (off) { off(); });
    offs = [i18n.onChange(function () { const raw = extra.raw(); extra.draw(conf.extra, editable()); extra.write(raw); frame(); paint(); })];
    if (conf.products && isCollection(conf.products.from)) offs.push(follow(conf.products.from, paintProducts, [], root));
  }

  /** New stored rows or fields. @param {any} p @param {boolean} wasEditable @param {boolean} wasDirty */
  function arrive(p, wasEditable, wasDirty) {
    const mine = wasDirty;
    const before = stampAll(stored);
    const was = storedExtra;
    const typedNow = extra.raw();
    if (p.items !== undefined) stored = copyOf(p.items);
    const leaves = wasEditable && !editable();
    if (leaves && mine) aside = { rows: rows, extra: typedNow };
    if (p.extra !== undefined || editable() !== wasEditable) {
      extra.draw(conf.extra, editable());
      storedExtra = extra.raw();
      // Only what the person changed goes over the new values.
      if (mine && wasEditable && editable()) extra.write(Object.fromEntries(Object.keys(typedNow).filter(function (k) { return k in storedExtra && JSON.stringify(typedNow[k]) !== JSON.stringify(was[k]); }).map(function (k) { return [k, typedNow[k]]; })));
    }
    if (!editable()) { closeToasts(); load(stored); }
    else if (!wasEditable && aside) { rows = aside.rows; extra.write(aside.extra); aside = null; }
    if (!mine) { if (p.items !== undefined) { closeToasts(); load(stored); } return; }
    if (before !== stampAll(stored) || (p.extra !== undefined && Object.keys(storedExtra).some(function (k) { return k in was && JSON.stringify(was[k]) !== JSON.stringify(storedExtra[k]); }))) conflict = true;
  }

  const handle = {
    el: root,
    /** The rows as they are on the screen, the calculated columns with them. */
    rows: views,
    /** The values of the fields under the rows. */
    extra() { return extra.read(); },
    /** Whether there are changes that are not saved. */
    dirty: dirty,
    /** Any part of the spec. `items` and `extra` are what is stored now; unsaved changes stay. @param {Record<string, any>} patch */
    set(patch) {
      const p = patch || {};
      // What a save itself brings back is compared with what was saved, once that is known.
      if (saving) { saving.patch = Object.assign({}, saving.patch, p); return; }
      const wasEditable = editable();
      const wasDirty = dirty();
      const sameExtra = p.extra !== undefined && JSON.stringify(p.extra) === JSON.stringify(conf.extra);
      Object.assign(conf, p);
      // Fields that say the same are not drawn again: the person may be in one of them.
      arrive(sameExtra ? Object.assign({}, p, { extra: undefined }) : p, wasEditable, wasDirty);
      if (Object.keys(p).some(function (k) { return k !== 'items' && k !== 'extra' && k !== 'totals'; })) frame();
      if ('products' in p) followAll();
      paint();
    },
    destroy() {
      if (gone) return;
      gone = true;
      offs.forEach(function (off) { off(); });
      closeToasts();
      products.destroy();
      extra.destroy();
      root.remove();
    },
  };

  stored = copyOf(conf.items);
  load(stored);
  extra.draw(conf.extra, editable());
  storedExtra = extra.raw();
  frame();
  paint();
  followAll();
  return handle;
}
