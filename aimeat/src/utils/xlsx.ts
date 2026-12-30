/**
 * @file src/utils/xlsx.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes an Excel workbook (.xlsx) of text sheets: rows of text cells, plain or bold,
 *   with column widths. The balancing test's Excel file and the e-mailed compliance report are made
 *   with it. An .xlsx file is a ZIP of a few XML files, so no library beyond the ZIP writer is needed.
 *
 *   Every cell is text (an inline string). A value that starts with "=" is therefore shown as it is
 *   and never run as a formula, whoever wrote it.
 * @structure XlsxCell · XlsxSheet · renderXlsx()
 * @usage const file = await renderXlsx([{ name: 'Open items', widths: [40, 80], rows: [[{ text: 'Kind', bold: true }, 'Detail']] }]);
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   v1.0.0 — 2026-12-23 — Taken out of services/compliance/lia-render.ts, which wrote one sheet; now
 *     any number of sheets.
 */
import { ZipArchive } from 'archiver';
import { escapeHtml } from './html-escape.js';
import { trimOf } from './trim-end.js';

/** One cell: its text, or its text in bold. An empty text writes no cell. */
export type XlsxCell = string | { text: string; bold?: boolean };

export interface XlsxSheet {
  /** The tab's name: at most 31 characters, and Excel's forbidden characters are replaced. */
  name: string;
  /** Column widths in characters, from column A. */
  widths: readonly number[];
  rows: ReadonlyArray<readonly XlsxCell[]>;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** Excel holds 32 767 characters in a cell. */
const CELL_MAX = 32_000;

/** Text as XML content: the characters XML 1.0 does not allow are dropped (they make Excel refuse the whole file), the rest escaped. */
// eslint-disable-next-line no-control-regex
const xml = (s: string): string => escapeHtml(s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ''));

/** The column letters of a zero-based index: 0 is A, 26 is AA. */
function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** A text cell as an inline string. Style 1 is bold, 0 is plain; both wrap. */
function cellXml(cell: XlsxCell, column: number, row: number): string {
  const { text, bold } = typeof cell === 'string' ? { text: cell, bold: false } : cell;
  if (!text) return '';
  return `<c r="${columnName(column)}${row}" t="inlineStr" s="${bold ? 1 : 0}"><is><t xml:space="preserve">${xml(text.slice(0, CELL_MAX))}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet): string {
  const cols = sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const rows = sheet.rows.map((cells, i) => `<row r="${i + 1}">${cells.map((c, col) => cellXml(c, col, i + 1)).join('')}</row>`).join('');
  return `${HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"/></sheetViews>`
    + `${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`;
}

/** The tab names as Excel accepts them: no []:*?/\, at most 31 characters, none twice. */
function tabNames(sheets: readonly XlsxSheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((s, i) => {
    const base = trimOf(s.name.replace(/[[\]:*?/\\]/g, ' '), "'").trim().slice(0, 31).trim() || `Sheet ${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 27).trim()} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** The workbook as a file. */
export function renderXlsx(sheets: readonly XlsxSheet[]): Promise<Buffer> {
  const names = tabNames(sheets);
  const wrap = '<alignment vertical="top" wrapText="1"/>';
  const styles = `${HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">${wrap}</xf>`
    + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1">${wrap}</xf></cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const stylesRel = `rId${sheets.length + 1}`;
  const parts: Array<[string, string]> = [
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="${stylesRel}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styles],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolveZip, rejectZip) => {
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolveZip(Buffer.concat(chunks)));
    archive.on('error', rejectZip);
  });
  for (const [name, body] of parts) archive.append(Buffer.from(body, 'utf8'), { name });
  void archive.finalize();
  return done;
}
