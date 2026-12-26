/**
 * @file atelier/sheet-grid-draw.js
 * @description What the editable grid (sheet-grid.js) shows: the rows with their groups and sums, the chosen
 *   cells, and the line under the rows. Only what changed is written: a row keeps its element as long as it
 *   is there, and a cell is touched when its text or its fault changes.
 * @structure drawing(g) — adds looksOf, lookAt, openText, mark, problems, groupOf, build, find, refresh, subtotal,
 *   paint, paintChoice, tdAt, reveal, focusCell, go, tell, paintFoot, focus to the grid's shared object `g`
 * @usage import { drawing } from './sheet-grid-draw.js'; drawing(g); g.refresh();
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { num } from '../_core/format.js';
import { el } from './dom.js';
import { ts, many, combo } from './sheet-grid-i18n.js';
import { isNumeric, lookOf, plain, plainNumber, words } from './sheet-grid-values.js';

/** @typedef {import('./sheet-grid-values.js').Look} Look */
/** @typedef {import('./sheet-grid-rows.js').Place} Place */
/** @typedef {{ k: 'row'|'head'|'new', id: string, row?: any, group?: { key: string, label: string, rows: any[] }, open?: boolean }} Line */

/** A row that has left the view keeps its element until this many are waiting. */
const SPARE_ROWS = 200;

/** @param {any} col */
export const alignOf = (col) => col.align || (isNumeric(col) ? 'end' : 'start');

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function drawing(g) {
  /** What a row shows, until the row is another object. @type {WeakMap<any, (Look|null)[]>} */
  let seen = new WeakMap();
  /** The drawn lines by id. @type {Map<string, any>} */
  let kept = new Map();
  /** The cells and headings that wear a mark of the choice. @type {HTMLElement[]} */
  let marked = [];
  /** What the store said of a row that it refused. @type {Map<string, { row: any, name: string, message: string }>} */
  const refused = new Map();

  // ── What one cell says ──
  /** @param {any} row @returns {(Look|null)[]} */
  function looksOf(row) {
    let list = seen.get(row);
    if (list) return list;
    const some = g.holds(row);
    const said = refused.get(row.id);
    const at = said && said.row === row ? Math.max(0, g.colAt(said.name)) : -1;
    list = g.cols.map(function (/** @type {any} */ c, /** @type {number} */ i) {
      if (c.value) return i === at && said ? Object.assign(lookOf(c, row, g.rows), { why: said.message }) : null;
      const l = lookOf(c, row, g.rows);
      if (l.why) return l;
      if (i === at && said) return Object.assign(l, { why: said.message });
      return c.required && some && !l.text && (!c.applies || c.applies(row)) ? { text: '', why: ts('required') } : l;
    });
    seen.set(row, /** @type {(Look|null)[]} */ (list));
    return /** @type {(Look|null)[]} */ (list);
  }
  /** @param {any} row @param {number} i @returns {Look} */
  const lookAt = function (row, i) { return looksOf(row)[i] || lookOf(g.cols[i], row, g.rows); };

  /** The text a cell opens with, and what a copy carries: a number without grouping, so Excel reads it as a number. @param {any} row @param {number} i */
  function openText(row, i) {
    const c = g.cols[i], v = row[c.name];
    if (isNumeric(c) && typeof v === 'number') return plainNumber(v, c.type === 'money');
    return (c.format && !c.readonly ? lookOf(Object.assign({}, c, { format: null }), row, g.rows) : lookAt(row, i)).text;
  }

  /** Say at a cell why the row was refused; null takes the sentence away. It goes by itself when the row changes. @param {string} id @param {{ field?: string, message: string }|null} why */
  function mark(id, why) {
    const row = g.rows.find(function (/** @type {any} */ r) { return r.id === id; });
    if (!row || (!why && !refused.has(id))) return;
    if (why) refused.set(id, { row: row, name: why.field || '', message: why.message }); else refused.delete(id);
    seen.delete(row);
    const k = kept.get(id);
    if (k) k.row = null;
    paint();
  }

  /** Every marked cell. @returns {{ id: string, name: string, label: string, text: string, reason: string }[]} */
  function problems() {
    /** @type {any[]} */
    const out = [];
    g.rows.forEach(function (/** @type {any} */ r) {
      looksOf(r).forEach(function (l, i) { if (l && l.why) out.push({ id: r.id, name: g.cols[i].name, label: words(g.cols[i].label), text: l.text, reason: l.why }); });
    });
    return out;
  }

  // ── The lines, in order ──
  /** @param {any} row */
  const groupOf = function (row) { return plain(lookAt(row, g.colAt(g.groupBy)).text); };
  const shown = function () { return g.matched ? g.rows.filter(function (/** @type {any} */ r) { return g.matched.has(r.id); }) : g.rows; };

  function build() {
    /** @type {Line[]} */
    const view = [];
    const line = function (/** @type {any} */ r) { view.push({ k: 'row', id: r.id, row: r }); };
    const at = g.groupBy ? g.colAt(g.groupBy) : -1;
    if (at >= 0) {
      /** @type {Map<string, { key: string, label: string, rows: any[] }>} */
      const groups = new Map();
      shown().forEach(function (/** @type {any} */ r) {
        const label = lookAt(r, at).text.trim(), key = plain(label);
        let group = groups.get(key);
        if (!group) { group = { key: key, label: label, rows: [] }; groups.set(key, group); }
        group.rows.push(r);
      });
      groups.forEach(function (group) {
        const open = !g.folded.has(group.key);
        view.push({ k: 'head', id: 'group:' + group.key, group: group, open: open });
        if (open) group.rows.forEach(line);
      });
    } else shown().forEach(line);
    if (g.mayAdd() && !g.matched) view.push({ k: 'new', id: '' });
    g.view = view;
  }

  /** The rows that hold the words. @param {string} query */
  function matching(query) {
    const w = plain(query || '');
    if (!w) return null;
    return new Set(g.rows.filter(function (/** @type {any} */ r) {
      return g.cols.some(function (/** @type {any} */ c, /** @type {number} */ i) { return plain(lookAt(r, i).text).indexOf(w) >= 0; });
    }).map(function (/** @type {any} */ r) { return r.id; }));
  }
  /** @param {string} query */
  function find(query) {
    g.query = query || '';
    g.matched = matching(g.query);
    refresh();
  }

  /** Draw what changed, and put the choice on `to`, or keep it on the row it was on. @param {Place|null} [to] */
  function refresh(to) {
    const held = g.has();
    const at = to || g.spot();
    const before = g.view[g.sel.r] ? g.sel.r : 0;
    build();
    if (to && to.id && g.folded.size && !g.view.some(function (/** @type {Line} */ v) { return v.id === to.id; })) {
      const row = g.rows.find(function (/** @type {any} */ x) { return x.id === to.id; });
      if (row && g.folded.delete(groupOf(row))) build();
    }
    const last = g.view.length - 1;
    let r = g.view.findIndex(function (/** @type {Line} */ v) { return v.id === at.id; });
    if (r < 0) r = Math.max(0, Math.min(before, last));
    const c = Math.max(0, Math.min(at.c, g.cols.length - 1));
    if (to) g.sel = { r: r, c: c, r2: Math.min(r + (to.rows || 1) - 1, last), c2: to.whole ? g.cols.length - 1 : to.c2 == null ? c : to.c2, whole: !!to.whole };
    else g.sel = Object.assign({}, g.sel, { r: r, c: c, r2: Math.max(0, Math.min(g.sel.r2 + r - before, last)), c2: Math.min(g.sel.c2, g.cols.length - 1) });
    paint();
    if (held && !g.editing) focusCell();
  }

  // ── Drawing them ──
  /** @param {any} col @param {any[]} list */
  function subtotal(col, list) {
    if (!col.sum) return '';
    const sum = typeof col.sum === 'function' ? col.sum(list) : list.reduce(function (s, r) {
      const v = col.value ? col.value(r, g.rows) : r[col.name];
      return s + (typeof v === 'number' ? v : 0);
    }, 0);
    if (typeof sum !== 'number') return sum == null ? '' : String(sum);
    const n = Math.round(sum * 100) / 100;
    return num(n, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
  }

  /** The cells of a heading or of the totals: the words over the first columns, then each sum under its own. @param {HTMLElement} first @param {any[]} list */
  function sumCells(first, list) {
    const cols = g.cols;
    let lead = cols.findIndex(function (/** @type {any} */ c) { return c.sum; });
    if (lead < 1) lead = lead < 0 ? cols.length : 1;
    first.setAttribute('colspan', String(lead + 1));
    return [first].concat(cols.slice(lead).map(function (/** @type {any} */ c) { return el('td', { class: 'ak-sheetgrid__sum', 'data-align': alignOf(c) }, subtotal(c, list)); }));
  }

  /** @param {Line} v @returns {HTMLElement} */
  function headNode(v) {
    const group = /** @type {{ key: string, label: string, rows: any[] }} */ (v.group);
    let k = kept.get(v.id);
    const sign = [g.stamp, v.open, group.label, group.rows.length].concat(g.cols.map(function (/** @type {any} */ c) { return subtotal(c, group.rows); })).join('|');
    if (k && k.sign === sign) return k.tr;
    const first = el('th', { class: 'ak-sheetgrid__group', scope: 'rowgroup', tabindex: '-1', 'data-c': '0', 'aria-expanded': String(v.open), 'data-ak-part': 'group' },
      el('span', { class: 'ak-sheetgrid__groupname' }, [
        el('span', { class: 'ak-sheetgrid__fold', 'aria-hidden': 'true' }), group.label || ts('noGroup'), el('span', { class: 'ak-sheetgrid__n' }, many('count', group.rows.length)),
      ]));
    const tr = k ? k.tr : el('tr', { class: 'ak-sheetgrid__headrow', 'data-ak-part': 'head' });
    tr.replaceChildren.apply(tr, sumCells(first, group.rows));
    k = { tr: tr, tds: [first], sign: sign };
    kept.set(v.id, k);
    return tr;
  }

  /** @param {Line} v */
  function emptyLine(v) {
    const no = el('th', { scope: 'row', class: 'ak-sheetgrid__no', 'data-no': '', 'data-ak-part': 'number' });
    const tds = g.cols.map(function (/** @type {any} */ c, /** @type {number} */ i) {
      return el('td', { tabindex: '-1', 'data-c': String(i), 'data-align': alignOf(c), 'data-type': c.type, 'data-ak-part': 'cell' });
    });
    const k = { tr: el('tr', { 'data-ak-part': v.k, class: v.k === 'new' ? 'ak-sheetgrid__new' : null }, [no].concat(tds)), no: no, tds: tds, keys: [], row: null, stamp: 0 };
    kept.set(v.id, k);
    return k;
  }

  /** @param {Line} v @returns {HTMLElement} */
  function nodeOf(v) {
    if (v.k === 'head') return headNode(v);
    const k = kept.get(v.id) || emptyLine(v);
    if (v.k === 'new') {
      k.no.textContent = '+';
      g.cols.forEach(function (/** @type {any} */ c, /** @type {number} */ i) { k.tds[i].toggleAttribute('data-fixed', g.fixed(c, null)); });
      if (!g.editing || g.editing.td !== k.tds[0]) k.tds[0].textContent = ts('newRow');
      return k.tr;
    }
    const no = String(g.rows.indexOf(v.row) + 1);
    if (k.no.textContent !== no) { k.no.textContent = no; k.no.setAttribute('aria-label', ts('row', { n: no })); }
    if (k.row === v.row && k.stamp === g.stamp && !g.cols.some(function (/** @type {any} */ c) { return c.value; })) return k.tr;
    g.cols.forEach(function (/** @type {any} */ c, /** @type {number} */ i) {
      const l = lookAt(v.row, i), td = k.tds[i], fixed = g.fixed(c, v.row);
      if (g.editing && g.editing.td === td) { k.keys[i] = null; return; }
      const key = l.text + '\u0001' + (l.dim ? 1 : 0) + (fixed ? 1 : 0) + (l.why || '');
      if (k.keys[i] === key) return;
      k.keys[i] = key;
      td.textContent = l.text;
      td.toggleAttribute('data-fixed', fixed);
      td.toggleAttribute('data-dim', !!l.dim && !!l.text);
      td.toggleAttribute('data-bad', !!l.why);
      if (l.why) { td.setAttribute('aria-invalid', 'true'); td.title = l.why; } else { td.removeAttribute('aria-invalid'); td.removeAttribute('title'); }
    });
    k.row = v.row;
    k.stamp = g.stamp;
    return k.tr;
  }

  function paintTable() {
    const nodes = g.view.map(nodeOf);
    const now = new Set(nodes);
    Array.from(g.tbody.children).forEach(function (n) { if (!now.has(n)) n.remove(); });
    let at = g.tbody.firstChild;
    nodes.forEach(function (/** @type {HTMLElement} */ n) { if (n === at) at = at.nextSibling; else g.tbody.insertBefore(n, at); });
    if (kept.size > g.view.length + SPARE_ROWS) {
      const ids = new Set(g.view.map(function (/** @type {Line} */ v) { return v.id; }));
      Array.from(kept.keys()).forEach(function (id) { if (!ids.has(id)) kept.delete(id); });
    }
    g.table.setAttribute('aria-rowcount', String(g.view.length + 1));
    if (g.tfoot) { g.tfoot.remove(); g.tfoot = null; }
    if (g.conf.totals && g.rows.length) {
      const name = el('th', { scope: 'row', class: 'ak-sheetgrid__group' }, el('span', { class: 'ak-sheetgrid__groupname' }, ts('total')));
      g.tfoot = el('tfoot', {}, el('tr', { 'data-ak-part': 'total' }, sumCells(name, shown())));
      g.table.appendChild(g.tfoot);
    }
    paintChoice();
  }

  function paint() {
    // With the line for a new row in sight, an empty grid needs no sentence.
    const inviting = !g.narrow && g.mayAdd() && !g.matched;
    g.nothing.hidden = inviting || (!!g.rows.length && !(g.matched && !g.matched.size));
    g.nothing.textContent = g.matched ? ts('noMatch') : ts('none');
    if (g.narrow) g.paintCards(); else paintTable();
    paintFoot();
    if (!g.parts.undo) return;
    const at = /** @type {any} */ (document.activeElement);
    g.parts.undo.disabled = !g.undos.length;
    g.parts.redo.disabled = !g.redos.length;
    if (at && at.disabled) focusCell();
  }

  // ── The chosen cells ──
  /** @param {number} r @param {number} c @returns {HTMLElement|null} */
  function tdAt(r, c) {
    const v = g.view[r], k = v && kept.get(v.id);
    return k ? k.tds[v.k === 'head' ? 0 : c] : null;
  }

  function paintChoice() {
    marked.forEach(function (n) { n.removeAttribute('data-on'); n.removeAttribute('data-at'); n.removeAttribute('aria-selected'); });
    marked = [];
    const on = function (/** @type {HTMLElement|null} */ n, /** @type {string} */ name) { if (n) { n.setAttribute(name, name === 'aria-selected' ? 'true' : ''); marked.push(n); } };
    const b = g.box();
    const several = b.r1 !== b.r2 || b.c1 !== b.c2;
    for (let r = b.r1; r <= b.r2; r++) {
      const v = g.view[r], k = v && kept.get(v.id);
      if (!k) continue;
      on(k.no, 'data-on');
      if (v.k === 'head') continue;
      for (let c = b.c1; c <= b.c2; c++) { if (several) on(k.tds[c], 'data-on'); on(k.tds[c], 'aria-selected'); }
    }
    for (let c = b.c1; c <= b.c2; c++) on(g.heads[c], 'data-on');
    const at = tdAt(g.sel.r, g.sel.c);
    g.tbody.querySelectorAll('[tabindex="0"]').forEach(function (/** @type {Element} */ n) { n.setAttribute('tabindex', '-1'); });
    if (at) { on(at, 'data-at'); at.setAttribute('tabindex', '0'); }
    g.handle.remove();
    const last = tdAt(b.r2, b.c2);
    if (g.may() && !g.editing && last && g.view[b.r2].k === 'row' && g.picked().length) last.appendChild(g.handle);
  }

  /** The part of the scrolling box that the headings, the sums and the first columns do not cover. */
  function room() {
    const s = g.scroll.getBoundingClientRect();
    const side = g.heads[0] ? g.heads[0].getBoundingClientRect().right - g.corner.getBoundingClientRect().left : 0;
    return { top: s.top + g.thead.offsetHeight, left: s.left + side, edge: s.left, right: s.left + g.scroll.clientWidth, bottom: s.top + g.scroll.clientHeight - (g.tfoot ? g.tfoot.offsetHeight : 0) };
  }

  /** @param {HTMLElement} td */
  function reveal(td) {
    const t = td.getBoundingClientRect(), box = room();
    if (t.top < box.top) g.scroll.scrollTop -= box.top - t.top;
    else if (t.bottom > box.bottom) g.scroll.scrollTop += Math.min(t.bottom - box.bottom, t.top - box.top);
    // The first column does not scroll sideways, and neither does a heading.
    if (td.dataset.c !== '0' && td.tagName !== 'TH') {
      if (t.left < box.left) g.scroll.scrollLeft -= box.left - t.left;
      else if (t.right > box.right) g.scroll.scrollLeft += Math.min(t.right - box.right, t.left - box.left);
    }
    const now = td.getBoundingClientRect(), page = pageRoom();
    if (now.top >= page.top && now.bottom <= page.bottom) return;
    // A step of the arrows moves the page by a row; a jump from elsewhere puts the row in the middle, with its neighbours.
    const near = now.bottom > page.top - now.height * 2 && now.top < page.bottom + now.height * 2;
    td.style.scrollMarginBlock = Math.max(0, page.top) + 8 + 'px ' + (window.innerHeight - page.bottom + 8) + 'px';
    td.scrollIntoView({ block: near ? 'nearest' : 'center', inline: 'nearest' });
    td.style.scrollMarginBlock = '';
  }

  /** The part of the window that the app's own bars leave free. The page scrolls under them, so where a bar stands says it, not its `position`. */
  function pageRoom() {
    let top = 0, bottom = window.innerHeight;
    document.querySelectorAll('.ak-app__bar, .ak-bottomnav').forEach(function (bar) {
      const b = bar.getBoundingClientRect();
      if (!b.height) return;
      if (b.top <= 60 && b.bottom > 0) top = Math.max(top, b.bottom);
      else if (b.bottom >= window.innerHeight - 60 && b.top < window.innerHeight) bottom = Math.min(bottom, b.top);
    });
    return { top: top, bottom: bottom };
  }

  function focusCell() {
    const td = !g.narrow && tdAt(g.sel.r, g.sel.c);
    if (td) { td.focus({ preventScroll: true }); reveal(td); }
  }

  /**
   * Move the choice, or with `extend` its other end.
   * @param {number} r @param {number} c
   * @param {{ extend?: boolean, whole?: boolean, entry?: boolean, still?: boolean }} [o]  `entry` keeps the column an entry began in, `still` does not scroll
   */
  function go(r, c, o) {
    const p = o || {};
    const R = Math.max(0, Math.min(r, g.view.length - 1)), C = Math.max(0, Math.min(c, g.cols.length - 1));
    g.sel = p.extend ? Object.assign({}, g.sel, { r2: R, c2: C }) : { r: R, c: C, r2: R, c2: C, whole: false };
    if (p.whole) Object.assign(g.sel, { c: 0, c2: g.cols.length - 1, whole: true });
    if (!p.entry) g.entry = null;
    paintChoice();
    paintFoot();
    if (!p.extend) { focusCell(); return; }
    if (!g.has()) focusCell();
    const td = tdAt(R, p.whole ? 0 : C);
    if (td && !p.still) reveal(td);
  }

  // ── The line under the rows ──
  /** @param {string} text */
  function tell(text) { g.said.textContent = text; }

  function paintFoot() {
    const button = function (/** @type {string} */ label, /** @type {() => void} */ run) { return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-noguard': true, on: { click: run } }, label); };
    const bad = problems();
    const v = g.view[g.sel.r];
    const why = !g.narrow && v && v.k === 'row' ? lookAt(v.row, g.sel.c).why : '';
    const kids = [el('span', {}, g.matched ? ts('found', { n: g.matched.size, all: g.rows.length }) : many('count', g.rows.length))];
    if (bad.length) kids.push(el('span', { class: 'ak-sheetgrid__bad' }, [many('fix', bad.length), button(ts('next'), function () { showNext(bad); })]));
    if (g.note) kids.push(el('span', { class: 'ak-sheetgrid__note', 'data-tone': g.note.tone || null }, [g.note.text, g.note.action ? button(g.note.action.label, g.note.action.run) : null]));
    if (why) kids.push(el('span', { class: 'ak-sheetgrid__why' }, why));
    // The grid's own line of help is about keys and the right button, which a phone or a tablet does not have.
    const byTouch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const hint = g.conf.hint === undefined ? (g.may() && !g.narrow && !byTouch ? ts('hint', { key: combo('V') }) : '') : words(g.conf.hint || '');
    if (hint && !why) kids.push(el('span', { class: 'ak-sheetgrid__hint' }, hint));
    g.foot.replaceChildren.apply(g.foot, kids.concat(g.said));
  }

  /** @param {{ id: string, name: string }[]} bad */
  function showNext(bad) {
    const now = g.view[g.sel.r];
    const here = now ? bad.findIndex(function (b) { return b.id === now.id && g.colAt(b.name) === g.sel.c; }) : -1;
    const next = bad[(here + 1) % bad.length];
    focus(next.id, next.name);
  }

  /** @param {string} id @param {string} [name] */
  function focus(id, name) {
    if (g.matched && !g.matched.has(id)) { find(''); g.paintBar(); }
    if (g.narrow) {
      const row = g.rows.find(function (/** @type {any} */ x) { return x.id === id; });
      if (row) g.openForm(row, null, name);
      return;
    }
    refresh({ id: id, c: Math.max(0, name ? g.colAt(name) : 0) });
    focusCell();
  }

  Object.assign(g, {
    looksOf: looksOf, lookAt: lookAt, openText: openText, mark: mark, problems: problems, groupOf: groupOf, matching: matching, find: find,
    refresh: refresh, subtotal: subtotal, paint: paint, paintChoice: paintChoice, tdAt: tdAt, room: room, reveal: reveal, focusCell: focusCell, go: go,
    tell: tell, paintFoot: paintFoot, focus: focus,
    /** Nothing that was read or drawn holds any more: other columns, another language, other choices. @param {boolean} [all]  the elements too */
    forget: function (all) { seen = new WeakMap(); g.stamp++; if (all) { kept = new Map(); marked = []; } },
    /** The element of a line whose text must be written again. @param {string} id @param {number} c */
    stale: function (id, c) { const k = kept.get(id); if (k) { k.row = null; if (k.keys) k.keys[c] = null; } },
  });
}
