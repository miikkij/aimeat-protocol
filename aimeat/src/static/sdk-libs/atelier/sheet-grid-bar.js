/**
 * @file atelier/sheet-grid-bar.js
 * @description The bar over the rows of the editable grid (sheet-grid.js) and its menus: the search, Undo and
 *   Redo, the grouping, and what can be done to a row, which the same menu offers at the row itself.
 * @structure bar(g) — adds rowActions, openMenu, paintBar, dropMenus to the grid's shared object `g`
 * @usage import { bar } from './sheet-grid-bar.js'; bar(g); g.paintBar();
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el } from './dom.js';
import { menu } from './menu.js';
import { searchBar } from './table.js';
import { ts, many, combo } from './sheet-grid-i18n.js';
import { words } from './sheet-grid-values.js';

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function bar(g) {
  /** @type {ReturnType<typeof menu>|null} */
  let popup = null;
  /** The menus of the bar. @type {ReturnType<typeof menu>[]} */
  let menus = [];
  /** @type {ReturnType<typeof searchBar>|null} */
  let search = null;

  /** What can be done to the chosen rows. @returns {any[]} */
  function rowActions() {
    const list = g.picked(), n = Math.max(list.length, 1), none = !list.length;
    const v = g.view[g.sel.r], line = !!v && v.k === 'row';
    const act = function (/** @type {string} */ id, /** @type {string} */ label, /** @type {() => void} */ run, /** @type {boolean} */ off, /** @type {string} */ hint) {
      return { id: id, label: label, disabled: off, hint: hint, danger: id === 'remove', run: function () { run(); if (!document.querySelector('dialog[open]')) g.focusCell(); } };
    };
    const copies = act('copy', ts('copy'), function () { g.menuCopy(false); }, none, combo('C'));
    if (!g.may()) return [copies];
    const may = g.mayAdd(), moves = g.conf.order !== false;
    return [
      may && act('above', ts('above'), function () { g.insert(-1); }, none, ''),
      may && act('below', ts('below'), function () { g.insert(1); }, false, ''),
      may && act('duplicate', many('duplicate', n), function () { g.duplicate(list); }, none, ''),
      act('remove', many('remove', n), function () { g.remove(list); }, !list.some(g.mayRemove), ''),
      '-',
      moves && act('up', ts('up'), function () { g.move(list, -1); }, none, 'Alt+↑'),
      moves && act('down', ts('down'), function () { g.move(list, 1); }, none, 'Alt+↓'),
      act('form', ts('openForm'), function () { g.openForm(v.row); }, !line, ''),
      '-',
      act('cut', ts('cut'), function () { g.menuCopy(true); }, none, combo('X')),
      copies,
      act('paste', ts('paste'), g.menuPaste, false, combo('V')),
      act('fill', ts('fill'), g.fillDown, none, combo('D')),
      act('clear', ts('clear'), function () { g.clearCells(); }, none, 'Delete'),
    ].filter(Boolean);
  }

  /** @param {{ x: number, y: number }} at @param {boolean} [fromKeys] */
  function openMenu(at, fromKeys) {
    if (popup) popup.destroy();
    popup = menu({ items: rowActions(), label: ts('rowMenu') });
    popup.open(at, fromKeys);
  }

  /** @param {string|null} name */
  function setGroup(name) {
    g.groupBy = name;
    g.folded = new Set();
    g.refresh();
    g.layoutChanged();
    paintBar();
    if (g.parts.group) g.parts.group.focus({ preventScroll: true });
  }

  /** @returns {any[]} */
  function groupItems() {
    const names = (g.conf.groups || g.cols.filter(function (/** @type {any} */ c) { return c.type === 'choice' || c.name === g.conf.groupBy; }).map(function (/** @type {any} */ c) { return c.name; }))
      .filter(function (/** @type {string} */ n) { return g.colAt(n) >= 0; });
    if (!names.length) return [];
    const one = function (/** @type {string|null} */ name, /** @type {string} */ label) {
      return { id: name || 'none', label: label, hint: (g.groupBy || null) === name ? '✓' : '', run: function () { setGroup(name); } };
    };
    const every = function (/** @type {string} */ key, /** @type {() => void} */ run) { return { id: key, label: ts(key), run: function () { run(); g.refresh(); g.layoutChanged(); } }; };
    const list = [one(null, ts('groupNone'))].concat(names.map(function (/** @type {string} */ n) { return one(n, words(g.cols[g.colAt(n)].label) || n); }));
    return !g.groupBy ? list : list.concat(/** @type {any[]} */ (['-', every('openAll', function () { g.folded.clear(); }),
      every('foldAll', function () { g.rows.forEach(function (/** @type {any} */ r) { g.folded.add(g.groupOf(r)); }); })]));
  }

  /** @param {string} label @param {() => void} run @param {string} [cls] */
  const button = function (label, run, cls) { return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost' + (cls ? ' ' + cls : ''), 'data-ak-noguard': true, on: { click: run } }, label); };

  /** A button whose menu is made when it opens. @param {string} label @param {() => any[]} items */
  function menuButton(label, items) {
    const fresh = function () { if (!m.isOpen()) m.set({ items: items() }); };
    const b = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-sheetgrid__menu', 'data-ak-noguard': true, on: { click: fresh, keydown: fresh } }, label);
    const m = menu({ anchor: b, items: [], label: label, align: 'end' });
    menus.push(m);
    return b;
  }

  function dropMenus() {
    menus.forEach(function (m) { m.destroy(); });
    menus = [];
    if (search) search.destroy();
    search = null;
    if (popup && g.gone) popup.destroy();
  }

  function paintBar() {
    dropMenus();
    const box = g.bar, may = g.may();
    g.parts = {};
    box.replaceChildren();
    if (g.conf.search !== false) search = searchBar({ target: box, value: g.query, placeholder: ts('search'), label: ts('search'), onChange: g.find });
    const acts = el('div', { class: 'ak-sheetgrid__acts' });
    const add = g.mayAdd() ? button(ts('add'), function () { g.addRow(); }, 'ak-sheetgrid__add') : null;
    if (add && g.narrow) box.append(add);
    if (may && g.conf.history !== false) {
      g.parts.undo = button(ts('undo'), g.undo);
      g.parts.redo = button(ts('redo'), g.redo);
      g.parts.undo.disabled = !g.undos.length;
      g.parts.redo.disabled = !g.redos.length;
      acts.append(g.parts.undo, g.parts.redo);
    }
    if (groupItems().length) {
      const at = g.groupBy ? g.colAt(g.groupBy) : -1;
      g.parts.group = menuButton(at >= 0 ? ts('group') + ': ' + (words(g.cols[at].label) || g.groupBy).toLowerCase() : ts('group'), groupItems);
      acts.append(g.parts.group);
    }
    if (may && !g.narrow) acts.append(menuButton(ts('rowMenu'), rowActions));
    if (add && !g.narrow) acts.append(add);
    if (acts.children.length) box.append(acts);
    box.hidden = !box.children.length;
  }

  Object.assign(g, { rowActions: rowActions, openMenu: openMenu, paintBar: paintBar, dropMenus: dropMenus });
}
