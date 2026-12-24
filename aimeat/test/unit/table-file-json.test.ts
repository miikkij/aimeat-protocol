/**
 * @file test/unit/table-file-json.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The table inside a JSON file (src/services/table-file/json-rows.ts) and what a file from
 *   the web is by its first bytes (src/services/dataproduct/source-url.ts kindOfBytes).
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material is taken into a project).
 */
import { describe, expect, it } from 'vitest';
import { readTableFile } from '../../src/services/table-file/reader.js';
import { kindOfBytes } from '../../src/services/dataproduct/source-url.js';

const limits = { maxBytes: 1e8, maxRows: 100, maxChars: 1e7 };
const read = (value: unknown, rowsAt?: string) =>
    readTableFile(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), { kind: 'json', ...(rowsAt ? { rowsAt } : {}) }, limits);

describe('a table inside a JSON file', () => {
    it('is the longest list of objects, with nested objects as columns and every column typed', async () => {
        const t = await read({ meta: { tags: [{ a: 1 }] }, result: { records: [
            { city: 'Oulu', price: 2.5, at: { day: '2026-12-01' } }, { city: 'Turku', price: 3, extra: ['x', 'y'], at: { day: '2026-12-02' } },
        ] } });
        expect(t.columns).toEqual(['city', 'price', 'at.day', 'extra']);
        expect(t.types).toMatchObject({ city: 'string', price: 'number', 'at.day': 'date' });
        expect(t.rows).toEqual([['Oulu', '2.5', '2026-12-01', null], ['Turku', '3', '2026-12-02', '["x","y"]']]);
    });

    it('reads a GeoJSON feature as its properties and a point as two numbers', async () => {
        const t = await read({ type: 'FeatureCollection', features: [
            { type: 'Feature', properties: { name: 'Tori' }, geometry: { type: 'Point', coordinates: [25.47, 65.01] } },
        ] });
        expect(t.columns).toEqual(['name', 'longitude', 'latitude']);
        expect(t.rows).toEqual([['Tori', '25.47', '65.01']]);
    });

    it('reads rows as lists with a heading row, and the list a path names', async () => {
        expect((await read([['a', 'b'], [1, 2]])).rows).toEqual([['1', '2']]);
        const both = { long: [{ x: 1 }, { x: 2 }], short: [{ y: 9 }] };
        expect((await read(both)).columns).toEqual(['x']);
        expect((await read(both, 'short')).rows).toEqual([['9']]);
        await expect(read(both, 'none')).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
    });

    it('keeps a column whose name is one of the language\'s own', async () => {
        const t = await read('[{"__proto__":"a","constructor":"b"}]');
        expect(t.columns).toEqual(['__proto__', 'constructor']);
        expect(t.rows).toEqual([['a', 'b']]);
    });

    it('refuses what holds no list, broken JSON, and more rows than the limit', async () => {
        await expect(read({ error: 'none' })).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
        await expect(read('{"a":')).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
        await expect(read(Array.from({ length: 101 }, (_, i) => ({ i })))).rejects.toMatchObject({ code: 'TOO_MANY_ROWS', details: { rows: 101 } });
    });
});

describe('what a file from the web is', () => {
    const kind = (s: string | number[]) => kindOfBytes(Buffer.from(s as string));
    it('is read from its first bytes', () => {
        expect(kind([0x50, 0x4b, 3, 4])).toBe('xlsx');
        expect(kind('kunta;hinta\nOulu;2,5')).toBe('csv');
        expect(kind('\uFEFF  [{"a":1}]')).toBe('json');
        expect(kind([0xff, 0xfe, 0x61, 0, 0x3b, 0])).toBe('csv');
    });
    it('is no table when it is a page, a document or an old workbook', () => {
        expect(kind('<!DOCTYPE html><html>')).toEqual({ not: 'a web page' });
        expect(kind('<?xml version="1.0"?>')).toEqual({ not: 'an XML file' });
        expect(kind('%PDF-1.7')).toEqual({ not: 'a PDF document' });
        expect(kind([0xd0, 0xcf, 0x11, 0xe0, 0xa1])).toEqual({ not: 'an Excel file of the old .xls format' });
        expect(kind([1, 0, 0, 2])).toEqual({ not: 'a file of a binary format' });
        expect(kind('')).toEqual({ not: 'an empty file' });
    });
});
