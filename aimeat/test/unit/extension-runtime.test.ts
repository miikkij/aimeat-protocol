/**
 * @file extension-runtime.test.ts
 * @description The QuickJS sandbox runtime: results, limits, isolation and teardown.
 * @version-history
 *   2026-12-26 — A comment in a script never changes how it runs: after the function, with or without a
 *     semicolon of its own, and one above the function that names `export default`.
 *   2026-12-22 — A run whose WASM memory grows during a guest job tears down clean, and a guest promise
 *     is created while that memory grows.
 *   2026-12-14 — The never-settling run no longer races a real 5 s timer or bounds the elapsed time: it
 *     must reject with "timed out", and a run that never ends fails the test's own limit.
 *   2026-10-16 — A run that awaits a promise that never settles, and one kept waiting by slow host
 *     calls, end at the wall-clock deadline (QA audit S7-02).
 */
import { describe, it, expect, vi } from 'vitest';
import { executeExtensionAction, isEngineAbort, extensionWallClockMs } from '../../src/services/extension/runtime.js';
import type { ExtensionCtx, ExtensionLimits } from '../../src/services/extension/runtime.js';
import { newGuestPromise } from '../../src/services/extension/internal/host-bridge.js';
import { newQuickJSWASMModule } from 'quickjs-emscripten';

// ── Helpers ──────────────────────────────────────────────────

function makeCtx(overrides: Partial<ExtensionCtx> = {}): ExtensionCtx {
    // Versions are tracked here because the sandbox contract now carries them: `set` reports the
    // version it wrote, and `ifVersion` refuses a write against a stale one. A double that ignored
    // that would pass a compare-and-swap test that the real context would fail.
    const memoryStore = new Map<string, { value: unknown; version: number }>();

    return {
        memory: {
            async get(key: string) {
                return memoryStore.get(key)?.value ?? null;
            },
            async getVersioned(key: string) {
                const row = memoryStore.get(key);
                return row ? { value: row.value, version: row.version } : null;
            },
            async set(key: string, value: unknown, opts?: { ifVersion?: number }) {
                const row = memoryStore.get(key);
                if (opts?.ifVersion !== undefined) {
                    const current = row?.version ?? 0;
                    if (current !== opts.ifVersion) return { ok: false, version: row?.version ?? null };
                }
                const version = (row?.version ?? 0) + 1;
                memoryStore.set(key, { value, version });
                return { ok: true, version };
            },
            async search(_prefix: string, _opts?: Record<string, unknown>) {
                return [];
            },
            async delete(key: string) {
                return memoryStore.delete(key);
            },
        },
        wallet: {},
        consent: {},
        trust: {},
        caller: { gaii: 'test-agent#owner@test-node', owner: 'owner', roles: ['agent'] },
        config: {},
        log: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
        },
        ...overrides,
    };
}

function defaultLimits(overrides: Partial<ExtensionLimits> = {}): ExtensionLimits {
    return {
        memoryMb: 8,
        timeoutMs: 5000,
        maxApiCalls: 100,
        ...overrides,
    };
}

// ── Tests ────────────────────────────────────────────────────

describe('executeExtensionAction', () => {
    it('executes a simple action and returns result', async () => {
        const script = `export default async function(ctx, input) {
            return { greeting: 'Hello ' + input.name };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx(),
            { name: 'World' },
            defaultLimits(),
        );

        expect(result).toEqual({ greeting: 'Hello World' });
    });

    it('enforces timeout on infinite loops', async () => {
        const script = `export default async function(ctx, input) {
            while (true) {}
            return {};
        }`;

        await expect(
            executeExtensionAction(script, makeCtx(), {}, defaultLimits({ timeoutMs: 200 })),
        ).rejects.toThrow(/timed out|interrupted/i);
    });

    // QA audit S7-02: the CPU limit is an interrupt handler, which the engine calls only while guest
    // code runs. A script that awaits a promise that never settles ran for ever: the caller never got
    // an answer, and the scheduler's extension slot was never released.
    it('ends a run that awaits a promise that never settles, at the wall-clock deadline', async () => {
        const script = `export default async function(ctx, input) {
            await new Promise(() => {});
            return {};
        }`;
        // A run without the deadline never settles, and the test's own 20 s limit says so. It used to race
        // a real 5 s timer and bound the elapsed time, which measured the machine's load as well.
        await expect(
            executeExtensionAction(script, makeCtx(), {}, defaultLimits({ timeoutMs: 200, wallClockMs: 400 })),
        ).rejects.toThrow(/timed out/i);
    });

    it('ends a run whose host calls keep it waiting past the wall-clock deadline', async () => {
        const slow = makeCtx();
        slow.memory.get = () => new Promise(resolve => setTimeout(() => resolve(null), 300));
        const script = `export default async function(ctx, input) {
            for (let i = 0; i < 20; i++) await ctx.memory.get('k' + i);
            return { done: true };
        }`;
        await expect(
            executeExtensionAction(script, slow, {}, defaultLimits({ timeoutMs: 5000, wallClockMs: 700 })),
        ).rejects.toThrow(/timed out/i);
    });

    it('the default wall clock is twelve times the CPU limit, at least a minute', () => {
        expect(extensionWallClockMs({ timeoutMs: 5000 })).toBe(60_000);
        expect(extensionWallClockMs({ timeoutMs: 10_000 })).toBe(120_000);
        expect(extensionWallClockMs({ timeoutMs: 5000, wallClockMs: 900 })).toBe(900);
    });

    it('does not expose Node.js globals (process, require)', async () => {
        const script = `export default async function(ctx, input) {
            return {
                hasProcess: typeof process !== 'undefined',
                hasRequire: typeof require !== 'undefined',
                hasBuffer: typeof Buffer !== 'undefined',
            };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx(),
            {},
            defaultLimits(),
        );

        expect(result.hasProcess).toBe(false);
        expect(result.hasRequire).toBe(false);
        expect(result.hasBuffer).toBe(false);
    });

    it('supports ctx.memory API calls with data roundtrip', async () => {
        const script = `export default async function(ctx, input) {
            await ctx.memory.set('mykey', { value: 42 });
            const stored = await ctx.memory.get('mykey');
            return { stored };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx(),
            {},
            defaultLimits(),
        );

        expect(result.stored).toEqual({ value: 42 });
    });

    it('enforces API call limit', async () => {
        const script = `export default async function(ctx, input) {
            const results = [];
            for (let i = 0; i < 20; i++) {
                results.push(await ctx.memory.get('key-' + i));
            }
            return { count: results.length };
        }`;

        await expect(
            executeExtensionAction(
                script,
                makeCtx(),
                {},
                defaultLimits({ maxApiCalls: 5 }),
            ),
        ).rejects.toThrow(/API call limit/i);
    });

    it('provides caller info to the script', async () => {
        const script = `export default async function(ctx, input) {
            return {
                gaii: ctx.caller.gaii,
                owner: ctx.caller.owner,
                roles: ctx.caller.roles,
            };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx({
                caller: { gaii: 'bot#alice@node', owner: 'alice', roles: ['agent', 'operator'] },
            }),
            {},
            defaultLimits(),
        );

        expect(result.gaii).toBe('bot#alice@node');
        expect(result.owner).toBe('alice');
        expect(result.roles).toEqual(['agent', 'operator']);
    });

    it('provides config to the script', async () => {
        const script = `export default async function(ctx, input) {
            return { retryCount: ctx.config.retryCount };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx({ config: { retryCount: 3 } }),
            {},
            defaultLimits(),
        );

        expect(result.retryCount).toBe(3);
    });

    it('handles script that returns undefined gracefully', async () => {
        const script = `export default async function(ctx, input) {
            // no return
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx(),
            {},
            defaultLimits(),
        );

        expect(result).toEqual({});
    });

    it('propagates user script errors', async () => {
        const script = `export default async function(ctx, input) {
            throw new Error('Something broke');
        }`;

        await expect(
            executeExtensionAction(script, makeCtx(), {}, defaultLimits()),
        ).rejects.toThrow('Something broke');
    });

    // A script's own compare-and-swap loop, across the sandbox boundary: the version has to reach
    // the guest and the write's verdict has to come back. Before this, `set` resolved to null in the
    // guest, so a script could not tell a landed write from a lost one.
    it('a script can compare-and-swap through ctx.memory', async () => {
        const script = `export default async function(ctx, input) {
            const created = await ctx.memory.set('stock', { units: 1 }, { ifVersion: 0 });
            const read = await ctx.memory.getVersioned('stock');
            const won = await ctx.memory.set('stock', { units: 0 }, { ifVersion: read.version });
            const stale = await ctx.memory.set('stock', { units: 99 }, { ifVersion: read.version });
            const final = await ctx.memory.get('stock');
            return { created, read, won, stale, final };
        }`;

        const result = await executeExtensionAction(script, makeCtx(), {}, defaultLimits());

        expect(result.created).toEqual({ ok: true, version: 1 });
        expect(result.read).toEqual({ value: { units: 1 }, version: 1 });
        expect(result.won).toEqual({ ok: true, version: 2 });
        expect(result.stale.ok).toBe(false);
        // The refused write left the winner's value in place.
        expect(result.final).toEqual({ units: 0 });
    });

    it('supports ctx.memory.delete', async () => {
        const script = `export default async function(ctx, input) {
            await ctx.memory.set('tmp', 'value');
            const before = await ctx.memory.get('tmp');
            await ctx.memory.delete('tmp');
            const after = await ctx.memory.get('tmp');
            return { before, after };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx(),
            {},
            defaultLimits(),
        );

        expect(result.before).toBe('value');
        expect(result.after).toBeNull();
    });

    it('cleans up when a script rejects with other async host calls still in flight', async () => {
        // Mirrors a multi-feed fetcher: Promise.all over several ctx.memory/fetch
        // calls where one rejects fast while siblings are still pending. The early
        // rejection tears down the VM while in-flight deferred promises are still
        // live -- which previously tripped the QuickJS JS_FreeRuntime gc assertion.
        const script = `export default async function(ctx, input) {
            await Promise.all([
                ctx.memory.get('slow'),
                ctx.memory.get('boom'),
            ]);
            return { ok: true };
        }`;

        const ctx = makeCtx({
            memory: {
                async get(key: string) {
                    if (key === 'boom') throw new Error('boom failed');
                    if (key === 'slow') {
                        await new Promise((r) => setTimeout(r, 300));
                        return { v: key };
                    }
                    return null;
                },
                async set() {},
                async search() { return []; },
                async delete() { return false; },
                async getPublic() { return null; },
            },
        });

        await expect(
            executeExtensionAction(script, ctx, {}, defaultLimits()),
        ).rejects.toThrow(/boom failed/);
    });

    it('cleans up a fire-and-forget async host call the script never awaits', async () => {
        const script = `export default async function(ctx, input) {
            // start a slow call but return without awaiting it
            ctx.memory.get('slow');
            return { done: true };
        }`;

        const ctx = makeCtx({
            memory: {
                async get(key: string) {
                    if (key === 'slow') {
                        await new Promise((r) => setTimeout(r, 300));
                        return { v: key };
                    }
                    return null;
                },
                async set() {},
                async search() { return []; },
                async delete() { return false; },
                async getPublic() { return null; },
            },
        });

        const result = await executeExtensionAction(script, ctx, {}, defaultLimits());
        expect(result).toEqual({ done: true });
    });

    // A WASM module starts with 16 MB. Each script below needs more, so its memory grows while a guest
    // job runs; the teardown of such a run aborted in JS_FreeRuntime until 2026-12-22.
    it.each([
        ['keeps many objects', `await ctx.memory.get('x'); const a = []; for (let i = 0; i < 200000; i++) a.push({ v: i }); return { n: a.length };`, 200_000],
        ['reads a large answer', `const r = await ctx.memory.get('large'); return { n: r.length };`, 8_000_000],
    ])('tears down clean when a run %s and its WASM memory grows', async (_name, body, n) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const ctx = makeCtx();
            ctx.memory.get = async (key: string) => (key === 'large' ? 'x'.repeat(8_000_000) : null);
            const result = await executeExtensionAction(
                `export default async function(ctx) { ${body} }`, ctx, {}, defaultLimits({ memoryMb: 128 }),
            );
            expect(result).toEqual({ n });
            expect(warn.mock.calls.map(c => c.join(' ')).filter(l => l.includes('sandbox teardown failed'))).toEqual([]);
        } finally {
            warn.mockRestore();
        }
    });

    it('creates a guest promise also when the WASM memory grows at that moment', async () => {
        const QuickJS = await newQuickJSWASMModule();
        const runtime = QuickJS.newRuntime();
        const vm = runtime.newContext();
        // Fill most of the first 16 MB, then keep every promise, so promises alone cause the growth.
        vm.unwrapResult(vm.evalCode('globalThis.k = []; for (let i = 0; i < 60000; i++) k.push({ v: i }); 1')).dispose();
        const kept = [];
        for (let i = 0; i < 40_000; i++) kept.push(newGuestPromise(vm));
        for (const p of kept) p.dispose();
        vm.dispose();
        runtime.dispose();
    });

    it('recognizes an emscripten engine abort (the production crash string)', () => {
        const prod = 'Aborted(Assertion failed: list_empty(&rt->gc_obj_list), at: ../../vendor/quickjs/quickjs.c,2036,JS_FreeRuntime). Build with -sASSERTIONS for more info.';
        expect(isEngineAbort(new Error(prod))).toBe(true);
        expect(isEngineAbort(prod)).toBe(true);
        expect(isEngineAbort(new Error('boom failed'))).toBe(false);
        expect(isEngineAbort(new Error('API call limit exceeded'))).toBe(false);
    });

    it('keeps the engine healthy across error paths (no poisoning)', async () => {
        const failing = `export default async function() { throw new Error('kaboom'); }`;
        const ok = `export default async function() { return { ok: true }; }`;

        // A run that throws must not corrupt the shared engine for the next run.
        await expect(executeExtensionAction(failing, makeCtx(), {}, defaultLimits())).rejects.toThrow(/kaboom/);
        const after = await executeExtensionAction(ok, makeCtx(), {}, defaultLimits());
        expect(after).toEqual({ ok: true });
    });

    // The bridge used to read every argument with getString, so `undefined` crossed as the four
    // characters "undefined": a script that forgot `input.key` wrote a real file under that name and
    // returned normally, which a scheduled run records as a success (appdev pitfall
    // ext/sandbox-host-bridge-stringifies-every-argument, 2026-09-13).
    it('refuses an undefined argument instead of handing the host the string "undefined"', async () => {
        const seen: unknown[] = [];
        const script = `export default async function(ctx, input) {
            const r = await ctx.files.write(input.key, input.b64);
            return { ok: true, wrote: r };
        }`;
        const ctx = makeCtx({
            files: {
                async read() { return null; },
                async write(key: string, b64: string) {
                    seen.push([key, b64]);
                    return { key, gaii: 'owner@test-node', owner: 'owner@test-node', url: '', size: 1 };
                },
            },
        });

        await expect(executeExtensionAction(script, ctx, {}, defaultLimits()))
            .rejects.toThrow(/ctx\.files\.write: argument 1 is undefined/);
        expect(seen).toEqual([]);
    });

    it('refuses a null argument the same way, naming the call and the position', async () => {
        const keys: unknown[] = [];
        const script = `export default async function(ctx, input) {
            await ctx.memory.getPublic('ext:other', input.key);
            return { ok: true };
        }`;
        const base = makeCtx();
        const ctx = makeCtx({
            memory: { ...base.memory, async getPublic(ns: string, key: string) { keys.push([ns, key]); return null; } },
        });

        await expect(executeExtensionAction(script, ctx, { key: null }, defaultLimits()))
            .rejects.toThrow(/ctx\.memory\.getPublic: argument 2 is null/);
        expect(keys).toEqual([]);
    });

    it('refuses a missing string argument on the wrappers that used to coerce it with String()', async () => {
        const refs: unknown[] = [];
        const script = `export default async function(ctx, input) {
            await ctx.datapackage.open(input.ref);
            return { ok: true };
        }`;
        const noop = async () => null;
        const ctx = makeCtx({
            datapackage: {
                async open(ref: string) { refs.push(ref); return null; },
                publish: noop, validate: noop, inferSchema: noop, rows: noop, fail: async () => {},
            },
        });

        await expect(executeExtensionAction(script, ctx, {}, defaultLimits()))
            .rejects.toThrow(/ctx\.datapackage\.open: argument 1 is undefined/);
        expect(refs).toEqual([]);
    });

    it('still passes a number or a string through, and an omitted consume reason arrives empty', async () => {
        const calls: unknown[] = [];
        const script = `export default async function(ctx, input) {
            await ctx.memory.get(42);
            await ctx.memory.get('plain');
            await ctx.wallet.consume(3);
            return { ok: true };
        }`;
        const base = makeCtx();
        const ctx = makeCtx({
            memory: { ...base.memory, async get(key: string) { calls.push(['get', key]); return null; } },
            wallet: { async consume(amount: number, reason: string) { calls.push(['consume', amount, reason]); return { success: true }; } },
        });

        const result = await executeExtensionAction(script, ctx, {}, defaultLimits());
        expect(result).toEqual({ ok: true });
        expect(calls).toEqual([['get', '42'], ['get', 'plain'], ['consume', 3, '']]);
    });

    it('calls ctx.log methods', async () => {
        const logInfo = vi.fn();
        const logWarn = vi.fn();
        const logError = vi.fn();

        const script = `export default async function(ctx, input) {
            ctx.log.info('hello info', { key: 'val' });
            ctx.log.warn('hello warn');
            ctx.log.error('hello error');
            return { logged: true };
        }`;

        const result = await executeExtensionAction(
            script,
            makeCtx({
                log: { info: logInfo, warn: logWarn, error: logError },
            }),
            {},
            defaultLimits(),
        );

        expect(result.logged).toBe(true);
        expect(logInfo).toHaveBeenCalledWith('hello info', { key: 'val' });
        expect(logWarn).toHaveBeenCalledWith('hello warn', undefined);
        expect(logError).toHaveBeenCalledWith('hello error', undefined);
    });
});

// The node adds a statement end after the author's script and rewrites its `export default`. Until
// 2026-12-26 both read a comment as code: a last line in a comment took the semicolon in, and the run
// failed with "not a function"; a comment that named `export default` was rewritten in its place.
describe('a comment in an extension script does not change how it runs', () => {
    const FN = 'export default async function(ctx, input) { return { got: input.n }; }';
    const cases: [string, string][] = [
        ['a line comment after the function', `${FN} // the end`],
        ['a line comment on a line of its own at the end', `${FN}\n// the end`],
        ['a line comment that ends in a semicolon', `${FN} // done;`],
        ['a commented-out statement at the end', `${FN}\n// module.exports = handler;\n`],
        ['a block comment at the end', `${FN} /* the end; */`],
        ['an arrow function with a comment after it', 'export default async (ctx, input) => ({ got: input.n }) // the end'],
        ['a line comment above that names export default', `// The export default function answers n.\n${FN}`],
        ['a block comment above that names export default', `/**\n * One export default per file.\n */\n${FN}`],
        ['Windows line ends', `// One export default per file.\r\n${FN}\r\n// the end\r\n`],
        ['a helper and the export on one line', `const one = 1; ${FN}`],
        ['a string with // before the export on its line', `const url = 'https://example.test'; ${FN}`],
        ['a string that names export default', `const text = "write export default once";\n${FN}`],
        ['a template that names export default', `const text = \`write\n export default once\`;\n${FN}`],
        ['a regular expression with a quote before the export on its line', `const quote = /'/g; ${FN}`],
        ['a block comment before the export on its line', `/* n */ ${FN}`],
    ];
    it.each(cases)('%s', async (_name, script) => {
        expect(await executeExtensionAction(script, makeCtx(), { n: 7 }, defaultLimits())).toEqual({ got: 7 });
    });
});
