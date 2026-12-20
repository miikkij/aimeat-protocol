/**
 * @file csv.js
 * @description Shared SDK-libs core: the one reader of delimited text in the browser. A byte-order
 *   mark dropped, the separator sniffed from the header line, and the text cut into records with
 *   quoted fields, doubled quotes and CRLF. It is LENIENT on purpose, because it reads what a person
 *   pasted or exported from a spreadsheet: a ragged last line and a quote inside an unquoted field
 *   are read as a spreadsheet reads them, never refused. The canonical CSV reader of a data package
 *   is on the server and stays exact (services/datapackage/), because it reads bytes the node itself
 *   wrote and hashed.
 *
 *   TWO LIBRARIES READ CSV, ONE READER. aimeat-datapackage's parseTable() and aimeat-datafile's
 *   read() both take their records from here, so a file that opens in one opens the same in the
 *   other.
 * @structure stripBom(text) · sniffSeparator(text) · csvRecords(text, separator)
 * @usage import { stripBom, sniffSeparator, csvRecords } from '../_core/csv.js';
 * @version-history
 *   v1.0.0 — 2026-12-20 — Moved here from datapackage/index.js (its parseTable tokenizer, unchanged),
 *     so aimeat-datafile reads CSV with the same code.
 */

/**
 * Drop a leading byte-order mark. A spreadsheet export usually carries one, and left in place it
 * becomes part of the FIRST COLUMN'S NAME, so the header a person sees and the key the rows carry
 * stop matching. Written as a code point: a raw BOM in source is invisible.
 * @param {string} s
 * @returns {string}
 */
export function stripBom(s) {
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

/**
 * The separator of delimited text: the one of comma, semicolon and tab that the HEADER line uses
 * most, outside quotes. A comma inside a quoted value further down must not outvote the separator
 * the file actually uses. A line with none of them reads as comma-separated.
 * @param {string} text  the text, its byte-order mark already dropped
 * @returns {string}
 */
export function sniffSeparator(text) {
  const head = text.split(/\r?\n/)[0];
  /** @type {Array<{ ch: string, n: number }>} */
  const counts = [{ ch: ',', n: 0 }, { ch: ';', n: 0 }, { ch: '\t', n: 0 }];
  let q = false;
  for (const ch of head) {
    if (ch === '"') q = !q;
    else if (!q) for (const c of counts) if (ch === c.ch) c.n++;
  }
  counts.sort((a, b) => b.n - a.n);
  return counts[0].n > 0 ? counts[0].ch : ',';
}

/**
 * The records of delimited text, each a list of its fields as strings. One pass, no backtracking:
 * a quote opens a quoted run, a doubled quote inside it is one quote, and a line break outside
 * quotes ends the record (CRLF counts once). The record after the last line break is kept when it
 * holds anything.
 * @param {string} text  the text, its byte-order mark already dropped
 * @param {string} separator  one character
 * @returns {string[][]}
 */
export function csvRecords(text, separator) {
  const records = [];
  let field = '';
  /** @type {string[]} */
  let record = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === separator) { record.push(field); field = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      record.push(field); field = ''; records.push(record); record = [];
      continue;
    }
    field += ch;
  }
  if (field !== '' || record.length) { record.push(field); records.push(record); }
  return records;
}
