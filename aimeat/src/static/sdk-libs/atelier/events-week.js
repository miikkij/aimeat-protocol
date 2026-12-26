/**
 * @file atelier/events-week.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The week of events: one kind or several, repeats, a zone of its own, whole days in a strip, moving and
 *   stretching, and a list by day when the box is narrow. Also the plain `schedule({ data })` that asks for the list,
 *   for moving or for events with no length.
 * @structure asksEvents(spec) · eventWeek(spec) · asksBody(spec) · plainWeek(spec)
 * @usage
 *   AIMEAT.atelier.schedule({ target, zone: 'Europe/Helsinki', kinds: [{ from: model.event, onPick: open }] });
 *   AIMEAT.atelier.schedule({ target, data: { days, events }, view: 'auto', onMove: (event, to) => save(event, to) });
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, resolve } from './dom.js';
import { i18n } from './i18n.js';
import { refusal } from './members-shared.js';
import { addButton } from './fact-parts.js';
import { editRecord } from './model-form.js';
import { tb } from './model-i18n.js';
import { partWords } from './part-words.js';
import { calendarLib, dayOn, hourAt, minuteOf, todayIn, weekNo, weekStartOf } from './events-lib.js';
import { dayName, longDay, te } from './events-i18n.js';
import { eventsHost, session, spanText, turnHead } from './events-host.js';
import { weekBody } from './events-grid.js';

/** Below this width the week is a list by day. */
const LIST = 560;
/** Below this width three days are drawn: a day needs about 110 px for a name. */
const FEW = 820;
/** With so many days or fewer the drawing begins at the asked day, and the arrows turn by what is shown. */
const ROLLING = 4;

/** Whether a spec asks for the drawing of events. @param {any} spec */
export const asksEvents = (spec) => !!spec && !spec.by && ['kinds', 'events', 'zone', 'repeats'].some(function (k) { return spec[k] !== undefined; });
/** Whether plain `data` asks for the list, for moving or for events with no length. @param {any} spec */
export const asksBody = (spec) => !!spec && (!!spec.onMove || !!spec.onResize || spec.view !== undefined || !!(spec.data && (spec.data.points || spec.data.dayNames)));

/** Follow a box's own width. @param {HTMLElement} node @param {() => void} run @returns {() => void} */
export function onWidth(node, run) {
  if (typeof ResizeObserver !== 'function') return function () {};
  let at = node.clientWidth;
  const watch = new ResizeObserver(function () { if (node.clientWidth && node.clientWidth !== at) { at = node.clientWidth; run(); } });
  watch.observe(node);
  return function () { watch.disconnect(); };
}

const hoursOf = (/** @type {any} */ conf) => ({ open: conf.hours ? minuteOf(conf.hours[0]) : 480, close: conf.hours ? minuteOf(conf.hours[1]) : 1080 });

/** @param {any} spec  schedule()'s own; the names are in the guide and in api form at the top of bound.js */
export function eventWeek(spec) {
  const conf = Object.assign({}, spec);
  return eventsHost(conf, function (host, kinds) {
    const root = el('div', { class: 'ak-root ak-events ak-events--week', 'data-ak-part': 'root' });
    const work = session(conf, kinds, { paint: function () { paint(); } });
    /** @type {any[]} */
    let shown = [];
    let day = conf.week ? String(conf.week).slice(0, 10) : '';
    /** Turned by days, so the first day is `day` itself. */
    let exact = false;
    /** The app named the day, so three days of a week are the ones that hold it. */
    let named = !!conf.week;
    let first = '';
    let late = false;

    const col = function () { return conf.from || (work.kinds().find(function (/** @type {any} */ k) { return k.col; }) || {}).col; };
    const addOwn = conf.add && col() ? addButton(col(), conf.add, { cls: 'ak-btn--primary ak-events__add' }) : null;
    const head = turnHead({ turn: turn, now: function () { day = ''; exact = false; named = false; paint(); tell(); }, extra: addOwn });
    const place = el('div');
    if (conf.head !== false) root.append(head.el);
    root.append(work.parts.key, work.parts.trouble, place, work.parts.note, work.parts.live);
    host.appendChild(root);

    const today = () => conf.today || todayIn(work.zone());
    const asked = () => Math.min(Math.max(Number(conf.days) || 7, 1), 7);
    const width = () => root.clientWidth || FEW;
    const isList = () => (conf.view === 'list' || conf.view === 'grid' ? conf.view === 'list' : width() < LIST);
    const count = () => (isList() || conf.view === 'grid' ? asked() : width() < FEW ? Math.min(3, asked()) : asked());
    function firstDay() {
      const at = day || today();
      if (asked() <= ROLLING || exact) return at;
      const start = weekStartOf(at, conf.weekStart);
      const n = count();
      if (n === asked()) return start;
      // Three days of a week: the ones that hold the day the app named, else today when it is that week.
      const last = dayOn(start, asked() - n);
      const near = named ? at : weekStartOf(today(), conf.weekStart) === start ? today() : start;
      return near > last ? last : near;
    }
    function tell() { if (conf.onWeek) conf.onWeek(first); }
    function turn(/** @type {number} */ way) {
      const n = count();
      const rolls = asked() <= ROLLING || n < asked();
      day = dayOn(first, way * (rolls ? n : 7));
      exact = rolls;
      named = false;
      paint(); tell();
    }

    /** A new record at the pressed place, when the app gave `add` and no `onDay`. @param {string} at @param {string|null} hour */
    function addAt(at, hour) {
      const c = col();
      const n = (work.kinds().find(function (/** @type {any} */ k) { return k.col === c; }) || {}).names || {};
      const own = typeof conf.add === 'object' ? conf.add : {};
      const lib = calendarLib();
      const from = minuteOf(hour || '09:00');
      const put = function (/** @type {string} */ name, /** @type {number} */ minute) {
        const wall = at + 'T' + hourAt(Math.min(minute, 1439));
        if (c.fields[name].type === 'date') return at;
        if (c.fields[name].type !== 'datetime') return wall;
        try { return lib.toInstant(wall + ':00', work.zone()); } catch (err) { console.debug('aimeat-atelier: that hour does not exist on that day:', err); return undefined; }
      };
      /** @type {any} */
      const values = {};
      if (typeof n.start === 'string' && c.fields[n.start]) values[n.start] = put(n.start, from);
      if (typeof n.end === 'string' && c.fields[n.end]) values[n.end] = put(n.end, from + 60);
      editRecord(c, null, Object.assign({ title: own.label }, own, { values: Object.assign(values, own.values) }));
    }

    const body = weekBody(place, {
      press: function (e) { work.press(e.data); },
      day: conf.onDay || addOwn ? function (d, hour) { const at = dayOn(first, d); if (conf.onDay) conf.onDay(at, hour); else addAt(at, hour); } : null,
      words: function (e, next) { return work.wordsOf(next, first, e.data); },
      drop: function (e, next, how) { work.drop(e.data, next, how, first); },
      say: work.say,
      free: function () { if (late) paint(); },
    });

    function paint() {
      // The drawing is not made again under a held event; it is made when the event is let go.
      if (body.held()) { late = true; return; }
      late = false;
      const n = count();
      first = firstDay();
      const last = dayOn(first, n - 1);
      const now = today();
      const days = Array.from({ length: n }, function (_v, i) { const d = dayOn(first, i); return { label: dayName(d), long: longDay(d), today: d === now }; });
      shown = work.read(first, last);
      head.say(n === 1 ? longDay(first) : (n >= 5 && !exact ? tb('week', { n: weekNo(conf.weekStart === 0 ? dayOn(first, 1) : first) }) + ', ' : '') + spanText(first, last));
      const hours = hoursOf(conf);
      body.paint({ days: days, open: hours.open, close: hours.close, items: shown.map(function (o) { return work.itemOf(o, first); }), list: isList(), empty: conf.empty });
    }
    let was = '';
    const off = onWidth(root, function () { const now = isList() + '|' + count(); if (was && now !== was) paint(); else if (!body.held()) body.fit(); was = now; });
    was = isList() + '|' + count();
    return {
      paint: paint, items: function () { return shown; },
      patched: function (patch, own) { if (patch.week) { day = String(patch.week).slice(0, 10); exact = false; named = true; } if (patch.events) work.take(own); },
      destroy: function () { off(); body.destroy(); root.remove(); },
    };
  }, ['week', 'hours', 'zone', 'events', 'today', 'view', 'days']);
}

/**
 * The plain week in the new body.
 * @param {any} spec  schedule()'s own with `data`, and `view`, `onMove(event, to)`, `onResize(event, to)`, `data.points`, `data.dayNames`
 */
export function plainWeek(spec) {
  const conf = Object.assign({}, spec);
  const root = el('div', { class: 'ak-root ak-events ak-events--week', 'data-ak-part': 'root' });
  if (conf.target) resolve(conf.target).appendChild(root);
  const trouble = el('p', { class: 'ak-events__trouble', role: 'alert', hidden: true });
  const live = el('span', { class: 'ak-sr-only', 'aria-live': 'polite' });
  const place = el('div');
  root.append(trouble, place, live);
  /** @type {Map<string, any>} */
  const waits = new Map();
  let late = false;

  const names = () => { const d = conf.data || {}; return (Array.isArray(d.days) && d.days.length ? d.days : partWords().weekdays).slice(0, 7); };
  const clock = (/** @type {string} */ hour) => (conf.data && typeof conf.data.clock === 'function' ? conf.data.clock(hour) : hour);
  const minutes = (/** @type {any} */ v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const placeOf = (/** @type {any} */ next, /** @type {any} */ e) => (next.first !== undefined ? { day: next.first, from: e.from, to: e.to } : { day: next.day, from: hourAt(next.from), to: hourAt(Math.min(next.from + next.len, 1440)) });
  const words = (/** @type {any} */ p) => names()[p.day] + (p.from ? ' ' + clock(p.from) + (p.to !== p.from ? '–' + clock(p.to) : '') : '');

  async function drop(/** @type {any} */ item, /** @type {any} */ next, /** @type {'move'|'resize'} */ how) {
    const e = item.data;
    const to = placeOf(next, e);
    trouble.hidden = true;
    waits.set(item.key, to); paint();
    try {
      const answer = await (how === 'move' ? conf.onMove : conf.onResize)(e, to);
      live.textContent = answer === false ? te('back', { title: e.label }) : te('saved', { title: e.label, when: words(to) });
    } catch (err) {
      console.debug('aimeat-atelier: a moved event was put back:', err);
      trouble.textContent = te('notSaved', { why: refusal(err) || te('noReason') }); trouble.hidden = false;
    }
    waits.delete(item.key); paint();
  }
  const body = weekBody(place, {
    press: function (e) { conf.onPick(e.data); },
    day: conf.onDay || null,
    words: function (e, next) { return words(placeOf(next, e.data)); },
    drop: drop,
    say: function (text) { live.textContent = text; },
    free: function () { if (late) paint(); },
  });

  function paint() {
    if (body.held()) { late = true; return; }
    late = false;
    const data = conf.data || {};
    const days = names();
    const given = (Array.isArray(data.events) ? data.events : []).concat((Array.isArray(data.allDay) ? data.allDay : []).map(function (/** @type {any} */ e) { return Object.assign({ whole: true }, e); }));
    /** @type {any[]} */
    const items = [];
    given.forEach(function (/** @type {any} */ e, /** @type {number} */ i) {
      const key = e.id != null ? String(e.id) : String(i);
      const at = waits.get(key) || e;
      const from = minutes(at.from);
      const to = minutes(at.to);
      if (!(at.day >= 0 && at.day < days.length)) return;
      if (!e.whole && (from === null || to === null || to < from || (to === from && !data.points))) return;
      items.push({
        key: key, label: e.label || '', sub: e.sub, tone: e.tone || 'accent', tag: e.tag, whole: !!e.whole, when: e.whole ? te('allDay') : from === to ? clock(at.from) : clock(at.from) + '–' + clock(at.to),
        first: at.day, last: at.day, day: at.day, from: from || 0, len: (to || 0) - (from || 0), chosen: e.chosen, busy: waits.has(key), open: !!conf.onPick, move: !!conf.onMove, stretch: !!conf.onResize && !e.whole, data: e,
      });
    });
    const timed = items.filter(function (e) { return !e.whole; });
    const early = timed.length ? Math.max(Math.floor(Math.min.apply(null, timed.map(function (e) { return e.from; })) / 60) * 60 - 60, 0) : 480;
    const end = timed.length ? Math.min(Math.ceil(Math.max.apply(null, timed.map(function (e) { return e.from + e.len; })) / 60) * 60 + 60, 1440) : 1020;
    const long = Array.isArray(data.dayNames) ? data.dayNames : days;
    body.paint({
      days: days.map(function (/** @type {string} */ d, /** @type {number} */ i) { return { label: d, long: long[i] || d, today: data.today === i }; }), items: items,
      clock: clock, open: minutes(data.from) ?? early, close: minutes(data.to) ?? end, empty: conf.empty,
      list: conf.view === 'list' || (conf.view === 'auto' && (root.clientWidth || LIST) < LIST) || (!items.length && !data.grid),
    });
  }
  paint();
  let narrow = root.clientWidth < LIST;
  const offs = [onWidth(root, function () { const now = root.clientWidth < LIST; if (now !== narrow) { narrow = now; paint(); } else if (!body.held()) body.fit(); }), i18n.onChange(paint)];
  return {
    el: root,
    set: function (/** @type {any} */ patch) { if (patch) { Object.assign(conf, patch); paint(); } },
    destroy: function () { offs.forEach(function (off) { off(); }); body.destroy(); root.remove(); },
  };
}
