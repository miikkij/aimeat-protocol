/**
 * @file atelier/line-cells.js
 * @description One cell of the rows inside a record (line-items.js): the control for each type of column, what
 *   it holds, and how a value is written for reading.
 *
 *   A NUMBER IS A TEXT FIELD WITH A NUMBER KEYBOARD. The browser's own number field decides by its own
 *   language whether "12,5" is a number and hands back nothing when it is not. Here one comma or one point is
 *   always the decimal mark, and what cannot be read stays on the screen with a sentence beside it.
 * @structure NUMERIC · readNumber(text) · showNumber(value, money) · optionsOf(col) · textOf(col, value) · isBlank(v) · makeCell(col, id, value, onInput) → Cell
 * @usage readNumber('12,5') === 12.5; Number.isNaN(readNumber('a dozen'));
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el } from './dom.js';
import { partEl } from './parts-model.js';
import { parseAmount } from '../commerce/amount.js';
import { num, money, calendar } from '../_core/format.js';
import { tl } from './line-items-i18n.js';

/** The columns that hold a number. */
export const NUMERIC = ['number', 'money'];
/** The currency when a column does not name one. */
const CURRENCY = 'EUR';
/** The width of a column when it names none. @type {Record<string, string>} */
const WIDTH = { number: 'short', money: 'short', date: 'date', yesno: 'short', choice: 'medium', text: 'medium', longtext: 'long' };
const WIDTHS = ['short', 'date', 'medium', 'long', 'full'];

/** One mark at most, and it is the decimal mark. */
const PLAIN = /^[-\u2212+]?(\d+[.,]?\d*|[.,]\d+)$/;

/** Whether a value says nothing. A switch that is off counts, so an untouched one is not a change. @param {any} v */
export function isBlank(v) { return v === undefined || v === null || v === '' || v === false; }

/** What a person wrote as a number: null for nothing, NaN for what cannot be read. @param {any} v @returns {number|null} */
export function readNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = String(v == null ? '' : v).replace(/\p{Sc}/gu, '').trim();
  if (!s) return null;
  if (PLAIN.test(s)) return Number(s.replace('\u2212', '-').replace(',', '.'));
  // Grouped thousands ("1 234,50", "1,234.50") are read by the SDK's one amount parser.
  const n = /^[-\u2212+]?[\d\s.,'\u2019]+$/.test(s) ? parseAmount(s) : null;
  return n === null ? NaN : n;
}

/** A number as it stands in its field: with the person's decimal mark and without grouping. @param {any} v @param {boolean} [amount] @returns {string} */
export function showNumber(v, amount) {
  if (v == null || v === '') return '';
  if (typeof v !== 'number') return String(v);
  const text = num(v, { useGrouping: false, maximumFractionDigits: 12, minimumFractionDigits: amount && !Number.isInteger(v) ? 2 : 0 });
  // Some regions write other digits, which the field could not read back.
  return readNumber(text) === v ? text : String(v);
}

/** The choices of a column: `[{ value, label }]`, `['a', 'b']` or `{ a: 'A' }`. @param {any} col @returns {{ value: string, label: string }[]} */
export function optionsOf(col) {
  const o = col.options || [];
  if (!Array.isArray(o)) return Object.keys(o).map(function (k) { return { value: k, label: String(o[k]) }; });
  return o.map(function (/** @type {any} */ x) { return x && typeof x === 'object' ? { value: String(x.value), label: String(x.label == null ? x.value : x.label) } : { value: String(x), label: String(x) }; });
}

/** A value as a person reads it. @param {any} col  a column, or one line of the totals @param {any} v @returns {string} */
export function textOf(col, v) {
  if (col.type === 'yesno') return tl(v ? 'yes' : 'noWord');
  if (v == null || v === '') return '';
  if (typeof v === 'number' && !Number.isFinite(v)) return '–';
  if (col.type === 'money' && typeof v === 'number') return money(v, col.currency || CURRENCY);
  if (typeof v === 'number') return num(v);
  if (col.type === 'date') return calendar(v, { day: 'numeric', month: 'numeric', year: 'numeric' });
  if (col.type === 'choice') { const o = optionsOf(col).find(function (x) { return x.value === String(v); }); return o ? o.label : String(v); }
  return String(v);
}

/** @param {any} col @returns {string} */
export function widthOf(col) { return WIDTHS.indexOf(col.width) >= 0 ? col.width : WIDTH[col.type] || 'medium'; }

/** The heading of a column, with the currency of an amount. @param {any} col @returns {string} */
export function headingOf(col) { return String(col.label || col.name) + (col.type === 'money' && col.currency ? ' (' + col.currency + ')' : ''); }

/** @typedef {{ td: HTMLElement, input: any, show: (v: any) => void, mark: (message: string) => void }} Cell */

/** The arrows step a number, as they do in the browser's own number field. @param {any} col @param {any} input @param {KeyboardEvent} e @returns {boolean} */
function stepped(col, input, e) {
  if (!col.step || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false;
  const now = readNumber(input.value);
  if (Number.isNaN(now)) return false;
  e.preventDefault();
  const decimals = Math.max((String(col.step).split('.')[1] || '').length, (String(now || 0).split('.')[1] || '').length);
  let next = Number(((now || 0) + (e.key === 'ArrowUp' ? 1 : -1) * col.step).toFixed(Math.min(decimals, 12)));
  if (col.min != null) next = Math.max(next, col.min);
  if (col.max != null) next = Math.min(next, col.max);
  input.value = showNumber(next, col.type === 'money');
  return true;
}

/**
 * One cell with its label, its control or its text, and the place of its error.
 * @param {any} col @param {string} id @param {any} value
 * @param {((value: any, left: boolean) => void)|null} onInput  null draws the value as text; `left` is true when the person has finished with the field
 * @returns {Cell}
 */
export function makeCell(col, id, value, onInput) {
  const numeric = NUMERIC.indexOf(col.type) >= 0;
  const fixed = !onInput || !!col.value || !!col.readonly;
  const td = partEl('td', 'ak-lineitems__cell' + (numeric ? ' ak-lineitems__cell--num' : ''), 'cell', { 'data-ak-field': col.name, 'data-ak-w': widthOf(col) });
  const error = el('p', { class: 'ak-form__error', id: id + '-err', role: 'alert', 'data-ak-part': 'error' });
  error.hidden = true;
  /** @type {any} */
  let input = null;
  /** @type {HTMLElement|null} */
  let out = null;

  if (fixed) {
    // The heading of the table names the value; in a narrow place the label stands at it.
    out = el('span', { class: 'ak-lineitems__value', 'data-ak-part': col.value ? 'calculated' : 'value' });
    td.append(el('span', { class: 'ak-form__label ak-lineitems__name' }, headingOf(col)), out, error);
  } else {
    const common = { id: id, 'data-ak-part': 'input', 'aria-describedby': id + '-err', 'aria-required': col.required && col.type !== 'yesno' ? 'true' : null };
    if (col.type === 'longtext') input = el('textarea', Object.assign({ class: 'ak-input ak-lineitems__long', rows: 2 }, common));
    else if (col.type === 'choice') {
      const options = optionsOf(col);
      const held = isBlank(value) ? '' : String(value);
      // A value that is no longer among the choices stays until the person changes it.
      if (held && !options.some(function (o) { return o.value === held; })) options.push({ value: held, label: held });
      input = el('select', Object.assign({ class: 'ak-input' }, common), [{ value: '', label: tl('choose') }].concat(options).map(function (o) { return el('option', { value: o.value }, o.label); }));
    } else if (col.type === 'yesno') input = el('input', Object.assign({ class: 'ak-check', type: 'checkbox' }, common));
    else input = el('input', Object.assign({ class: 'ak-input', type: col.type === 'date' ? 'date' : 'text', inputmode: numeric ? 'decimal' : null, autocomplete: 'off' }, common));
    const read = function () {
      if (col.type === 'yesno') return input.checked;
      return numeric ? readNumber(input.value) : input.value === '' ? null : input.value;
    };
    const said = /** @type {(value: any, left: boolean) => void} */ (onInput);
    input.addEventListener('input', function () { said(read(), false); });
    input.addEventListener('change', function () { said(read(), true); });
    if (numeric) input.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (stepped(col, input, e)) said(read(), false); });
    td.append(el('label', { class: 'ak-form__label ak-lineitems__label', for: id }, [headingOf(col), col.required ? el('span', { class: 'ak-form__req', 'aria-hidden': 'true' }, '*') : null]), input, error);
  }

  /** @type {Cell} */
  const cell = {
    td: td, input: input,
    show(v) {
      if (out) { const text = textOf(col, v); if (out.textContent !== text) out.textContent = text; }
      else if (col.type === 'yesno') input.checked = !!v;
      else input.value = numeric ? showNumber(v, col.type === 'money') : col.type === 'date' ? String(v || '').slice(0, 10) : v == null ? '' : String(v);
    },
    mark(message) {
      if (error.textContent !== message) error.textContent = message;
      error.hidden = !message;
      td.classList.toggle('ak-form__field--invalid', !!message);
      if (!input) return;
      if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    },
  };
  cell.show(value);
  return cell;
}
