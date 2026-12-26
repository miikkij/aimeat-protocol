/**
 * @file test/unit/reuse-part.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file past this node's limits is still used: packed with gzip (dataproduct/source-url.ts),
 *   and a part at a time from its publisher's CKAN datastore (dataproduct/datastore.ts), page by page and
 *   never the first page as if it were all. What a dataset holds can be seen without a receipt
 *   (reuse/internal/look.ts).
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked: string[] = [];
let answer: (url: URL) => Response = () => new Response('gone', { status: 404 });
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => { asked.push(String(url)); return answer(new URL(String(url))); },
}));
const { fetchTableFile } = await import('../../src/services/dataproduct/source-url.js');
const { datastorePart, isDatastoreSearch, surveyDatastore } = await import('../../src/services/dataproduct/datastore.js');
const { lookAtMaterial } = await import('../../src/services/reuse/internal/look.js');
const { forgetCatalogueAnswers } = await import('../../src/services/reuse/internal/catalogues.js');
const { loadConfig } = await import('../../src/config.js');

const STORE = 'https://avoindata.suomi.fi/data/api/3/action/datastore_search?resource_id=r1';
const MB = 1024 * 1024;

/** A datastore of `n` rows that answers as CKAN does: 100 rows when nothing is asked, and a cap on a page. */
const datastore = (n: number, cap = 1000) => (url: URL): Response => {
    const equal = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, unknown>;
    const all = Array.from({ length: n }, (_, i) => ({ _id: i + 1, year: 2020 + (i % 7), city: `City ${i % 5}`, n: i })).filter(r => Object.entries(equal).every(([k, v]) => (r as Record<string, unknown>)[k] === v));
    const from = Number(url.searchParams.get('offset') ?? 0);
    const records = all.slice(from, from + Math.min(cap, Number(url.searchParams.get('limit') ?? 100)));
    return new Response(JSON.stringify({ result: { total: all.length, records, fields: [{ id: '_id', type: 'int' }, { id: 'year', type: 'numeric' }, { id: 'city', type: 'text' }, { id: 'n', type: 'int4' }] } }));
};

beforeEach(() => { asked.length = 0; forgetCatalogueAnswers(); });

describe('a file packed with gzip', () => {
    it('is read as the file inside it', async () => {
        answer = () => new Response(gzipSync('geo,2026\nFI,1.5\n'));
        expect(await fetchTableFile('https://files.example.org/x?compressed=true', MB)).toMatchObject({ kind: 'csv', bytes: Buffer.from('geo,2026\nFI,1.5\n') });
    });

    it('is held to the limit by what is inside it, and a cut one is refused in words', async () => {
        answer = () => new Response(gzipSync(Buffer.alloc(3 * MB, 'a')));
        await expect(fetchTableFile('https://files.example.org/bomb', MB)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
        answer = () => new Response(gzipSync('a,b\n1,2\n').subarray(0, 20));
        await expect(fetchTableFile('https://files.example.org/cut', MB)).rejects.toMatchObject({ code: 'NOT_ROWS', message: expect.stringContaining('gzip') });
    });
});

describe('a publisher\'s datastore', () => {
    it('is read to its last row, whatever a page holds', async () => {
        answer = datastore(2500);
        const got = await fetchTableFile(STORE, MB);
        const rows = JSON.parse(got.bytes.toString()) as Array<Record<string, unknown>>;
        expect(rows).toHaveLength(2500);
        expect(rows[2499]).toEqual({ year: 2020 + (2499 % 7), city: 'City 4', n: 2499 });
        expect(asked).toHaveLength(3);
    });

    it('past the limit is refused after one page, with the number of rows', async () => {
        answer = datastore(200_000);
        await expect(fetchTableFile(STORE, MB)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE', details: { rows: 200_000 } });
        expect(asked).toHaveLength(1);
    });

    it('is asked for the rows the eq conditions keep, by the names it uses', async () => {
        answer = datastore(700);
        const table = await surveyDatastore(STORE);
        expect(table).toMatchObject({ rows: 700, columns: [{ name: 'year', type: 'number' }, { name: 'city', type: 'string' }, { name: 'n', type: 'integer' }] });
        const url = await datastorePart(STORE, "year eq 2026 and city eq 'City 1' and n gt 50");
        expect(JSON.parse(new URL(url).searchParams.get('filters')!)).toEqual({ year: 2026, city: 'City 1' });
        expect(JSON.parse((await fetchTableFile(url, MB)).bytes.toString())).toHaveLength(20);
        await expect(datastorePart(STORE, 'yaer eq 2026')).rejects.toThrow('yaer');
        await expect(fetchTableFile(await datastorePart(STORE, 'year eq 1999'), MB)).rejects.toMatchObject({ code: 'NOTHING_LEFT' });
    });

    it('an address with a limit of its own is left as its writer made it', () => {
        expect(isDatastoreSearch(STORE)).toBe(true);
        expect(isDatastoreSearch(`${STORE}&limit=5`)).toBe(false);
        expect(isDatastoreSearch('https://files.example.org/a.csv')).toBe(false);
    });
});

describe('looking at a dataset', () => {
    const config = { ...loadConfig().config, nodeId: 'n', reuseCatalogues: ['avoindata'], tableFileMaxMb: 1 };
    const caller = {} as Parameters<typeof lookAtMaterial>[1];
    const look = (input: Record<string, unknown> = {}) => lookAtMaterial({ storage: {} as never, config }, caller, { id: 'avoindata:d', ...input });
    const dataset = (resources: unknown[]) => new Response(JSON.stringify({ result: { name: 'd', title: 'D', license_id: 'cc-by-4.0', resources } }));

    it('names its files, and shows the only table there is', async () => {
        answer = u => (u.pathname.endsWith('package_show')
            ? dataset([{ id: 'a', name: 'Guide', format: 'PDF', url: 'https://files.example.org/guide.pdf' }, { id: 'b', name: 'Rents', format: 'CSV', url: 'https://files.example.org/r.csv' }])
            : new Response('area,n\nTurku,1\nYhteensä,1\n'));
        expect(await look()).toMatchObject({ ok: true, data: {
            files: [{ title: 'Guide', table: false }, { title: 'Rents', table: true }],
            table: { file: 'Rents', rows: 2, columns: [{ name: 'area', values: ['Turku', 'Yhteensä'], totals: ['Yhteensä'] }, { name: 'n' }] },
        } });
        expect(await look({ file: 'Rent' })).toMatchObject({ ok: true, data: { table_error: expect.stringContaining('no file "Rent"') } });
    });

    it('asks the publisher\'s datastore about a file past the size limit', async () => {
        const store = datastore(2_000_000 / 1000);
        answer = u => (u.pathname.endsWith('package_show') ? dataset([{ id: 'r1', name: 'Big', format: 'CSV', datastore_active: true, url: 'https://files.example.org/big.csv' }])
            : u.pathname.endsWith('datastore_search') ? store(u) : new Response('x'.repeat(2 * MB)));
        expect(await look()).toMatchObject({ ok: true, data: { table: { rows: 2000, columns: [{ name: 'year' }, { name: 'city' }, { name: 'n' }], note: expect.stringContaining('filter') } } });
    });
});
