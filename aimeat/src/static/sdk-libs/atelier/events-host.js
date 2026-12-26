/**
 * @file atelier/events-host.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the week and the month of events share: the box that waits for the calendar library and for the
 *   records, the key of colours, the line that names what could not be read, what a press does, and the save of a
 *   moved event, which is put back when the save is refused.
 * @structure eventsHost(conf, make, live) → { el, set, items, destroy } · session(conf, hooks) · turnHead(…)
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, clear, resolve } from './dom.js';
import { calendar } from '../_core/format.js';
import { i18n, t } from './i18n.js';
import { emptyState, skeleton } from './state.js';
import { chevron } from './anime-parts.js';
import { drawn } from './model-host.js';
import { chosenId, pick } from './model-bind.js';
import { openRecord } from './detail.js';
import { refusal } from './members-shared.js';
import { tb } from './model-i18n.js';
import { calendarLib, dayOn, daysBetween, homeZone, minuteOf, needCalendarLib, wallAt } from './events-lib.js';
import { dayName, hourText, te } from './events-i18n.js';
import { kindsOf, movedTo, occurrencesOf, standingAt } from './events-read.js';
import { toneClass } from './events-grid.js';

/** So many unread events are named; the rest are counted. */
const NAMED = 3;
const TONES = ['ok', 'warn', 'err', 'accent', 'quiet'];

/**
 * The outer box, which stays, and the drawing in it, which is made when there is something to draw with.
 * @param {any} conf  the component's spec
 * @param {(host: HTMLElement, kinds: any[]) => { paint: () => void, items: () => any[], destroy: () => void, patched?: (patch: any, kinds: any[]) => void }} make
 * @param {string[]} live  the parts of the spec that change without making the drawing again
 */
export function eventsHost(conf, make, live) {
  const outer = el('div', { class: 'ak-bound ak-bound--stack' });
  if (conf.look) outer.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(outer);
  /** @type {any} */
  let view = null;
  /** @type {any} */
  let host = null;
  /** @type {any} */
  let card = null;
  /** @type {any} */
  let off = null;
  let gone = false;

  function end() {
    if (off) { off(); off = null; }
    if (host) host.destroy(); else if (view) view.destroy();
    if (card) card.destroy();
    host = null; view = null; card = null;
  }
  function begin() {
    if (gone) return;
    end();
    if (!calendarLib()) {
      card = skeleton({ target: outer, rows: 4 });
      needCalendarLib().then(begin, function (/** @type {any} */ err) {
        console.warn('aimeat-atelier:', err);
        if (gone) return;
        end();
        card = emptyState({ target: outer, tone: 'error', title: te('loading'), hint: t('loadFailedHint'), action: { label: t('retry'), onClick: begin } });
      });
      return;
    }
    const kinds = kindsOf(conf);
    const cols = Array.from(new Set(kinds.map(function (k) { return k.col; }).filter(Boolean)));
    if (!cols.length) { view = make(outer, kinds); view.paint(); off = i18n.onChange(view.paint); return; }
    host = drawn({ target: outer, with: conf.with, empty: conf.empty }, cols, {
      read: function () { return {}; },
      make: function (_own, at) {
        const own = view = make(at, kinds);
        own.paint();
        return { set: own.paint, destroy: function () { own.destroy(); if (view === own) view = null; } };
      },
    });
  }
  begin();
  return {
    el: outer,
    /** Any part of the spec. @param {Record<string, any>} patch */
    set: function (patch) {
      const p = patch || {};
      Object.assign(conf, p);
      if (!Object.keys(p).every(function (k) { return live.indexOf(k) >= 0; })) { begin(); return; }
      if (view && view.patched) view.patched(p, kindsOf(conf));
      if (view) view.paint();
    },
    /** The occurrences drawn now. @returns {any[]} */
    items: function () { return view ? view.items() : []; },
    destroy: function () { gone = true; end(); outer.remove(); },
  };
}

/**
 * The work both drawings do with their events.
 * @param {any} conf
 * @param {any[]} kinds
 * @param {{ paint: () => void }} hooks
 */
export function session(conf, kinds, hooks) {
  /** @type {Map<string, any>} the place of each event whose save runs */
  const waits = new Map();
  let told = '';
  let own = kinds;
  const parts = {
    key: el('ul', { class: 'ak-events__key', 'aria-label': te('kinds') }),
    trouble: el('p', { class: 'ak-events__trouble', role: 'alert', hidden: true }),
    note: el('p', { class: 'ak-events__note', hidden: true }),
    live: el('span', { class: 'ak-sr-only', 'aria-live': 'polite' }),
  };
  const say = function (/** @type {string} */ text) { parts.live.textContent = text; };
  const zone = () => conf.zone || homeZone();

  /** The key of colours: the kinds that have a name and one colour. */
  function drawKey() {
    const named = own.filter(function (k) { return k.label; });
    clear(parts.key);
    parts.key.hidden = named.length < 2;
    parts.key.setAttribute('aria-label', te('kinds'));
    named.forEach(function (k) {
      const fixed = typeof k.tone === 'string' && TONES.indexOf(k.tone) >= 0 ? k.tone : k.tone ? '' : 'accent';
      parts.key.appendChild(el('li', {}, [fixed ? el('span', { class: 'ak-events__swatch' + toneClass(fixed), 'aria-hidden': 'true' }) : null, k.label]));
    });
  }
  function drawProblems(/** @type {any[]} */ problems) {
    const sign = problems.map(function (p) { return p.kind + '|' + (p.record && p.record.id) + '|' + p.why; }).join('\n');
    if (typeof conf.onProblems === 'function') {
      parts.note.hidden = true;
      if (sign !== told) { told = sign; conf.onProblems(problems.map(function (p) { return { record: p.record, kind: p.kind, why: te('why.' + p.why) }; })); }
      return;
    }
    parts.note.hidden = !problems.length;
    const names = problems.slice(0, NAMED).map(function (p) { return (p.title || te('unnamed')) + ' (' + te('why.' + p.why) + ')'; }).join(', ');
    parts.note.textContent = problems.length ? te('leftOut', { names: problems.length > NAMED ? te('andMore', { names: names, n: problems.length - NAMED }) : names }) : '';
  }

  /** The occurrences from `first` to `last`, those being saved at their new places. @param {string} first @param {string} last */
  function read(first, last) {
    const lib = calendarLib();
    const got = occurrencesOf(lib, own, { zone: zone(), first: first, last: last });
    drawKey(); drawProblems(got.problems);
    return waits.size ? got.items.map(function (o) { return waits.has(o.key) ? standingAt(o, waits.get(o.key)) : o; }) : got.items;
  }

  const can = function (/** @type {any} */ occ, /** @type {'move'|'resize'} */ how) { const k = own[occ.kind]; return !!(k && k[how === 'move' ? 'onMove' : 'onResize']); };
  const opens = function (/** @type {any} */ occ) { const k = own[occ.kind]; return !!(k && (k.onPick || k.col)); };
  function press(/** @type {any} */ occ) {
    const k = own[occ.kind];
    if (k.onPick === 'select' && k.col) pick(k.col, occ.record);
    else if (typeof k.onPick === 'function') k.onPick(occ.record, occ);
    else if (k.col) openRecord(k.col, k.col.get(occ.record.id) || occ.record, { actions: k.actions || ['moves', 'edit', 'remove'], related: k.related });
  }

  /** When an occurrence is, in words. @param {any} o */
  function when(o) {
    if (o.allDay) return o.firstDay === o.lastDay ? te('allDay') : dayName(o.firstDay) + ' – ' + dayName(o.lastDay);
    if (o.asDays) return dayName(o.firstDay) + ' ' + hourText(o.from.slice(11)) + ' – ' + dayName(o.to) + ' ' + hourText(o.to.slice(11));
    return o.from === o.to ? hourText(o.from.slice(11)) : hourText(o.from.slice(11)) + '–' + hourText(o.to.slice(11));
  }

  /** The occurrence as the drawing's body takes it, with the days counted from `first`. @param {any} o @param {string} first */
  function itemOf(o, first) {
    const day = daysBetween(first, o.firstDay);
    const from = minuteOf(o.from);
    // When the clock goes back the end can read earlier than the start; the real length is drawn then.
    const wall = daysBetween(o.from, o.to) * 1440 + minuteOf(o.to) - from;
    const k = own[o.kind];
    return {
      key: o.key, label: o.title || (k.col ? k.col.label : te('unnamed')), sub: o.sub, tone: o.tone, tag: o.tag, when: when(o), whole: o.asDays,
      first: day, last: daysBetween(first, o.lastDay), day: day, from: from, len: wall > 0 || !o.minutes ? Math.max(wall, 0) : o.minutes,
      chosen: !!k.col && chosenId(k.col) === String(o.record.id), busy: !!o.busy, open: opens(o), move: can(o, 'move'), stretch: can(o, 'resize'), data: o,
    };
  }
  /** The body's new place as days and clock times. @param {any} next @param {string} first @param {any} occ */
  function placeOf(next, first, occ) {
    if (next.first !== undefined) {
      const a = dayOn(first, next.first);
      const b = dayOn(first, next.last);
      if (occ.allDay) return { firstDay: a, lastDay: b };
      return { from: a + occ.from.slice(10), to: dayOn(occ.to, daysBetween(occ.lastDay, b)) + occ.to.slice(10) };
    }
    const day = dayOn(first, next.day);
    return { from: wallAt(day, next.from), to: wallAt(day, next.from + next.len) };
  }
  /** A new place in words. @param {any} next @param {string} first @param {any} occ */
  function wordsOf(next, first, occ) {
    const p = placeOf(next, first, occ);
    if (p.firstDay) return p.firstDay === p.lastDay ? dayName(p.firstDay) : dayName(p.firstDay) + ' – ' + dayName(p.lastDay);
    const a = /** @type {string} */ (p.from);
    const b = /** @type {string} */ (p.to);
    return dayName(a) + ' ' + hourText(a.slice(11)) + (a === b ? '' : '–' + (daysBetween(a, b) > 1 ? dayName(b) + ' ' : '') + hourText(b.slice(11)));
  }

  function trouble(/** @type {string} */ text) { parts.trouble.textContent = text; parts.trouble.hidden = !text; }

  /** Ask the app to save a new place; the event stands there until the answer. @param {any} occ @param {any} next @param {'move'|'resize'} how @param {string} first */
  async function drop(occ, next, how, first) {
    const kind = own[occ.kind];
    const act = how === 'move' ? kind.onMove : kind.onResize;
    const back = { title: occ.title };
    trouble('');
    try {
      const place = placeOf(next, first, occ);
      const to = movedTo(calendarLib(), occ, place, how, zone());
      waits.set(occ.key, to);
      hooks.paint();
      const base = kind.col && ((kind.col.model && kind.col.model[kind.col.name]) || kind.col);
      const answer = await (act === true ? base.save(Object.assign({ id: occ.record.id }, to.values)) : act(occ.record, to, occ));
      say(answer === false ? te('back', back) : te('saved', { title: occ.title, when: wordsOf(next, first, occ) }));
    } catch (/** @type {any} */ err) {
      console.debug('aimeat-atelier: a moved event was put back:', err);
      trouble(te('notSaved', { why: err && err.why === 'gap' ? te('gap') : refusal(err) || te('noReason') }));
    }
    waits.delete(occ.key);
    hooks.paint();
  }

  return {
    parts: parts, zone: zone, read: read, press: press, say: say, itemOf: itemOf, wordsOf: wordsOf, drop: drop, when: when, trouble: trouble,
    kinds: function () { return own; },
    /** @param {any[]} kinds */
    take: function (kinds) { own = kinds; },
  };
}

/** The row with the arrows, "now", the title and what the app adds. @param {{ turn: (way: number) => void, now: () => void, extra?: HTMLElement|null }} hooks */
export function turnHead(hooks) {
  const arrow = (/** @type {number} */ way) => el('button', { type: 'button', class: 'ak-events__turn', 'data-ak-noguard': true, on: { click: function () { hooks.turn(way); } } }, chevron(way));
  const before = arrow(-1);
  const after = arrow(1);
  const now = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-noguard': true, on: { click: hooks.now } });
  const title = el('strong', { class: 'ak-events__title', 'aria-live': 'polite' });
  const node = el('div', { class: 'ak-events__head' }, [before, now, after, title, hooks.extra || null]);
  return {
    el: node,
    /** @param {string} text */
    say: function (text) {
      title.textContent = text;
      before.setAttribute('aria-label', tb('prev')); after.setAttribute('aria-label', tb('next')); now.textContent = tb('nowadays');
    },
  };
}

/** '22.–28.3.2027' as the person writes dates. @param {string} from @param {string} to */
export const spanText = (from, to) => (from === to ? calendar(from, { day: 'numeric', month: 'numeric', year: 'numeric' })
  : calendar(from, { day: 'numeric', month: 'numeric' }) + ' – ' + calendar(to, { day: 'numeric', month: 'numeric', year: 'numeric' }));
