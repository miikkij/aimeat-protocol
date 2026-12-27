/**
 * @file test/unit/table-file-part.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A part of a table file (services/table-file): `filter` and `columns` are applied while the
 *   file is read, so the row limit of a workbook counts the rows that stay. A sheet past it is refused with
 *   what it holds, which is what a caller needs to choose the part.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, expect, it } from 'vitest';
import type { TableAsk } from '../../src/services/table-file/contract.js';
import { readTable, surveyTable } from '../../src/services/table-file/read-bounded.js';
import { readTableFile } from '../../src/services/table-file/internal/reader.js';
import { inline, sheetXml, workbookXml, xlsxOf } from '../helpers/xlsx-parts.js';

const LIMITS = { maxBytes: 1e8, maxRows: 3, maxChars: 1e6 };
const csv = (text: string, ask: Partial<TableAsk> = {}, limits = LIMITS) => readTableFile(Buffer.from(text), { kind: 'csv', ...ask }, limits);
const book = (text: string) => xlsxOf(sheetXml(text.trim().split('\n').map((line, r) =>
    `<row r="${r + 1}">${line.split(';').map((v, c) => inline(`${'ABC'[c]}${r + 1}`, v)).join('')}</row>`).join('')));
const xlsx = async (text: string, ask: Partial<TableAsk> = {}) => readTableFile(await book(text), { kind: 'xlsx', ...ask }, LIMITS);
const MONTHS = `year;city name;rent\n${[2024, 2025, 2026].flatMap(y => [`${y};Turku;1,5`, `${y};Oulu;12,5`, `${y};Yhteensä;14,0`]).join('\n')}\n`;

describe('a part of a table', () => {
    it('is held to the row limit by the rows that stay', async () => {
        await expect(xlsx(MONTHS)).rejects.toMatchObject({ code: 'TOO_MANY_ROWS', details: { rows: 9 } });
        const t = await xlsx(MONTHS, { filter: 'year eq 2026 and rent gt 2', columns: ['rent', 'city name'] });
        // 1,5 is not greater than 2, and 12,5 is: the comma is a decimal one, as the finished table has it.
        expect(t).toMatchObject({ columns: ['rent', 'city name'], rows: [['12.5', 'Oulu'], ['14.0', 'Yhteensä']], of: 9 });
    });

    it('compares a column as what the whole column is', async () => {
        const codes = 'code,n,day\n00100,10,2026-01-31\n100,9,2026-02-01\n';
        expect((await csv(codes, { filter: 'code eq 00100' })).rows).toEqual([['00100', '10', '2026-01-31']]);
        expect((await csv(codes, { filter: 'n gt 9' })).rows).toHaveLength(1);
        expect((await csv(codes, { filter: 'day ge 2026-02-01' })).rows).toEqual([['100', '9', '2026-02-01']]);
        // A comma that may be a thousands separator leaves the column text, where 1,234 sorts before 1000.
        await expect(csv('v\n"1,234"\n"2,500"\n', { filter: 'v gt 1000' })).rejects.toMatchObject({ code: 'BAD_FILTER' });
    });

    it('a part that is still too large says how many rows it has', async () => {
        await expect(xlsx(MONTHS, { filter: 'year ge 2025' })).rejects.toMatchObject({ code: 'TOO_MANY_ROWS', details: { rows: 6 } });
    });

    it.each([
        ['a column the table does not have', { filter: 'yaer eq 2026' }, 'BAD_FILTER'],
        ['a value that is not the column\'s kind', { filter: "year eq 'last'" }, 'BAD_FILTER'],
        ['a choice of a column that is not there', { columns: ['city'] }, 'NO_SUCH_COLUMN'],
        ['a filter no row passes', { filter: 'year eq 1999' }, 'NOTHING_LEFT'],
    ])('%s is refused with the columns the table has', async (_what, ask, code) => {
        await expect(csv(MONTHS, { ...ask, explain: true })).rejects.toMatchObject({ code, details: { table: { columns: [{ name: 'year' }, { name: 'city name' }, { name: 'rent' }] } } });
    });

    it('works on a list in JSON and on the largest sheet of a workbook', async () => {
        const json = Buffer.from(JSON.stringify([1, 2, 3, 4, 5].map(n => ({ n, odd: n % 2 === 1 }))));
        expect((await readTableFile(json, { kind: 'json', filter: 'odd eq true' }, LIMITS)).rows.map(r => r[0])).toEqual(['1', '3', '5']);
        const rows = (n: number, from: number) => `<row r="1">${inline('A1', 'n')}</row>${Array.from({ length: n }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>${from + i}</v></c></row>`).join('')}`;
        const book = await xlsxOf({ ...workbookXml(['Small', 'Large']), 'xl/worksheets/sheet1.xml': sheetXml(rows(2, 1))['xl/worksheets/sheet1.xml']!, 'xl/worksheets/sheet2.xml': sheetXml(rows(9, 100))['xl/worksheets/sheet1.xml']! });
        expect(await readTable(book, { kind: 'xlsx', pick: 'largest', filter: 'n lt 102' }, LIMITS)).toMatchObject({ sheet: 'Large', rows: [['100'], ['101']], of: 9 });
    });
});

describe('what a table holds', () => {
    it('names every column, its values or its range, a row that adds up others, and the first rows', async () => {
        const many = `day,area,n\n${Array.from({ length: 40 }, (_, i) => `2026-01-${String(1 + (i % 28)).padStart(2, '0')},${i === 7 ? 'Koko maa' : `Area ${i}`},${i}`).join('\n')}\n`;
        const s = await surveyTable(Buffer.from(many), { kind: 'csv' }, LIMITS);
        expect(s).toMatchObject({ rows: 40, columns: [
            { name: 'day', type: 'date', from: '2026-01-01', to: '2026-01-28' },
            { name: 'area', type: 'string', examples: ['Area 0', 'Area 1', 'Area 2'], totals: ['Koko maa'] },
            { name: 'n', type: 'integer', from: '0', to: '39' },
        ] });
        expect(s.sample[0]).toEqual({ day: '2026-01-01', area: 'Area 0', n: '0' });
        expect((await surveyTable(Buffer.from(MONTHS), { kind: 'csv' }, LIMITS)).columns[1]).toMatchObject({ values: ['Turku', 'Oulu', 'Yhteensä'], totals: ['Yhteensä'] });
        const crossed = 'home,family\nAll homes total,"Families, total"\nRented homes total,Couples\nTotally new,Allotment\n';
        expect((await surveyTable(Buffer.from(crossed), { kind: 'csv' }, LIMITS)).columns).toMatchObject([
            { totals: ['All homes total', 'Rented homes total'] }, { totals: ['Families, total'] },
        ]);
    });

    it('comes with the refusal of a table past a limit when the caller asks', async () => {
        await expect(readTable(await book(MONTHS), { kind: 'xlsx', explain: true }, LIMITS)).rejects.toMatchObject({ code: 'TOO_MANY_ROWS', details: { table: { rows: 9 } } });
    });
});
