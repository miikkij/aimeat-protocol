/**
 * @file atelier/days-control.js
 * @description The form's `days` field: a month where a person chooses the first and the last day, with
 *   the days that are taken struck through. For a booking, a loan or a holiday, where two date fields
 *   would let the person type days that cannot be had.
 *
 *   TWO PRESSES. The first press chooses one day, the second a later one as the last; a press on an
 *   earlier day, or after both are chosen, begins again. A taken day cannot be pressed, and a stretch
 *   over one begins again at the pressed day, because nobody can have the days on both sides of it.
 *
 *   ONE VALUE for two days: `2026-12-27/2026-12-29` (an ISO 8601 interval), or '' for none. A form on
 *   the data model splits it into its two fields (model-form.js).
 *
 *   KEYBOARD: one day is in the tab order; the arrows move by a day and a week, Page Up and Page Down
 *   by a month, Enter and Space choose.
 * @structure daysControl(field, id, describedBy, values) → Control · splitDays(value) · joinDays(from, to)
 * @usage const c = daysControl({ name: 'days', label: 'Days', taken: () => [{ from, to }] }, id, describedBy, values);
 * @version-history
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { el, clear } from './dom.js';
import { chevron } from './anime-parts.js';
import { t } from './i18n.js';
import { tb } from './model-i18n.js';
import { calendar as dateText } from '../_core/format.js';
import { dayOf, dayNo } from './records-data.js';

const DAY_MS = 86400000;
const WEEK = 7;
/** Arrow key → how many days it moves. @type {Record<string, number>} */
const STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -WEEK, ArrowDown: WEEK };

/** The day numbered `no`, as YYYY-MM-DD. @param {number} no */
const dayAt = (no) => new Date(no * DAY_MS).toISOString().slice(0, 10);

/** @param {any} value @returns {{ from: string, to: string }} */
export function splitDays(value) {
  const two = String(value || '').split('/');
  return { from: two[0] || '', to: two[1] || '' };
}

/** @param {any} from @param {any} to @returns {string} */
export function joinDays(from, to) {
  const a = dayOf(from) || '';
  const b = dayOf(to) || '';
  return a || b ? (a || b) + '/' + (b || a) : '';
}

/** The same day of another month, or that month's last day when it has no such day. @param {string} day @param {number} step */
function monthAway(day, step) {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1 + step;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(Number(day.slice(8, 10)), last))).toISOString().slice(0, 10);
}

/**
 * @param {any} field  `taken` (a list of `{ from, to }`, or a function of the form's values that answers
 *   one; a stretch with no `to` never ends) and `min`, `max` (a day, or 'today')
 * @param {string} id @param {string} describedBy
 * @param {() => Record<string, any>} values  what the form holds, for `taken`
 * @returns {import('./form-controls.js').Control}
 */
export function daysControl(field, id, describedBy, values) {
  const today = dayOf(Date.now());
  const limit = function (/** @type {any} */ v) { return v === 'today' ? today : dayOf(v) || ''; };
  let picked = splitDays(field.value);
  /** The day the keyboard stands on; its month is the one shown. */
  let at = picked.from || (limit(field.min) > today ? limit(field.min) : today);
  /** @type {{ from: string, to: string }[]} */
  let taken = [];

  const title = el('div', { class: 'ak-calendar__title', 'aria-live': 'polite' });
  const grid = el('div', { class: 'ak-calendar__grid', role: 'grid' });
  const said = el('p', { class: 'ak-days__said', role: 'status' });
  const drop = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-days__clear', 'data-ak-noguard': true, on: { click: function () { choose({ from: '', to: '' }); } } }, tb('daysClear'));
  const turn = function (/** @type {number} */ step) {
    return el('button', { type: 'button', class: 'ak-calendar__nav', 'data-ak-noguard': true, 'aria-label': t(step < 0 ? 'previous' : 'next'), on: { click: function () { at = monthAway(at, step); paint(); } } }, chevron(step));
  };
  const body = el('div', { class: 'ak-days', id: id, tabindex: '-1', role: 'group', 'aria-label': String(field.label || ''), 'aria-describedby': describedBy, 'data-ak-part': 'days' }, [
    el('div', { class: 'ak-calendar__head' }, [turn(-1), title, turn(1)]), grid,
    el('div', { class: 'ak-days__foot' }, [said, drop]),
  ]);

  const isTaken = function (/** @type {string} */ day) { return taken.some(function (s) { return s.from <= day && (!s.to || day <= s.to); }); };
  const isOutside = function (/** @type {string} */ day) {
    const min = limit(field.min);
    const max = limit(field.max);
    return (!!min && day < min) || (!!max && day > max);
  };

  function readTaken() {
    const rows = typeof field.taken === 'function' ? field.taken(values()) : field.taken;
    taken = (rows || []).map(function (/** @type {any} */ s) { return { from: dayOf(s.from) || '', to: dayOf(s.to) || '' }; });
  }

  /** @param {{ from: string, to: string }} next */
  function choose(next) {
    picked = next;
    paint();
    body.dispatchEvent(new Event('change'));
  }

  /** @param {string} day */
  function press(day) {
    at = day;
    if (isTaken(day) || isOutside(day)) return;
    const one = picked.from && picked.from === picked.to;
    const across = one && day > picked.from && taken.some(function (s) { return s.from <= day && (!s.to || s.to >= picked.from); });
    choose(one && day >= picked.from && !across ? { from: picked.from, to: day } : { from: day, to: day });
  }

  function paint() {
    const active = grid.contains(document.activeElement);
    const month = at.slice(0, 7);
    const label = t('m' + Number(month.slice(5, 7))) + ' ' + month.slice(0, 4);
    title.textContent = label;
    grid.setAttribute('aria-label', label);
    clear(grid);
    const names = el('div', { class: 'ak-calendar__row ak-calendar__row--head', role: 'row' });
    for (let i = 1; i <= WEEK; i++) names.appendChild(el('span', { class: 'ak-calendar__wd', role: 'columnheader' }, t('wd' + (i % WEEK))));
    grid.appendChild(names);
    const first = dayNo(month + '-01');
    // Day 0 (1 January 1970) was a Thursday, so a Monday is a number that leaves 4.
    const begin = first - (((first + 3) % WEEK) + WEEK) % WEEK;
    const next = dayNo(monthAway(month + '-01', 1));
    for (let no = begin; no < next; no += WEEK) {
      const row = el('div', { class: 'ak-calendar__row', role: 'row' });
      for (let i = 0; i < WEEK; i++) row.appendChild(cell(dayAt(no + i), month));
      grid.appendChild(row);
    }
    said.textContent = !picked.from ? tb('daysFirst')
      : picked.from === picked.to ? tb('daysOne', { day: dateText(picked.from) })
        : tb('daysSpan', { from: dateText(picked.from), to: dateText(picked.to), n: dayNo(picked.to) - dayNo(picked.from) + 1 });
    drop.hidden = !picked.from;
    if (active) { const b = /** @type {HTMLElement|null} */ (grid.querySelector('[tabindex="0"]')); if (b) b.focus(); }
  }

  /** @param {string} day @param {string} month */
  function cell(day, month) {
    if (day.slice(0, 7) !== month) return el('div', { class: 'ak-calendar__cell', role: 'gridcell' });
    const held = isTaken(day);
    const off = held || isOutside(day);
    const mine = !!picked.from && picked.from <= day && day <= picked.to;
    return el('div', { class: 'ak-calendar__cell', role: 'gridcell', 'aria-selected': mine ? 'true' : 'false' }, el('button', {
      type: 'button', 'data-ak-noguard': true, 'data-ak-day': day, tabindex: day === at ? '0' : '-1',
      class: 'ak-calendar__day ak-days__day' + (day === today ? ' ak-calendar__day--today' : '') + (held ? ' ak-days__day--taken' : '') + (mine ? ' ak-days__day--mine' : ''),
      'aria-label': dateText(day) + (held ? ', ' + tb('daysTaken') : ''), 'aria-disabled': off ? 'true' : null, 'aria-pressed': mine ? 'true' : 'false',
      on: { click: function () { press(day); } },
    }, String(Number(day.slice(8, 10)))));
  }

  grid.addEventListener('keydown', function (ev) {
    const key = /** @type {KeyboardEvent} */ (ev).key;
    const to = STEP[key] ? dayAt(dayNo(at) + STEP[key]) : key === 'PageUp' ? monthAway(at, -1) : key === 'PageDown' ? monthAway(at, 1) : '';
    if (!to) return;
    ev.preventDefault();
    at = to;
    paint();
  });

  readTaken();
  paint();
  return {
    input: body, body: body,
    read: function () { return joinDays(picked.from, picked.to); },
    write: function (v) {
      picked = splitDays(v);
      if (picked.from) at = picked.from;
      paint();
    },
    // Another field changed, such as the thing that is booked: other days are taken now.
    sync: function () {
      const before = JSON.stringify(taken);
      readTaken();
      if (JSON.stringify(taken) !== before) paint();
    },
  };
}
