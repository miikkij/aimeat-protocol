/**
 * @file atelier/model-dates.js
 * @description calendar() and plan() of the app's data model: the records of a kind drawn on the days
 *   they last, in the month grid and on the time axis, without the app making the days itself.
 *
 *     calendar({ from: model.loan })              each record on every day from its start to its end
 *     plan({ from: model.loan, by: 'item' })      one line per thing, a bar per record
 *
 *   THE DAYS COME FROM THE MODEL. With no `fields`, the kind's first two dates are the start and the end
 *   and its title names it. A place also takes a function of the record, for an end the app works out:
 *   `end: (l) => l.due || model.today()`. A record with no end day stands on its first day only.
 *
 *   A PRESSED DAY OPENS WHAT IS ON IT: one record at once, several as a list in a dialog. `onPick(day,
 *   records)` replaces that.
 * @structure spanOf(rec, fields) · boundCalendar(spec, draw) · boundPlan(spec, draw)
 * @usage calendar(spec) { return isCollection(spec.from) ? boundCalendar(spec, plainCalendar) : plainCalendar(spec); }
 * @version-history
 *   v0.84.0 — 2026-12-26 — calendar takes `today` and `picked`. A calendar with `kinds`, `events`, `zone` or `repeats` is
 *     drawn by events-month.js.
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` and the chosen record; what cannot be read is said in its place.
 *   v0.80.0 — 2026-12-25 — `tone` also names the conditions and fields of the model that give a day its colour.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { calendar as dateText } from '../_core/format.js';
import { boundFields, chosenId, cover, follow, pick, toneBy } from './model-bind.js';
import { textOf, valueOf, dayOf, dayNo } from './records-data.js';
import { openRecord } from './detail.js';
import { records } from './records.js';
import { dialog } from './dialog.js';

const DAY_MS = 86400000;
/** No calendar month shows more days than this, its neighbours' days included. */
const MONTH_DAYS = 42;

/** The day numbered `no`, as YYYY-MM-DD. @param {number} no */
const dayAt = (no) => new Date(no * DAY_MS).toISOString().slice(0, 10);

/** The first and last day of a record, or null when it has none. @param {any} rec @param {any} fields */
export function spanOf(rec, fields) {
  const start = dayOf(valueOf(rec, fields.start)) || dayOf(valueOf(rec, fields.when)) || dayOf(valueOf(rec, fields.end));
  if (!start) return null;
  const end = dayOf(valueOf(rec, fields.end)) || start;
  return end < start ? { from: end, to: start } : { from: start, to: end };
}

/** What both parts share: the records with their days, and the words of one record. @param {any} spec */
function reader(spec) {
  const col = spec.from;
  const fields = boundFields(col, spec.fields);
  return {
    col: col,
    name: function (/** @type {any} */ rec) { return [textOf(rec, fields.title), textOf(rec, fields.person)].filter(Boolean).join(', ') || col.label; },
    // A function of the record, one tone, or the conditions and fields of the model that decide it.
    tone: toneBy(col, spec.tone || function () { return ''; }),
    /** @returns {{ rec: any, from: string, to: string }[]} */
    rows: function () {
      return col.items({ where: spec.where, sort: spec.sort }).map(function (/** @type {any} */ rec) {
        const s = spanOf(rec, fields);
        return s ? { rec: rec, from: s.from, to: s.to } : null;
      }).filter(Boolean);
    },
  };
}

/** The records of one day: opened at once, or listed first when there are several. @param {any} spec @param {string} day @param {any[]} recs */
function openDay(spec, day, recs) {
  if (!recs.length) return;
  const picks = spec.onPick === 'select';
  if (picks && recs.length === 1) { pick(spec.from, recs[0]); return; }
  if (recs.length === 1) { openRecord(spec.from, recs[0], { actions: spec.actions }); return; }
  const ids = recs.map(function (r) { return r.id; });
  /** @type {any} */
  let drawn = null;
  const box = dialog({
    title: dateText(day), size: 'roomy',
    body: function (host) {
      drawn = records({ target: host, from: spec.from, where: function (/** @type {any} */ r) { return ids.indexOf(r.id) >= 0; }, sort: spec.sort, mark: 'none',
        fields: spec.fields, actions: spec.actions, onPick: picks ? function (/** @type {any} */ r) { pick(spec.from, r); box.close('picked'); } : 'open' });
    },
    onClose: function () { if (drawn) drawn.destroy(); },
  });
}

/**
 * @param {any} spec  calendar()'s own, with `from`, `where`, `sort`, `fields` (title, person, start, end, when),
 *   `tone(rec)`, `actions` for the opened record, `month` and `with` in place of `data`
 * @param {(spec: any) => any} draw  the calendar that takes `data`
 */
export function boundCalendar(spec, draw) {
  const now = reader(spec);
  let month = String(spec.month || dayOf(Date.now())).slice(0, 7);
  const data = function () {
    const first = dayNo(month + '-01') - 7;
    const last = first + MONTH_DAYS + 7;
    /** @type {any[]} */
    const events = [];
    now.rows().forEach(function (/** @type {any} */ s) {
      const to = Math.min(dayNo(s.to), last);
      for (let d = Math.max(dayNo(s.from), first); d <= to; d++) {
        events.push({ id: s.rec.id + ' ' + d, date: dayAt(d), title: now.name(s.rec), tone: now.tone(s.rec), rec: s.rec, chosen: chosenId(now.col) === String(s.rec.id) });
      }
    });
    return Object.assign({ month: month, events: events }, spec.today ? { today: spec.today } : {}, spec.picked !== undefined ? { picked: spec.picked } : {});
  };
  const handle = draw(Object.assign({}, spec, {
    data: data(),
    onPick: function (/** @type {string} */ day, /** @type {any[]} */ events) {
      const recs = events.map(function (e) { return e.rec; });
      if (typeof spec.onPick === 'function') spec.onPick(day, recs);
      else openDay(spec, day, recs);
    },
    onMonth: function (/** @type {string} */ m) {
      month = String(m).slice(0, 7);
      handle.set({ data: data() });
      if (spec.onMonth) spec.onMonth(m);
    },
  }));
  const over = cover([now.col], handle.el);
  over.paint();
  const off = follow(now.col, function () { if (over.paint()) handle.set({ data: data() }); }, spec.with, handle.el);
  return Object.assign({}, handle, {
    /** Another `where`, `month` or any other part of the spec. @param {any} patch */
    set: function (patch) {
      Object.assign(spec, patch || {});
      off.lift();
      if (patch && patch.month) month = String(patch.month).slice(0, 7);
      handle.set({ data: data() });
    },
    destroy: function () { off(); over.destroy(); handle.destroy(); },
  });
}

/**
 * @param {any} spec  plan()'s own, with `from`, `where`, `by` (the field that gives a line of its own to
 *   each value; left out, each record has one), `fields`, `tone(rec)`, `start`, `end` and `with`
 * @param {(spec: any) => any} draw  the plan that takes `data`
 */
export function boundPlan(spec, draw) {
  const now = reader(spec);
  const data = function () {
    /** @type {Map<string, any>} */
    const lines = new Map();
    now.rows().forEach(function (/** @type {any} */ s) {
      if ((spec.start && s.to < spec.start) || (spec.end && s.from > spec.end)) return;
      const key = spec.by ? String(s.rec[spec.by] == null ? '' : s.rec[spec.by]) : s.rec.id;
      if (!lines.has(key)) lines.set(key, { label: spec.by ? now.col.text(s.rec, spec.by) || '–' : now.name(s.rec), spans: [] });
      lines.get(key).spans.push({ from: spec.start && s.from < spec.start ? spec.start : s.from, to: spec.end && s.to > spec.end ? spec.end : s.to, label: now.name(s.rec), tone: now.tone(s.rec), chosen: chosenId(now.col) === String(s.rec.id) });
    });
    const rows = Array.from(lines.values()).sort(function (a, b) { return a.label.localeCompare(b.label); });
    return rows.length ? { rows: rows, start: spec.start, end: spec.end, today: dayOf(Date.now()) } : null;
  };
  const handle = draw(Object.assign({}, spec, { data: data() }));
  const over = cover([now.col], handle.el);
  over.paint();
  const off = follow(now.col, function () { if (over.paint()) handle.set({ data: data() }); }, spec.with, handle.el);
  return Object.assign({}, handle, {
    /** @param {any} patch */
    set: function (patch) { Object.assign(spec, patch || {}); off.lift(); handle.set({ data: data() }); },
    destroy: function () { off(); over.destroy(); handle.destroy(); },
  });
}
