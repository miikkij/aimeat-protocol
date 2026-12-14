/**
 * @file test/unit/login-tarpit-own-account.test.ts
 * @description The sign-in tarpit (middleware/login-tarpit.ts) counts refusals per address, and a
 *   credential that works takes back only the refusals against the name it signed in to. A guesser
 *   who signs in to an account of their own between guesses at other accounts still reaches the block
 *   (F-093d25d47b); a person who mistyped and then signed in is not slowed (the designed use). The
 *   tarpit's 429 is the node's error envelope, with `node` and `request_id` (coherence C-1).
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config-types.js';
import { loginTarpit } from '../../src/middleware/login-tarpit.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'tarpit-unit-node';
const config = {
    loginTarpitEnabled: true,
    loginTarpitFreeFailures: 1,
    loginTarpitStepMs: 1,
    loginTarpitMaxDelayMs: 2,
    loginTarpitBlockAfter: 4,
    loginTarpitWindowMs: 900_000,
    loginTarpitMaxConcurrent: 100,
} as unknown as AimeatConfig;

type FakeRes = EventEmitter & { statusCode: number; body: unknown; headers: Record<string, unknown>;
    writableEnded: boolean; destroyed: boolean; status(n: number): FakeRes; json(b: unknown): FakeRes;
    setHeader(k: string, v: unknown): void };

function fakeRes(): FakeRes {
    const res = Object.assign(new EventEmitter(), {
        statusCode: 200, body: undefined as unknown, headers: {} as Record<string, unknown>,
        writableEnded: false, destroyed: false,
        status(n: number) { this.statusCode = n; return this; },
        json(b: unknown) { this.body = b; this.writableEnded = true; return this; },
        setHeader(k: string, v: unknown) { this.headers[k.toLowerCase()] = v; },
    });
    return res as FakeRes;
}

/**
 * One request through the tarpit. `outcome` is the status the handler would answer; null means the
 * tarpit answered itself. Answers that status, so a test reads "was the handler reached".
 */
async function attempt(ip: string, username: string, outcome: number): Promise<{ reached: boolean; res: FakeRes }> {
    const req = { ip, method: 'POST', path: '/v1/ghii/login', body: { username }, headers: {}, socket: {} } as unknown as Request;
    const res = fakeRes();
    const next = vi.fn();
    await loginTarpit(config)(req, res as unknown as Response, next);
    const reached = next.mock.calls.length > 0;
    if (reached) res.statusCode = outcome;
    res.emit('finish');
    // The outcome is written after the response; the next attempt from the address waits for it.
    await new Promise(r => setTimeout(r, 5));
    return { reached, res };
}

beforeAll(() => { setThisNodeId(NODE); });

describe('login tarpit: a success clears only its own name', () => {
    it('a sign-in to the guesser\'s own account between guesses does not reset the count for the account being guessed', async () => {
        const ip = '198.51.100.7';
        for (let n = 0; n < 3; n++) expect((await attempt(ip, 'victim', 401)).reached).toBe(true);
        // The guesser's own credential, from the same address.
        expect((await attempt(ip, 'guesser', 200)).reached).toBe(true);
        // The fourth guess at the victim still runs; it is the one that reaches the block.
        expect((await attempt(ip, 'victim', 401)).reached).toBe(true);
        const walled = await attempt(ip, 'victim', 401);
        expect(walled.reached).toBe(false);
        expect(walled.res.statusCode).toBe(429);
    });

    it('a person who mistyped and then signed in is not slowed or blocked afterwards', async () => {
        const ip = '198.51.100.8';
        for (let n = 0; n < 3; n++) expect((await attempt(ip, 'Alice', 401)).reached).toBe(true);
        expect((await attempt(ip, 'alice', 200)).reached).toBe(true);
        // Their own three refusals were taken back: three more mistakes still reach the handler.
        for (let n = 0; n < 3; n++) expect((await attempt(ip, 'alice', 401)).reached).toBe(true);
        expect((await attempt(ip, 'alice', 200)).reached).toBe(true);
    });

    it('the block is the node\'s error envelope, with the node and a request id', async () => {
        const ip = '198.51.100.9';
        for (let n = 0; n < 4; n++) await attempt(ip, 'victim', 401);
        const walled = await attempt(ip, 'victim', 401);
        expect(walled.res.statusCode).toBe(429);
        const body = walled.res.body as { ok: boolean; node: string; request_id: string; error: { code: string } };
        expect(body.ok).toBe(false);
        expect(body.error.code).toBe('TOO_MANY_ATTEMPTS');
        expect(body.node).toBe(NODE);
        expect(body.request_id).toMatch(/^req-/);
        expect(walled.res.headers['retry-after']).toBeTruthy();
    });
});
