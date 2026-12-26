/**
 * @file test/unit/extension-run-host-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one extension run may hold on the host through the bridge (security review
 *   portion 26, fix agent FY1).
 *
 *   F-54b5ef2397: a script started its ctx.files.write calls together with one large string, and the
 *   bridge copied the string out of the sandbox for every call at once. The calls now pass one byte
 *   gate per run: they run a few at a time and none is refused.
 *   F-72efb1473b: ctx.buy and ctx.ai.fn receive the run's signal, as ctx.fetch does, so the work they
 *   start ends when the run is aborted or times out, and a call in progress stops holding the sandbox.
 *   F-ecca487478 / F-0f35dec821: ctx.log lines of one run are counted and their size is capped; past
 *   the count the run goes on and one line says the rest were dropped.
 *
 *   Uses kept: every write answers; a buy and an AI function call that finish in time answer as
 *   before; a short log line reaches the logger unchanged, with its data.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-run-host-bounds.test.ts
 * @version-history
 *   2026-12-22 — The abort comes once the host call it stops has started: a run starts in a thread, which
 *     takes longer than the fixed wait before it.
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect, vi } from 'vitest';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import type { ExtensionCtx, ExtensionLimits } from '../../src/services/extension/runtime.js';
import { EXT_HOST_INFLIGHT_CHARS } from '../../src/services/extension/internal/host-byte-gate.js';

function makeCtx(overrides: Partial<ExtensionCtx> = {}): ExtensionCtx {
    return {
        memory: {
            get: async () => null, getVersioned: async () => null,
            set: async () => ({ ok: true, version: 1 }), search: async () => [], delete: async () => true,
            getPublic: async () => null,
        },
        fetch: async () => ({ status: 200, ok: true, text: '', headers: {} }),
        wallet: {}, consent: {}, trust: {},
        caller: { gaii: 'alice@test-node', owner: 'alice', roles: ['owner'] },
        config: {},
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        ...overrides,
    } as ExtensionCtx;
}

const limits = (o: Partial<ExtensionLimits> = {}): ExtensionLimits => ({ memoryMb: 32, timeoutMs: 20_000, maxApiCalls: 500, ...o });

describe('ctx.files.write calls started together', () => {
    it('hold a bounded number of argument copies at once, and every write answers', async () => {
        let now = 0, most = 0, chars = 0, mostChars = 0;
        const ctx = makeCtx({
            files: {
                read: async () => null,
                write: async (key: string, b64: string) => {
                    now++; most = Math.max(most, now);
                    chars += b64.length; mostChars = Math.max(mostChars, chars);
                    try {
                        await new Promise(r => setTimeout(r, 15));
                        return { key, gaii: 'alice@test-node', owner: 'alice@test-node', url: 'u', size: 1 };
                    } finally { now--; chars -= b64.length; }
                },
            },
        });
        // One 4 M-character string, written forty times without awaiting: the guest holds it once.
        const script = `export default async function(ctx) {
            const big = 'QUFB'.repeat(1024 * 1024);
            const all = [];
            for (let i = 0; i < 40; i++) all.push(ctx.files.write('f' + i, big));
            const done = await Promise.all(all);
            return { written: done.length };
        }`;
        const out = await executeExtensionAction(script, ctx, {}, limits());
        expect(out).toEqual({ written: 40 });
        // A write weighs twice its argument, so 4 M characters weigh 8 M of the run's budget.
        expect(most).toBeLessThanOrEqual(Math.floor(EXT_HOST_INFLIGHT_CHARS / (8 * 1024 * 1024)));
        expect(mostChars).toBeLessThanOrEqual(EXT_HOST_INFLIGHT_CHARS / 2);
    }, 60_000);

    it('a single write larger than the budget still runs (it runs alone)', async () => {
        let seen = 0;
        const ctx = makeCtx({
            files: {
                read: async () => null,
                write: async (key: string, b64: string) => { seen = b64.length; return { key, gaii: 'g', owner: 'g', url: 'u', size: 1 }; },
            },
        });
        const script = `export default async function(ctx) {
            await ctx.files.write('one', 'QUFB'.repeat(9 * 1024 * 1024));
            return { ok: true };
        }`;
        // 36 M characters weigh 72 M, past the 64 M budget: alone in flight, it is admitted.
        expect(await executeExtensionAction(script, ctx, {}, limits({ memoryMb: 128 }))).toEqual({ ok: true });
        expect(seen).toBe(36 * 1024 * 1024);
    }, 60_000);
});

describe('ctx.buy and ctx.ai.fn end with the run', () => {
    it('the nested run each one starts ends when the run that waits for it is aborted', async () => {
        // A seller run (ctx.buy) and an extension body (ctx.ai.fn) that never finish on their own.
        const forever = `export default async function() { await new Promise(() => {}); return {}; }`;
        const nested: Record<string, Promise<unknown>> = {};
        const caller = new AbortController();
        const startNested = (name: string) => {
            nested[name] = executeExtensionAction(forever, makeCtx(), {}, limits()).catch((e: Error) => e.message);
            if (Object.keys(nested).length === 2) setTimeout(() => caller.abort(), 200);
            return nested[name];
        };
        const ctx = makeCtx({
            buy: async () => { await startNested('buy'); return { ok: false, code: 'X' }; },
            ai: {
                start: async () => ({ ok: true as const, job_id: 'j', queue_position: 0 }),
                result: async () => ({ ok: false as const, code: 'X', message: 'x' }),
                fn: async () => { await startNested('fn'); return { ok: false as const, code: 'X', message: 'x' }; },
            },
        } as Partial<ExtensionCtx>);
        const script = `export default async function(ctx) {
            await Promise.all([ctx.buy('bob/app', 'tool', {}), ctx.ai.fn('aifn:bob/f', {})]);
            return { never: true };
        }`;
        await expect(executeExtensionAction(script, ctx, {}, limits(), { signal: caller.signal })).rejects.toThrow('Extension run aborted');
        // Without the run's stop, each nested run went on to its own wall-clock deadline (a minute).
        const ended = await Promise.race([
            Promise.all([nested.buy, nested.fn]),
            new Promise(r => setTimeout(() => r('still running'), 3000)),
        ]);
        expect(ended).toEqual(['Extension run aborted', 'Extension run aborted']);
    }, 30_000);

    it('a run a plain host call starts does not inherit the stop (a background job keeps its own clock)', async () => {
        let later: Promise<unknown> | null = null;
        const caller = new AbortController();
        const ctx = makeCtx({
            memory: { ...makeCtx().memory, get: async () => {
                later = new Promise(r => setTimeout(r, 300)).then(() => executeExtensionAction(
                    `export default async function() { return { ran: true }; }`, makeCtx(), {}, limits()));
                setTimeout(() => caller.abort(), 100);
                return null;
            } },
        });
        const run = executeExtensionAction(`export default async function(ctx) { await ctx.memory.get('k'); await new Promise(() => {}); }`,
            ctx, {}, limits(), { signal: caller.signal });
        await expect(run).rejects.toThrow('Extension run aborted');
        expect(await later).toEqual({ ran: true });
    }, 30_000);

    it('a buy and an AI function call that answer in time answer as before', async () => {
        const ctx = makeCtx({
            buy: async () => ({ ok: true, result: { n: 1 }, charged: 0 }),
            ai: {
                start: async () => ({ ok: true as const, job_id: 'j', queue_position: 0 }),
                result: async () => ({ ok: false as const, code: 'X', message: 'x' }),
                fn: async () => ({ ok: true as const, output: { y: 2 }, function: 'f', version: '1', model: 'm', cached: false, cost_usd: 0 }),
            },
        } as Partial<ExtensionCtx>);
        const script = `export default async function(ctx) {
            const b = await ctx.buy('bob/app', 'tool', {});
            const f = await ctx.ai.fn('aifn:bob/f', { x: 1 });
            return { b: b.result.n, f: f.output.y };
        }`;
        expect(await executeExtensionAction(script, ctx, {}, limits())).toEqual({ b: 1, f: 2 });
    });
});

describe('ctx.log of one run', () => {
    it('is counted and capped: a flood reaches the logger as a bounded number of short lines', async () => {
        const info = vi.fn(), warn = vi.fn();
        const ctx = makeCtx({ log: { info, warn, error: vi.fn() } });
        const script = `export default async function(ctx) {
            const line = 'x'.repeat(100000);
            for (let i = 0; i < 2000; i++) ctx.log.info(line, { pad: line });
            return { done: true };
        }`;
        expect(await executeExtensionAction(script, ctx, {}, limits())).toEqual({ done: true });
        const lines = [...info.mock.calls, ...warn.mock.calls];
        expect(lines.length).toBeLessThanOrEqual(limits().maxApiCalls + 1);
        for (const [msg, data] of lines) {
            expect(String(msg).length).toBeLessThanOrEqual(2100);
            expect(JSON.stringify(data ?? null).length).toBeLessThanOrEqual(4200);
        }
        expect(warn.mock.calls.some(([m]) => String(m).includes('dropped'))).toBe(true);
    }, 30_000);

    it('a short line with data reaches the logger as it was', async () => {
        const info = vi.fn();
        const ctx = makeCtx({ log: { info, warn: vi.fn(), error: vi.fn() } });
        const script = `export default async function(ctx) { ctx.log.info('hello', { n: 1 }); return {}; }`;
        await executeExtensionAction(script, ctx, {}, limits());
        expect(info).toHaveBeenCalledWith('hello', { n: 1 });
    });
});
