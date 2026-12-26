/**
 * @file atelier/sheet-grid-pointer.js
 * @description The mouse and the finger in the editable grid (sheet-grid.js): choosing cells, filling from the
 *   corner of the choice, the width of a column, and the menu of a row.
 *
 *   A DRAG SCROLLS. When a choice or a fill is dragged to the edge of the grid, the rows and the columns move
 *   under it, faster the further out the pointer is; when the grid cannot move further, the page around it does.
 *   A FINGER SCROLLS THE GRID and a tap chooses; a second tap opens the cell. The corner of the choice is
 *   the one thing a finger drags, so it is large enough for one and does not scroll the page (sheet-grid.css).
 * @structure pointing(g) — adds onDown, onClick, onDouble, onHeadDown, onContext to the grid's shared object `g`
 * @usage import { pointing } from './sheet-grid-pointer.js'; pointing(g); body.addEventListener('pointerdown', g.onDown);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */

/** This near an edge a drag begins to scroll. */
const EDGE = 28;
/** The most a drag scrolls in one frame. */
const FASTEST = 24;
/** The narrowest a column is dragged. */
const NARROWEST = 48;
/** The width of the place at the end of a chosen cell that opens its list of choices. */
const ARROW = 26;

/** How far one frame scrolls for a pointer at `at` between two edges. @param {number} at @param {number} low @param {number} high */
function pace(at, low, high) {
  // A box lower than two edges has no middle to rest in.
  const edge = Math.min(EDGE, (high - low) / 4);
  const over = at < low + edge ? at - low - edge : at > high - edge ? at - high + edge : 0;
  return Math.max(-FASTEST, Math.min(FASTEST, Math.round(over / 3)));
}

/** The scrolling boxes around a node, the nearest first, and the page last. @param {HTMLElement} node */
function boxesAround(node) {
  /** @type {Element[]} */
  const out = [];
  for (let n = node.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY)) out.push(n);
  }
  return out.concat(document.scrollingElement || document.documentElement);
}

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function pointing(g) {
  let lastPointer = 'mouse';

  /** The line and the column under a point of the window. @param {number} x @param {number} y */
  function cellAt(x, y) {
    const n = document.elementFromPoint(x, y);
    const td = /** @type {HTMLElement|null} */ (n && n.closest('td, th'));
    const tr = td && /** @type {HTMLTableRowElement} */ (td.parentNode);
    return td && tr && tr.parentNode === g.tbody ? { r: tr.sectionRowIndex, c: Number(td.dataset.c || 0) } : null;
  }

  /** Follow a pointer until it is let go. @param {PointerEvent} e @param {(ev: PointerEvent) => void} moved @param {(ev: PointerEvent) => void} [done] */
  function drag(e, moved, done) {
    const on = function (/** @type {PointerEvent} */ ev) { if (ev.pointerId === e.pointerId) moved(ev); };
    const off = function (/** @type {PointerEvent} */ ev) {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', on);
      window.removeEventListener('pointerup', off);
      window.removeEventListener('pointercancel', off);
      if (done) done(ev);
    };
    window.addEventListener('pointermove', on);
    window.addEventListener('pointerup', off);
    window.addEventListener('pointercancel', off);
  }

  /** Scroll the page around the grid when the pointer is at the edge of what is seen of it. @param {number} y @param {Element[]} around @returns {boolean} */
  function scrollAround(y, around) {
    return around.some(function (box) {
      const page = box === (document.scrollingElement || document.documentElement);
      const r = page ? { top: 0, bottom: window.innerHeight } : box.getBoundingClientRect();
      const by = pace(y, Math.max(0, r.top), Math.min(window.innerHeight, r.bottom));
      const was = box.scrollTop;
      if (by) box.scrollTop += by;
      return box.scrollTop !== was;
    });
  }

  /**
   * A drag over the cells: `over` hears each new cell, also those that come under a pointer that stays at the edge.
   * @param {PointerEvent} e @param {(at: { r: number, c: number }) => void} over @param {(ev: PointerEvent) => void} [done]
   * @param {{ x?: boolean }} [o]  `x: false` leaves the columns still
   */
  function dragCells(e, over, done, o) {
    const point = { x: e.clientX, y: e.clientY };
    const around = boxesAround(g.root);
    const sideways = !o || o.x !== false;
    const start = cellAt(point.x, point.y);
    let frame = 0;
    let last = start ? start.r + ':' + start.c : '';
    // A press near the edge that moves a little is still a press: nothing scrolls before the pointer has left its cell.
    let begun = false;
    const look = function () {
      const box = g.room();
      // A pointer over the headings, the first columns or outside the grid means the nearest cell in sight.
      const x = sideways ? Math.max(point.x < box.left ? box.edge + 2 : box.left + 2, Math.min(point.x, box.right - 2)) : box.edge + 2;
      const y = Math.max(box.top + 2, Math.min(point.y, box.bottom - 2, window.innerHeight - 2));
      const at = cellAt(x, y);
      if (point.x < box.edge || point.x > box.right || point.y < box.top || point.y > box.bottom) begun = true;
      if (at && at.r + ':' + at.c !== last) { last = at.r + ':' + at.c; begun = true; over(at); }
    };
    const tick = function () {
      frame = 0;
      if (g.gone) return;
      const box = g.room();
      const top = g.scroll.scrollTop, left = g.scroll.scrollLeft;
      const down = pace(point.y, box.top, box.bottom), side = sideways ? pace(point.x, box.left, box.right) : 0;
      if (down) g.scroll.scrollTop += down;
      if (side) g.scroll.scrollLeft += side;
      const moved = g.scroll.scrollTop !== top || g.scroll.scrollLeft !== left || scrollAround(point.y, around);
      if (!moved) return;
      look();
      frame = requestAnimationFrame(tick);
    };
    drag(e, function (ev) {
      point.x = ev.clientX;
      point.y = ev.clientY;
      look();
      if (begun && !frame) frame = requestAnimationFrame(tick);
    }, function (ev) {
      if (frame) cancelAnimationFrame(frame);
      if (done && !g.gone) done(ev);
    });
  }

  // ── Choosing ──
  /** @param {PointerEvent} e */
  function onDown(e) {
    lastPointer = e.pointerType;
    const target = /** @type {HTMLElement} */ (e.target);
    if (g.editing && g.editing.input === target) return;
    if (target === g.handle) { e.preventDefault(); startFill(e); return; }
    const td = /** @type {HTMLElement|null} */ (target.closest('td, th'));
    if (!td || e.button || (e.pointerType === 'touch' && !('no' in td.dataset))) return;
    if (g.editing) g.endEdit(true);
    const r = /** @type {HTMLTableRowElement} */ (td.parentNode).sectionRowIndex, c = Number(td.dataset.c || 0), whole = 'no' in td.dataset;
    const here = g.sel.r === r && g.sel.c === c && g.has();
    e.preventDefault();
    if (here && !e.shiftKey && td.dataset.type === 'choice' && e.clientX > td.getBoundingClientRect().right - ARROW) { g.edit(false); return; }
    g.go(r, c, { extend: e.shiftKey, whole: whole });
    // A finger on a row number chooses the row, and its drag scrolls the page.
    if (e.pointerType === 'touch') return;
    dragCells(e, function (at) {
      if (at.r !== g.sel.r2 || (!whole && at.c !== g.sel.c2)) g.go(at.r, at.c, { extend: true, whole: whole, still: true });
    }, undefined, { x: !whole });
  }

  /** @param {MouseEvent} e */
  function onClick(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    const td = target === g.handle ? null : /** @type {HTMLElement|null} */ (target.closest('td, th'));
    if (!td || g.editing) return;
    const r = /** @type {HTMLTableRowElement} */ (td.parentNode).sectionRowIndex, v = g.view[r];
    if (v && v.k === 'head') { if (td.dataset.c) g.fold(v); return; }
    if (lastPointer !== 'touch' || 'no' in td.dataset) return;
    const c = Number(td.dataset.c), here = g.sel.r === r && g.sel.c === c && g.has();
    g.go(r, c);
    if (here) g.edit(false);
  }

  /** @param {PointerEvent} e */
  function startFill(e) {
    const b = g.box();
    /** @type {{ r1: number, r2: number, c1: number, c2: number }|null} */
    let to = null;
    /** @type {HTMLElement[]} */
    let cells = [];
    const bare = function () { cells.forEach(function (n) { n.removeAttribute('data-fill'); }); cells = []; };
    dragCells(e, function (p) {
      const down = p.r > b.r2, right = p.c > b.c2;
      to = down || p.r < b.r1 ? { r1: down ? b.r2 + 1 : p.r, r2: down ? p.r : b.r1 - 1, c1: b.c1, c2: b.c2 }
        : right || p.c < b.c1 ? { r1: b.r1, r2: b.r2, c1: right ? b.c2 + 1 : p.c, c2: right ? p.c : b.c1 - 1 } : null;
      bare();
      if (!to) return;
      for (let r = to.r1; r <= to.r2; r++) {
        for (let c = to.c1; c <= to.c2; c++) {
          const n = g.view[r].k === 'row' && g.tdAt(r, c);
          if (n) { n.setAttribute('data-fill', ''); cells.push(n); }
        }
      }
    }, function (ev) {
      bare();
      if (to && ev.type !== 'pointercancel') g.fill(to);
    });
  }

  /** @param {MouseEvent} e */
  function onDouble(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target === g.handle) {
      // As in Excel: the values go down to the end of the rows, or of the group.
      const b = g.box();
      let r = b.r2;
      while (g.view[r + 1] && g.view[r + 1].k === 'row') r++;
      if (r > b.r2) g.fill({ r1: b.r2 + 1, r2: r, c1: b.c1, c2: b.c2 });
      return;
    }
    const td = /** @type {HTMLElement|null} */ (target.closest('td'));
    if (td && td.dataset.c && !g.editing && lastPointer !== 'touch') g.edit(false);
  }

  // ── The headings ──
  /** @param {PointerEvent} e */
  function onHeadDown(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    const th = /** @type {HTMLElement|null} */ (target.closest('th'));
    if (e.button || !th) return;
    const i = g.heads.indexOf(th);
    if (g.editing) g.endEdit(true);
    e.preventDefault();
    if (target.classList.contains('ak-sheetgrid__grip')) {
      const start = e.clientX, was = th.offsetWidth, name = g.cols[i].name;
      drag(e, function (ev) {
        g.widths[name] = Math.max(NARROWEST, Math.round(was + ev.clientX - start));
        g.colEls[i].style.setProperty('--ak-sheetgrid-w', g.widths[name] + 'px');
      }, g.layoutChanged);
      return;
    }
    if (e.pointerType === 'touch') return;
    const last = g.view.length - 1;
    if (i < 0) g.sel = { r: 0, c: 0, r2: last, c2: g.cols.length - 1, whole: false };
    else if (e.shiftKey) g.sel = Object.assign({}, g.sel, { r: 0, r2: last, c2: i });
    else g.sel = { r: 0, c: i, r2: last, c2: i, whole: false };
    g.paintChoice();
    const td = g.tdAt(g.sel.r, g.sel.c);
    if (td) td.focus({ preventScroll: true });
  }

  // ── The menu of a row ──
  /** @param {MouseEvent} e */
  function onContext(e) {
    if (g.editing) return;
    const target = /** @type {HTMLElement} */ (e.target);
    const td = /** @type {HTMLElement|null} */ (target.closest('td, th'));
    if (!td) return;
    e.preventDefault();
    // A finger that rests on the corner before it drags asks for no menu.
    if (target === g.handle) return;
    const r = /** @type {HTMLTableRowElement} */ (td.parentNode).sectionRowIndex, c = Number(td.dataset.c || 0), whole = 'no' in td.dataset, b = g.box();
    if (r < b.r1 || r > b.r2 || (!whole && (c < b.c1 || c > b.c2))) g.go(r, c, { whole: whole });
    g.openMenu({ x: e.clientX, y: e.clientY });
  }

  Object.assign(g, { onDown: onDown, onClick: onClick, onDouble: onDouble, onHeadDown: onHeadDown, onContext: onContext });
}
