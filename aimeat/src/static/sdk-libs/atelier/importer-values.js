/**
 * @file atelier/importer-values.js
 * @description One cell of an imported file, read as the field it goes to: a number, an amount with its
 *   currency, a day, a choice by its label, another record by its name. No request and no page in it.
 *
 *   WHAT CAN BE READ TWO WAYS IS NOT GUESSED IN SILENCE. "1,234" is a thousand to one writer and one to
 *   another, and 3/4/2026 is in March or in April. `evidence` says what the other values of the file show,
 *   and the importer asks the person only when they show nothing.
 *
 *   A cell that cannot be read answers why, and is never stored as something near it.
 * @structure evidence(values, separator) → what the values show · readCell(field, raw, by) → { value } | { unknown } | { error, vars }
 * @usage readCell(col.fields.price, '1 234,50 €', { decimal: ',', dates: 'dmy' });   // { value: 1234.5 }
 * @version-history
 *   v0.84.0 — 2026-12-26 — Several choices, a text per language, a time, a month, a day of the month, a time zone and a local time.
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { parseAmount } from '../commerce/amount.js';
import { toValue } from '../datafile/values.js';
import { toStored } from '../data/model-fields.js';
import { nameOnly } from '../data/model-rules.js';
import { isZone } from '../data/model-types.js';
import { sanitizeHref } from '../_core/safe-href.js';

/**
 * @typedef {object} ReadBy  how the values of this file are written, and what the names in it mean
 * @property {','|'.'} decimal
 * @property {'dmy'|'mdy'} dates  the order in 3/4/2026
 * @property {string} [currency]  of an amount that names none; the field's own without it
 * @property {Record<string, Map<string, string>>} [options]  field → a choice's words, small, to its value
 * @property {Record<string, Map<string, string>>} [refs]  field → a record's name, small, or its id, to its id
 *
 * @typedef {{ value?: any, unknown?: string, error?: string, vars?: Record<string, any> }} Cell
 *   `unknown` is a name that no record has
 */

/** One mark with three digits after it, which is a decimal mark to some and groups thousands to others. */
const TWO_WAYS = /^\D*[1-9]\d{0,2}([.,])\d{3}\D*$/;
/** A number a spreadsheet shortened, such as 3.58E+11. */
const SHORTENED = /^[-+]?\d+(?:[.,]\d+)?e[-+]?\d+$/i;
const DATED = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?:,?\s+(?:klo\s+)?(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(am|pm)?)?$/i;
const YEAR_FIRST = /^(\d{4})([./]?)(\d{2}|\d(?=[./]))\2(\d{1,2})$/;
const SIGNS = { '€': 'EUR', '£': 'GBP', '$': 'USD', US$: 'USD', '¥': 'JPY' };
const CROWNS = ['SEK', 'NOK', 'DKK', 'ISK'];

const blank = (/** @type {any} */ v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

/** A cell's text without the apostrophe an export puts before a text that looks like a formula. @param {any} raw */
const textOf = (raw) => String(raw).trim().replace(/^'(?=[=+\-@])/, '');

/**
 * What the values themselves show: the decimal mark and the order of day and month. `asks` is true when
 * there is a value that can be read two ways and nothing in the file settles it.
 * @param {any[]} amounts @param {any[]} days @param {string|null} separator  of a CSV file
 */
export function evidence(amounts, days, separator) {
  let comma = separator === ';';
  let dot = false;
  let two = false;
  amounts.forEach(function (v) {
    if (typeof v !== 'string') return;
    if (TWO_WAYS.test(v)) two = true;
    else if (/,\d+\D*$/.test(v) && parseAmount(v) !== null) comma = comma || v.split(',').length === 2;
    else if (/\.\d+\D*$/.test(v) && parseAmount(v) !== null) dot = dot || v.split('.').length === 2;
  });
  let dmy = false;
  let mdy = false;
  let either = false;
  days.forEach(function (v) {
    const m = typeof v === 'string' ? DATED.exec(v.trim()) : null;
    if (!m || m[2] === '.') return;
    if (Number(m[1]) > 12) dmy = true;
    else if (Number(m[3]) > 12) mdy = true;
    else if (m[1] !== m[3]) either = true;
  });
  return {
    decimal: { asks: two && comma === dot, says: /** @type {','|'.'|null} */ (comma === dot ? null : comma ? ',' : '.') },
    dates: { asks: either && dmy === mdy, says: /** @type {'dmy'|'mdy'|null} */ (dmy === mdy ? null : dmy ? 'dmy' : 'mdy') },
  };
}

/** @param {string} text @param {','|'.'} decimal @returns {number|null} */
function numberIn(text, decimal) {
  if (SHORTENED.test(text)) return Number(text.replace(',', '.'));
  const two = TWO_WAYS.exec(text);
  // Four decimals or no mark at all can be read in one way only, so the one parser reads both.
  return parseAmount(two ? (two[1] === decimal ? text.replace(/(\d{3})(\D*)$/, '$10$2') : text.replace(two[1], '')) : text);
}

/** What stands beside the digits: a unit or a currency. @param {string} text */
const beside = (text) => (SHORTENED.test(text) ? '' : text.replace(/[\d\s.,'’+\-−()]/g, ''));

/** @param {any} f @param {any} raw @param {ReadBy} by @returns {Cell} */
function readNumber(f, raw, by) {
  if (typeof raw === 'number') return { value: raw };
  const text = textOf(raw);
  const unit = beside(text);
  const n = unit && unit !== '%' && nameOnly(unit) !== nameOnly(beside(f.unit || '')) ? null : numberIn(text, by.decimal);
  return n === null || !Number.isFinite(n) ? { error: 'number', vars: { value: text } } : { value: n };
}

/** The currency an amount names, '' for none and null for a word that is none. @param {string} text @param {string[]} near  the currencies "kr" may mean */
export function currencyIn(text, near) {
  const said = beside(text).toUpperCase();
  if (!said) return '';
  if (Object.hasOwn(SIGNS, said)) return /** @type {any} */ (SIGNS)[said];
  if (said === 'KR') return near.find(function (c) { return CROWNS.indexOf(c) >= 0; }) || null;
  return /^[A-Z]{3}$/.test(said) ? said : null;
}

/** @param {any} f @param {any} raw @param {ReadBy} by @returns {Cell} */
function readMoney(f, raw, by) {
  const text = textOf(raw);
  const n = typeof raw === 'number' ? raw : numberIn(text, by.decimal);
  const named = typeof raw === 'number' ? '' : currencyIn(text, [f.currency, by.currency || '']);
  if (n === null || !Number.isFinite(n) || named === null) return { error: 'money', vars: { value: text } };
  const currency = (named || by.currency || f.currency).toUpperCase();
  if (currency === f.currency) return { value: n };
  // Only a field that keeps the currency with the amount can hold another one than its own.
  if (!f.minor) return { error: 'currency', vars: { value: text, currency: currency, own: f.currency } };
  return { value: toStored({ v: n }, /** @type {any} */ ({ v: { minor: true, currency: currency } })).v };
}

const two = (/** @type {any} */ n) => String(n).padStart(2, '0');

/** A day or a moment as ISO text with the time as written, or null. @param {string} text @param {'dmy'|'mdy'} order @returns {string|null} */
function dayIn(text, order) {
  const plain = /** @type {any} */ (toValue(text, 'date'));
  if (plain.value) return plain.value;
  let iso = '';
  const m = DATED.exec(text);
  const y = m ? null : YEAR_FIRST.exec(text);
  if (y && (y[2] || text.length === 8)) iso = y[1] + '-' + two(y[3]) + '-' + two(y[4]);
  if (m) {
    const dayFirst = m[2] === '.' || order === 'dmy';
    const year = m[4].length === 4 ? m[4] : (Number(m[4]) < 70 ? '20' : '19') + m[4];
    iso = year + '-' + two(dayFirst ? m[3] : m[1]) + '-' + two(dayFirst ? m[1] : m[3]);
    if (m[5]) {
      const hour = m[8] ? (Number(m[5]) % 12) + (/pm/i.test(m[8]) ? 12 : 0) : Number(m[5]);
      iso += 'T' + two(hour) + ':' + m[6] + (m[7] ? ':' + m[7] : '');
    }
  }
  return iso ? /** @type {any} */ (toValue(iso, 'date')).value || null : null;
}

/** @param {any} f @param {any} raw @param {ReadBy} by @returns {Cell} */
function readDay(f, raw, by) {
  const text = textOf(raw);
  const iso = typeof raw === 'string' ? dayIn(text, by.dates) : null;
  const wrong = { error: 'date', vars: { value: text } };
  if (!iso) return wrong;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(iso.slice(10));
  if (f.type === 'date' && !zoned) return { value: iso.slice(0, 10) };
  // Without a zone the time is the person's own.
  const at = new Date(iso.length === 10 ? iso + 'T00:00' : iso);
  if (Number.isNaN(at.getTime())) return wrong;
  return { value: f.type === 'date' ? at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()) : at.toISOString() };
}

/** @param {string} text @returns {Cell} */
function readEmail(text) {
  // "Alice Example <alice@example.com>", as a mail program copies it.
  const inside = /<([^<>\s]+)>$/.exec(text);
  const address = (inside ? inside[1] : text).replace(/^mailto:/i, '');
  return /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,.]+$/.test(address) ? { value: address } : { error: 'email', vars: { value: text } };
}

/** @param {string} text @returns {Cell} */
function readPhone(text) {
  if (SHORTENED.test(text)) return { error: 'phoneShort', vars: { value: text } };
  return text.replace(/\D/g, '').length < 3 ? { error: 'phone', vars: { value: text } } : { value: text };
}

/** @param {string} text @returns {Cell} */
function readUrl(text) {
  const whole = /^[\w-]+(\.[\w-]+)+([/?#:]|$)/.test(text) ? 'https://' + text : text;
  // An address from a file may be a script. Only a link the kit would draw is kept.
  return /^https?:\/\/\S+$/i.test(whole) && sanitizeHref(whole) ? { value: whole } : { error: 'url', vars: { value: text } };
}

/**
 * One cell as its field stores it.
 * @param {import('../data/model-fields.js').ModelField} f @param {any} raw  a text, or what the file already had: a number, a yes or no, a list
 * @param {ReadBy} by @returns {Cell}
 */
export function readCell(f, raw, by) {
  if (blank(raw) || (Array.isArray(raw) && !raw.length)) return { value: null };
  if (f.type === 'list') {
    const all = Array.isArray(raw) ? raw : textOf(raw).split(/[;\n]/.test(String(raw)) ? /[;\n]/ : ',');
    const kept = all.filter(function (/** @type {any} */ v) { return typeof v !== 'object'; }).map(function (/** @type {any} */ v) { return String(v).trim(); }).filter(Boolean);
    return { value: kept.length ? kept : null };
  }
  if (f.many) {
    const cells = (Array.isArray(raw) ? raw : /[;\n]/.test(textOf(raw)) ? textOf(raw).split(/[;\n]/) : textOf(raw).split(',')).filter(function (/** @type {any} */ v) { return !blank(v); })
      .map(function (/** @type {any} */ v) { return readCell(Object.assign({}, f, { many: false }), v, by); });
    return cells.find(function (/** @type {Cell} */ c) { return c.error; }) || { value: cells.map(function (/** @type {Cell} */ c) { return c.value; }) };
  }
  if (typeof raw === 'object') return f.languages && !Array.isArray(raw) ? { value: raw } : { error: 'shape', vars: {} };
  const text = textOf(raw);
  const words = nameOnly(text);
  switch (f.type) {
    case 'number': return readNumber(f, raw, by);
    case 'money': return readMoney(f, raw, by);
    case 'date': case 'datetime': return readDay(f, raw, by);
    case 'time': {
      const m = /^(\d{1,2})[:.](\d{2})$/.exec(text);
      return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? { value: two(m[1]) + ':' + m[2] } : { error: 'time', vars: { value: text } };
    }
    case 'month': {
      const iso = /^\d{4}-(0[1-9]|1[0-2])$/.test(text) ? text : (dayIn(text, by.dates) || '').slice(0, 7);
      return iso ? { value: iso } : { error: 'date', vars: { value: text } };
    }
    case 'monthday': { const n = Number(text); return Number.isInteger(n) && n >= 1 && n <= 31 ? { value: n } : { error: 'number', vars: { value: text } }; }
    case 'zone': return isZone(text) ? { value: text } : { error: 'zone', vars: { value: text } };
    case 'localtime': { const iso = dayIn(text, by.dates); return iso ? { value: iso.slice(0, 16) } : { error: 'date', vars: { value: text } }; }
    case 'email': return readEmail(text);
    case 'phone': return readPhone(text);
    case 'url': return readUrl(text);
    case 'yesno': {
      const v = /** @type {any} */ (toValue(typeof raw === 'boolean' ? raw : text, 'boolean'));
      return 'error' in v ? { error: 'yesno', vars: { value: text } } : { value: v.value };
    }
    case 'choice': {
      const known = by.options && by.options[f.name] && by.options[f.name].get(words);
      return known !== undefined ? { value: known } : f.open ? { value: text } : { error: 'choice', vars: { value: text } };
    }
    case 'ref': {
      const ids = by.refs && by.refs[f.name];
      const id = ids && (ids.get(text) || ids.get(words));
      return id ? { value: id } : { unknown: text };
    }
    default: return { value: text };
  }
}
