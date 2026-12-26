/**
 * @file atelier/value-controls.js
 * @description The form's controls for a value that is more than one plain input: a text in several
 *   languages, several choices, a month of a year, a time zone, and a day and time that may be a whole day.
 *
 *   A TEXT IN SEVERAL LANGUAGES asks the language of the page. What another language says stands in the empty
 *   field as a placeholder, so nobody takes it for words of this language and it is never stored as such. A
 *   button opens the other languages; with `all` they are open from the start.
 *
 *   THE VALUE IS WHAT THE RECORD KEEPS. A whole-day end that is stored as the day after the last day is
 *   shown and asked as the last day, and handed over as it is stored.
 * @structure languagesControl · manyControl · yearMonthControl · zoneControl · localTimeControl, each (field, id, describedBy, values) → Control
 * @usage form({ fields: [{ name: 'days', label: 'Days', type: 'many', options: [{ value: 1, label: 'Mon' }], value: [1] }] });
 * @version-history
 *   2026-12-26 — The console message gives the language code as its own value, not inside the format text.
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, uid } from './dom.js';
import { i18n } from './i18n.js';
import { tb } from './model-i18n.js';
import { pickControl } from './pick-control.js';
import { dayOn, langObject, langText, zoneHere } from '../data/model-types.js';

/** @typedef {import('./form-controls.js').Control} Control */

/** The time a day gets when it stops being a whole day: the start's, and the end's. */
const FIRST_HOUR = '09:00';
const NEXT_HOUR = '10:00';

/**
 * Several inputs as one control: the form hears their events from the box, and says a problem on it.
 * @param {any} field @param {string} describedBy @param {string} part @param {any[]} children @param {string} [id]
 */
export function groupOf(field, describedBy, part, children, id) {
  const box = el('div', { class: 'ak-form__set', id: id || null, role: 'group', 'aria-label': String(field.label || ''), 'aria-describedby': describedBy, 'data-ak-part': part }, children);
  // The form moves the focus to the control that must be corrected; the first input is where it can be.
  box.focus = function () { const first = /** @type {HTMLElement|null} */ (box.querySelector('input, select, textarea, button')); if (first) first.focus(); };
  // `blur` of an inner input is not heard here, and the form checks a field when the person leaves it.
  box.addEventListener('focusout', function (/** @type {FocusEvent} */ ev) { if (!box.contains(/** @type {Node|null} */ (ev.relatedTarget))) box.dispatchEvent(new Event('blur')); });
  return box;
}

/** What a language is called in the language of the page. @param {string} code */
function languageName(code) {
  try { return new Intl.DisplayNames([i18n.lang()], { type: 'language' }).of(code) || code; } catch (e) {
    console.debug('aimeat-atelier: a language has no name here:', code, e);
    return code;
  }
}

/** @param {any} field  `languages`, `multiline` (a text area) and `all` (every language is open) @param {string} id @param {string} describedBy @returns {Control} */
export function languagesControl(field, id, describedBy) {
  const all = /** @type {string[]} */ (field.languages);
  const first = all.indexOf(i18n.lang()) >= 0 ? i18n.lang() : all[0];
  const order = [first].concat(all.filter(function (l) { return l !== first; }));
  /** @type {Record<string, HTMLInputElement>} */
  const inputs = {};
  /** What the control was given, so a language the field does not list is handed back. */
  let kept = langObject(field, field.value);

  const rows = order.map(function (l, i) {
    const own = i ? uid('ak-lang') : id;
    const input = /** @type {HTMLInputElement} */ (el(field.multiline ? 'textarea' : 'input', {
      id: own, type: field.multiline ? null : 'text', rows: field.multiline ? 3 : null, lang: l, 'data-ak-lang': l,
      class: 'ak-input' + (field.multiline ? ' ak-input--area' : ''), 'data-ak-part': 'input', maxlength: field.maxLength || null, 'aria-describedby': describedBy,
    }));
    inputs[l] = input;
    return el('div', { class: 'ak-lang' }, [el('label', { class: 'ak-lang__name', for: own }, languageName(l)), input]);
  });
  const more = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost ak-form__action', 'data-ak-part': 'languages', 'data-ak-noguard': true, 'aria-expanded': 'false', on: { click: function () { open(); inputs[order[1]].focus(); } } });
  const box = groupOf(field, describedBy, 'languages', rows.concat(more));

  function open() {
    rows.forEach(function (r) { r.hidden = false; r.classList.add('ak-lang--named'); });
    more.hidden = true;
    more.setAttribute('aria-expanded', 'true');
  }
  /** Each empty field shows what a reader of that language sees now. */
  function standIns() {
    const now = said();
    order.forEach(function (l) { inputs[l].placeholder = inputs[l].value ? '' : langText(field, now, l); });
  }
  function said() {
    /** @type {Record<string, string>} */
    const out = Object.assign({}, kept);
    order.forEach(function (l) { if (inputs[l].value.trim()) out[l] = inputs[l].value; else delete out[l]; });
    return out;
  }
  /** @param {any} v */
  function write(v) {
    kept = langObject(field, v);
    order.forEach(function (l) { inputs[l].value = kept[l] == null ? '' : String(kept[l]); });
    standIns();
  }

  rows.slice(1).forEach(function (r) { r.hidden = true; });
  more.textContent = tb('otherLanguages', { names: order.slice(1).map(languageName).join(', ') });
  more.hidden = order.length < 2;
  if (field.all && order.length > 1) open();
  box.addEventListener('input', standIns);
  write(field.value);
  return { input: box, body: box, write: write, read: function () { const now = said(); return langText(field, now) ? now : ''; } };
}

/** @param {any} field  `options`, of which several may be chosen @param {string} _id @param {string} describedBy @returns {Control} */
export function manyControl(field, _id, describedBy) {
  const options = /** @type {{ value: any, label: string }[]} */ (field.options || []);
  const boxes = options.map(function () { return /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', class: 'ak-check', 'data-ak-part': 'input' })); });
  const box = groupOf(field, describedBy, 'many', options.map(function (o, i) { return el('label', { class: 'ak-many__one' }, [boxes[i], el('span', {}, o.label)]); }));
  box.classList.add('ak-many');
  /** @param {any} v */
  const write = function (v) {
    const on = v == null || v === '' ? [] : [].concat(v).map(String);
    boxes.forEach(function (b, i) { b.checked = on.indexOf(String(options[i].value)) >= 0; });
  };
  write(field.value);
  return {
    input: box, body: box, write: write,
    read: function () { const on = options.filter(function (_, i) { return boxes[i].checked; }).map(function (o) { return o.value; }); return on.length ? on : null; },
  };
}

/** A month and a year, `2027-01`. The browser's own month field is a bare text field in two of the large browsers. @param {any} field @param {string} id @param {string} describedBy @returns {Control} */
export function yearMonthControl(field, id, describedBy) {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- a month's name alone is a word, and a word follows the language of the page, not the region
  const names = new Intl.DateTimeFormat(i18n.lang(), { month: 'long', timeZone: 'UTC' });
  const month = /** @type {HTMLSelectElement} */ (el('select', { id: id, class: 'ak-input', 'data-ak-part': 'input', 'aria-describedby': describedBy }, [el('option', { value: '' }, tb('none'))].concat(
    Array.from({ length: 12 }, function (_, i) { return el('option', { value: String(i + 1).padStart(2, '0') }, names.format(new Date(Date.UTC(2000, i, 1)))); }))));
  const year = /** @type {HTMLInputElement} */ (el('input', { type: 'number', class: 'ak-input', 'data-ak-part': 'year', min: '1', max: '9999', step: '1', 'aria-label': tb('year') }));
  const box = groupOf(field, describedBy, 'month', [month, year]);
  box.classList.add('ak-yearmonth');
  // A month chosen first gets this year, which is right more often than none.
  month.addEventListener('change', function () { if (month.value && !year.value) year.value = String(new Date().getFullYear()); });
  /** @param {any} v */
  const write = function (v) {
    const m = /^(\d{4})-(\d{2})/.exec(String(v == null ? '' : v));
    month.value = m ? m[2] : '';
    year.value = m ? String(Number(m[1])) : '';
  };
  write(field.value);
  return {
    input: box, body: box, write: write,
    // Half a month is handed over as it is, so the check says what is missing.
    read: function () { return month.value && year.value ? year.value.padStart(4, '0') + '-' + month.value : month.value || year.value; },
  };
}

/** Every time zone the browser knows, found by typing. @param {any} field @param {string} id @param {string} describedBy @returns {Control} */
export function zoneControl(field, id, describedBy) {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const own = [zoneHere(), 'UTC'].concat(field.value ? [String(field.value)] : []);
  const names = own.concat(known).filter(function (z, i, list) { return list.indexOf(z) === i; });
  return pickControl(Object.assign({}, field, { options: names.map(function (z) { return { value: z, label: z.replace(/_/g, ' ') }; }) }), id, describedBy);
}

/**
 * A day and time on the clock of the place, or a day alone while the whole-day field is on.
 * @param {any} field  `wholeBy` is the form's field that says it is a whole day, `whole` what it says when the form does not
 *   ask it, and `dayAfter` that a whole-day end is kept as the day after the last one
 * @param {string} id @param {string} describedBy @param {() => Record<string, any>} values @returns {Control}
 */
export function localTimeControl(field, id, describedBy, values) {
  const input = /** @type {HTMLInputElement} */ (el('input', { id: id, type: 'datetime-local', class: 'ak-input', 'data-ak-part': 'input', 'aria-describedby': describedBy }));
  let whole = false;
  /** The time that goes with the day when it is no whole day any more. */
  let hour = field.dayAfter ? NEXT_HOUR : FIRST_HOUR;
  const isWhole = function () { const now = field.wholeBy ? values() : {}; return !!(field.wholeBy && (field.wholeBy in now ? now[field.wholeBy] : field.whole)); };
  /** @param {string} day @param {string} [time] */
  const show = function (day, time) {
    if (time) hour = time;
    input.type = whole ? 'date' : 'datetime-local';
    input.value = !day ? '' : whole ? day : day + 'T' + hour;
  };
  /** @param {any} v  as the record keeps it */
  const write = function (v) {
    const s = String(v == null ? '' : v);
    const day = s.slice(0, 10);
    show(field.dayAfter && s.length === 10 ? dayOn(day, -1) : day, s.slice(11, 16));
  };
  whole = !!field.whole;
  write(field.value);
  return {
    input: input, body: input, write: write,
    read: function () { return whole && input.value && field.dayAfter ? dayOn(input.value, 1) : input.value; },
    sync: function () {
      const now = isWhole();
      if (now === whole) return;
      const day = input.value.slice(0, 10);
      const time = input.value.slice(11, 16);
      whole = now;
      show(day, time);
    },
  };
}
