/**
 * @file atelier/events-grid.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The body of a week: days as columns with their hours, or the same events as a list by day. It draws what
 *   it is given in minutes and day numbers, so the week of the data model and the plain `schedule({ data })` share it.
 *
 *   THE HOURS HOLD EVERYTHING THAT IS THERE. `open` and `close` are the hours drawn when nothing is outside them; an
 *   event outside widens them. An event shorter than half an hour, or with no length, is drawn half an hour high, and
 *   the events beside each other are reckoned with that height, so no two lie on each other.
 * @structure rowsOf(items, opts) · dayHead(day, opts) · weekBody(host, hooks) → { paint, held, destroy }
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, clear, keepFocus, uid } from './dom.js';
import { emptyState } from './state.js';
import { scheduleLanes } from './planner-lanes.js';
import { mover } from './events-drag.js';
import { hourAt } from './events-lib.js';
import { hourText, te, wideHours } from './events-i18n.js';

/**
 * @typedef {{
 *   key: string, label: string, sub?: string, tone: string, tag?: string, when: string, whole: boolean,
 *   first: number, last: number, day: number, from: number, len: number,
 *   chosen?: boolean, busy?: boolean, open: boolean, move: boolean, stretch: boolean, data: any,
 * }} Item  `first` and `last` are the days of a bar, `day`, `from` and `len` the place of an event with hours, in minutes
 * @typedef {{ label: string, long: string, today: boolean }} Day
 * @typedef {{ days: Day[], open: number, close: number, items: Item[], list: boolean, empty?: any, clock?: (hour: string) => string }} View  `clock` writes an hour, left out as the person reads it
 */

const LEAST = 30;
const STEP = 15;
const FULL = 1440;
/** So many rows of whole days are shown before the rest are folded. */
const BARS = 4;
const TONES = ['ok', 'warn', 'err', 'accent', 'quiet'];
const between = (/** @type {number} */ n, /** @type {number} */ low, /** @type {number} */ high) => Math.min(Math.max(n, low), high);
/** The class that gives a drawn event its colour. @param {string} tone */
export const toneClass = (tone) => ' ak-events__tone--' + (TONES.indexOf(tone) >= 0 ? tone : 'accent');

/** What a screen reader and the tooltip say of an event. @param {Item} e */
export const saidOf = (e) => [e.label, e.tag, e.when, e.sub].filter(Boolean).join(', ');

/** The drawn event's own attributes: a button when a press or a move does something. @param {Item} e @param {string} cls @param {string} place @param {any} more @param {any[]} kids */
export function eventNode(e, cls, place, more, kids) {
  const acts = e.open || e.move || e.stretch;
  return el(acts ? 'button' : 'span', Object.assign({
    class: cls + toneClass(e.tone) + (e.busy ? ' ak-events__item--busy' : ''), type: acts ? 'button' : null, title: saidOf(e), 'aria-label': acts ? saidOf(e) : null,
    'data-ak-noguard': acts ? true : null, 'data-ak-event': e.key, 'data-ak-key': acts ? place + '|' + e.key : null, 'aria-busy': e.busy ? 'true' : null,
    'data-ak-chosen': e.chosen ? '' : null, 'aria-current': e.chosen ? 'true' : null,
  }, more), kids);
}

/** Name and tag as one line of text. @param {Item} e */
export const nameOf = (e) => el('span', { class: 'ak-events__name' }, [e.label, e.tag ? el('span', { class: 'ak-events__tag' }, ' ' + e.tag) : null]);

/** One day's events as rows of a list. @param {Item[]} items @param {{ press: (e: Item) => void, place: string, when?: (e: Item) => string }} opts */
export function rowsOf(items, opts) {
  return el('ul', { class: 'ak-events__rows' + (wideHours() ? ' ak-events__rows--ampm' : '') }, items.map(function (e) {
    return el('li', {}, eventNode(Object.assign({}, e, { move: false, stretch: false }), 'ak-events__row', opts.place, { title: null, on: e.open ? { click: function () { opts.press(e); } } : null }, [
      el('span', { class: 'ak-events__when' }, opts.when ? opts.when(e) : e.when),
      el('span', { class: 'ak-events__words' }, [nameOf(e), e.sub ? el('span', { class: 'ak-events__sub' }, e.sub) : null]),
    ]));
  }));
}

/** A day's name over its rows, with the button that adds on that day. @param {Day} day @param {{ add?: (() => void)|null }} opts */
export function dayHead(day, opts) {
  return el('div', { class: 'ak-events__dayhead' }, [
    el('strong', { role: 'heading', 'aria-level': '3', class: day.today ? 'ak-events__today' : null }, [day.long, day.today ? el('span', { class: 'ak-events__tag' }, ' ' + te('today')) : null]),
    opts.add ? el('button', { type: 'button', class: 'ak-events__plus', 'data-ak-noguard': true, 'aria-label': te('addOn', { day: day.long }), title: te('add'), 'data-ak-key': 'add|' + day.long, on: { click: opts.add } }, '+') : null,
  ]);
}

/** The part of an event with hours that falls on day `d`, or null. @param {{ day: number, from: number, len: number }} e @param {number} d */
export function pieceOn(e, d) {
  const k = d - e.day;
  if (k < 0) return null;
  const end = e.from + e.len - k * FULL;
  if (k > 0 && end <= 0) return null;
  return { from: k ? 0 : e.from, to: Math.min(end, FULL), before: k > 0, after: end > FULL };
}

/** The free row of each bar, the longest first of those that begin together. @param {{ first: number, last: number }[]} bars @returns {number[]} */
export function barRows(bars) {
  /** @type {number[]} */
  const ends = [];
  const rows = bars.map(function () { return 0; });
  bars.map(function (_b, i) { return i; }).sort(function (a, b) { return bars[a].first - bars[b].first || bars[b].last - bars[a].last || a - b; }).forEach(function (i) {
    let row = ends.findIndex(function (end) { return end < bars[i].first; });
    if (row < 0) row = ends.length;
    ends[row] = bars[i].last;
    rows[i] = row;
  });
  return rows;
}

/**
 * @param {HTMLElement} host
 * @param {{
 *   press: (e: Item) => void, day: ((day: number, hour: string|null) => void)|null,
 *   words: (e: Item, next: any) => string, drop: (e: Item, next: any, how: 'move'|'resize') => void,
 *   say: (text: string) => void, free: () => void,
 * }} hooks  `words` says a new place, `drop` saves it, `free` is called when nothing is held any more
 */
export function weekBody(host, hooks) {
  const hint = el('span', { class: 'ak-sr-only', id: uid('ak-move') });
  const root = el('div', { class: 'ak-events__body', 'data-ak-part': 'body' });
  host.append(root, hint);
  /** @type {View} */
  let view = { days: [], open: 480, close: 1080, items: [], list: false };
  /** @type {Map<string, Item>} */
  let items = new Map();
  /** @type {HTMLElement[]} */
  let wells = [];
  /** @type {HTMLElement|null} */
  let strip = null;
  /** @type {Map<string, number>} */
  let barAt = new Map();
  /** @type {any} */
  let card = null;
  let open = 480;
  let close = 1080;
  let all = false;
  /** @type {HTMLElement[]} */
  let ghosts = [];

  // ── Moving ──
  const count = () => view.days.length;
  const placeOf = (/** @type {Item} */ e) => (e.whole ? { first: e.first, last: e.last } : { day: e.day, from: e.from, len: e.len });
  const same = (/** @type {any} */ a, /** @type {any} */ b) => Object.keys(a).every(function (k) { return a[k] === b[k]; });
  /** The day and the minute under the pointer. @param {PointerEvent} ev @param {boolean} whole */
  function under(ev, whole) {
    const box = (whole && strip ? strip : wells[0]).getBoundingClientRect();
    const last = (whole && strip ? strip : wells[wells.length - 1]).getBoundingClientRect();
    const day = between(Math.floor((ev.clientX - box.left) / Math.max(last.right - box.left, 1) * count()), 0, count() - 1);
    return { day: day, minute: open + (ev.clientY - box.top) / Math.max(box.height, 1) * (close - open) };
  }
  /** An event moved or stretched by days and minutes, held inside the drawn days. @param {Item} e @param {any} at @param {number} days @param {number} minutes @param {'move'|'resize'} how */
  function shifted(e, at, days, minutes, how) {
    if (e.whole) {
      if (how === 'resize') return { first: at.first, last: Math.max(at.last + days, at.first) };
      const first = between(at.first + days, Math.min(e.first, 0), count() - 1);
      return { first: first, last: at.last + first - at.first };
    }
    if (how === 'resize') return { day: at.day, from: at.from, len: between(at.len + days * FULL + minutes, STEP, FULL - STEP) };
    return { day: between(at.day + days, Math.min(e.day, 0), count() - 1), from: between(at.from + minutes, 0, FULL - STEP), len: at.len };
  }
  function hide() { ghosts.forEach(function (g) { g.remove(); }); ghosts = []; }
  function show(/** @type {Item} */ e, /** @type {any} */ next) {
    hide();
    const words = function () { return [el('span', { class: 'ak-events__name' }, e.label), el('span', { class: 'ak-events__time' }, hooks.words(e, next))]; };
    if (e.whole) {
      const ghost = el('span', { class: 'ak-events__bar ak-events__ghost' + toneClass(e.tone), 'aria-hidden': 'true' }, words());
      ghost.style.gridColumn = (between(next.first, 0, count() - 1) + 1) + ' / ' + (between(next.last, 0, count() - 1) + 2);
      ghost.style.gridRow = String((barAt.get(e.key) || 0) + 1);
      if (strip) { strip.appendChild(ghost); ghosts.push(ghost); }
      return;
    }
    wells.forEach(function (well, d) {
      const piece = pieceOn(next, d);
      if (!piece) return;
      const ghost = el('span', { class: 'ak-events__block ak-events__ghost' + toneClass(e.tone), 'aria-hidden': 'true' }, words());
      stand(ghost, piece.from, piece.to);
      well.appendChild(ghost); ghosts.push(ghost);
    });
  }
  const moves = mover(root, {
    item: function (node) { return items.get(node.getAttribute('data-ak-event') || ''); },
    can: function (e, how) { return !view.list && !e.busy && (how === 'move' ? e.move : e.stretch); },
    grab: function (e, how, ev) {
      const at = under(ev, e.whole);
      return function (now) {
        const to = under(now, e.whole);
        return shifted(e, placeOf(e), to.day - at.day, Math.round((to.minute - at.minute) / STEP) * STEP, how);
      };
    },
    step: function (e, next, key, how) {
      const side = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
      const updown = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
      if (e.whole) return how === 'resize' ? shifted(e, next || placeOf(e), side || updown, 0, how) : side ? shifted(e, next || placeOf(e), side, 0, how) : null;
      if (how === 'resize' && !updown) return null;
      return shifted(e, next || placeOf(e), side, updown * STEP, how);
    },
    show: show,
    hide: hide,
    drop: function (e, next, how) { if (!same(next, placeOf(e))) hooks.drop(e, next, how); },
    said: function (e, next, state) { hooks.say(state === 'back' ? te('back', { title: e.label }) : te('held', { title: e.label, when: next ? hooks.words(e, next) : e.when })); },
    free: hooks.free,
  });

  // ── Drawing ──
  const clock = (/** @type {string} */ hour) => (view.clock || hourText)(hour);
  const down = (/** @type {number} */ minute) => 'calc(var(--ak-events-hour) * ' + ((minute - open) / 60).toFixed(4) + ')';
  function stand(/** @type {HTMLElement} */ node, /** @type {number} */ from, /** @type {number} */ to) {
    const top = between(from, open, close - LEAST);
    node.style.top = down(top);
    node.style.height = 'calc(var(--ak-events-hour) * ' + (Math.max(between(to, open, close) - top, LEAST) / 60).toFixed(4) + ' - 2px)';
  }
  const press = (/** @type {Item} */ e) => (e.open ? { click: function () { hooks.press(e); } } : null);
  const grip = (/** @type {Item} */ e) => (e.stretch && !e.busy ? el('span', { class: 'ak-events__grip', 'data-ak-grip': '', 'aria-hidden': 'true' }) : null);
  const ways = (/** @type {Item} */ e) => ({ on: press(e), 'aria-describedby': e.move || e.stretch ? hint.id : null });

  function wholeDays(/** @type {HTMLElement} */ grid) {
    const bars = view.items.filter(function (e) { return e.whole && e.last >= 0 && e.first < count(); });
    strip = null; barAt = new Map();
    if (!bars.length) return;
    const rows = barRows(bars);
    const deep = Math.max.apply(null, rows) + 1;
    const shown = all || deep <= BARS ? deep : BARS - 1;
    const hidden = rows.filter(function (r) { return r >= shown; }).length;
    const box = strip = el('div', { class: 'ak-events__strip', role: 'group', 'aria-label': te('allDay') });
    view.days.forEach(function (_d, i) { const cell = el('span', { class: 'ak-events__stripday' }); cell.style.gridColumn = String(i + 1); box.appendChild(cell); });
    bars.forEach(function (e, i) {
      barAt.set(e.key, rows[i]);
      if (rows[i] >= shown) return;
      const node = eventNode(e, 'ak-events__bar' + (e.first < 0 ? ' ak-events__item--before' : '') + (e.last >= count() ? ' ak-events__item--after' : ''), 'w', ways(e), [nameOf(e), e.last < count() ? grip(e) : null]);
      node.style.gridColumn = (Math.max(e.first, 0) + 1) + ' / ' + (Math.min(e.last, count() - 1) + 2);
      node.style.gridRow = String(rows[i] + 1);
      box.appendChild(node);
    });
    if (hooks.day) box.addEventListener('click', function (ev) { if (!(/** @type {Element} */ (ev.target)).closest('[data-ak-event]') && hooks.day) hooks.day(under(/** @type {any} */ (ev), true).day, null); });
    grid.append(el('div', { class: 'ak-events__alllabel' }, [el('span', {}, te('allDay')),
      deep > BARS ? el('button', { type: 'button', class: 'ak-events__more', 'data-ak-noguard': true, 'data-ak-key': 'bars', 'aria-expanded': String(all), on: { click: function () { all = !all; paint(view); } } }, all ? '–' : '+' + hidden) : null]), box);
  }

  function drawGrid() {
    const timed = view.items.filter(function (e) { return !e.whole; });
    const days = view.days.map(function (_d, d) {
      return timed.map(function (e) { return { e: e, piece: pieceOn(e, d) }; }).filter(function (x) { return x.piece; });
    });
    open = view.open; close = view.close;
    days.flat().forEach(function (x) {
      const p = /** @type {any} */ (x.piece);
      open = Math.min(open, Math.floor(Math.min(p.from, FULL - LEAST) / 60) * 60);
      close = Math.max(close, Math.ceil(Math.min(Math.max(p.to, p.from + LEAST), FULL) / 60) * 60);
    });
    if (close - open < 60) close = Math.min(open + 60, FULL);
    const grid = el('div', { class: 'ak-events__grid' + (clock('12:00').length > 5 ? ' ak-events__grid--ampm' : '') });
    grid.style.setProperty('--ak-events-days', String(count()));
    grid.style.setProperty('--ak-events-span', String((close - open) / 60));
    grid.appendChild(el('span', { class: 'ak-events__corner' }));
    view.days.forEach(function (day, d) {
      const own = { class: 'ak-events__dayname' + (day.today ? ' ak-events__today' : ''), 'aria-current': day.today ? 'date' : null };
      grid.appendChild(hooks.day ? el('button', Object.assign(own, { type: 'button', 'data-ak-noguard': true, 'data-ak-key': 'day|' + d, 'aria-label': te('addOn', { day: day.long }), on: { click: function () { if (hooks.day) hooks.day(d, null); } } }), day.label) : el('span', own, day.label));
    });
    wholeDays(grid);
    const hours = el('div', { class: 'ak-events__hours', 'aria-hidden': 'true' });
    for (let m = open; m <= close; m += 60) { const line = el('span', { class: 'ak-events__hour' }, clock(hourAt(m))); line.style.top = down(m); hours.appendChild(line); }
    grid.appendChild(hours);
    wells = days.map(function (inDay, d) {
      const day = view.days[d];
      const well = el('div', { class: 'ak-events__well' + (day.today ? ' ak-events__well--today' : '') + (hooks.day ? ' ak-events__well--open' : ''), role: 'group', 'aria-label': day.long });
      const lanes = scheduleLanes(inDay.map(function (x) { const p = /** @type {any} */ (x.piece); const from = Math.min(p.from, FULL - LEAST); return { fromMin: from, toMin: Math.max(p.to, from + LEAST) }; }));
      inDay.forEach(function (x, i) {
        const p = /** @type {any} */ (x.piece);
        const e = x.e;
        const node = eventNode(e, 'ak-events__block' + (p.before ? ' ak-events__item--before' : '') + (p.after ? ' ak-events__item--after' : ''), p.before ? 'g' + d : 'g', ways(e),
          [nameOf(e), e.sub ? el('span', { class: 'ak-events__sub' }, e.sub) : null, el('span', { class: 'ak-events__time' }, e.when), p.after ? null : grip(e)]);
        stand(node, p.from, p.to);
        if (lanes[i].lanes > 1) {
          node.style.insetInlineStart = 'calc((100% - 4px) * ' + lanes[i].lane + ' / ' + lanes[i].lanes + ' + 2px)';
          node.style.insetInlineEnd = 'auto';
          node.style.width = 'calc((100% - 4px) / ' + lanes[i].lanes + ' - 2px)';
        }
        well.appendChild(node);
      });
      if (hooks.day) well.addEventListener('click', function (ev) {
        if (ev.target !== well || !hooks.day) return;
        const minute = under(/** @type {any} */ (ev), false).minute;
        hooks.day(d, hourAt(between(Math.floor(minute / LEAST) * LEAST, 0, FULL - LEAST)));
      });
      grid.appendChild(well);
      return well;
    });
    root.appendChild(grid);
    fit();
  }

  /** How many lines of the name a block holds, and which blocks are too narrow for a line. All is measured first. */
  function fit() {
    const blocks = /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll('.ak-events__block')));
    if (!blocks.length || !blocks[0].clientWidth) return;
    const line = parseFloat(getComputedStyle(blocks[0]).lineHeight) || 16;
    const sizes = blocks.map(function (b) { return { lines: Math.max(Math.floor((b.clientHeight - 4) / line), 1), width: b.clientWidth }; });
    blocks.forEach(function (b, i) {
      b.style.setProperty('--ak-events-lines', String(sizes[i].lines));
      b.classList.toggle('ak-events__block--thin', sizes[i].width < 46);
      b.classList.toggle('ak-events__block--bare', sizes[i].width < 18);
    });
  }

  function drawList() {
    wells = []; strip = null;
    let any = false;
    view.days.forEach(function (day, d) {
      const mine = view.items.filter(function (e) { return e.whole ? e.first <= d && e.last >= d : !!pieceOn(e, d); });
      if (!mine.length) return;
      any = true;
      mine.sort(function (a, b) { return Number(b.whole) - Number(a.whole) || (/** @type {any} */ (pieceOn(a, d)) || { from: 0 }).from - (/** @type {any} */ (pieceOn(b, d)) || { from: 0 }).from; });
      root.appendChild(el('section', { class: 'ak-events__day' }, [
        dayHead(day, { add: hooks.day ? function () { if (hooks.day) hooks.day(d, null); } : null }),
        rowsOf(mine, { press: hooks.press, place: 'l' + d }),
      ]));
    });
    if (any) return;
    const e = view.empty || {};
    const box = el('div');
    root.appendChild(box);
    card = emptyState({ target: box, tone: 'quiet', title: e.title || te('nothing'), hint: e.hint, action: e.action || null });
  }

  function paint(/** @type {View} */ next) {
    view = next;
    items = new Map(view.items.map(function (e) { return [e.key, e]; }));
    hint.textContent = te('movable');
    keepFocus(root, function () {
      if (card) { card.destroy(); card = null; }
      hide(); clear(root);
      root.classList.toggle('ak-events__body--list', view.list);
      if (view.list) drawList(); else drawGrid();
    });
  }

  return {
    paint: paint,
    fit: fit,
    held: moves.held,
    destroy: function () { moves.destroy(); if (card) card.destroy(); root.remove(); hint.remove(); },
  };
}
