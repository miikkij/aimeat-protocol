/**
 * @file atelier/events-month.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The month of events: names in the days when there is room, dots when there is not, and the picked day's
 *   events as a list under the grid. The occurrences, the kinds, the zone and the moving are those of the week.
 *
 *   A pressed day is picked, and its events are listed. The arrow keys go from day to day, Page Up and Page Down from
 *   month to month. Only the picked day's events take the keyboard's focus in the grid, so 200 events are not 200 stops.
 * @structure eventMonth(spec)
 * @usage AIMEAT.atelier.calendar({ target, zone, kinds, month: '2027-03', picked: '2027-03-29', onPickDay: show });
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, clear, keepFocus, uid } from './dom.js';
import { t } from './i18n.js';
import { addButton } from './fact-parts.js';
import { dayOn, daysBetween, todayIn, weekStartOf } from './events-lib.js';
import { hourText, longDay, monthName, te, wideHours } from './events-i18n.js';
import { eventsHost, session, turnHead } from './events-host.js';
import { barRows, dayHead, eventNode, nameOf, rowsOf, toneClass } from './events-grid.js';
import { mover } from './events-drag.js';
import { onWidth } from './events-week.js';

/** From this width the names stand in the days. */
const NAMES = 720;
const DOTS = 3;

const monthOf = (/** @type {string} */ day) => day.slice(0, 7);
/** The first day of the month `n` months on. @param {string} month @param {number} n */
function monthOn(month, n) {
  const at = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return String(Math.floor(at / 12)).padStart(4, '0') + '-' + String(at % 12 + 1).padStart(2, '0');
}
/** How many weeks a month covers. @param {string} month @param {number|undefined} start */
function weeksOf(month, start) {
  const first = weekStartOf(month + '-01', start);
  return { first: first, weeks: Math.ceil(daysBetween(first, monthOn(month, 1) + '-01') / 7) };
}

/** @param {any} spec  calendar()'s own, with `kinds`, `events`, `zone`, `month`, `picked`, `most`, `dayList`, `onMonth`, `onPickDay`, `onDay` */
export function eventMonth(spec) {
  const conf = Object.assign({}, spec);
  return eventsHost(conf, function (host, kinds) {
    const root = el('div', { class: 'ak-root ak-events ak-events--month', 'data-ak-part': 'root' });
    const work = session(conf, kinds, { paint: function () { paint(); } });
    const today = () => conf.today || todayIn(work.zone());
    let picked = conf.picked ? String(conf.picked).slice(0, 10) : '';
    let month = String(conf.month || picked || today()).slice(0, 7);
    let stop = '';
    let late = false;
    let first = '';
    /** @type {any[]} */
    let shown = [];
    /** @type {any[]} */
    let items = [];
    /** @type {any} */
    let target = null;

    const grid = el('div', { class: 'ak-events__month', role: 'group' });
    const list = el('div', { class: 'ak-events__daylist' });
    const hint = el('span', { class: 'ak-sr-only', id: uid('ak-move') });
    const col = conf.from || (kinds.find(function (k) { return k.col; }) || {}).col;
    const head = turnHead({ turn: function (way) { show(monthOn(month, way)); }, now: function () { choose(today()); }, extra: conf.add && col ? addButton(col, conf.add, { cls: 'ak-btn--primary ak-events__add' }) : null });
    if (conf.head !== false) root.append(head.el);
    root.append(work.parts.key, work.parts.trouble, grid, list, hint, work.parts.note, work.parts.live);
    host.appendChild(root);

    const wide = () => (root.clientWidth || NAMES) >= NAMES;
    const listed = () => conf.dayList !== false;
    const onDayOf = (/** @type {string} */ day) => shown.filter(function (o) { return o.firstDay <= day && o.lastDay >= day; });

    function show(/** @type {string} */ next) {
      const changed = next !== month;
      month = next;
      if (picked && monthOf(picked) !== month) picked = '';
      paint();
      if (changed && conf.onMonth) conf.onMonth(month);
    }
    function pickDay(/** @type {string} */ day) {
      choose(day);
      if (!listed() && conf.onDay) conf.onDay(day);
    }
    /** Mark a day and tell the app, whether it was pressed or "Today" was. @param {string} day */
    function choose(day) {
      const other = monthOf(day) !== month;
      picked = day; stop = day;
      if (other) month = monthOf(day);
      paint();
      if (other && conf.onMonth) conf.onMonth(month);
      if (conf.onPickDay) conf.onPickDay(day, onDayOf(day));
    }

    // ── Moving by whole days ──
    const cellAt = function (/** @type {PointerEvent} */ ev) {
      const box = grid.getBoundingClientRect();
      const rows = /** @type {HTMLElement[]} */ (Array.from(grid.querySelectorAll('.ak-events__week')));
      let row = rows.findIndex(function (r) { return ev.clientY < r.getBoundingClientRect().bottom; });
      if (row < 0) row = rows.length - 1;
      const i = Math.min(Math.max(Math.floor((ev.clientX - box.left) / Math.max(box.width, 1) * 7), 0), 6);
      return row * 7 + i;
    };
    const unmark = function () { (target || []).forEach(function (/** @type {Element} */ n) { n.removeAttribute('data-ak-target'); }); target = null; };
    const days = () => weeksOf(month, conf.weekStart).weeks * 7;
    const shifted = function (/** @type {any} */ e, /** @type {any} */ at, /** @type {number} */ by) {
      const to = Math.min(Math.max(at.first + by, Math.min(e.first, 0)), days() - 1);
      return { first: to, last: at.last + to - at.first };
    };
    const moves = mover(grid, {
      item: function (node) { return items.find(function (e) { return e.key === node.getAttribute('data-ak-event'); }); },
      can: function (e, how) { return how === 'move' && e.move && !e.busy; },
      grab: function (e, _how, ev) { const from = cellAt(ev); return function (now) { return shifted(e, e, cellAt(now) - from); }; },
      step: function (e, next, key, how) {
        if (how === 'resize') return null;
        return shifted(e, next || e, key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : key === 'ArrowUp' ? -7 : 7);
      },
      show: function (_e, next) {
        unmark();
        target = Array.from(grid.querySelectorAll('.ak-events__cell')).slice(Math.max(next.first, 0), next.last + 1);
        target.forEach(function (/** @type {Element} */ n) { n.setAttribute('data-ak-target', ''); });
      },
      hide: unmark,
      drop: function (e, next, how) { if (next.first !== e.first) work.drop(e.data, next, how, first); },
      said: function (e, next, state) { work.say(state === 'back' ? te('back', { title: e.label }) : te('held', { title: e.label, when: next ? work.wordsOf(next, first, e.data) : e.when })); },
      free: function () { if (late) paint(); },
    });

    // ── Drawing ──
    function dots(/** @type {any[]} */ mine) {
      return el('span', { class: 'ak-events__dots', 'aria-hidden': 'true' }, mine.slice(0, DOTS).map(function (e) { return el('span', { class: 'ak-events__dot' + (e.tone === 'quiet' ? ' ak-calendar__pip--quiet' : '') + toneClass(e.tone) }); })
        .concat(mine.length > DOTS ? [el('span', { class: 'ak-events__count' }, '+' + (mine.length - DOTS))] : []));
    }
    function weekRow(/** @type {number} */ w, /** @type {string} */ now) {
      const row = el('div', { class: 'ak-events__week' });
      const from = w * 7;
      const mine = items.filter(function (e) { return e.first < from + 7 && e.last >= from; });
      const names = wide();
      const most = Math.max(Number(conf.most) || 3, 1);
      const places = barRows(mine);
      for (let i = 0; i < 7; i++) {
        const day = dayOn(first, from + i);
        const here = mine.filter(function (e) { return e.first <= from + i && e.last >= from + i; });
        const cell = el('button', {
          type: 'button', class: 'ak-events__cell' + (monthOf(day) !== month ? ' ak-events__cell--out' : '') + (day === now ? ' ak-events__cell--today' : ''), 'data-ak-noguard': true, 'data-ak-key': 'd|' + day, 'data-ak-day': day,
          'aria-pressed': String(day === picked), 'aria-current': day === now ? 'date' : null, 'aria-label': te('openDay', { day: longDay(day), n: here.length }), tabindex: day === stop ? '0' : '-1', on: { click: function () { pickDay(day); } },
        }, [el('span', { class: 'ak-events__num' }, String(Number(day.slice(8)))), !names && here.length ? dots(here) : null]);
        cell.style.gridColumn = String(i + 1);
        row.appendChild(cell);
        const over = names ? mine.filter(function (e, k) { return places[k] >= most && e.first <= from + i && e.last >= from + i; }).length : 0;
        if (over) { const more = el('span', { class: 'ak-events__over', 'aria-hidden': 'true' }, te('more', { n: over })); more.style.gridColumn = String(i + 1); more.style.gridRow = String(most + 2); row.appendChild(more); }
      }
      if (!names) return row;
      row.style.setProperty('--ak-events-most', String(most));
      mine.forEach(function (e, k) {
        if (places[k] >= most) return;
        const a = Math.max(e.first, from) - from;
        const b = Math.min(e.last, from + 6) - from;
        const bar = e.whole || e.first !== e.last;
        const reach = picked && e.data.firstDay <= picked && e.data.lastDay >= picked;
        const node = eventNode(e, 'ak-events__chip' + (bar ? ' ak-events__chip--bar' : '') + (e.first < from ? ' ak-events__item--before' : '') + (e.last > from + 6 ? ' ak-events__item--after' : ''), 'm' + w,
          { tabindex: reach ? '0' : '-1', 'aria-describedby': e.move ? hint.id : null, on: e.open ? { click: function () { work.press(e.data); } } : null },
          [bar ? null : el('span', { class: 'ak-events__dot' + (e.tone === 'quiet' ? ' ak-calendar__pip--quiet' : '') + toneClass(e.tone), 'aria-hidden': 'true' }), bar ? null : el('span', { class: 'ak-events__time' }, hourText(e.data.from.slice(11))), nameOf(e)]);
        node.style.gridColumn = (a + 1) + ' / ' + (b + 2);
        node.style.gridRow = String(places[k] + 2);
        row.appendChild(node);
      });
      return row;
    }

    function drawList() {
      clear(list);
      list.hidden = !listed() || !picked;
      if (list.hidden) return;
      const mine = items.filter(function (e) { return e.data.firstDay <= picked && e.data.lastDay >= picked; });
      list.appendChild(dayHead({ label: '', long: longDay(picked), today: picked === today() }, { add: conf.onDay ? function () { conf.onDay(picked); } : null }));
      list.appendChild(mine.length ? rowsOf(mine, { press: function (e) { work.press(e.data); }, place: 'p' }) : el('p', { class: 'ak-events__none' }, te('nothingDay')));
    }

    function paint() {
      if (moves.held()) { late = true; return; }
      late = false;
      const now = today();
      const span = weeksOf(month, conf.weekStart);
      first = span.first;
      if (!picked && monthOf(now) === month) picked = now;
      if (!stop || stop < first || stop > dayOn(first, span.weeks * 7 - 1)) stop = picked || month + '-01';
      shown = work.read(first, dayOn(first, span.weeks * 7 - 1));
      items = shown.map(function (o) { return work.itemOf(o, first); });
      const title = monthName(month);
      head.say(title);
      hint.textContent = te('movable');
      grid.setAttribute('aria-label', title);
      keepFocus(root, function () {
        clear(grid);
        grid.classList.toggle('ak-events__month--names', wide());
        grid.classList.toggle('ak-events__month--listed', listed());
        grid.classList.toggle('ak-events__month--ampm', wideHours());
        grid.appendChild(el('div', { class: 'ak-events__weekdays', 'aria-hidden': 'true' }, Array.from({ length: 7 }, function (_v, i) { return el('span', {}, t('wd' + ((conf.weekStart === 0 ? 0 : 1) + i) % 7)); })));
        for (let w = 0; w < span.weeks; w++) grid.appendChild(weekRow(w, now));
        drawList();
      });
    }

    /** Arrows between the days; Page Up and Page Down between months. */
    grid.addEventListener('keydown', function (ev) {
      const at = /** @type {HTMLElement} */ (ev.target).getAttribute('data-ak-day');
      if (!at || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const by = /** @type {Record<string, number>} */ ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 })[ev.key];
      let to = by ? dayOn(at, by) : '';
      if (ev.key === 'PageUp' || ev.key === 'PageDown') {
        const m = monthOn(monthOf(at), ev.key === 'PageUp' ? -1 : 1);
        const last = dayOn(monthOn(m, 1) + '-01', -1);
        to = m + at.slice(7) > last ? last : m + at.slice(7);
      }
      if (!to) return;
      ev.preventDefault();
      stop = to;
      if (!grid.querySelector('[data-ak-day="' + to + '"]') || (!by && monthOf(to) !== month)) show(monthOf(to));
      const old = grid.querySelector('.ak-events__cell[tabindex="0"]');
      const next = /** @type {HTMLElement|null} */ (grid.querySelector('[data-ak-day="' + to + '"]'));
      if (old) old.setAttribute('tabindex', '-1');
      if (next) { next.setAttribute('tabindex', '0'); next.focus(); }
    });

    let was = wide();
    const off = onWidth(root, function () { const now = wide(); if (now !== was) { was = now; paint(); } });
    return {
      paint: paint, items: function () { return shown; },
      patched: function (patch, own) {
        if (patch.picked !== undefined) { picked = patch.picked ? String(patch.picked).slice(0, 10) : ''; stop = picked; if (picked && !patch.month) month = monthOf(picked); }
        if (patch.month) { month = String(patch.month).slice(0, 7); if (picked && monthOf(picked) !== month) picked = ''; }
        if (patch.events) work.take(own);
      },
      destroy: function () { off(); moves.destroy(); root.remove(); },
    };
  }, ['month', 'picked', 'zone', 'events', 'today', 'most']);
}
