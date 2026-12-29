/**
 * @file test/unit/datastore-page-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a page of a datastore on the web may cost this process (dataproduct/datastore.ts,
 *   table-file/read-bounded.ts): a large page is parsed in the contained reader and never here, a page
 *   with more rows than were asked for is refused, and a table read page by page ends by its own page
 *   count and by one time limit. The tables these limits are not for are read whole as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datastore-page-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let asked = 0;
let answer: (url: URL) => Response = () => new Response('gone', { status: 404 });
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => { asked++; return answer(new URL(String(url))); },
}));
const { fetchTableFile } = await import('../../src/services/dataproduct/source-url.js');
const { surveyDatastore } = await import('../../src/services/dataproduct/datastore.js');

const STORE = 'https://data.example.org/api/3/action/datastore_search?resource_id=r1';
const MB = 1024 * 1024;
/** The largest text this process parses itself, with room: a page above it goes to the contained reader. */
const PARSED_HERE = MB;

const pageOf = (records: unknown[], total: number | null) => new Response(JSON.stringify({ result: { ...(total === null ? {} : { total }), records, fields: [{ id: '_id', type: 'int' }, { id: 'n', type: 'int4' }, { id: 'text', type: 'text' }] } }));
const row = (i: number) => ({ _id: i + 1, n: i, text: `Row number ${i} of the table` });

let longest = 0;
beforeEach(() => {
    asked = 0; longest = 0;
    const parse = JSON.parse;
    vi.spyOn(JSON, 'parse').mockImplementation((text: string, ...rest: unknown[]) => {
        longest = Math.max(longest, String(text).length);
        return (parse as (...a: unknown[]) => unknown)(text, ...rest) as never;
    });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a page of a datastore', () => {
    it('of several million empty rows is refused, and is not parsed in this process', async () => {
        const body = Buffer.from(`{"result":{"total":3000000,"records":[${'{},'.repeat(2_999_999)}{}]}}`);
        answer = () => new Response(new Uint8Array(body));
        await expect(fetchTableFile(STORE, 50 * MB)).rejects.toMatchObject({ code: 'NOT_A_TABLE', message: expect.stringContaining('3 000 000 rows') });
        expect(longest).toBeLessThan(PARSED_HERE);
        expect(asked).toBe(1);
    }, 60_000);

    it('that is small and has more rows than were asked for is refused too', async () => {
        answer = () => pageOf(Array.from({ length: 600 }, () => ({})), 600);
        await expect(surveyDatastore(STORE)).rejects.toMatchObject({ code: 'NOT_A_TABLE' });
    });

    it('whose numbers are longer when they are written out is held to the limit by what is written', async () => {
        // 1e20 is four characters in the answer and 21 in the rows.
        const body = `{"result":{"total":20000,"records":[${Array.from({ length: 20_000 }, () => '{"n":[1e20,1e20,1e20,1e20,1e20,1e20,1e20,1e20]}').join(',')}]}}`;
        answer = () => new Response(body);
        await expect(fetchTableFile(STORE, MB)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE', details: { rows: 20_000 } });
    }, 60_000);

    it('of a real table is read whole over several pages, without the publisher\'s row number', async () => {
        const n = 70_000;
        answer = u => {
            const from = Number(u.searchParams.get('offset') ?? 0);
            return pageOf(Array.from({ length: Math.min(n - from, Number(u.searchParams.get('limit'))) }, (_, i) => row(from + i)), n);
        };
        const got = await fetchTableFile(STORE, 50 * MB);
        expect(asked).toBe(3);
        expect(longest).toBeLessThan(PARSED_HERE);
        const rows = JSON.parse(got.bytes.toString()) as Array<Record<string, unknown>>;
        expect(rows).toHaveLength(n);
        expect([rows[0], rows[31_999], rows[32_000], rows[69_999]]).toEqual([0, 31_999, 32_000, 69_999].map(i => ({ n: i, text: `Row number ${i} of the table` })));
    }, 60_000);

    it('is surveyed as before when its rows are long', async () => {
        const long = 'x'.repeat(2000);
        answer = () => pageOf(Array.from({ length: 500 }, (_, i) => ({ _id: i, n: i, text: i ? long : 'Yhteensä' })), 90_000);
        expect(await surveyDatastore(STORE)).toMatchObject({
            rows: 90_000, columns: [{ name: 'n', type: 'integer', examples: expect.arrayContaining(['0', '11']) }, { name: 'text', type: 'string', examples: ['Yhteensä', long], totals: ['Yhteensä'] }],
            sample: [{ n: '0', text: 'Yhteensä' }, { n: '1' }, { n: '2' }],
        });
        expect(longest).toBeLessThan(PARSED_HERE);
    }, 60_000);
});

describe('a datastore read page by page', () => {
    it('is stopped after a few pages when its number of rows grows with each of them', async () => {
        answer = u => { const from = Number(u.searchParams.get('offset') ?? 0); return from > 200 ? pageOf([], from) : pageOf([row(from)], from + 2); };
        await expect(fetchTableFile(STORE, MB)).rejects.toMatchObject({ code: 'SOURCE_UNREACHABLE', message: expect.stringContaining('pages') });
        expect(asked).toBeLessThan(10);
    });

    it('is stopped when it has taken longer than one table may, with words that say so', async () => {
        let clock = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => clock);
        answer = u => { const from = Number(u.searchParams.get('offset') ?? 0); clock += 50_000; return from > 200 ? pageOf([], 400) : pageOf([row(from)], 400); };
        await expect(fetchTableFile(STORE, MB)).rejects.toMatchObject({ code: 'SOURCE_UNREACHABLE', message: expect.stringContaining('10 minutes') });
        expect(asked).toBeLessThanOrEqual(12);
    });

    it('is read to its end when its publisher adds rows meanwhile, or hands out fewer in a later page', async () => {
        let n = 2500;
        answer = u => {
            const from = Number(u.searchParams.get('offset') ?? 0);
            const page = Array.from({ length: Math.min(n - from, from === 1000 ? 400 : 1000) }, (_, i) => row(from + i));
            const said = pageOf(page, n);
            n += 7;
            return said;
        };
        const got = await fetchTableFile(STORE, MB);
        const rows = JSON.parse(got.bytes.toString()) as Array<{ n: number }>;
        expect(rows.length).toBeGreaterThanOrEqual(2500);
        expect(rows.map(r => r.n)).toEqual(rows.map((_, i) => i));
    });
});
