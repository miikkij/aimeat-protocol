/**
 * @file atelier/sheet-grid-values.js
 * @description The values of the editable grid (sheet-grid.js): how one is shown, how a text that a person
 *   writes or pastes from Excel is read, a block of cells as text, and the difference between two states of
 *   the rows. No element is made here.
 *
 *   ONE MARK IN A NUMBER IS THE DECIMAL MARK: "2,125" is 2.125 where a comma is the person's decimal mark.
 *   "1.234" is a thousand where their region groups with a point, and elsewhere the answer asks which one is meant.
 *   WHAT CANNOT BE READ stays as it was typed, and the cell says why.
 *   The marks, the days and the months are written by _core/format.js, in the person's own regional format.
 * @structure isBlank · same · isObject · words · plain · readNumber · plainNumber · readDay · readMonth · readTime ·
 *   showMonth · showDate · optionsOf · askAgain · ownText · standInText · readValue · lookOf · parseTable · tableText ·
 *   fillValue · byId · carried
 * @usage import { readValue, lookOf } from './sheet-grid-values.js'; readValue({ type: 'money' }, '1 250,50').value;
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { num, calendar } from '../_core/format.js';
import { i18n } from './i18n.js';
import { ts } from './sheet-grid-i18n.js';

/** @typedef {{ value: any, why?: [string, Record<string, any>?] }} Read  `why` is the sentence for a text that cannot be read */
/** @typedef {{ text: string, dim?: boolean, why?: string }} Look  `dim` marks a text of another language, `why` a value that is wrong */

const NUMERIC = ['number', 'money'];
/** @param {any} col */
export const isNumeric = (col) => NUMERIC.indexOf(col.type) >= 0;
/** @param {any} v @returns {boolean} */
export const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** Nothing, or a text that is empty in every language. @param {any} v @returns {boolean} */
export const isBlank = (v) => v === undefined || v === null || v === '' || (typeof v === 'object' && !Object.values(v).some(Boolean));
/** @param {any} a @param {any} b @returns {boolean} */
export const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** @param {any} s @returns {string} */
export const plain = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();

/** A text, or of a text in several languages the page's one, then English, then the first. @param {any} v @returns {string} */
export function words(v) {
  if (!isObject(v)) return v == null ? '' : String(v);
  return v[i18n.lang()] || v.en || Object.values(v)[0] || '';
}

// ── Numbers ───────────────────────────────────────────────────────────────────────────────────

/** The decimal mark and the grouping mark of this person's numbers. */
function marks() {
  const found = num(1234567.5, { maximumFractionDigits: 1 }).replace(/\d/g, '');
  return { decimal: found.slice(-1), group: found.length > 1 ? found.charAt(0) : '' };
}

/** A number without grouping, so Excel and the cell read it back as a number. @param {number} v @param {boolean} [money] */
export function plainNumber(v, money) {
  return num(v, { useGrouping: false, maximumFractionDigits: 12, minimumFractionDigits: money && !Number.isInteger(v) ? 2 : 0 });
}

/** The text without the unit or the currency it was pasted with. @param {string} text @param {any} col */
function bare(text, col) {
  let s = text.replace(/[\u2212\u2013]/g, '-').replace(/\p{Sc}/gu, '').trim();
  const unit = words(col.unit);
  if (unit && s.endsWith(unit)) s = s.slice(0, -unit.length);
  const currency = String(col.currency || '');
  if (currency && s.toUpperCase().startsWith(currency)) s = s.slice(currency.length);
  else if (currency && s.toUpperCase().endsWith(currency)) s = s.slice(0, -currency.length);
  else if (currency === 'EUR' && /\de$/i.test(s.replace(/\s/g, ''))) s = s.replace(/e$/i, '');
  s = s.trim();
  // Excel writes a negative amount in brackets.
  return /^\(.+\)$/.test(s) ? '-' + s.slice(1, -1).trim() : s;
}

/** @param {string} text @param {any} col @returns {Read} */
export function readNumber(text, col) {
  /** @type {Read} */
  const bad = { value: text, why: ['number', { example: num(1250.5, { minimumFractionDigits: 2 }) }] };
  let s = bare(String(text), col);
  const spaced = /^[-+]?\s?\d{1,3}([\s'\u2019]\d{3})+([.,]\d*)?$/.test(s);
  if (spaced) s = s.replace(/[\s'\u2019]/g, '');
  if (!/^[-+]?\s?(\d[\d.,]*|[.,]\d+)$/.test(s)) return bad;
  s = s.replace(/\s/g, '');
  const found = s.match(/[.,]/g) || [];
  const mine = marks();
  let decimal = '';
  if (found.length === 1) {
    const x = found[0];
    if (x === mine.decimal || spaced || !/^[-+]?[1-9]\d{0,2}[.,]\d{3}$/.test(s)) decimal = x;
    else if (x !== mine.group) return { value: text, why: ['which', { a: s.replace(x, ''), b: s.replace(x, mine.decimal) }] };
  } else if (found.length > 1) {
    const last = found[found.length - 1];
    if (found.filter(function (x) { return x === last; }).length === 1) decimal = last;
    const whole = decimal ? s.slice(0, s.lastIndexOf(decimal)) : s;
    if (!/^[-+]?\d{1,3}(\.\d{3})+$/.test(whole) && !/^[-+]?\d{1,3}(,\d{3})+$/.test(whole)) return bad;
  }
  const n = Number(Array.from(s).map(function (x) { return x === decimal ? '.' : x === '.' || x === ',' ? '' : x; }).join(''));
  return Number.isFinite(n) ? { value: n } : bad;
}

// ── Days, months and times ────────────────────────────────────────────────────────────────────

const FI_MONTHS = 'tammi helmi maalis huhti touko kesä heinä elo syys loka marras joulu'.split(' ');
const OTHER_MONTHS = [
  'january february march april may june july august september october november december',
  'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre',
];
/** Every way a month's name is written in the three languages, and its number. Whole names and the usual short ones
 *  only: "mar" is March and never marraskuu. */
const MONTHS = new Map(FI_MONTHS.flatMap(function (x, i) { return /** @type {[string, number][]} */ ([[x, i + 1], [x + 'kuu', i + 1], [x + 'kuuta', i + 1]]); }));
OTHER_MONTHS.forEach(function (list) {
  list.split(' ').forEach(function (x, i) {
    [x, x.slice(0, 3), x.slice(0, 4)].forEach(function (w) { if (!MONTHS.has(w)) MONTHS.set(w, i + 1); });
  });
});

/** @param {any} n */
const two = (n) => String(n).padStart(2, '0');
/** @param {string} s */
const yearOf = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));

/** @param {string} v  "2026-09" */
export const showMonth = (v) => calendar(v + '-01', { month: 'numeric', year: 'numeric' });
/** @param {string} v  "2026-09-24" */
export const showDate = (v) => calendar(v, { day: 'numeric', month: 'numeric', year: 'numeric' });

/** A day as "2026-09-24", or null. With points the day is first; with other marks the person's region decides. @param {string} s */
export function readDay(s) {
  let m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T ].*)?$/.exec(s);
  let y, mo, d;
  if (m) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); } else {
    m = /^(\d{1,2})([-./])\s?(\d{1,2})\2\s?(\d{4}|\d{2})(?: .*)?$/.exec(s);
    if (!m) return null;
    const shown = showDate('2026-11-22');
    const monthFirst = m[2] !== '.' && shown.indexOf('11') < shown.indexOf('22');
    y = yearOf(m[4]);
    mo = Number(monthFirst ? m[1] : m[3]);
    d = Number(monthFirst ? m[3] : m[1]);
  }
  const at = new Date(Date.UTC(y, mo - 1, d));
  return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? y + '-' + two(mo) + '-' + two(d) : null;
}

/** A month as "2026-09", from "9/2026", "9.2026", "syyskuu 2026", "Sep 26" or a whole day; or null. @param {string} s */
export function readMonth(s) {
  let m = /^(\d{4})\s?[-./]\s?(\d{1,2})$/.exec(s);
  let y, mo;
  if (m) { y = m[1]; mo = Number(m[2]); } else if ((m = /^(\d{1,2})\s?[-./]\s?(\d{4})$/.exec(s))) { y = m[2]; mo = Number(m[1]); } else if ((m = /^(\p{L}+)\.?[\s\-./']*(\d{4}|\d{2})$/u.exec(s))) {
    y = String(yearOf(m[2]));
    mo = MONTHS.get(m[1].toLowerCase()) || 0;
  } else return (readDay(s) || '').slice(0, 7) || null;
  return mo >= 1 && mo <= 12 ? y + '-' + two(mo) : null;
}

/** A time as "09:30", from "9:30", "9.30" or "9"; or null. @param {string} s */
export function readTime(s) {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?$/.exec(s);
  return m && Number(m[1]) < 24 && Number(m[2] || 0) < 60 ? two(m[1]) + ':' + (m[2] || '00') : null;
}

// ── Choices and texts in several languages ────────────────────────────────────────────────────

/** @type {WeakMap<any, { value: any, label: string, known: string[] }[]>} */
const kept = new WeakMap();
/** The choices of a column that a function gives are asked again. @param {any} col */
export const askAgain = (col) => { if (typeof col.options === 'function') kept.delete(col); };

/**
 * The choices of a column: `[{ value, label, also }]`, `['a', 'b']`, `{ a: 'A' }`, or a function that answers one of them.
 * `known` is every word a choice is found by: its value, its label in every language and `also`.
 * @param {any} col @returns {{ value: any, label: string, known: string[] }[]}
 */
export function optionsOf(col) {
  const had = kept.get(col);
  if (had) return had;
  const o = (typeof col.options === 'function' ? col.options() : col.options) || [];
  const list = Array.isArray(o) ? o.map(function (/** @type {any} */ x) { return isObject(x) ? x : { value: x, label: x }; })
    : Object.keys(o).map(function (k) { return isObject(o[k]) && o[k].label !== undefined ? Object.assign({ value: k }, o[k]) : { value: k, label: o[k] }; });
  const out = list.map(function (/** @type {any} */ x) {
    const label = x.label == null ? x.value : x.label;
    const known = [x.value].concat(isObject(label) ? Object.values(label) : [label], x.also || []);
    return { value: x.value, label: words(label), known: known.filter(function (w) { return w != null; }).map(plain) };
  });
  kept.set(col, out);
  return out;
}

/** A plain text that an older row holds counts as the first language. @param {any} col @param {any} v @returns {Record<string, string>} */
const byLanguage = (col, v) => (typeof v === 'string' ? { [col.languages[0]]: v } : v || {});
/** The language the column's texts are read and written in: the page's own, or the one a cell was opened in (`lang`). @param {any} col @returns {string} */
export const langOf = (col) => col.lang || (col.languages.indexOf(i18n.lang()) >= 0 ? i18n.lang() : col.languages[0]);
/** @param {any} col @param {any} v @returns {string} */
export const ownText = (col, v) => byLanguage(col, v)[langOf(col)] || '';
/** What another language says while the page's own is empty. It is shown, and never stored as this language. @param {any} col @param {any} v @returns {string} */
export function standInText(col, v) {
  const held = byLanguage(col, v);
  return col.languages.filter(function (/** @type {string} */ l) { return l !== langOf(col); }).map(function (/** @type {string} */ l) { return held[l]; }).find(Boolean) || '';
}

/** What a cell holds when it is emptied, and in a new row. @param {any} col @returns {any} */
export function emptyOf(col) {
  if (col.empty !== undefined) return col.empty;
  if (col.languages) return undefined;
  return ['text', 'longtext', 'choice', 'month', 'date', 'time'].indexOf(col.type) >= 0 ? '' : null;
}

/**
 * The value to store for a text that was typed or pasted. A text that cannot be read is the value itself.
 * @param {any} col @param {any} typed @param {any} [old]  what the cell holds now @returns {Read}
 */
export function readValue(col, typed, old) {
  const line = col.type === 'longtext' ? String(typed) : String(typed).replace(/\s*\n\s*/g, ' ');
  const s = line.replace(/\u00a0/g, ' ').trim();
  if (col.languages) {
    if (line === ownText(col, old) || (!ownText(col, old) && line === standInText(col, old))) return { value: old };
    return { value: Object.assign({}, byLanguage(col, old), { [langOf(col)]: line }) };
  }
  if (!s) return { value: isBlank(old) && old !== undefined && col.empty === undefined ? old : emptyOf(col) };
  switch (col.type) {
    case 'number': case 'money': return readNumber(s, col);
    case 'month': { const v = readMonth(s); return v ? { value: v } : { value: s, why: ['month', { example: showMonth('2026-09') }] }; }
    case 'date': { const v = readDay(s); return v ? { value: v } : { value: s, why: ['date', { example: showDate('2026-09-24') }] }; }
    case 'time': { const v = readTime(s); return v ? { value: v } : { value: s, why: ['time', { example: '9:30' }] }; }
    case 'choice': {
      const list = optionsOf(col);
      const o = list.find(function (x) { return x.known.indexOf(plain(s)) >= 0; });
      return o ? { value: o.value } : { value: s, why: ['choice', { list: someOf(list) }] };
    }
    case 'yesno': return { value: ['0', 'no', 'ei', 'false', '-', plain(ts('no'))].indexOf(plain(s)) < 0 };
    default: return { value: line };
  }
}

/** The choices in a sentence: the first eight when there are more. @param {{ label: string }[]} list */
const someOf = (list) => list.slice(0, 8).map(function (x) { return x.label; }).join(', ') + (list.length > 8 ? ' …' : '');

/** How a value is shown. @param {any} col @param {any} row @param {any[]} rows  all the rows, for a calculated column @returns {Look} */
export function lookOf(col, row, rows) {
  const v = col.value ? col.value(row, rows) : row[col.name];
  if (col.format) { const t = col.format(v, row); if (t != null) return { text: String(t) }; }
  if (col.languages) { const own = ownText(col, v); return own ? { text: own } : { text: standInText(col, v), dim: true }; }
  if (col.type === 'yesno') return { text: v ? ts('yes') : '' };
  if (isBlank(v)) return { text: '' };
  if (isNumeric(col)) return numberLook(col, v);
  if (col.type === 'choice') {
    const list = optionsOf(col);
    const o = list.find(function (x) { return x.value === v; }) || list.find(function (x) { return String(x.value) === String(v); });
    return o ? { text: o.label } : { text: String(v), why: ts('choice', { list: someOf(list) }) };
  }
  if (col.type === 'month' || col.type === 'date' || col.type === 'time') {
    const r = readValue(col, v);
    if (r.why) return { text: String(v), why: ts(r.why[0], r.why[1]) };
    return { text: col.type === 'month' ? showMonth(r.value) : col.type === 'date' ? showDate(r.value) : r.value };
  }
  return { text: String(v) };
}

/** @param {any} col @param {any} v @returns {Look} */
function numberLook(col, v) {
  if (typeof v !== 'number') {
    const why = readNumber(String(v), col).why || ['number', { example: num(12.5) }];
    return { text: String(v), why: ts(why[0], why[1]) };
  }
  const text = num(v, { maximumFractionDigits: 12, minimumFractionDigits: col.type === 'money' && !Number.isInteger(v) ? 2 : 0 });
  if (col.whole && !Number.isInteger(v)) return { text: text, why: ts('whole') };
  if (col.min != null && v < col.min) return { text: text, why: ts('min', { n: num(col.min) }) };
  if (col.max != null && v > col.max) return { text: text, why: ts('max', { n: num(col.max) }) };
  return { text: text };
}

// ── A block of cells as text, and filling on ──────────────────────────────────────────────────

/** The cells of tab-separated text, with Excel's quoted cells. @param {string} text @returns {string[][]} */
export function parseTable(text) {
  const s = String(text).replace(/\r\n?/g, '\n');
  /** @type {string[][]} */
  const out = [[]];
  let cell = '';
  let quoted = false;
  const end = function () { out[out.length - 1].push(cell); cell = ''; };
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s.charAt(i + 1) === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"' && !cell && closes(s, i)) quoted = true;
    else if (ch === '\t') end();
    else if (ch === '\n') { end(); out.push([]); } else cell += ch;
  }
  if (cell || out[out.length - 1].length) end(); else out.pop();
  return out;
}

/** Whether the quote at `i` opens a quoted cell: another one closes it where the cell ends. @param {string} s @param {number} i */
function closes(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    if (s.charAt(j) !== '"') continue;
    if (s.charAt(j + 1) === '"') { j++; continue; }
    return j + 1 === s.length || s.charAt(j + 1) === '\t' || s.charAt(j + 1) === '\n';
  }
  return false;
}

/** @param {string[][]} cells @returns {string} */
export function tableText(cells) {
  return cells.map(function (r) { return r.map(function (t) { return /[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join('\t'); }).join('\n');
}

/**
 * What stands `k` places after these values when they are filled on: a steady step goes on, anything else repeats.
 * @param {any} col @param {any[]} list @param {number} k @returns {any}
 */
export function fillValue(col, list, k) {
  const at = list.map(function (v) {
    if (typeof v === 'number' && isNumeric(col)) return v;
    return col.type === 'month' && /^\d{4}-\d\d$/.test(v) ? Number(v.slice(0, 4)) * 12 + Number(v.slice(5)) - 1 : null;
  });
  const by = list.length > 1 && at.every(function (x) { return x !== null; }) ? /** @type {number} */ (at[1]) - /** @type {number} */ (at[0]) : null;
  const steady = by !== null && at.every(function (x, i) { return !i || Math.abs(/** @type {number} */ (x) - /** @type {number} */ (at[i - 1]) - by) < 1e-9; });
  if (!steady) return list[k % list.length];
  const n = Number((/** @type {number} */ (at[at.length - 1]) + /** @type {number} */ (by) * (k + 1)).toFixed(10));
  return col.type === 'month' ? Math.floor(n / 12) + '-' + two((n % 12) + 1) : n;
}

// ── Two states of the rows ────────────────────────────────────────────────────────────────────

/** @param {any[]} list @returns {Map<string, any>} */
export const byId = (list) => new Map(list.map(function (r) { return [String(r.id), r]; }));

/**
 * What was done between `from` and `to`, done to `onto`: the changed fields of a row, the rows that were added and
 * removed, and a new order. It is what Undo runs, and what keeps a person's unsaved change over rows that were read
 * again. A row that has gone from `onto` stays gone.
 * @param {any[]} onto @param {any[]} from @param {any[]} to @returns {any[]}
 */
export function carried(onto, from, to) {
  if (onto === from) return to;
  if (from === to) return onto;
  const was = byId(from), now = byId(to), here = byId(onto);
  const kept = function (/** @type {string} */ id) { return here.has(id) ? now.has(id) || !was.has(id) : now.has(id) && !was.has(id); };
  const rowOf = function (/** @type {string} */ id) {
    const o = here.get(id), f = was.get(id), t = now.get(id);
    if (!o) return t;
    if (!f || !t || f === t) return o;
    const names = Array.from(new Set(Object.keys(f).concat(Object.keys(t)))).filter(function (n) { return !same(f[n], t[n]) && !same(o[n], t[n]); });
    return names.length ? Object.assign({}, o, Object.fromEntries(names.map(function (n) { return [n, t[n]]; }))) : o;
  };
  const shared = function (/** @type {any[]} */ list, /** @type {Map<string, any>} */ other) { return list.map(function (r) { return String(r.id); }).filter(function (id) { return other.has(id); }).join('\n'); };
  const moved = shared(from, now) !== shared(to, was);
  const lead = moved ? to : onto, rest = moved ? onto : to;
  const order = lead.map(function (r) { return String(r.id); }).filter(kept);
  const placed = new Set(order);
  // A row that only the other list has stands after the row it stands after there.
  let at = -1;
  rest.forEach(function (r) {
    const id = String(r.id);
    if (placed.has(id)) { at = order.indexOf(id); return; }
    if (!kept(id)) return;
    order.splice(++at, 0, id);
    placed.add(id);
  });
  return order.map(rowOf);
}
