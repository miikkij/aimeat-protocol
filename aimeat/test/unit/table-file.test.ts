/**
 * @file test/unit/table-file.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An Excel or CSV file is read as a table whole, or refused with its own size
 *   (services/table-file). The reader before it ended a sheet at 2 000 rows and said nothing. Also what
 *   a file from outside looks like: a title above the headings, a semicolon and a decimal comma, a
 *   Windows encoding, empty headings, identifiers that start with a zero.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_TABLE_FILE_MAX_ROWS, count, tableFileLimits, type TableAsk } from '../../src/services/table-file/contract.js';
import { headerNames } from '../../src/services/table-file/columns.js';
import { previewTable, readTable } from '../../src/services/table-file/read-bounded.js';
import { readTableFile, readSheet } from '../../src/services/table-file/internal/reader.js';
import { eachSheetRow, openWorkbook } from '../../src/services/table-file/internal/xlsx-rows.js';
import { extractFileText } from '../../src/services/file-text/index.js';
import { typedFromStrings } from '../../src/services/dataproduct/internal/sources-io.js';
import { validateRows } from '../../src/services/datapackage/table.js';
import { inline, partsOf, sheetXml, workbookXml, xlsxOf } from '../helpers/xlsx-parts.js';

const LIMITS = tableFileLimits(undefined);
const csv = (text: string | Buffer, ask: Partial<TableAsk> = {}) => readTableFile(Buffer.isBuffer(text) ? text : Buffer.from(text), { kind: 'csv', ...ask }, LIMITS);
const row = (n: number, ...cells: string[]) => `<row r="${n}">${cells.map((c, i) => inline(`${String.fromCharCode(65 + i)}${n}`, c)).join('')}</row>`;
const numbered = (rows: number) => sheetXml(row(1, 'city', 'price') + Array.from({ length: rows }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="inlineStr"><is><t>c${i}</t></is></c><c r="B${i + 2}"><v>${i}</v></c></row>`).join(''));
const sheet = async (files: Record<string, string>, ask: Partial<TableAsk> = {}, chunk?: number) => {
    const parts = partsOf(files, chunk);
    return readSheet(parts, await openWorkbook(parts), { kind: 'xlsx', ...ask }, LIMITS);
};

describe('the limits', () => {
    it('are 50 MB a file and 50 000 rows an Excel sheet unless the operator sets others', () => {
        expect(LIMITS).toMatchObject({ maxBytes: 50 * 1024 * 1024, maxRows: 50_000 });
        expect(tableFileLimits({ tableFileMaxMb: 2, tableFileMaxRows: 10 })).toMatchObject({ maxBytes: 2 * 1024 * 1024, maxRows: 10 });
    });

    it('a workbook at the row limit is read whole, in a process of its own', async () => {
        const got = await readTable(await xlsxOf(numbered(DEFAULT_TABLE_FILE_MAX_ROWS)), { kind: 'xlsx' }, LIMITS);
        expect(got.rows).toHaveLength(50_000);
        expect(got.rows[49_999]).toEqual(['c49999', '49999']);
        expect(got.types).toEqual({ city: 'string', price: 'integer' });
    }, 60_000);

    it('one row more is refused with the count, and nothing is read', async () => {
        const bytes = await xlsxOf(numbered(DEFAULT_TABLE_FILE_MAX_ROWS + 1));
        await expect(readTable(bytes, { kind: 'xlsx' }, LIMITS)).rejects.toMatchObject({ code: 'TOO_MANY_ROWS', details: { rows: 50_001, max_rows: 50_000 } });
    }, 60_000);

    it('a CSV and a JSON file have no row limit', async () => {
        const n = 120_000;
        const text = await readTable(Buffer.from(`a,b\n${'1,x\n'.repeat(n)}`), { kind: 'csv' }, LIMITS);
        const list = await readTable(Buffer.from(JSON.stringify(Array.from({ length: n }, (_, i) => ({ i })))), { kind: 'json' }, LIMITS);
        expect([text.rows.length, list.rows.length, list.rows[n - 1]]).toEqual([n, n, [String(n - 1)]]);
    }, 60_000);

    it('a file over the size limit is refused before it is opened', async () => {
        await expect(readTable(Buffer.alloc(2 * 1024 * 1024), { kind: 'csv' }, { ...LIMITS, maxBytes: 1024 * 1024 })).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    });

    it('a read past its time or its memory ends with the reason, and the node goes on', async () => {
        const bytes = await xlsxOf(numbered(40_000));
        await expect(readTable(bytes, { kind: 'xlsx' }, LIMITS, { seconds: 0.001 })).rejects.toMatchObject({ code: 'READ_LIMIT' });
        await expect(readTable(bytes, { kind: 'xlsx' }, LIMITS, { memoryMb: 12 })).rejects.toMatchObject({ code: 'READ_LIMIT' });
    }, 60_000);

    it('formatted empty rows are not rows of the table', async () => {
        const got = await sheet(sheetXml(`${row(1, 'a')}${row(2, 'x')}${'<row r="3"><c r="A3" s="1"/></row>'.repeat(60_000)}`));
        expect(got.rows).toEqual([['x']]);
    });
});

describe('a workbook', () => {
    it('reads the same whatever the pieces it arrives in', async () => {
        const files = { ...sheetXml(`${row(1, 'näme &amp; co', 'b')}<!-- <row> -->${row(2, '<![CDATA[<x>]]>', '€')}`) };
        const whole = await sheet(files);
        expect(whole).toMatchObject({ columns: ['näme & co', 'b'], rows: [['<x>', '€']] });
        for (const chunk of [1, 2, 3, 7, 50]) expect(await sheet(files, {}, chunk)).toEqual(whole);
    });

    it('with a namespace prefix on every tag is read', async () => {
        const xml = sheetXml(row(1, 'a') + row(2, 'x'))['xl/worksheets/sheet1.xml']!.replace(/<(\/?)(\w)/g, '<$1x:$2');
        expect((await sheet({ 'xl/worksheets/sheet1.xml': xml })).rows).toEqual([['x']]);
    });

    it('writes a date and a time as a person sees them, in both calendars', async () => {
        const files = (pr: string) => ({
            ...workbookXml(['Data'], pr),
            'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="dd\\.mm\\.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="170"/></cellXfs></styleSheet>',
            ...sheetXml(`${row(1, 'd', 'dt', 't', 'own', 'n')}<row r="2"><c r="A2" s="1"><v>46016</v></c><c r="B2" s="2"><v>46016.395833333336</v></c><c r="C2" s="3"><v>0.39583333333333331</v></c><c r="D2" s="4"><v>46016</v></c><c r="E2" s="0"><v>46016</v></c></row>`),
        });
        expect((await sheet(files(''))).rows).toEqual([['2025-12-25', '2025-12-25 09:30:00', '09:30:00', '2025-12-25', '46016']]);
        expect((await sheet(files('<workbookPr date1904="1"/>'))).rows[0]![0]).toBe('2029-12-26');
    });

    const three = {
        ...workbookXml(['Info', 'Prices', 'Empty']),
        'xl/worksheets/sheet1.xml': sheetXml(row(1, 'About this file'))['xl/worksheets/sheet1.xml']!,
        'xl/worksheets/sheet2.xml': sheetXml(row(1, 'city', 'price') + row(2, 'Pori', '3') + row(3, 'Turku', '4'))['xl/worksheets/sheet1.xml']!,
        'xl/worksheets/sheet3.xml': sheetXml('')['xl/worksheets/sheet1.xml']!,
    };

    it('gives the first sheet with data, the largest one or the one named, and says which', async () => {
        expect(await sheet(three)).toMatchObject({ sheet: 'Info', sheets: ['Info', 'Prices', 'Empty'] });
        expect(await sheet(three, { pick: 'largest' })).toMatchObject({ sheet: 'Prices', columns: ['city', 'price'] });
        expect(await sheet(three, { sheet: 'Prices' })).toMatchObject({ sheet: 'Prices' });
        await expect(sheet(three, { sheet: 'Costs' })).rejects.toMatchObject({ code: 'NO_SUCH_SHEET', details: { sheets: ['Info', 'Prices', 'Empty'] } });
        await expect(sheet(three, { sheet: 'Empty' })).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
    });

    it('a file that is no workbook is refused as one', async () => {
        await expect(readTable(Buffer.from('<html>Sign in</html>'), { kind: 'xlsx' }, LIMITS)).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
        await expect(readTable(await xlsxOf({ 'a.txt': 'x' }), { kind: 'xlsx' }, LIMITS)).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
    });

    it('reads one row at a time, an empty cell holding its column open', async () => {
        const parts = partsOf(sheetXml(`<row r="1">${inline('A1', 'a')}<c r="B1"/>${inline('D1', 'd')}</row>`));
        const seen: unknown[] = [];
        await eachSheetRow(parts, await openWorkbook(parts), 'xl/worksheets/sheet1.xml', r => seen.push(r));
        expect(seen).toEqual([['a', null, null, 'd']]);
    });
});

describe('a CSV from outside', () => {
    it('a semicolon file with decimal commas becomes numbers', async () => {
        const got = await csv('kunta;hinta;määrä\r\nPori;1,5;10\r\nTurku;-2,25;\r\n');
        expect(got).toMatchObject({ columns: ['kunta', 'hinta', 'määrä'], types: { kunta: 'string', hinta: 'number', määrä: 'integer' }, rows: [['Pori', '1.5', '10'], ['Turku', '-2.25', null]] });
    });

    it('"1,234" alone may be a thousand, so the column stays text and no number changes', async () => {
        expect(await csv('a;b\n1,234;x\n5,678;y\n')).toMatchObject({ types: { a: 'string' }, rows: [['1,234', 'x'], ['5,678', 'y']] });
    });

    it('digits that start with a zero are an identifier', async () => {
        expect(await csv('postcode,share,n\n00100,0.5,0\n33100,0,7\n')).toMatchObject({ types: { postcode: 'string', share: 'number', n: 'integer' } });
    });

    it('is read in the encoding it was written in', async () => {
        const text = 'kaupunki;arvo\nJärvenpää;1\n';
        for (const bytes of [Buffer.from(text), Buffer.from(`\ufeff${text}`), Buffer.from(text, 'latin1'), Buffer.from(`\ufeff${text}`, 'utf16le')]) {
            expect(await csv(bytes)).toMatchObject({ columns: ['kaupunki', 'arvo'], rows: [['Järvenpää', '1']] });
        }
    });

    it('quotes, line breaks and separators inside a field are kept', async () => {
        expect((await csv('a,b\n"x, ""y""\nz",5" pipe\n')).rows).toEqual([['x, "y"\nz', '5" pipe']]);
    });

    it('finds the headings under a title when asked, and says how many rows it passed', async () => {
        const text = 'Asuntojen hinnat 2025;;\n\nkunta;vuosi;hinta\nPori;2025;1200\nTurku;2025;2300\n';
        expect(await csv(text, { header: 'auto' })).toMatchObject({ columns: ['kunta', 'vuosi', 'hinta'], skipped: 1, rows: [['Pori', '2025', '1200'], ['Turku', '2025', '2300']] });
        expect(await csv(text)).toMatchObject({ columns: ['Asuntojen hinnat 2025'], outside: 3 });
    });

    it('an empty or repeated heading gets a name of its own', () => {
        expect(headerNames(['a', null, 'a', ' ', 'a_2'])).toEqual(['a', 'column_2', 'a_2', 'column_4', 'a_2_2']);
    });
});

describe('what the readers are used for', () => {
    it('the text of an attached workbook says how many of its rows it shows', async () => {
        const got = await extractFileText(await xlsxOf(numbered(30_000)), '', 'big.xlsx');
        const shown = got!.text.split('\n').length - 2;
        expect(shown).toBeGreaterThan(2000);
        expect(got!.note).toBe(`Only ${count(shown)} of its 30 001 rows are shown here. Say so when an answer needs all of them.`);
        const small = await extractFileText(await xlsxOf(numbered(3)), '', 'small.xlsx');
        expect(small).toEqual({ kind: 'spreadsheet', text: '## Sheet: Sheet 1\n\ncity,price\nc0,0\nc1,1\nc2,2' });
    }, 60_000);

    it('every sheet is named, also one there was no room for', async () => {
        const rows = numbered(500)['xl/worksheets/sheet1.xml']!;
        const got = await previewTable(await xlsxOf({ ...workbookXml(['One', 'Two']), 'xl/worksheets/sheet1.xml': rows, 'xl/worksheets/sheet2.xml': rows }), 1000);
        expect(got.total).toBe(1002);
        expect(got.text).toContain('## Sheet: Two (0 of 501 rows shown)');
    }, 60_000);

    it('the types given to a data product pass its quality gate', () => {
        const { rows, types } = typedFromStrings([{ id: '00123', share: '1,5' }, { id: '45', share: '2' }], ['id', 'share']);
        expect(types).toEqual({ id: 'string', share: 'number' });
        expect(rows[0]).toEqual({ id: '00123', share: '1.5' });
        expect(validateRows('r', rows, { fields: Object.entries(types).map(([name, type]) => ({ name, type })) })).toEqual([]);
    });
});
