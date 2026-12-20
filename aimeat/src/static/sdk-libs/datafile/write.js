/**
 * @file datafile/write.js
 * @description The writing half of aimeat-datafile: a person's own data as a JSON file or a CSV a
 *   spreadsheet opens right, downloaded from the page.
 *
 *   A CSV FOR A SPREADSHEET, NOT FOR A PARSER. Three things decide whether Excel shows the file the
 *   way it was meant, and apps written by hand got them wrong (measured on 283 public apps on
 *   2026-12-19: 5 of 9 CSV exports wrote no byte-order mark, so ä and ö came out wrong):
 *   - the byte-order mark, which tells Excel the file is UTF-8;
 *   - the separator: where the reader's region writes 1,5 for one and a half (Finland, most of
 *     Europe), Excel splits on a semicolon, so the file uses ';' and writes its numbers with a
 *     decimal comma; elsewhere ',' and a decimal point;
 *   - a cell that starts with = + - @ or a tab, which a spreadsheet runs as a formula. A text
 *     cell like that gets a leading apostrophe (safe: false turns it off); a number never does.
 *
 *   THE REGION, NOT THE LANGUAGE: the separator follows how the person writes numbers, asked of
 *   the SDK's one number formatter (_core/format.js: AIMEAT.fmt, else their profile through
 *   aimeat-auth, else the browser). A Finnish-speaking person in Ireland gets commas.
 * @structure toCsv(rows, opts) · toJson(data, opts) · saveCsv(rows, opts) · saveJson(data, opts) ·
 *   fileName(name, ext) · download(text, name, type) · decimalComma()
 * @usage import { saveCsv, saveJson } from './write.js';
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */

import { num } from '../_core/format.js';

/** The field an export file's envelope keeps its own facts in. */
export const ENVELOPE = 'aimeat_export';

/**
 * Whether the person's region writes a decimal comma (1,5), which is when a spreadsheet there
 * splits a CSV on semicolons. Asked of the SDK's one number formatter (_core/format.js), which
 * reads AIMEAT.fmt, then the person's own region through aimeat-auth, then the browser.
 * @returns {boolean}
 */
export function decimalComma() {
  return num(1.5).includes(',');
}

/**
 * @typedef {{ key?: string, label?: string, value?: (row: any, index: number) => unknown }} Column
 * @typedef {{ columns?: Array<string|Column>, separator?: string, decimal?: string, safe?: boolean,
 *   bom?: boolean, name?: string }} CsvOptions
 */

/**
 * The columns of an export: the ones named, else every field of the rows in the order it first
 * appears. A column named by a string is its own label.
 * @param {Array<string|Column>|undefined} named
 * @param {any[]} rows
 * @returns {Array<{ key: string, label: string, value?: Column['value'] }>}
 */
function columnsOf(named, rows) {
  if (Array.isArray(named) && named.length) {
    return named.map((c, i) => {
      if (typeof c === 'string') return { key: c, label: c };
      const key = c.key != null ? String(c.key) : 'column_' + (i + 1);
      return { key, label: c.label != null ? String(c.label) : key, value: typeof c.value === 'function' ? c.value : undefined };
    });
  }
  const seen = new Set();
  for (const r of rows) if (r && typeof r === 'object') for (const k of Object.keys(r)) seen.add(k);
  return [...seen].map(k => ({ key: k, label: k }));
}

/** A text cell a spreadsheet would run as a formula: = + - @ tab or carriage return first. */
const FORMULA_START = /^[=+\-@\t\r]/;
/** A plain number written as text, which keeps its minus sign without the apostrophe. */
const PLAIN_NUMBER = /^[-+]?\d+(?:[.,]\d+)?$/;

/**
 * One cell as text: empty for nothing, a number with the export's decimal mark, a moment as ISO
 * 8601, a list or an object as JSON, and text made safe for a spreadsheet when asked.
 * @param {unknown} v
 * @param {string} decimal
 * @param {boolean} safe
 * @returns {string}
 */
function cellText(v, decimal, safe) {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? (decimal === ',' ? String(v).replace('.', ',') : String(v)) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return safe && FORMULA_START.test(s) && !PLAIN_NUMBER.test(s) ? "'" + s : s;
}

/**
 * One field, quoted when it holds the separator, a quote, a line break, or space at either end.
 * @param {string} s
 * @param {string} separator
 * @returns {string}
 */
function quoted(s, separator) {
  return s.includes(separator) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Rows as CSV text (no byte-order mark; saveCsv adds it). Lines end in CRLF, as RFC 4180 and Excel
 * write them. `separator` is ',' ';' or a tab, or 'auto' (the default: ';' where the region writes a
 * decimal comma); `decimal` defaults to ',' with ';' and '.' otherwise.
 * @param {any[]} rows
 * @param {CsvOptions} [opts]
 * @returns {string}
 */
export function toCsv(rows, opts) {
  const o = opts || {};
  const list = Array.isArray(rows) ? rows : [];
  const separator = !o.separator || o.separator === 'auto' ? (decimalComma() ? ';' : ',') : String(o.separator);
  const decimal = o.decimal || (separator === ';' ? ',' : '.');
  const safe = o.safe !== false;
  const columns = columnsOf(o.columns, list);
  const lines = [columns.map(c => quoted(cellText(c.label, decimal, safe), separator)).join(separator)];
  list.forEach((r, i) => {
    lines.push(columns.map(c => {
      const v = c.value ? c.value(r, i) : (r == null ? null : r[c.key]);
      return quoted(cellText(v, decimal, safe), separator);
    }).join(separator));
  });
  return lines.join('\r\n') + '\r\n';
}

/**
 * Data as JSON text, two spaces deep. With `app`, the data goes inside an envelope that names the
 * app, the shape version and when it was saved, so read() can refuse a file of another app and
 * tell a file from a newer version of this one.
 * @param {unknown} data
 * @param {{ app?: string, version?: number }} [opts]
 * @returns {string}
 */
export function toJson(data, opts) {
  const o = opts || {};
  const body = o.app
    ? { [ENVELOPE]: { app: String(o.app), version: typeof o.version === 'number' ? o.version : 1, saved_at: new Date().toISOString() }, data }
    : data;
  return JSON.stringify(body, null, 2) + '\n';
}

/** Characters no file system takes in a name, and the control characters. */
// eslint-disable-next-line no-control-regex
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]+/g;

/**
 * A file name: the one given, else the page title and today's date, with its extension.
 * @param {string|undefined} name
 * @param {string} ext  without the dot
 * @returns {string}
 */
export function fileName(name, ext) {
  const d = new Date();
  const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const base = String(name || ((typeof document !== 'undefined' && document.title) || 'data') + '-' + today)
    .replace(BAD_NAME, '-').trim().slice(0, 120) || 'data';
  return base.toLowerCase().endsWith('.' + ext) ? base : base + '.' + ext;
}

/**
 * Hand the text to the browser as a download. Answers the size in bytes.
 * @param {string} text
 * @param {string} name
 * @param {string} type
 * @returns {number}
 */
export function download(text, name, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser has read the address once the click returns; a slow one gets half a minute.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return blob.size;
}

/**
 * Download rows as a CSV file a spreadsheet opens right: UTF-8 with a byte-order mark (bom: false
 * leaves it out), the separator of the person's region, formula-safe text.
 * @param {any[]} rows
 * @param {CsvOptions} [opts]
 * @returns {{ name: string, bytes: number, rows: number, columns: number, separator: string }}
 */
export function saveCsv(rows, opts) {
  const o = opts || {};
  const list = Array.isArray(rows) ? rows : [];
  const separator = !o.separator || o.separator === 'auto' ? (decimalComma() ? ';' : ',') : String(o.separator);
  const text = toCsv(list, Object.assign({}, o, { separator }));
  const name = fileName(o.name, 'csv');
  const bytes = download((o.bom === false ? '' : '\uFEFF') + text, name, 'text/csv;charset=utf-8');
  return { name, bytes, rows: list.length, columns: columnsOf(o.columns, list).length, separator };
}

/**
 * Download data as a JSON file. With `app` (and `version`), inside the envelope toJson describes.
 * @param {unknown} data
 * @param {{ name?: string, app?: string, version?: number }} [opts]
 * @returns {{ name: string, bytes: number }}
 */
export function saveJson(data, opts) {
  const o = opts || {};
  const name = fileName(o.name, 'json');
  const bytes = download(toJson(data, o), name, 'application/json;charset=utf-8');
  return { name, bytes };
}
