/**
 * @file atelier/model-week.js
 * @description The week of a data model: records with a day or with hours on a week that is turned with
 *   buttons. Those without hours stand on a row of their own, a press on an empty place offers a new
 *   record at that hour, and with `by` each room, channel or person has a row.
 *
 *   A narrow place shows three days instead of seven, and the buttons turn those.
 * @structure boundSchedule(spec, draw)
 * @usage
 *   AIMEAT.atelier.schedule({ target: '#week', from: model.booking, fields: { start: 'starts', end: 'ends' }, add: true });
 *   AIMEAT.atelier.schedule({ target: '#rooms', from: model.booking, by: 'room' });
 * @version-history
 *   v0.83.1 — 2026-12-26 — A ref to a record of a public kind finds its row by the id the record is listed under.
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` and the chosen record.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, clear, keepFocus } from './dom.js';
import { calendar, time } from '../_core/format.js';
import { drawn } from './model-host.js';
import { chosenId, markChosen, pick, toneBy } from './model-bind.js';
import { addButton } from './fact-parts.js';
import { editRecord } from './model-form.js';
import { openRecord } from './detail.js';
import { tb } from './model-i18n.js';

/** Below this width three days are shown: seven give a day about 110px, which is what a name needs. */
const NARROW = 820;
const FEW = 3;
const HOUR = 3600000;

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
const dayText = (/** @type {Date} */ d) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
const noon = (/** @type {string} */ day) => new Date(day + 'T12:00:00');
/** The day `n` days on. @param {string} day @param {number} n */
function dayOn(day, n) { const d = noon(day); d.setDate(d.getDate() + n); return dayText(d); }
/** The Monday of a day's week. @param {string} day */
const monday = (day) => dayOn(day, -((noon(day).getDay() + 6) % 7));
/** The number of a week as calendars count it: the week of the year's first Thursday is the first. @param {string} day */
function weekNo(day) {
  const thursday = noon(dayOn(monday(day), 3));
  const first = noon(dayOn(monday(thursday.getFullYear() + '-01-04'), 3));
  return Math.round((thursday.getTime() - first.getTime()) / (7 * 24 * HOUR)) + 1;
}
const clock = (/** @type {Date} */ d) => two(d.getHours()) + ':' + two(d.getMinutes());
/** '14:00' as the person reads hours. @param {string} hour */
const hourText = (hour) => time(new Date('2026-01-05T' + hour + ':00'), { hour: '2-digit', minute: '2-digit' });

/**
 * @param {any} spec  schedule()'s own, with `from`, `where` and `fields` ({ title, person, start, end }; a date or a
 *   moment each, left out the first two the model has). `by` is a field that gives a row to each of its
 *   values, `days` how many days a week shows (7), `week` a day of the first week shown, `hours: ['08:00', '18:00']`
 *   the hours drawn when nothing is outside them. `add` offers a new record, also at the pressed hour
 * @param {(spec: any) => any} draw  the week grid that takes `data`
 */
export function boundSchedule(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const today = function () { return dayText(new Date()); };
  let start = conf.week ? monday(String(conf.week).slice(0, 10)) : '';
  let few = false;

  const dated = Object.keys(col.fields).filter(function (n) { return ['date', 'datetime'].indexOf(col.fields[n].type) >= 0; });
  const places = function () { const f = conf.fields || {}; return { title: f.title || col.title, person: f.person, start: f.start || dated[0], end: f.end || (f.start ? null : dated[1]) }; };
  const wide = function () { return Math.min(Math.max(conf.days || 7, 1), 7); };
  const shown = function () { return few ? Math.min(FEW, wide()) : wide(); };
  const first = function () { return start || (few ? today() : monday(today())); };
  const turn = function (/** @type {number} */ way) { start = dayOn(first(), way * (few ? shown() : 7)); board.refresh(); };

  /** One record as pieces of the days it covers: with hours, or a whole day. @param {any} rec @param {string[]} days @returns {any[]} */
  function piecesOf(rec, days) {
    const f = places();
    const a = rec[f.start || ''];
    if (!a) return [];
    const b = (f.end && rec[f.end]) || null;
    const names = [f.title, f.person].filter(Boolean).map(function (n) { return typeof n === 'function' ? n(rec) : col.text(rec, n); }).filter(Boolean);
    const piece = { label: names[0] || col.label, sub: names[1] || '', tone: toneBy(col, conf.tone)(rec), rec: rec, chosen: chosenId(col) === String(rec.id) };
    if (col.fields[/** @type {string} */ (f.start)].type === 'date') {
      const last = b ? String(b).slice(0, 10) : a;
      return days.flatMap(function (d, i) { return d >= a && d <= last ? [Object.assign({ day: i, whole: true }, piece)] : []; });
    }
    const from = new Date(a);
    // An end that is not later than the start is one nobody has filled in right: an hour is drawn.
    const to = b && new Date(b).getTime() > from.getTime() ? new Date(b) : new Date(from.getTime() + HOUR);
    const one = dayText(from);
    const other = dayText(new Date(to.getTime() - 1));
    return days.flatMap(function (/** @type {string} */ d, i) {
      if (d < one || d > other) return [];
      if (d !== one && d !== other) return [Object.assign({ day: i, whole: true }, piece)];
      return [Object.assign({ day: i, whole: false, from: d === one ? clock(from) : '00:00', to: d === other && dayText(to) === d ? clock(to) : '24:00' }, piece)];
    });
  }

  function addAt(/** @type {string} */ day, /** @type {string|null} */ hour, /** @type {any} */ more) {
    const f = places();
    const own = conf.add && typeof conf.add === 'object' ? conf.add : {};
    const at = new Date(day + 'T' + (hour || '09:00') + ':00');
    const put = function (/** @type {string} */ n, /** @type {Date} */ d) { return col.fields[n].type === 'date' ? dayText(d) : d.toISOString(); };
    const values = Object.assign({}, f.start ? { [f.start]: put(f.start, at) } : {}, f.end ? { [f.end]: put(f.end, new Date(at.getTime() + HOUR)) } : {}, more, own.values);
    editRecord(col, null, Object.assign({ title: own.label }, own, { values: values }));
  }
  const press = function (/** @type {any} */ e) {
    if (conf.onPick === 'select') pick(col, e.rec);
    else if (conf.onPick) conf.onPick(e.rec);
    else openRecord(col, col.get(e.rec.id) || e.rec, { actions: conf.actions || ['moves', 'edit', 'remove'], related: conf.related });
  };

  /** The rows of `by`: every value a choice or a ref can have, else those the records hold. */
  function lines(/** @type {any[]} */ rows) {
    const def = col.fields[conf.by];
    /** @type {{ id: string, label: string }[]} */
    let all;
    if (def && def.type === 'choice') all = def.options.map(function (/** @type {any} */ o) { return { id: String(o.value), label: o.label }; });
    else if (def && def.type === 'ref') { const to = col.model[def.to]; all = to.items({ sort: to.title }).map(function (/** @type {any} */ r) { return { id: String(r.id), label: to.text(r, to.title) }; }); }
    else all = Array.from(new Set(rows.map(function (r) { return r[conf.by]; }).filter(Boolean).map(String))).sort().map(function (v) { return { id: v, label: v }; });
    if (rows.some(function (r) { return !r[conf.by]; })) all.push({ id: '', label: tb('none') });
    return all;
  }

  function byRows(/** @type {HTMLElement} */ host, /** @type {string[]} */ days, /** @type {any[]} */ rows) {
    const grid = el('div', { class: 'ak-week__rows', role: 'table' });
    grid.style.setProperty('--ak-week-days', String(days.length));
    grid.appendChild(el('div', { class: 'ak-week__row ak-week__row--head', role: 'row' }, [el('span', { class: 'ak-week__corner', role: 'columnheader' }, col.fields[conf.by] ? col.fields[conf.by].label : '')].concat(days.map(function (d) {
      return el('span', { class: 'ak-week__dayname' + (d === today() ? ' ak-week__dayname--today' : ''), role: 'columnheader' }, calendar(d, { weekday: 'short', day: 'numeric', month: 'numeric' }));
    }))));
    const def = col.fields[conf.by];
    // A ref to a record of a public kind may hold the id its maker sees: the row is the record it is listed as.
    const to = def && def.type === 'ref' ? col.model[def.to] : null;
    lines(rows).forEach(function (line) {
      const mine = rows.filter(function (r) { const v = r[conf.by]; return (v && to ? to.idOf(v) : String(v || '')) === line.id; });
      const pieces = mine.flatMap(function (r) { return piecesOf(r, days); });
      grid.appendChild(el('div', { class: 'ak-week__row', role: 'row' }, [el('span', { class: 'ak-week__name', role: 'rowheader' }, line.label)].concat(days.map(function (d, i) {
        const cell = el('div', { class: 'ak-week__cell' + (d === today() ? ' ak-week__cell--today' : ''), role: 'cell' }, pieces.filter(function (p) { return p.day === i; })
          .sort(function (a, b) { return String(a.from || '').localeCompare(String(b.from || '')); }).map(function (p) {
            const hours = p.whole ? '' : hourText(p.from);
            const node = el('button', { type: 'button', class: 'ak-week__piece ak-schedule__event--' + p.tone, 'data-ak-noguard': true, 'data-ak-key': d + '|' + p.rec.id, on: { click: function () { press(p); } } }, [hours ? el('span', { class: 'ak-week__hour' }, hours + ' ') : null, p.label, p.sub ? el('span', { class: 'ak-week__sub' }, p.sub) : null]);
            if (p.chosen) markChosen(node, true);
            return node;
          }));
        if (conf.add) {
          cell.classList.add('ak-schedule__well--open');
          cell.addEventListener('click', function (ev) { if (ev.target === cell) addAt(d, null, line.id ? { [conf.by]: line.id } : {}); });
        }
        return cell;
      }))));
    });
    host.appendChild(grid);
  }

  /** @type {any} */
  let grid = null;
  /** @type {any} */
  let parts = null;

  function paint() {
    const n = shown();
    const from = first();
    const days = Array.from({ length: n }, function (_v, i) { return dayOn(from, i); });
    const rows = col.items({ where: conf.where });
    const last = days[n - 1];
    parts.title.textContent = (few ? '' : tb('week', { n: weekNo(from) }) + ', ') + calendar(from, { day: 'numeric', month: 'numeric' }) + ' – ' + calendar(last, { day: 'numeric', month: 'numeric', year: 'numeric' });
    if (conf.by) { keepFocus(parts.body, function () { clear(parts.body); byRows(parts.body, days, rows); }); return; }
    const pieces = rows.flatMap(function (/** @type {any} */ r) { return piecesOf(r, days); });
    const data = {
      grid: true, clock: hourText, days: days.map(function (d) { return calendar(d, { weekday: 'short', day: 'numeric', month: 'numeric' }); }), today: days.indexOf(today()),
      from: (conf.hours || ['08:00'])[0], to: (conf.hours || ['', '18:00'])[1],
      events: pieces.filter(function (/** @type {any} */ p) { return !p.whole; }), allDay: pieces.filter(function (/** @type {any} */ p) { return p.whole; }),
    };
    if (grid) { grid.set({ data: data }); return; }
    grid = draw(Object.assign({}, conf, {
      target: parts.body, data: data, onPick: press,
      onDay: conf.add ? function (/** @type {number} */ i, /** @type {string|null} */ hour) { addAt(dayOn(first(), i), hour, {}); } : undefined,
    }));
  }

  const inner = drawn(conf, [col], {
    read: function () { return {}; },
    make: function (_own, host) {
      const root = el('div', { class: 'ak-root ak-week', 'data-ak-part': 'root' });
      const button = function (/** @type {string} */ word, /** @type {string} */ mark, /** @type {() => void} */ run) {
        return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-noguard': true, 'aria-label': mark ? word : null, on: { click: run } }, mark || word);
      };
      parts = { title: el('strong', { class: 'ak-week__title', 'aria-live': 'polite' }), body: el('div', { class: 'ak-week__body' }) };
      root.append(el('div', { class: 'ak-week__head' }, [
        button(tb('prev'), '‹', function () { turn(-1); }), button(tb('nowadays'), '', function () { start = ''; paint(); }), button(tb('next'), '›', function () { turn(1); }),
        parts.title, conf.add ? addButton(col, conf.add, { cls: 'ak-btn--primary ak-week__add' }) : null,
      ].filter(Boolean)), parts.body);
      host.appendChild(root);
      few = (root.clientWidth || NARROW) < NARROW;
      const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(function () {
        const now = root.clientWidth > 0 && root.clientWidth < NARROW;
        if (now !== few) { few = now; paint(); }
      }) : null;
      if (watch) watch.observe(root);
      paint();
      return { set: paint, destroy: function () { if (watch) watch.disconnect(); if (grid) { grid.destroy(); grid = null; } root.remove(); } };
    },
    patched: function (patch) { if (patch.week) start = monday(String(patch.week).slice(0, 10)); },
  });
  const board = Object.assign(inner, { refresh: function () { if (inner.inner()) paint(); } });
  return board;
}
