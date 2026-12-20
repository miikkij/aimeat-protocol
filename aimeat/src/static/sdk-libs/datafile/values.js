/**
 * @file datafile/values.js
 * @description One cell of a file read in, turned into the type its column asks for: a number, a
 *   whole number, yes or no, a date, or text. A cell that cannot be read answers which check it
 *   failed, and read() turns that into a sentence for the person with the row and the column.
 *
 *   A NUMBER IS READ THE WAY ITS WRITER MEANT IT, through the one amount parser of the SDK
 *   (commerce/amount.js parseAmount): '1 234,50' and '1,234.50' are both 1234.5, and '1,000', which
 *   is one thousand to one writer and one to another, is refused rather than guessed. In a
 *   semicolon-separated file the writer's region uses a decimal comma, so there '1,5' is one and a
 *   half and is read so.
 *
 *   A DATE IS KEPT AS A DATE, never as a moment: '31.12.2026' and '2026-12-31' are both answered
 *   '2026-12-31', and a time, when the cell has one, is kept as written ('2026-12-31T09:30').
 *   Turning it into a Date would move it to the reader's time zone.
 * @structure TYPES · toValue(raw, type, ctx)
 * @usage import { toValue } from './values.js';  toValue('1,5', 'number', { separator: ';' }) → { value: 1.5 }
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { parseAmount } from '../commerce/amount.js';

/** The column types read() takes. */
export const TYPES = ['string', 'number', 'integer', 'boolean', 'date'];

const YES = new Set(['true', 'yes', 'y', '1', 'x', 'kyllä', 'k', 'tosi', 'sí', 'si', 'verdadero', '✓']);
const NO = new Set(['false', 'no', 'n', '0', 'ei', 'e', 'epätosi', 'falso']);
/** A number with a decimal comma and space-grouped thousands: '1 234,5', '-0,75'. */
const COMMA_DECIMAL = /^[-\u2212+]?\d{1,3}(?:[ \u00a0\u202f]\d{3})*,\d+$|^[-\u2212+]?\d+,\d+$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const DOTTED_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2})[:.](\d{2}))?$/;

/**
 * Whether a year, month and day name a day that exists.
 * @param {number} y @param {number} m @param {number} d
 * @returns {boolean}
 */
function realDay(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * @param {string} s
 * @returns {string|null}  the date as ISO 8601, with the time as written when there is one
 */
function readDate(s) {
  let m = ISO_DATE.exec(s);
  if (m) {
    if (!realDay(+m[1], +m[2], +m[3])) return null;
    if (m[4] != null && (+m[4] > 23 || +m[5] > 59)) return null;
    return s.replace(' ', 'T');
  }
  m = DOTTED_DATE.exec(s);
  if (m) {
    const y = +m[3], mo = +m[2], d = +m[1];
    if (!realDay(y, mo, d)) return null;
    const day = y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    if (m[4] == null) return day;
    if (+m[4] > 23 || +m[5] > 59) return null;
    return day + 'T' + String(+m[4]).padStart(2, '0') + ':' + m[5];
  }
  return null;
}

/**
 * One cell as the type its column asks for. An empty cell is null whatever the type (the required
 * check is read()'s). A value from JSON that is already of the type is kept as it is.
 * @param {unknown} raw
 * @param {string} type  one of TYPES; anything else keeps the value as read
 * @param {{ separator?: string }} [ctx]
 * @returns {{ value: unknown } | { error: 'number'|'integer'|'boolean'|'date' }}
 */
export function toValue(raw, type, ctx) {
  if (raw == null || raw === '') return { value: null };
  if (type === 'string') return { value: typeof raw === 'object' ? JSON.stringify(raw) : String(raw) };
  if (type === 'number' || type === 'integer') {
    let n;
    if (typeof raw === 'number') n = Number.isFinite(raw) ? raw : null;
    else {
      const s = String(raw).trim();
      n = ctx && ctx.separator === ';' && COMMA_DECIMAL.test(s)
        ? Number(s.replace(/[ \u00a0\u202f]/g, '').replace('\u2212', '-').replace(',', '.'))
        : parseAmount(s);
    }
    if (n == null || !Number.isFinite(n)) return { error: type === 'integer' ? 'integer' : 'number' };
    if (type === 'integer' && !Number.isInteger(n)) return { error: 'integer' };
    return { value: n };
  }
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return { value: raw };
    const s = String(raw).trim().toLowerCase();
    if (YES.has(s)) return { value: true };
    if (NO.has(s)) return { value: false };
    return { error: 'boolean' };
  }
  if (type === 'date') {
    const s = String(raw).trim();
    const d = readDate(s);
    return d == null ? { error: 'date' } : { value: d };
  }
  return { value: raw };
}
