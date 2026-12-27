/**
 * @file src/utils/csv-cell.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One cell of a CSV file that a person opens in a spreadsheet program (RFC 4180).
 *
 *   A TEXT IS NEVER A FORMULA. Excel, LibreOffice and Google Sheets run a cell that starts with `=`, `+`,
 *   `-`, `@`, a tab or a carriage return, and a buyer's name or a voucher's description is written by
 *   somebody else. Such a text gets an apostrophe before it, which makes it text. A plain number keeps its
 *   sign and stays a number: "-12,50" is not a formula.
 *
 *   A program whose region has another list separator splits a cell at it: `x;=A1` in a comma file is two
 *   cells there. A formula after such a character gets the apostrophe as well. Numbers and ordinary text
 *   stay as they are.
 *
 *   QUOTED when the cell holds the separator, a quote or a line break, a lone carriage return included,
 *   which a reader otherwise takes as the end of the row.
 *
 *   WHO USES IT: every CSV the node writes for a person. Three writers do not, because a program reads
 *   their file and the value must arrive as it is: a data package's canonical CSV
 *   (services/datapackage/table.ts), the product feeds (services/visibility/merchant-feed-formats.ts) and
 *   the text of an attached workbook (services/table-file/internal/reader.ts). The browser's own writers keep the same
 *   rule: toCsvBlob (public/js/utils.js) and the served library datafile (static/sdk-libs/datafile/write.js).
 * @structure csvText(value) · csvCell(value, { separator, signedNumbers })
 * @usage cells.map((c) => csvCell(c, { separator: ';' })).join(';')
 * @version-history
 *   v1.0.1 — 2026-12-26 — A formula after the list separator of another region is text too (security
 *     review portion 76).
 *   v1.0.0 — 2026-12-23 — Initial: the rule of services/approvals-export/internal/files.ts, now for every export
 *     (security review portion 44, F-2e6f36025c, F-14497441a1, F-c4cd985830).
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[-+]?\d+(?:[.,]\d+)?$/;

export interface CsvCellOptions {
  separator?: ',' | ';';
  /** false: a signed number is text too, for a file that has no number columns. */
  signedNumbers?: boolean;
}

/**
 * A formula character directly after a character that may end a cell: the list separator of another
 * region, a tab or a line break, with quotes between them or not. The last group is the rest of that
 * would-be cell.
 */
const FORMULA_WITHIN = /([;,\t\r\n])("*)([=+\-@][^;,\t\r\n]*)/g;
/** After `+`, `-` or `@` only what calls a function or a program: "a;-5", "a;@bob" and "\n- item (1)" are text. */
const CALLS = /^[+\-@]\S.*(?:[A-Za-z.]\(|\|)/;

/**
 * The text with an apostrophe before each formula that a program with another list separator would see
 * as the start of a cell. The file's own separator is left out: such a cell is quoted.
 */
function guardWithin(value: string, own: string): string {
  return value.replace(FORMULA_WITHIN, (all, sep: string, quotes: string, rest: string, at: number) => {
    // A tab or a carriage return that starts the text is the business of FORMULA_START.
    if (sep === own || (at === 0 && (sep === '\t' || sep === '\r'))) return all;
    return rest.startsWith('=') || CALLS.test(rest) ? `${sep}'${quotes}${rest}` : all;
  });
}

/** The value as text, made safe for a spreadsheet program. Nothing (null, undefined) is an empty text. */
export function csvText(value: string | number | null | undefined, signedNumbers = true): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  return FORMULA_START.test(value) && !(signedNumbers && PLAIN_NUMBER.test(value)) ? `'${value}` : value;
}

/** One cell: safe text, quoted when it must be. */
export function csvCell(value: string | number | null | undefined, opts: CsvCellOptions = {}): string {
  const separator = opts.separator ?? ',';
  const s = csvText(typeof value === 'string' ? guardWithin(value, separator) : value, opts.signedNumbers ?? true);
  return s.includes(separator) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
