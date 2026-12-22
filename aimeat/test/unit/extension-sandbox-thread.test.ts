/**
 * @file extension-sandbox-thread.test.ts
 * @description An extension run in a thread of its own: the time limit ends the run also inside a
 *   built-in call the engine cannot interrupt, and the node goes on working meanwhile.
 *
 *   The scripts below run for far longer than the limit when nothing ends them. Before 2026-12-22 the
 *   sandbox ran in the node's own thread: each of these held the event loop, and the file did not end.
 * @version-history
 *   2026-12-22 — Initial.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, vi } from 'vitest';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import type { ExtensionCtx, ExtensionLimits } from '../../src/services/extension/runtime.js';

const LIMITS: ExtensionLimits = { memoryMb: 64, timeoutMs: 400, maxApiCalls: 50 };

function makeCtx(overrides: Partial<ExtensionCtx> = {}): ExtensionCtx {
    return {
        memory: {
            get: async () => null, getVersioned: async () => null, set: async () => ({ ok: true, version: 1 }),
            search: async () => [], delete: async () => true, getPublic: async () => null,
        },
        wallet: {}, consent: {}, trust: {},
        caller: { gaii: 'test-agent#owner@test-node', owner: 'owner', roles: ['agent'] },
        config: {},
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        fetch: vi.fn(),
        ...overrides,
    } as unknown as ExtensionCtx;
}

const LONG_CALLS: Array<[string, string]> = [
    ['a loop of JSON.stringify calls', `
        const rows = []; for (let i = 0; i < 30000; i++) rows.push({ i, name: 'row ' + i });
        let n = 0; for (let i = 0; i < 100000; i++) n += JSON.stringify(rows).length;
        return { n };`],
    ['one text search', `
        const hay = 'a'.repeat(4000000); const needle = 'a'.repeat(2000000) + 'b';
        return { at: hay.indexOf(needle) };`],
    ['a loop of sorts', `
        const list = []; for (let i = 0; i < 100000; i++) list.push((i * 7919) % 100003);
        for (let i = 0; i < 100000; i++) list.slice().sort();
        return {};`],
];

describe('an extension run past its time limit', () => {
    it.each(LONG_CALLS)('ends inside %s, and the node keeps working', async (_name, body) => {
        let ticks = 0;
        const timer = setInterval(() => { ticks++; }, 20);
        try {
            await expect(executeExtensionAction(`export default async () => {${body}}`, makeCtx(), {}, LIMITS))
                .rejects.toThrow(/^Script execution timed out|interrupted/);
        } finally {
            clearInterval(timer);
        }
        // The run takes 400 ms at the very least, so a free event loop ticks many times in it.
        expect(ticks).toBeGreaterThan(5);
    }, 30_000);

    it('leaves the next run untouched', async () => {
        await expect(executeExtensionAction(`export default async () => {${LONG_CALLS[1][1]}}`, makeCtx(), {}, LIMITS)).rejects.toThrow();
        expect(await executeExtensionAction('export default async (ctx, input) => ({ sum: input.a + 1 })', makeCtx(), { a: 1 }, LIMITS)).toEqual({ sum: 2 });
    }, 30_000);

    it('aborts the host calls the run still has in progress', async () => {
        let aborted = false;
        const ctx = makeCtx({
            fetch: vi.fn((_url: string, _opts: unknown, host?: { signal?: AbortSignal }) => new Promise((_, reject) => {
                host!.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
            })) as unknown as ExtensionCtx['fetch'],
        });
        await expect(executeExtensionAction(`export default async (ctx) => {
            ctx.fetch('https://slow.example/').catch(() => {});
            await ctx.memory.get('k'); // the fetch leaves the thread before the long call starts
            ${LONG_CALLS[1][1]}
        }`, ctx, {}, LIMITS)).rejects.toThrow();
        expect(aborted).toBe(true);
    }, 30_000);

    it('does not end a run that waits for a host call past the limit', async () => {
        const ctx = makeCtx();
        ctx.memory.get = async () => { await new Promise(r => setTimeout(r, 3500)); return 'late'; };
        const result = await executeExtensionAction(
            `export default async (ctx) => ({ value: await ctx.memory.get('k') })`, ctx, {}, LIMITS);
        expect(result).toEqual({ value: 'late' });
    }, 30_000);

    it('ends the thread at once when the caller aborts inside a long call', async () => {
        const caller = new AbortController();
        setTimeout(() => caller.abort(), 300);
        await expect(executeExtensionAction(`export default async () => {${LONG_CALLS[1][1]}}`, makeCtx(), {},
            { ...LIMITS, timeoutMs: 60_000 }, { signal: caller.signal })).rejects.toThrow('Extension run aborted');
    }, 30_000);
});

describe('an extension run in its own thread', () => {
    it('gives the script a catchable error on deep recursion, after a host call too', async () => {
        const result = await executeExtensionAction(`export default async (ctx) => {
            await ctx.memory.get('k');
            const down = (n) => 1 + down(n + 1);
            try { down(0); return { caught: null }; } catch (e) { return { caught: e.name }; }
        }`, makeCtx(), {}, { ...LIMITS, timeoutMs: 5000 });
        expect(result).toEqual({ caught: 'InternalError' });
    }, 30_000);

    it('runs the host functions and the log in the async context of the caller', async () => {
        const store = new AsyncLocalStorage<string>();
        const seen: Array<string | undefined> = [];
        const ctx = makeCtx();
        ctx.memory.get = async () => { seen.push(store.getStore()); return null; };
        ctx.log.info = () => { seen.push(store.getStore()); };
        const script = `export default async (ctx) => { await ctx.memory.get('k'); ctx.log.info('line'); return {}; }`;
        await Promise.all(['alice', 'bob'].map(who => store.run(who, () => executeExtensionAction(script, ctx, {}, LIMITS))));
        expect(seen.sort()).toEqual(['alice', 'alice', 'bob', 'bob']);
    }, 30_000);

    it('starts every run clean, also in a thread an earlier run used', async () => {
        const script = `const before = typeof globalThis.left;
            globalThis.left = 'mine'; Array.prototype.left = 'mine';
            export default async (ctx, input) => { if (input.fail) throw new Error('own error'); return { before, inherited: typeof [].left }; }`;
        const clean = { before: 'undefined', inherited: 'string' };
        expect(await executeExtensionAction(script, makeCtx(), {}, LIMITS)).toEqual(clean);
        await expect(executeExtensionAction(script, makeCtx(), { fail: true }, LIMITS)).rejects.toThrow('own error');
        expect(await executeExtensionAction(script, makeCtx(), {}, LIMITS)).toEqual(clean);
        expect(await executeExtensionAction('export default async () => ({ inherited: typeof [].left })', makeCtx(), {}, LIMITS))
            .toEqual({ inherited: 'undefined' });
    }, 30_000);

    it('keeps runs that start together apart', async () => {
        const results = await Promise.all(Array.from({ length: 8 }, (_, i) => executeExtensionAction(
            `globalThis.mine = (globalThis.mine || 0) + 1;
             export default async (ctx, input) => { await ctx.memory.get('k'); return { i: input.i, mine: globalThis.mine }; }`,
            makeCtx(), { i }, { ...LIMITS, timeoutMs: 5000 })));
        expect(results).toEqual(Array.from({ length: 8 }, (_, i) => ({ i, mine: 1 })));
    }, 30_000);
});
