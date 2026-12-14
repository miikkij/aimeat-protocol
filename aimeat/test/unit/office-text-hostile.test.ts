/**
 * @file test/unit/office-text-hostile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The spreadsheet, Word and PDF text readers stay bounded on input a stranger writes
 *   (services/file-text). A cell reference with a long column name made the xlsx reader fill a row
 *   up to that column, and one shared string referenced from many cells grew the CSV without a
 *   limit; the reader now drops a cell past Excel's last column (XFD) and stops at a total size. The
 *   trailing-space regexes of the docx reader and of normalisePdfText took time quadratic in a run
 *   of spaces; both now trim in one pass. Each fix has a test that an ordinary file reads the same.
 *   The parts are built in the test; extractXlsxText and extractDocxText take the unzipped parts.
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bounds read the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-13 — Initial: a long column name in a cell reference, and the end-anchored and
 *     line-end whitespace regexes.
 */
import { describe, it, expect } from 'vitest';
import { extractXlsxText } from '../../src/services/file-text/xlsx.js';
import { extractDocxText } from '../../src/services/file-text/docx.js';
import { normalisePdfText } from '../../src/services/file-text/index.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const MB = 1024 * 1024;

const sheet = (rows: string) => new Map([['xl/worksheets/sheet1.xml', Buffer.from(`<worksheet><sheetData>${rows}</sheetData></worksheet>`)]]);
const inline = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const docx = (body: string) => new Map([['word/document.xml', Buffer.from(`<w:document><w:body>${body}</w:body></w:document>`)]]);

/** Thread CPU milliseconds `fn` takes; waiting for a core under parallel load is not counted. */
function timed(fn: () => unknown): number {
  return cpuMs(fn);
}

describe('a spreadsheet with hostile cell references', () => {
  it('a cell past the last column Excel has is dropped, not filled up to', () => {
    const text = extractXlsxText(sheet(`<row r="1">${inline('A1', 'a')}${inline('ZZZZ1', 'x')}</row>`));
    expect(text.length).toBeLessThan(100);
    expect(text).toBe('## Sheet: Sheet 1\n\na');
  });

  it('one long shared string referenced from many cells stops at the total size', () => {
    const strings = Buffer.from(`<sst><si><t>${'s'.repeat(MB)}</t></si></sst>`);
    const rows = Array.from({ length: 64 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join('');
    const parts = sheet(rows);
    parts.set('xl/sharedStrings.xml', strings);
    const text = extractXlsxText(parts);
    expect(text.length).toBeGreaterThan(MB);
    expect(text.length).toBeLessThanOrEqual(10 * MB);
  });

  it('an ordinary sheet reads the same, with a cell in the last column XFD kept', () => {
    const text = extractXlsxText(sheet(`<row r="1">${inline('A1', 'a')}${inline('C1', 'c')}</row><row r="2">${inline('A2', 'first')}${inline('XFD2', 'last')}</row>`));
    const [, , first, second] = text.split('\n');
    expect(first).toBe('a,,c');
    expect(second!.split(',')).toHaveLength(16384);
    expect(second!.startsWith('first,,')).toBe(true);
    expect(second!.endsWith(',last')).toBe(true);
  });
});

describe('a long run of spaces', () => {
  const run = ' '.repeat(100_000);

  it('a Word paragraph of spaces followed by a letter is trimmed in linear time', () => {
    let text = '';
    const ms = timed(() => { text = extractDocxText(docx(`<w:p><w:r><w:t xml:space="preserve">${run}x</w:t></w:r></w:p>`)); });
    expect(text.endsWith('x')).toBe(true);
    expect(ms).toBeLessThan(250);
  });

  it('normalisePdfText on spaces followed by a letter runs in linear time', () => {
    let text = '';
    const ms = timed(() => { text = normalisePdfText(`a\n${run}x\nb`); });
    expect(text.endsWith('x\nb')).toBe(true);
    expect(ms).toBeLessThan(250);
  });

  it('an ordinary Word paragraph loses its trailing spaces and tabs as before', () => {
    expect(extractDocxText(docx('<w:p><w:r><w:t xml:space="preserve">Hello \t </w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>'))).toBe('Hello\nNext');
  });

  it('ordinary PDF text loses the spaces before each line end and its runs of empty lines as before', () => {
    expect(normalisePdfText('a \t\nb  \n\n\n\nc \r\nd  ')).toBe('a\nb\n\nc \r\nd');
    expect(normalisePdfText('  lead\n\t\n')).toBe('lead');
  });
});
