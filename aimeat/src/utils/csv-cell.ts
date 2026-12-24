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
 *   QUOTED when the cell holds the separator, a quote or a line break, a lone carriage return included,
 *   which a reader otherwise takes as the end of the row.
 *
 *   WHO USES IT: every CSV the node writes for a person. Three writers do not, because a program reads
 *   their file and the value must arrive as it is: a data package's canonical CSV
 *   (services/datapackage/table.ts), the product feeds (services/visibility/merchant-feed-formats.ts) and
 *   the text of an attached workbook (services/table-file/reader.ts). The browser's own writers keep the same
 *   rule: toCsvBlob (public/js/utils.js) and the served library datafile (static/sdk-libs/datafile/write.js).
 * @structure csvText(value) · csvCell(value, { separator, signedNumbers })
 * @usage cells.map((c) => csvCell(c, { separator: ';' })).join(';')
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the rule of services/approvals-export/files.ts, now for every export
 *     (security review portion 44, F-2e6f36025c, F-14497441a1, F-c4cd985830).
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[-+]?\d+(?:[.,]\d+)?$/;

export interface CsvCellOptions {
  separator?: ',' | ';';
  /** false: a signed number is text too, for a file that has no number columns. */
  signedNumbers?: boolean;
}

/** The value as text, made safe for a spreadsheet program. Nothing (null, undefined) is an empty text. */
export function csvText(value: string | number | null | undefined, signedNumbers = true): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  return FORMULA_START.test(value) && !(signedNumbers && PLAIN_NUMBER.test(value)) ? `'${value}` : value;
}

/** One cell: safe text, quoted when it must be. */
export function csvCell(value: string | number | null | undefined, opts: CsvCellOptions = {}): string {
  const s = csvText(value, opts.signedNumbers ?? true);
  return s.includes(opts.separator ?? ',') || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
