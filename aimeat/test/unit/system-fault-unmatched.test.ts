/**
 * @file test/unit/system-fault-unmatched.test.ts
 * @description A fault answered where no route matched (a middleware mounted with use()) is reported
 *   once per path shape, not once per path the caller chose; the route text in the message carries no
 *   backtick or line break; and the once-an-hour memory is bounded (open item system-fault.ts:46). A
 *   fault on a matched route is still reported once, under its route (the designed use).
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sent: Array<{ subject: string; body: string }> = [];
vi.mock('../../src/services/message/send.js', () => ({
    sendDirectMessage: vi.fn(async (_deps: unknown, msg: { subject: string; body: string }) => { sent.push(msg); return {}; }),
}));
vi.mock('../../src/services/operators.js', () => ({
    findOperatorGhii: vi.fn(async () => 'operator@unit-node'),
}));

const { systemFaultReporter } = await import('../../src/middleware/system-fault.js');
const { reportSystemFault } = await import('../../src/services/schedule/system-fault-report.js');

const deps = { config: { nodeId: 'unit-node' } as never, storage: {} as never };

function fault(req: Record<string, unknown>): void {
    const res = { statusCode: 500, json: (b: unknown) => b } as unknown as { json: (b: unknown) => unknown };
    systemFaultReporter(deps.config, deps.storage)({ method: 'GET', ...req } as never, res as never, () => { /* next */ });
    res.json({ ok: false, request_id: 'req-1', error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on this node.' } });
}

const settle = () => new Promise(r => setTimeout(r, 10));

describe('a fault no route matched', () => {
    beforeEach(() => { sent.length = 0; });

    it('is one report for many caller-chosen paths under one shape', async () => {
        const tag = `shape${Math.random().toString(36).slice(2, 8)}`;
        for (let n = 0; n < 25; n++) fault({ path: `/v1/${tag}/${n}-${Math.random()}` });
        await settle();
        expect(sent.length).toBe(1);
        expect(sent[0].subject).toContain(`/v1/${tag}/`);
    });

    it('puts no backtick or line break from the path into the message', async () => {
        fault({ path: '/v1/x`y\n**bold**/z' });
        await settle();
        expect(sent.length).toBe(1);
        expect(sent[0].body).not.toMatch(/x`y/);
        expect(sent[0].subject).not.toContain('\n');
    });

    it('a matched route is reported once under its route', async () => {
        const route = `/v1/thing-${Math.random()}/:id`;
        fault({ path: '/v1/thing/1', route: { path: route } });
        fault({ path: '/v1/thing/2', route: { path: route } });
        await settle();
        expect(sent.length).toBe(1);
        expect(sent[0].body).toContain(route);
    });
});

describe('the once-an-hour memory', () => {
    beforeEach(() => { sent.length = 0; });

    it('keeps a bounded number of keys and still reports a new fault', async () => {
        const mod = await import('../../src/services/schedule/system-fault-report.js');
        for (let n = 0; n < mod.SEEN_MAX + 50; n++) {
            await reportSystemFault(deps, { code: 'INTERNAL_ERROR', route: `/v1/bound-${n}`, method: 'GET' });
        }
        expect(sent.length).toBe(mod.SEEN_MAX + 50);
        // The key seen longest ago was let go, so it reports again; the newest is still remembered.
        sent.length = 0;
        await reportSystemFault(deps, { code: 'INTERNAL_ERROR', route: `/v1/bound-${mod.SEEN_MAX + 49}`, method: 'GET' });
        expect(sent.length).toBe(0);
        await reportSystemFault(deps, { code: 'INTERNAL_ERROR', route: '/v1/bound-0', method: 'GET' });
        expect(sent.length).toBe(1);
    });
});
