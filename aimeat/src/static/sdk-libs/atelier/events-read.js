/**
 * @file atelier/events-read.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records read as the occurrences a week or a month draws. The dates come from AIMEAT.calendar; this file
 *   names the fields, reads the forms a time is stored in, turns each occurrence into the drawing's zone, and writes a
 *   moved one back in the record's own form.
 *
 *   A RECORD THAT CANNOT BE READ IS NEVER DROPPED IN SILENCE: it is answered in `problems` with its reason.
 * @structure kindsOf(conf) · occurrencesOf(lib, kinds, opts) → { items, problems } · movedTo(lib, occ, next, how, zone)
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { isCollection, toneBy } from './model-bind.js';
import { dayOn, daysBetween } from './events-lib.js';

/** What a kind leaves out is read from the spec. */
const SHARED = ['where', 'sort', 'fields', 'tone', 'tag', 'onPick', 'onMove', 'onResize', 'actions', 'related', 'repeats', 'endIs'];
/** No record gives more occurrences than this to one drawing. */
const MOST = 2000;
const LONG = 864e5;

/** The kinds a spec draws, each with its own answers filled in. @param {any} conf @returns {any[]} */
export function kindsOf(conf) {
  const list = Array.isArray(conf.kinds) && conf.kinds.length ? conf.kinds : [{ from: conf.from, events: conf.events }];
  return list.filter(Boolean).map(function (/** @type {any} */ own, /** @type {number} */ index) {
    /** @type {any} */
    const kind = { index: index, label: own.label, col: isCollection(own.from) ? own.from : null, events: own.events || [] };
    SHARED.forEach(function (name) { kind[name] = own[name] !== undefined ? own[name] : conf[name]; });
    kind.names = namesOf(kind);
    kind.toneOf = kind.col ? toneBy(kind.col, kind.tone) : function (/** @type {any} */ rec) { return (typeof kind.tone === 'function' ? kind.tone(rec) : kind.tone || rec.tone) || 'accent'; };
    return kind;
  });
}

/** Which field holds what. @param {any} kind */
function namesOf(kind) {
  const f = kind.fields || {};
  const fields = kind.col ? kind.col.fields : null;
  const dated = fields ? Object.keys(fields).filter(function (n) { return ['date', 'datetime'].indexOf(fields[n].type) >= 0; }) : [];
  const has = (/** @type {string} */ n) => !fields || !!fields[n];
  /** @type {any} */
  const names = {
    title: f.title || (kind.col ? kind.col.title : 'title'),
    start: f.start || (has('start') ? 'start' : dated[0]),
    end: f.end || (has('end') ? 'end' : f.start ? null : dated[1]),
    sub: f.sub || f.location || f.person || (has('location') ? 'location' : null),
  };
  ['allDay', 'timeZone', 'rrule', 'rdates', 'exdates', 'overrides', 'cancelled'].forEach(function (n) { names[n] = f[n] || n; });
  const endType = fields && typeof names.end === 'string' && fields[names.end] ? fields[names.end].type : '';
  names.last = kind.endIs ? kind.endIs === 'last' : endType === 'date';
  return names;
}

const valueAt = (/** @type {any} */ rec, /** @type {any} */ name) => (typeof name === 'function' ? name(rec) : name ? rec[name] : undefined);
/** @param {any} kind @param {any} rec @param {any} name @returns {string} */
function wordsOf(kind, rec, name) {
  if (!name) return '';
  const own = typeof name === 'function' ? name(rec) : kind.col && kind.col.fields[name] ? kind.col.text(rec, name) : rec[name];
  return own == null ? '' : String(own);
}

/** A failure with the word that says why. @param {string} why */
const refused = (why) => Object.assign(new Error('An event cannot be read: ' + why), { why: why });

/** How a value says a time: a day alone, a clock time or a moment. @param {any} raw @returns {{ form: 'day'|'wall'|'moment', text: string }|null} */
function formOf(raw) {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date || typeof raw === 'number') {
    const ms = Number(raw);
    if (!Number.isFinite(ms)) throw refused('time');
    return { form: 'moment', text: new Date(ms).toISOString() };
  }
  const text = String(raw).trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) { if (Number.isNaN(Date.parse(text))) throw refused('time'); return { form: 'day', text: text }; }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) throw refused('time');
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return { form: 'wall', text: text.replace(/\.\d+$/, '') };
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) throw refused('time');
  return { form: 'moment', text: new Date(ms).toISOString() };
}

/** A stored time as clock time in a zone, or as a day. @param {any} lib @param {any} raw @param {string} zone @param {boolean} whole @returns {string|null} */
function localOf(lib, raw, zone, whole) {
  const at = formOf(raw);
  if (!at) return null;
  const text = at.form === 'moment' ? lib.fromInstant(at.text, zone) : at.text;
  return whole ? text.slice(0, 10) : text.length === 10 ? text + 'T00:00:00' : text.length === 16 ? text + ':00' : text;
}

const listOf = (/** @type {any} */ v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(/[\s,;]+/).filter(Boolean) : []);
/** @param {any} v @returns {Record<string, any>} */
function changesOf(v) {
  if (typeof v === 'string' && v) { try { v = JSON.parse(v); } catch { throw refused('rule'); } }
  return v && typeof v === 'object' ? v : {};
}

/** One record in the form AIMEAT.calendar reads. @param {any} lib @param {any} kind @param {any} rec @param {string} zone */
function seriesOf(lib, kind, rec, zone) {
  const n = kind.names;
  const own = String(valueAt(rec, n.timeZone) || zone);
  // eslint-disable-next-line aimeat/no-raw-locale-format -- asks whether the zone exists; an unknown name throws RangeError
  try { new Intl.DateTimeFormat('en', { timeZone: own }); } catch { throw refused('zone'); }
  const first = formOf(valueAt(rec, n.start));
  if (!first) return null;
  const whole = valueAt(rec, n.allDay) === true || first.form === 'day';
  const start = /** @type {string} */ (localOf(lib, valueAt(rec, n.start), own, whole));
  let end = localOf(lib, valueAt(rec, n.end), own, whole);
  if (end && end < start) throw refused('end');
  if (whole) end = !end || (end === start && !n.last) ? dayOn(start, 1) : n.last ? dayOn(end, 1) : end;
  /** @type {any} */
  const series = { id: String(rec.id == null ? 'event' : rec.id), title: '', start: start, end: end || start, allDay: whole, timeZone: own, cancelled: valueAt(rec, n.cancelled) === true };
  const rrule = kind.repeats === false ? '' : String(valueAt(rec, n.rrule) || '').trim();
  const rdates = kind.repeats === false ? [] : listOf(valueAt(rec, n.rdates));
  if (!rrule && !rdates.length) return { series: series, repeats: false };
  const at = (/** @type {any} */ v) => localOf(lib, v, own, whole);
  if (rrule) series.rrule = rrule;
  series.rdates = rdates.map(at);
  series.exdates = listOf(valueAt(rec, n.exdates)).map(at);
  series.overrides = {};
  const changes = changesOf(valueAt(rec, n.overrides));
  Object.keys(changes).forEach(function (key) {
    const c = changes[key];
    if (!c) return;
    const patch = Object.assign({}, c);
    if (c.start) patch.start = at(c.start);
    if (c.end) patch.end = at(c.end);
    series.overrides[/** @type {string} */ (at(key))] = patch;
  });
  return { series: series, repeats: true };
}

/** The reason of the library's own refusal. @param {any} err @returns {string} */
function reasonOf(err) {
  if (err && err.why) return err.why;
  const said = String((err && err.message) || err);
  if (/limit exceeded|took longer/i.test(said)) return 'many';
  if (/zone/i.test(said)) return 'zone';
  if (/rrule|recurrence|COUNT|frequency/i.test(said)) return 'rule';
  return /end/i.test(said) ? 'end' : 'time';
}

/**
 * What is drawn between two days.
 * @param {any} lib  AIMEAT.calendar
 * @param {any[]} kinds
 * @param {{ zone: string, first: string, last: string }} opts  the drawn days, `last` included
 * @returns {{ items: any[], problems: { record: any, kind: number, why: string, title: string }[] }}  the items by their start
 */
export function occurrencesOf(lib, kinds, opts) {
  // A clock is never more than 14 hours from UTC, so two days on both sides hold every zone's answer.
  const from = dayOn(opts.first, -2);
  const to = dayOn(opts.last, 3);
  const range = { from: from + 'T00:00:00Z', to: to + 'T00:00:00Z', limit: MOST };
  /** @type {any[]} */
  const items = [];
  /** @type {any[]} */
  const problems = [];
  kinds.forEach(function (kind) {
    const rows = kind.col ? kind.col.items({ where: kind.where, sort: kind.sort })
      : kind.events.filter(function (/** @type {any} */ e) { return e && (typeof kind.where !== 'function' || kind.where(e)); });
    rows.forEach(function (/** @type {any} */ rec, /** @type {number} */ at) {
      try {
        const read = seriesOf(lib, kind, rec, opts.zone);
        if (!read) return;
        const s = read.series;
        if (!read.repeats && (s.start.slice(0, 10) > to || s.end.slice(0, 10) < from)) return;
        lib.occurrences([s], range).forEach(function (/** @type {any} */ o) {
          const occ = inZone(lib, kind, rec, read, o, opts.zone, rec.id == null ? at : rec.id);
          if (occ.lastDay >= opts.first && occ.firstDay <= opts.last) items.push(occ);
        });
      } catch (err) {
        console.debug('aimeat-atelier: an event is left out:', err);
        let title = '';
        try { title = wordsOf(kind, rec, kind.names.title); } catch (e) { console.debug('aimeat-atelier: its name cannot be read either:', e); }
        problems.push({ record: rec, kind: kind.index, why: reasonOf(err), title: title });
      }
    });
  });
  items.sort(function (a, b) { return a.from.localeCompare(b.from) || b.to.localeCompare(a.to) || a.kind - b.kind || a.title.localeCompare(b.title); });
  return { items: items, problems: problems };
}

/** One occurrence as the drawing shows it. @param {any} lib @param {any} kind @param {any} rec @param {any} read @param {any} o @param {string} zone @param {any} id */
function inZone(lib, kind, rec, read, o, zone, id) {
  const patch = read.repeats ? read.series.overrides[o.recurrenceId] : null;
  const whole = o.allDay;
  const from = whole ? o.localStart + 'T00:00' : lib.fromInstant(o.start, zone).slice(0, 16);
  const to = whole ? o.localEnd + 'T00:00' : lib.fromInstant(o.end, zone).slice(0, 16);
  // An end at midnight belongs to the day before it.
  const lastDay = to > from && to.slice(11) === '00:00' ? dayOn(to, -1) : to < from ? from.slice(0, 10) : to.slice(0, 10);
  return {
    key: kind.index + '|' + id + (read.repeats ? '|' + o.recurrenceId : ''),
    record: rec, kind: kind.index,
    title: (patch && patch.title) || wordsOf(kind, rec, kind.names.title), sub: (patch && patch.location) || wordsOf(kind, rec, kind.names.sub),
    tone: kind.toneOf(rec), tag: typeof kind.tag === 'function' ? kind.tag(rec) || '' : kind.tag || '',
    allDay: whole, repeats: read.repeats, changed: !!patch, recurrenceId: o.recurrenceId, timeZone: o.timeZone || read.series.timeZone,
    localStart: o.localStart, localEnd: o.localEnd, start: o.start, end: o.end,
    from: from, to: to, firstDay: from.slice(0, 10), lastDay: lastDay,
    // A day or more in hours is drawn as days: a block of a whole column says nothing a bar does not.
    asDays: whole || Date.parse(o.end) - Date.parse(o.start) >= LONG,
    minutes: Math.round((Date.parse(o.end) - Date.parse(o.start)) / 6e4), names: kind.names,
  };
}

/** A time in the form the record had it in. @param {any} raw @param {string} iso @param {string} wall */
function likeOld(raw, iso, wall) {
  if (typeof raw === 'number') return Date.parse(iso);
  const old = raw == null || raw === '' ? null : formOf(raw);
  if (old && old.form === 'moment') return /\.\d+/.test(String(raw)) || raw instanceof Date ? new Date(iso).toISOString() : new Date(iso).toISOString().replace('.000Z', 'Z');
  return old && old.text.length === 19 ? wall : wall.slice(0, 16);
}

/**
 * Where a moved or stretched occurrence went, with the fields that save it.
 * @param {any} lib @param {any} occ  one of occurrencesOf()
 * @param {{ from?: string, to?: string, firstDay?: string, lastDay?: string }} next  clock times in the drawing's zone, or days
 * @param {'move'|'resize'} how  a move keeps the length in real time
 * @param {string} zone
 * @returns {any}  throws with `why: 'gap'` when the time does not exist in the zone
 */
export function movedTo(lib, occ, next, how, zone) {
  const n = occ.names;
  const rec = occ.record;
  /** @type {any} */
  let to;
  if (occ.allDay) {
    const first = /** @type {string} */ (next.firstDay);
    const last = /** @type {string} */ (next.lastDay);
    const rawEnd = valueAt(rec, n.end);
    const rawStart = valueAt(rec, n.start);
    const day = (/** @type {any} */ raw, /** @type {string} */ d) => (raw == null || raw === '' || formOf(raw)?.form === 'day' ? d : likeOld(raw, lib.toInstant(d + 'T00:00:00', occ.timeZone), d + 'T00:00:00'));
    to = { start: day(rawStart, first), end: day(rawEnd, n.last ? last : dayOn(last, 1)), from: first + 'T00:00', to: dayOn(last, 1) + 'T00:00', firstDay: first, lastDay: last, localStart: first, localEnd: dayOn(last, 1) };
  } else {
    const moment = function (/** @type {string} */ wall) {
      try { return lib.toInstant(wall + ':00', zone); } catch (err) { throw Object.assign(refused('gap'), { cause: err }); }
    };
    const start = how === 'move' || next.from !== occ.from ? moment(/** @type {string} */ (next.from)) : occ.start;
    const end = how === 'move' ? new Date(Date.parse(start) + Date.parse(occ.end) - Date.parse(occ.start)).toISOString() : moment(/** @type {string} */ (next.to));
    const localStart = lib.fromInstant(start, occ.timeZone);
    const localEnd = lib.fromInstant(end, occ.timeZone);
    const from = lib.fromInstant(start, zone).slice(0, 16);
    const till = lib.fromInstant(end, zone).slice(0, 16);
    to = { start: likeOld(valueAt(rec, n.start), start, localStart), end: likeOld(valueAt(rec, n.end) || valueAt(rec, n.start), end, localEnd), from: from, to: till, firstDay: from.slice(0, 10), lastDay: till > from && till.slice(11) === '00:00' ? dayOn(till, -1) : till.slice(0, 10), localStart: localStart, localEnd: localEnd };
  }
  /** @type {any} */
  const values = {};
  if (occ.repeats) {
    const kept = valueAt(rec, n.overrides);
    const old = changesOf(kept);
    // The key the record already uses for this one, in whatever form it is written, so that one occurrence has one entry.
    const key = Object.keys(old).find(function (k) { return localOf(lib, k, occ.timeZone, occ.allDay) === occ.recurrenceId; }) || occ.recurrenceId;
    const all = Object.assign({}, old, { [key]: Object.assign({}, old[key], { start: to.localStart, end: to.localEnd }) });
    // A record that keeps its changes as text gets text back.
    values[typeof n.overrides === 'string' ? n.overrides : 'overrides'] = typeof kept === 'string' && kept ? JSON.stringify(all) : all;
  } else {
    const had = valueAt(rec, n.end);
    if (typeof n.start === 'string') values[n.start] = to.start;
    // An end the record never had is not written by a move.
    if (typeof n.end === 'string' && (how === 'resize' || (had != null && had !== ''))) values[n.end] = to.end;
  }
  delete to.localStart; delete to.localEnd;
  to.values = values;
  return to;
}

/** The same occurrence at the place it was moved to, while the save runs. @param {any} occ @param {any} to */
export function standingAt(occ, to) {
  const minutes = daysBetween(to.from, to.to) * 1440 + Number(to.to.slice(11, 13)) * 60 + Number(to.to.slice(14, 16)) - Number(to.from.slice(11, 13)) * 60 - Number(to.from.slice(14, 16));
  return Object.assign({}, occ, { from: to.from, to: to.to, firstDay: to.firstDay, lastDay: to.lastDay, minutes: minutes, busy: true });
}
