/**
 * @file test/unit/table-file-cells.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small file with a wide heading row and short rows becomes a table many times its own
 *   size, so the cells of a table have a limit too; a file whose rows are as wide as its headings never
 *   reaches it. Headings that repeat are numbered in one pass. The reads of one account wait for each
 *   other, and another account's read goes before them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/table-file-cells.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { describe, expect, it } from 'vitest';
import { headerNames } from '../../src/services/table-file/columns.js';
import { tableFileLimits, type TableAsk, type TableFileLimits } from '../../src/services/table-file/contract.js';
import { MAX_WAITING_PER_ACCOUNT, readTable } from '../../src/services/table-file/read-bounded.js';
import { readTableFile } from '../../src/services/table-file/internal/reader.js';
import { tableRefusal } from '../../src/services/dataproduct/internal/sources-io.js';
import { TableFileError } from '../../src/services/table-file/contract.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const LIMITS = tableFileLimits(undefined);
/** The limits of a node whose largest table file is about 100 kB, so that the test itself stays small. */
const SMALL: TableFileLimits = { ...LIMITS, maxCells: 50_000 };
const read = (text: string, limits: TableFileLimits, ask: Partial<TableAsk> = {}) => readTableFile(Buffer.from(text), { kind: 'csv', ...ask }, limits);

const heading = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join(',');

describe('the cells of a table', () => {
    it('have a limit that follows the largest file: one cell for each byte', () => {
        expect(LIMITS.maxCells).toBe(LIMITS.maxBytes);
        expect(tableFileLimits({ tableFileMaxMb: 200 }).maxCells).toBe(200 * 1024 * 1024);
    });

    it('of a CSV within the largest size always fit when its rows are as wide as its headings, most of them empty', async () => {
        // Answers to two of the questions, and only separators for the rest: about one byte for each cell.
        const small = tableFileLimits({ tableFileMaxMb: 1 });
        for (const width of [40, 1200]) {
            const row = `1,5${','.repeat(width - 2)}\n`;
            const rows = Math.floor((small.maxBytes - 10_000) / row.length);
            const text = `${heading(width)}\n${row.repeat(rows)}`;
            expect(text.length).toBeLessThanOrEqual(small.maxBytes);
            expect((await read(text, small)).rows).toHaveLength(rows);
        }
    });

    it('that the file leaves out are limited to half in a table of more than 1000 columns', async () => {
        const rows = (width: number, n: number) => read(`${heading(width)}\n${'x\n'.repeat(n)}`, { ...LIMITS, maxCells: 100_000 });
        await expect(rows(1200, 45)).rejects.toMatchObject({ code: 'TABLE_TOO_LARGE', details: { max_cells: 50_000 }, message: expect.stringMatching(/50 000 empty cells/) });
        expect((await rows(1200, 40)).rows).toHaveLength(40);
        expect((await rows(900, 100)).rows).toHaveLength(100);
    });

    it('are counted with the empty ones at the end of a short row, and the table is refused whole', async () => {
        // 9 kB of text that is a table of a million cells.
        const text = `${heading(1000)}\n${'x\n'.repeat(1000)}`;
        expect(text.length).toBeLessThan(10_000);
        await expect(read(text, SMALL)).rejects.toMatchObject({ code: 'TABLE_TOO_LARGE', details: { max_cells: 50_000 } });
        const list = JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ [`k${i}`]: 1 })));
        await expect(read(list, SMALL, { kind: 'json' })).rejects.toMatchObject({ code: 'TABLE_TOO_LARGE' });
    });

    it('of a full table fit, and so do the columns that are asked of a wide one', async () => {
        const full = `${heading(10)}\n${`${'1,'.repeat(9)}1\n`.repeat(4999)}`;
        expect((await read(full, { ...LIMITS, maxCells: full.length })).rows).toHaveLength(4999);
        const wide = `${heading(1000)}\n${'x\n'.repeat(1000)}`;
        const part = await read(wide, SMALL, { columns: ['c0', 'c7'] });
        expect([part.columns, part.rows.length]).toEqual([['c0', 'c7'], 1000]);
    });

    it('say in the refusal how to take a part', async () => {
        const text = `${heading(1000)}\n${'x\n'.repeat(1000)}`;
        const err = await read(text, SMALL, { explain: true }).catch(e => e as TableFileError);
        const told = tableRefusal({ id: 'A' } as never, err as TableFileError);
        expect(told.message).toMatch(/50 000 cells/);
        expect(told.message).toMatch(/columns/);
    });
});

describe('headings that repeat', () => {
    it('get the names they had, in one pass over them', () => {
        expect(headerNames(['a', 'a_2', 'a', 'a', '', null, 'a_2'])).toEqual(['a', 'a_2', 'a_3', 'a_4', 'column_5', 'column_6', 'a_2_2']);
        const t = threadCpuMs();
        const names = headerNames(Array.from({ length: 40_000 }, () => 'x'));
        expect(new Set(names).size).toBe(40_000);
        expect(names[39_999]).toBe('x_40000');
        expect(threadCpuMs() - t).toBeLessThan(3000);
    });
});

describe('the wait for a reader', () => {
    it('is in turns between accounts, and one account keeps a limited number of files waiting', async () => {
        const order: string[] = [];
        const one = (account: string) => readTable(Buffer.from('a,b\n1,2\n'), { kind: 'csv' }, LIMITS, { account }).then(
            () => { order.push(account); }, (e: TableFileError) => { order.push(e.code); throw e; });
        const alice = Array.from({ length: MAX_WAITING_PER_ACCOUNT + 4 }, () => one('alice@n').catch(e => (e as TableFileError)));
        const bob = one('bob@n');
        const ended = (await Promise.all(alice)).filter(e => e instanceof TableFileError);
        await bob;
        // Two of alice's run at once; past the ones that wait, a read is refused at once.
        expect(ended).toHaveLength(2);
        expect(ended[0]).toMatchObject({ code: 'READER_BUSY' });
        expect(tableRefusal({ id: 'A' } as never, ended[0] as TableFileError)).toMatchObject({ code: 'READER_BUSY', status: 503 });
        const reads = order.filter(o => o !== 'READER_BUSY');
        expect(reads.indexOf('bob@n')).toBeLessThan(5);
        expect(reads).toHaveLength(MAX_WAITING_PER_ACCOUNT + 3);
    }, 60_000);
});
