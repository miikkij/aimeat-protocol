/**
 * @file atelier/sheet-grid-edit.js
 * @description Entering a value in the editable grid (sheet-grid.js): the cell that opens, what closes it, the
 *   field that fits each type, and the keys of the grid itself.
 *
 *   Typing replaces, F2 opens, Enter accepts and goes down, Tab accepts and goes right, Escape drops. TAB LEAVES
 *   THE GRID when nothing is being entered; after an entry it goes on along the row, and leaves from the last cell.
 * @structure editing(g) — adds edit, endEdit, control, pickedValue, heading, fold, onKey to the grid's shared object `g`
 * @usage import { editing } from './sheet-grid-edit.js'; editing(g); g.edit(false);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el } from './dom.js';
import { ts } from './sheet-grid-i18n.js';
import { emptyOf, isBlank, isNumeric, langOf, optionsOf, readValue, same, words } from './sheet-grid-values.js';

/** How far Page Up and Page Down go. */
const PAGE = 12;
/** The choice in the list that stands for a stored value the choices do not hold. */
const HELD = '\u0001';

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function editing(g) {
  /** The words over a column, with its currency or unit. @param {any} col */
  function heading(col) {
    const label = words(col.label) || col.name;
    const unit = col.type === 'money' ? String(col.currency || '') : words(col.unit);
    return label + (unit && !/\p{Sc}/u.test(label) && label.indexOf(unit) < 0 ? ' (' + unit + ')' : '');
  }

  /** The next line up or down that takes values: an entry passes over the headings. @param {number} by */
  function beside(by) {
    let r = g.sel.r + by;
    while (g.view[r] && g.view[r].k === 'head') r += by;
    return g.view[r] ? r : g.sel.r;
  }

  /** The field for one value: in the open cell, and in the form of a row. @param {any} col @param {string} text @param {any} old @param {boolean} inForm @returns {any} */
  function control(col, text, old, inForm) {
    if (col.type === 'choice') {
      const list = optionsOf(col);
      const held = list.find(function (o) { return String(o.value) === String(old); });
      const first = isBlank(old) || !col.required ? [{ value: '', label: ts('unset') }] : [];
      const lost = held || isBlank(old) ? [] : [{ value: HELD, label: String(old) }];
      const s = /** @type {any} */ (el('select', { class: 'ak-input' }, first.concat(lost, list).map(function (o) { return el('option', { value: String(o.value) }, o.label); })));
      s.value = held ? String(held.value) : isBlank(old) ? '' : HELD;
      return s;
    }
    if (col.type === 'longtext') { const a = /** @type {any} */ (el('textarea', { class: 'ak-input', rows: '1' })); a.value = text; return a; }
    if (inForm && col.type === 'yesno') { const b = /** @type {any} */ (el('input', { type: 'checkbox', class: 'ak-check' })); b.checked = !!old; return b; }
    const i = /** @type {any} */ (el('input', { class: 'ak-input', type: 'text', autocomplete: 'off', inputmode: isNumeric(col) ? 'decimal' : null }));
    i.value = text;
    return i;
  }

  /** The value of the choice made in a list. @param {any} col @param {string} text @param {any} old */
  function pickedValue(col, text, old) {
    const o = optionsOf(col).find(function (x) { return String(x.value) === text; });
    return o ? o.value : text === '' ? readValue(col, '', old).value : old;
  }

  /** @param {boolean} [over]  true: typed over, so the cell opens empty */
  function edit(over) {
    const v = g.view[g.sel.r], col = g.cols[g.sel.c];
    if (!v || v.k === 'head' || !col || g.editing) return;
    const row = v.k === 'row' ? v.row : null;
    if (g.fixed(col, row)) return;
    const td = g.tdAt(g.sel.r, g.sel.c);
    const old = row ? row[col.name] : emptyOf(col);
    g.sel = { r: g.sel.r, c: g.sel.c, r2: g.sel.r, c2: g.sel.c, whole: false };
    if (col.type === 'yesno') { write(v, col, !old); return; }
    const pick = col.type === 'choice';
    const input = control(col, row ? g.openText(row, g.sel.c) : '', old, false);
    input.className = 'ak-sheetgrid__editor';
    input.setAttribute('aria-label', heading(col) + ', ' + (row ? ts('row', { n: g.rows.indexOf(row) + 1 }) : ts('newRow')));
    input.setAttribute('data-ak-part', 'editor');
    if (over && !pick) input.value = '';
    // The page can change its language while the cell is open: the text belongs to the one it was opened in.
    g.editing = { td: td, input: input, v: v, col: col.languages ? Object.assign({}, col, { lang: langOf(col) }) : col, old: old, over: !!over, pick: pick };
    if (g.entry === null) g.entry = g.sel.c;
    g.handle.remove();
    td.appendChild(input);
    input.focus({ preventScroll: true });
    input.addEventListener('keydown', onEditKey);
    input.addEventListener('blur', function () {
      // Another window takes the focus too, and the person comes back to the open cell.
      if (g.editing && g.editing.input === input && (!document.hasFocus || document.hasFocus())) endEdit(true);
    });
    if (pick) { openList(input, !over); return; }
    if (over) return;
    if (row && g.lookAt(row, g.sel.c).dim) input.select(); else if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length);
  }

  /** @param {any} input @param {boolean} now */
  function openList(input, now) {
    // With the list open the browser says "change" once, at the choice; a closed list says it at every key.
    let open = false;
    if (now && input.showPicker) {
      try { input.showPicker(); open = true; } catch (e) { console.debug('aimeat-atelier: the list of choices opens with a key here', e); }
    }
    input.addEventListener('change', function () { if (open) { endEdit(true); g.focusCell(); } });
  }

  /** @param {any} v @param {any} col @param {any} value @param {any} [to] */
  function write(v, col, value, to) {
    if (v.k !== 'new') { g.put(new Map([[v.id, { [col.name]: value }]]), 'edit', to); return; }
    const row = g.blankRow(null);
    if (same(value, row[col.name]) || isBlank(value)) { g.refresh(to); return; }
    row[col.name] = value;
    if (to && to.own) to.id = row.id;
    g.put(new Map(), 'edit', to || { id: row.id, c: g.sel.c }, [row]);
  }

  /** Close the open cell; `to` is where the choice goes, `own` meaning the same row. @param {boolean} save @param {any} [to] */
  function endEdit(save, to) {
    const e = g.editing;
    if (!e) return;
    g.editing = null;
    const text = e.input.value, held = g.has();
    e.input.remove();
    g.stale(e.v.id, g.sel.c);
    const at = to || (held ? { id: e.v.id, c: g.sel.c, own: true } : null);
    const now = e.v.k === 'row' ? g.rows.find(function (/** @type {any} */ r) { return r.id === e.v.id; }) : e.v;
    if (save && now) write(e.v, e.col, e.pick ? pickedValue(e.col, text, e.old) : readValue(e.col, text, e.old).value, at);
    else g.refresh(at);
    if (held) g.focusCell();
  }

  /** @param {KeyboardEvent} ev */
  function onEditKey(ev) {
    const e = g.editing;
    if (!e || ev.isComposing) return;
    const mine = function () { ev.preventDefault(); ev.stopPropagation(); };
    const long = e.col.type === 'longtext';
    const upDown = (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && e.over && !e.pick && !long;
    if (ev.key === 'Escape') { mine(); g.entry = null; endEdit(false); return; }
    if (ev.key === 'Enter' && (ev.altKey || ev.shiftKey) && long) { mine(); e.input.setRangeText('\n', e.input.selectionStart, e.input.selectionEnd, 'end'); return; }
    if (ev.key === 'Enter' || upDown) {
      mine();
      const next = g.view[beside(ev.shiftKey || ev.key === 'ArrowUp' ? -1 : 1)], c = upDown ? g.sel.c : g.entry;
      g.entry = null;
      endEdit(true, { id: next.id, c: c });
    } else if (ev.key === 'Tab') {
      mine();
      const c = g.sel.c + (ev.shiftKey ? -1 : 1), inside = c >= 0 && c < g.cols.length;
      endEdit(true, { id: e.v.id, c: inside ? c : g.sel.c, own: true });
      if (!inside) g.entry = null;
    }
  }

  // ── The keys of the grid ──
  /** Open or close a group. @param {any} v */
  function fold(v) {
    if (!g.folded.delete(v.group.key)) g.folded.add(v.group.key);
    g.refresh({ id: v.id, c: g.sel.c });
    g.layoutChanged();
  }

  /** @param {any} next */
  function choose(next) { g.sel = Object.assign({ whole: false }, next); g.paintChoice(); g.paintFoot(); }

  /** The keys with Ctrl or Command. @param {KeyboardEvent} e @returns {boolean} whether it was one of them */
  function onShortcut(e) {
    const end = g.view.length - 1, wide = g.cols.length - 1;
    switch (e.key.toLowerCase()) {
      case 'z': if (e.shiftKey) g.redo(); else g.undo(); return true;
      case 'y': g.redo(); return true;
      case 'a': choose({ r: 0, c: 0, r2: end, c2: wide }); return true;
      case 'd': if (g.may()) g.fillDown(); return true;
      case ' ': choose({ r: 0, r2: end, c: g.sel.c, c2: g.sel.c2 }); return true;
      default: return false;
    }
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (g.editing || !g.view.length || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey, key = e.key, v = g.view[g.sel.r], end = g.view.length - 1, wide = g.cols.length - 1;
    const mine = function () { e.preventDefault(); };
    const at = e.shiftKey ? { r: g.sel.r2, c: g.sel.c2 } : { r: g.sel.r, c: g.sel.c };
    const to = function (/** @type {number} */ r, /** @type {number} */ c) { mine(); g.go(r, c, { extend: e.shiftKey, whole: e.shiftKey && g.sel.whole }); };
    if (e.altKey && (key === 'ArrowUp' || key === 'ArrowDown') && !mod) { mine(); if (g.may()) g.move(g.picked(), key === 'ArrowUp' ? -1 : 1); return; }
    if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      mine();
      const r = g.tdAt(g.sel.r, g.sel.c).getBoundingClientRect();
      g.openMenu({ x: r.left + 12, y: r.bottom }, true);
      return;
    }
    if (mod && !e.altKey && onShortcut(e)) { mine(); return; }
    if (v && v.k === 'head' && (key === 'Enter' || key === ' ' || (key === 'ArrowLeft' && v.open) || (key === 'ArrowRight' && !v.open))) { mine(); fold(v); return; }
    switch (key) {
      case 'ArrowDown': to(mod ? end : at.r + 1, at.c); return;
      case 'ArrowUp': to(mod ? 0 : at.r - 1, at.c); return;
      case 'ArrowRight': to(at.r, mod ? wide : at.c + 1); return;
      case 'ArrowLeft': to(at.r, mod ? 0 : at.c - 1); return;
      case 'Home': to(mod ? 0 : at.r, 0); return;
      case 'End': to(mod ? end : at.r, wide); return;
      case 'PageDown': to(at.r + PAGE, at.c); return;
      case 'PageUp': to(at.r - PAGE, at.c); return;
      case 'Enter': { const c = g.entry === null ? g.sel.c : g.entry; mine(); g.go(beside(e.shiftKey ? -1 : 1), c); return; }
      case 'Escape': g.entry = null; if (g.sel.r !== g.sel.r2 || g.sel.c !== g.sel.c2) { mine(); g.go(g.sel.r, g.sel.c); } return;
      case 'Tab': { const c = g.sel.c + (e.shiftKey ? -1 : 1); if (g.entry !== null && c >= 0 && c <= wide) { mine(); g.go(g.sel.r, c, { entry: true }); } return; }
      case 'F2': mine(); edit(false); return;
      case 'Delete': case 'Backspace': mine(); if (!g.may()) return; if (g.sel.whole) g.remove(g.picked()); else g.clearCells(); return;
      default:
    }
    if (key === ' ' && e.shiftKey) { mine(); choose({ r: g.sel.r, r2: g.sel.r2, c: 0, c2: wide, whole: true }); return; }
    if (key.length !== 1 || (mod && !e.getModifierState('AltGraph')) || !v || v.k === 'head') return;
    // The key goes on into the field that opens here, so every keyboard and every dead key works.
    if (key === ' ') mine();
    edit(true);
  }

  Object.assign(g, { heading: heading, control: control, pickedValue: pickedValue, edit: edit, endEdit: endEdit, fold: fold, onKey: onKey });
}
