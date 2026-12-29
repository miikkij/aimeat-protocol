/**
 * @file test/unit/sdk-live-keyprefix-signature.test.ts
 * @description AIMEAT.live.subscribe's keyPrefix gate sees a record written again in place (appdev
 *   pitfall realtime/live-keyprefix-misses-in-place-updates). The gate compared the key count under the
 *   prefix, which moves when a key is added or removed and never when an agent appends to a per-period
 *   record, so the open page did not follow. It now asks GET /v1/memory?count=true&newest=true and
 *   compares the count and the newest updated_at together. A node that answers the count alone keeps
 *   the gate as it was.
 *
 *   The same harness as sdk-live-gate-trailing.test.ts: a fresh copy of the lib per test, a fake
 *   EventSource and session, fake timers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-live-keyprefix-signature.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (aimeat-live 1.4.0).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let sources: Array<{ onmessage?: (e: { data: string }) => void; close: () => void }>;
/** What each probe answers, in order; the last one repeats. */
let answers: Array<Record<string, unknown>>;
let probes: string[];
const realBroadcastChannel = (globalThis as any).BroadcastChannel;

beforeEach(() => {
    (globalThis as any).BroadcastChannel = undefined;
    vi.useFakeTimers();
    vi.resetModules();
    sources = [];
    answers = [];
    probes = [];
    const g = globalThis as any;
    const session = {
        fetch: async (path: string) => {
            if (path === '/v1/events/ticket') return { ok: true, data: { ticket: 't' } };
            if (path.startsWith('/v1/memory?')) {
                const data = answers[Math.min(probes.length, answers.length - 1)];
                probes.push(path);
                return { ok: true, data };
            }
            return { ok: false };
        },
    };
    g.EventSource = class {
        onmessage?: (e: { data: string }) => void;
        constructor() { sources.push(this as any); }
        close() {}
    };
    g.document = { hidden: false, addEventListener() {}, querySelector: () => null };
    g.location = new URL('https://node.example/app/');
    g.CustomEvent = g.CustomEvent ?? class { type: string; detail: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } };
    g.window = { AIMEAT: { auth: { getSession: () => session } }, addEventListener() {}, dispatchEvent() {} };
});

afterEach(() => {
    vi.useRealTimers();
    (globalThis as any).BroadcastChannel = realBroadcastChannel;
});

async function subscribed(fn: () => void) {
    await import(new URL('../../src/static/sdk-libs/live/index.js', import.meta.url).href);
    (globalThis as any).window.AIMEAT.live.subscribe(['memory'], fn, { keyPrefix: 'month.', ownerScope: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sources.length, 'no EventSource was opened').toBeGreaterThan(0);
    return sources[sources.length - 1];
}

/** One change frame, then the lib's own one-second wait. */
async function change(src: { onmessage?: (e: { data: string }) => void }) {
    src.onmessage!({ data: JSON.stringify({ domains: ['memory'] }) });
    await vi.advanceTimersByTimeAsync(1000);
}

describe('keyPrefix: the count and the newest change', () => {
    it('fires when a record under the prefix was written again in place (same count, newer updated_at)', async () => {
        const fn = vi.fn();
        const src = await subscribed(fn);
        answers = [
            { count: 3, newest_updated_at: '2026-12-29T10:00:00.000Z' },
            { count: 3, newest_updated_at: '2026-12-29T10:05:00.000Z' },
        ];
        await change(src);                         // the first event records the baseline
        expect(fn).not.toHaveBeenCalled();
        await change(src);                         // an agent appended to the month's record
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('asks the node for the newest change with the count, for the prefix and the owner scope', async () => {
        const src = await subscribed(vi.fn());
        answers = [{ count: 1, newest_updated_at: '2026-12-29T10:00:00.000Z' }];
        await change(src);
        expect(probes[0]).toBe('/v1/memory?count=true&newest=true&prefix=month.&owner_scope=true');
    });

    it('stays quiet when neither the count nor the newest change moved', async () => {
        const fn = vi.fn();
        const src = await subscribed(fn);
        answers = [{ count: 3, newest_updated_at: '2026-12-29T10:00:00.000Z' }];
        await change(src);
        await change(src);
        await change(src);
        expect(fn).not.toHaveBeenCalled();
    });

    it('still fires on a new key, as before', async () => {
        const fn = vi.fn();
        const src = await subscribed(fn);
        answers = [
            { count: 3, newest_updated_at: '2026-12-29T10:00:00.000Z' },
            { count: 4, newest_updated_at: '2026-12-29T10:00:00.000Z' },
        ];
        await change(src);
        await change(src);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('a node that answers the count alone keeps the count gate: an unmoved count stays quiet', async () => {
        const fn = vi.fn();
        const src = await subscribed(fn);
        answers = [{ count: 3 }, { count: 3 }, { count: 4 }];
        await change(src);
        await change(src);
        expect(fn).not.toHaveBeenCalled();
        await change(src);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('an emptied prefix (newest null) after records were there fires once', async () => {
        const fn = vi.fn();
        const src = await subscribed(fn);
        answers = [
            { count: 1, newest_updated_at: '2026-12-29T10:00:00.000Z' },
            { count: 0, newest_updated_at: null },
            { count: 0, newest_updated_at: null },
        ];
        await change(src);
        await change(src);
        await change(src);
        expect(fn).toHaveBeenCalledTimes(1);
    });
});
