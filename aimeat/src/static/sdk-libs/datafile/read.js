/**
 * @file datafile/read.js
 * @description The reading half of aimeat-datafile: a JSON or CSV file the person picks or drops,
 *   read, checked and answered as rows with every problem named, before anything is saved.
 *
 *   IT NEVER SAVES. read() answers what the file holds and what is wrong with it; the page shows
 *   that (preview() draws it) and saves only what the person confirmed. A file is someone's backup
 *   or a sheet a colleague sent, and a half-read import written over their data cannot be undone.
 *
 *   IT NEVER THROWS ON A FILE. A file too big, not JSON, of another app or with wrong rows answers
 *   { ok: false, errors } in the person's language; only a call without a file throws.
 *
 *   THE ENCODING IS FOUND, NOT ASSUMED. A UTF-8 byte-order mark, a UTF-16 one (Excel's "Unicode
 *   text" export), else UTF-8 when the bytes are valid UTF-8, else Windows-1252, which is what
 *   Excel on a Finnish Windows writes as "CSV". Read as UTF-8, that file shows ä as a question mark.
 *
 *   ROW NUMBERS ARE THE ONES THE PERSON SEES. In a CSV the header is row 1 and the first data row
 *   is row 2, as a spreadsheet numbers them; in a JSON list the first item is row 1.
 * @structure parse(text, opts) · read(file, opts) · pick(opts) · decode(bytes) · validUtf8(text, bytes)
 * @usage const r = await AIMEAT.datafile.pick({ columns: { amount: 'number' }, required: ['name'] });
 * @version-history
 *   v1.1.0 — 2026-12-24 — A file may be 50 MB unless the caller gives maxBytes; it was 10 MB.
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { stripBom, sniffSeparator, csvRecords } from '../_core/csv.js';
import { toValue } from './values.js';
import { ENVELOPE } from './write.js';
import { say, sizeText } from './words.js';

/** The largest file read() takes unless the caller gives maxBytes. */
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * @typedef {{ row: number, column?: string, code: string, message: string }} FileProblem
 * @typedef {{ ok: boolean, kind: 'json'|'csv'|null, name: string, encoding: string|null,
 *   separator: string|null, data: unknown, rows: Array<Record<string, unknown>>|null,
 *   rowNumbers: number[], columns: string[], good: Array<Record<string, unknown>>, errors: FileProblem[],
 *   meta: { app: string, version: number, saved_at: string }|null }} FileResult
 * @typedef {{ kind?: 'json'|'csv', name?: string, separator?: string, maxBytes?: number,
 *   columns?: Record<string, string>, required?: string[],
 *   check?: (row: Record<string, unknown>, index: number) => string|null|undefined,
 *   app?: string, version?: number, lang?: string, accept?: string[] }} ReadOptions
 */

/**
 * The text of a file's bytes, and the encoding it was written in.
 * @param {ArrayBuffer|Uint8Array} bytes
 * @returns {{ text: string, encoding: string }}
 */
export function decode(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), encoding: 'utf-8' };
  if (b[0] === 0xFF && b[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le' };
  if (b[0] === 0xFE && b[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), encoding: 'utf-16be' };
  const text = new TextDecoder('utf-8').decode(b);
  return validUtf8(text, b) ? { text, encoding: 'utf-8' } : { text: new TextDecoder('windows-1252').decode(b), encoding: 'windows-1252' };
}

/** The replacement character a UTF-8 decoder writes for bytes that are not UTF-8. */
const REPLACEMENT = 0xFFFD;

/**
 * Whether the bytes were valid UTF-8: the decoder wrote a replacement character only where the
 * file itself holds one (the bytes EF BF BD). Counted, so no exception is the answer.
 * @param {string} text  the bytes decoded as UTF-8, not fatal
 * @param {Uint8Array} b
 * @returns {boolean}
 */
function validUtf8(text, b) {
  let written = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === REPLACEMENT) written++;
  if (!written) return true;
  let held = 0;
  for (let i = 0; i + 2 < b.length; i++) if (b[i] === 0xEF && b[i + 1] === 0xBF && b[i + 2] === 0xBD) held++;
  return written === held;
}

/**
 * The kind of a file: the one asked, else its name's extension, else its first character.
 * @param {string|undefined} asked
 * @param {string|undefined} name
 * @param {string} text
 * @returns {'json'|'csv'|null}
 */
function kindOf(asked, name, text) {
  if (asked === 'json' || asked === 'csv') return asked;
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (ext === 'json') return 'json';
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return 'csv';
  const first = text.trimStart().charAt(0);
  if (first === '{' || first === '[') return 'json';
  return text.trim() ? 'csv' : null;
}

/**
 * A result with nothing read and one problem, said in the person's language.
 * @param {Partial<FileResult>} base
 * @param {string} code
 * @param {Record<string, unknown>} [vars]
 * @param {string} [lang]
 * @returns {FileResult}
 */
function refused(base, code, vars, lang) {
  return Object.assign({ ok: false, kind: null, name: '', encoding: null, separator: null, data: null, rows: null, rowNumbers: [], columns: [], good: [], meta: null },
    base, { errors: [{ row: 0, code, message: say(code, vars, lang) }] });
}

/**
 * The column names of a header row: blank names numbered, a repeated name given _2, _3.
 * @param {string[]} cells
 * @returns {string[]}
 */
function headerNames(cells) {
  const used = new Map();
  return cells.map((h, i) => {
    let name = h.trim() || 'column_' + (i + 1);
    const n = used.get(name) || 0;
    used.set(name, n + 1);
    if (n) name = name + '_' + (n + 1);
    return name;
  });
}

/**
 * Check the rows in place: each column with a type turned into it, each required column filled,
 * and the caller's own check. Problems are collected, never thrown.
 * @param {Array<Record<string, unknown>>} rows
 * @param {number[]} rowNumbers
 * @param {string[]} columns
 * @param {ReadOptions} o
 * @param {string|null} separator
 * @param {FileProblem[]} errors
 */
function checkRows(rows, rowNumbers, columns, o, separator, errors) {
  const types = o.columns && typeof o.columns === 'object' ? o.columns : {};
  const required = Array.isArray(o.required) ? o.required.map(String) : [];
  for (const c of new Set([...Object.keys(types), ...required])) {
    if (!columns.includes(c)) errors.push({ row: 1, column: c, code: 'missingColumn', message: say('missingColumn', { column: c }, o.lang) });
  }
  rows.forEach((r, i) => {
    const row = rowNumbers[i];
    for (const [c, type] of Object.entries(types)) {
      if (!(c in r)) continue;
      const v = toValue(r[c], type, { separator: separator || undefined });
      if ('error' in v) errors.push({ row, column: c, code: v.error, message: say(v.error, { row, column: c, value: String(r[c]) }, o.lang) });
      else r[c] = v.value;
    }
    for (const c of required) {
      if (columns.includes(c) && (r[c] == null || String(r[c]).trim() === '')) {
        errors.push({ row, column: c, code: 'required', message: say('required', { row, column: c }, o.lang) });
      }
    }
    if (typeof o.check === 'function') {
      let said;
      try { said = o.check(r, i); } catch (e) { said = String((e && /** @type {any} */ (e).message) || e); }
      if (said) errors.push({ row, code: 'check', message: say('check', { row, message: said }, o.lang) });
    }
  });
}

/**
 * The rows of a result that no problem names.
 * @param {Array<Record<string, unknown>>} rows
 * @param {number[]} rowNumbers
 * @param {FileProblem[]} errors
 */
function goodRows(rows, rowNumbers, errors) {
  const bad = new Set(errors.map(e => e.row));
  return rows.filter((_r, i) => !bad.has(rowNumbers[i]));
}

/**
 * Read text that is already in hand (pasted, or decoded by read()): a JSON value or a CSV table,
 * checked by the options. Never throws on the text.
 * @param {string} text
 * @param {ReadOptions & { encoding?: string }} [opts]
 * @returns {FileResult}
 */
export function parse(text, opts) {
  const o = opts || {};
  const t = stripBom(String(text == null ? '' : text));
  const base = { name: o.name || '', encoding: o.encoding || null };
  if (!t.trim()) return refused(base, 'empty', {}, o.lang);
  const kind = kindOf(o.kind, o.name, t);
  if (!kind) return refused(base, 'unknownKind', {}, o.lang);
  /** @type {FileProblem[]} */
  const errors = [];

  if (kind === 'json') {
    let value;
    try { value = JSON.parse(t); } catch (e) {
      return refused(Object.assign(base, { kind }), 'notJson', { reason: String((e && /** @type {any} */ (e).message) || e) }, o.lang);
    }
    let meta = null;
    if (value && typeof value === 'object' && !Array.isArray(value) && value[ENVELOPE] && typeof value[ENVELOPE] === 'object') {
      meta = value[ENVELOPE];
      if (o.app && meta.app !== o.app) return refused(Object.assign(base, { kind, meta }), 'wrongApp', { found: meta.app, app: o.app }, o.lang);
      if (typeof o.version === 'number' && typeof meta.version === 'number' && meta.version > o.version) {
        return refused(Object.assign(base, { kind, meta }), 'newerVersion', { found: meta.version, version: o.version }, o.lang);
      }
      value = value.data;
    }
    const isRows = Array.isArray(value) && value.every(r => r && typeof r === 'object' && !Array.isArray(r));
    const wantsRows = !!(o.columns || o.required || o.check);
    if (!isRows) {
      if (wantsRows) return refused(Object.assign(base, { kind, meta, data: value }), 'notRows', {}, o.lang);
      return { ok: true, kind, name: base.name, encoding: base.encoding, separator: null, data: value, rows: null, rowNumbers: [], columns: [], good: [], errors, meta };
    }
    const rows = /** @type {Array<Record<string, unknown>>} */ (value).map(r => Object.assign({}, r));
    const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
    const rowNumbers = rows.map((_r, i) => i + 1);
    checkRows(rows, rowNumbers, columns, o, null, errors);
    return { ok: !errors.length, kind, name: base.name, encoding: base.encoding, separator: null, data: rows, rows, rowNumbers, columns, good: goodRows(rows, rowNumbers, errors), errors, meta };
  }

  const separator = o.separator || sniffSeparator(t);
  const records = csvRecords(t, separator);
  const columns = headerNames(records[0] || []);
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  /** @type {number[]} */
  const rowNumbers = [];
  for (let i = 1; i < records.length; i++) {
    const rec = records[i];
    if (rec.length === 1 && rec[0] === '') continue;   // an empty line
    const row = i + 1;
    if (rec.length !== columns.length) {
      errors.push({ row, code: 'fieldCount', message: say('fieldCount', { row, found: rec.length, expected: columns.length }, o.lang) });
    }
    /** @type {Record<string, unknown>} */
    const obj = {};
    columns.forEach((c, k) => { obj[c] = rec[k] == null || rec[k] === '' ? null : rec[k]; });
    rows.push(obj);
    rowNumbers.push(row);
  }
  checkRows(rows, rowNumbers, columns, o, separator, errors);
  return { ok: !errors.length, kind, name: base.name, encoding: base.encoding, separator, data: rows, rows, rowNumbers, columns, good: goodRows(rows, rowNumbers, errors), errors, meta: null };
}

/**
 * Read a file (a File from a file field or a drop, or a Blob): its size checked first, its encoding
 * found, then parse(). Never rejects on the file's content.
 * @param {Blob & { name?: string }} file
 * @param {ReadOptions} [opts]
 * @returns {Promise<FileResult>}
 */
export async function read(file, opts) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new TypeError('AIMEAT.datafile.read needs a File or a Blob');
  const o = opts || {};
  const name = o.name || file.name || '';
  const limit = typeof o.maxBytes === 'number' && o.maxBytes > 0 ? o.maxBytes : DEFAULT_MAX_BYTES;
  if (file.size > limit) return refused({ name }, 'tooBig', { size: sizeText(file.size, o.lang), limit: sizeText(limit, o.lang) }, o.lang);
  const { text, encoding } = decode(await file.arrayBuffer());
  return parse(text, Object.assign({}, o, { name, encoding }));
}

/**
 * The accept list of a file field for the kinds asked.
 * @param {string[]|undefined} kinds
 * @returns {string}
 */
function acceptOf(kinds) {
  const list = Array.isArray(kinds) && kinds.length ? kinds : ['json', 'csv'];
  const parts = [];
  if (list.includes('json')) parts.push('.json', 'application/json');
  if (list.includes('csv')) parts.push('.csv', '.tsv', '.txt', 'text/csv', 'text/tab-separated-values', 'text/plain');
  return parts.join(',');
}

/**
 * Open the browser's file picker and read the file the person picks. Call it from a click: a
 * browser opens a picker only on the person's own gesture. Answers null when they cancel (in a
 * browser that reports the cancel; in an older one the promise waits).
 * @param {ReadOptions} [opts]
 * @returns {Promise<FileResult|null>}
 */
export function pick(opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = acceptOf(o.accept);
    input.hidden = true;
    let settled = false;
    const finish = (/** @type {FileResult|null} */ v) => { if (settled) return; settled = true; input.remove(); resolve(v); };
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      if (!f) { finish(null); return; }
      read(f, o).then(finish, (e) => { settled = true; input.remove(); reject(e); });
    });
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}
