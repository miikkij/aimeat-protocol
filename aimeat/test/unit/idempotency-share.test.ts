/**
 * @file test/unit/idempotency-share.test.ts
 * @description The replay store of middleware/idempotency.ts is shared by every caller, and a full
 *   store frees a slot from the caller that holds the most entries. A caller without an account that
 *   fills the store with fresh keys pushes out its own entries, not an account's finished one, so the
 *   account's retry is answered from the store instead of running its write again (F-8b7d07471a). A
 *   retry of one's own request still replays the answer (the designed use).
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

function response() {
    const res = Object.assign(new EventEmitter(), {
        statusCode: 200, body: undefined as unknown,
        status(n: number) { this.statusCode = n; return this; },
        json(body: unknown) { this.body = body; return this; },
    });
    return res as typeof res & Response;
}
/** A request from an account (`sub`) or, with sub null, from an address with no credential. */
function request(key: string, sub: string | null, ip = '203.0.113.20', path = '/v1/memory') {
    return {
        method: 'POST', path, originalUrl: path, ip, socket: {},
        ...(sub ? { auth: { sub, owner: sub, roles: ['owner'], scopes: [] } } : {}),
        headers: { 'idempotency-key': key },
    } as unknown as Request;
}
beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it('a caller without an account filling the store does not push out an account\'s finished answer', async () => {
    const middleware = (await import('../../src/middleware/idempotency.js')).idempotency('idem-share-node');
    const next = vi.fn();
    // The account's write, answered and kept: the oldest entry in the store.
    const victimKey = randomUUID();
    const first = response();
    middleware(request(victimKey, 'alice'), first, next);
    first.status(201).json({ ok: true, data: { key: 'notes.a', version: 1 } });
    vi.advanceTimersByTime(1);
    // A caller with no credential sends 10,000 cheap keyed requests, each answered and kept.
    for (let n = 0; n < 10_000; n++) {
        const res = response();
        middleware(request(randomUUID(), null, '198.51.100.66', '/v1/flags'), res, next);
        res.status(400).json({ ok: false, error: { code: 'INVALID_INPUT' } });
    }
    expect(next).toHaveBeenCalledTimes(10_001);
    // The account's network retry is answered from the store: the write does not run again.
    const retry = response();
    middleware(request(victimKey, 'alice'), retry, next);
    expect(next).toHaveBeenCalledTimes(10_001);
    expect(retry.statusCode).toBe(201);
    expect(retry.body).toEqual(first.body);
});

it('the caller that fills the store gives its own oldest entry, and still gets its own answers back', async () => {
    const middleware = (await import('../../src/middleware/idempotency.js')).idempotency('idem-share-node');
    const next = vi.fn();
    const keys: string[] = [];
    for (let n = 0; n < 10_001; n++) {
        const key = randomUUID();
        keys.push(key);
        const res = response();
        middleware(request(key, 'bob'), res, next);
        res.status(201).json({ ok: true, data: { n } });
        vi.advanceTimersByTime(1);
    }
    // The newest is replayed; the oldest gave its slot to the 10,001st.
    const newest = response();
    middleware(request(keys[10_000], 'bob'), newest, next);
    expect(newest.body).toEqual({ ok: true, data: { n: 10_000 } });
    expect(next).toHaveBeenCalledTimes(10_001);
    middleware(request(keys[0], 'bob'), response(), next);
    expect(next).toHaveBeenCalledTimes(10_002);
});
