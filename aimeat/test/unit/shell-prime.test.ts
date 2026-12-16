/**
 * @file test/unit/shell-prime.test.ts
 * @description public/js/shell-prime.js: when a header read takes its answer from the page load's one
 *   GET /v1/shell, and when it goes to its own route. A wrong answer here is a stale header or a
 *   second request, so each way the answer is refused is tested: a path the shell does not cover, no
 *   session, a part the answer left out, a failed shell read, an answer past its freshness, and an
 *   answer dropped while it was on its way.
 * @usage pnpm test -- shell-prime
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error a browser module under public/ with no declaration file
import { SHELL_PATHS, FRESH_MS, primedAnswer, dropPrimed } from '../../public/js/shell-prime.js';
import { SHELL_WAITING_LIMIT } from '../../src/routes/home/waiting.js';

let session = 0;
const nextSession = () => `alice-${++session}`;
const envelope = (data: unknown) => ({ ok: true, data });
const shellAnswer = (parts: Record<string, unknown>) => async () => envelope({ parts });

beforeEach(() => { dropPrimed(); });
afterEach(() => { vi.useRealTimers(); });

describe('shell-prime', () => {
    it('leaves a path the shell does not cover to its route, and reads nothing', async () => {
        const load = vi.fn(shellAnswer({}));
        expect(await primedAnswer('/v1/agents', nextSession(), load)).toBeUndefined();
        expect(load).not.toHaveBeenCalled();
    });

    it('leaves every path to its route without a session', async () => {
        const load = vi.fn(shellAnswer({}));
        expect(await primedAnswer('/v1/wallet', null, load)).toBeUndefined();
        expect(load).not.toHaveBeenCalled();
    });

    it('serves concurrent reads from one shell read, each with its own copy', async () => {
        const load = vi.fn(shellAnswer({ '/v1/wallet': envelope({ balance: 5 }), '/v1/ghii/me': envelope({ ghii: 'alice@n' }) }));
        const key = nextSession();
        const [w1, me, w2] = await Promise.all([
            primedAnswer('/v1/wallet', key, load), primedAnswer('/v1/ghii/me', key, load), primedAnswer('/v1/wallet', key, load),
        ]);
        expect(load).toHaveBeenCalledTimes(1);
        expect(me).toEqual(envelope({ ghii: 'alice@n' }));
        expect(w1).toEqual(envelope({ balance: 5 }));
        (w1 as any).data.balance = 99;
        expect((w2 as any).data.balance).toBe(5);
    });

    it('leaves a part the answer left out to its route', async () => {
        const key = nextSession();
        expect(await primedAnswer('/v1/themes/choice', key, shellAnswer({ '/v1/wallet': envelope({}) }))).toBeUndefined();
    });

    it('leaves every path to its route when the shell read fails, and does not read it again', async () => {
        const load = vi.fn(async () => { throw new Error('403'); });
        const key = nextSession();
        expect(await primedAnswer('/v1/wallet', key, load)).toBeUndefined();
        expect(await primedAnswer('/v1/ghii/me', key, load)).toBeUndefined();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('serves an answer only while it is fresh', async () => {
        vi.useFakeTimers();
        const key = nextSession();
        const load = shellAnswer({ '/v1/wallet': envelope({ balance: 1 }) });
        expect(await primedAnswer('/v1/wallet', key, load)).toEqual(envelope({ balance: 1 }));
        vi.advanceTimersByTime(FRESH_MS - 100);
        expect(await primedAnswer('/v1/wallet', key, load)).toEqual(envelope({ balance: 1 }));
        vi.advanceTimersByTime(200);
        expect(await primedAnswer('/v1/wallet', key, load)).toBeUndefined();
    });

    it('drops an answer that a write or a live update made stale, also one still on its way', async () => {
        const key = nextSession();
        let release: (v: unknown) => void = () => {};
        const load = () => new Promise((resolve) => { release = resolve; });
        const waiting = primedAnswer('/v1/wallet', key, load);
        await Promise.resolve();
        dropPrimed();
        release(envelope({ parts: { '/v1/wallet': envelope({ balance: 1 }) } }));
        expect(await waiting).toBeUndefined();
        expect(await primedAnswer('/v1/wallet', key, load)).toBeUndefined();
    });

    it('reads the shell again for a new session', async () => {
        const load = vi.fn(shellAnswer({ '/v1/wallet': envelope({ balance: 2 }) }));
        await primedAnswer('/v1/wallet', nextSession(), load);
        await primedAnswer('/v1/wallet', nextSession(), load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('asks the waiting path with the limit the server registered and the home asks', () => {
        const home = readFileSync(join(__dirname, '../../public/views/home/waiting-data.js'), 'utf8');
        const max = Number(/export const WAITING_MAX = (\d+);/.exec(home)?.[1]);
        expect(max).toBe(SHELL_WAITING_LIMIT);
        expect(SHELL_PATHS.has(`/v1/home/waiting?limit=${SHELL_WAITING_LIMIT}`)).toBe(true);
    });
});
