/**
 * @file test/unit/mcp-area-rate-limit.test.ts
 * @description An MCP tool of a limited area (memory, work, boards, flags, appeals, catalogue) counts
 *   against the same limit, in the same store and on the same principal, as the area's REST paths
 *   (coherence C-7). The tool is registered through the node's own wrapper chain (mcp/tool-registrar.ts)
 *   and the REST side is the limiter server.ts mounts on /v1/memory. A call within the limit runs the
 *   tool (the designed use); a tool outside every area is not counted.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { rateLimit } from '../../src/middleware/rate-limit.js';
import { toolRegistrar } from '../../src/mcp/tool-registrar.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

type AnyFn = (...args: unknown[]) => unknown;

/** A registrar that keeps the final handler, as the MCP SDK would. */
function capture(): { register: AnyFn; handlers: Map<string, AnyFn> } {
    const handlers = new Map<string, AnyFn>();
    return { handlers, register: (...args: unknown[]) => { handlers.set(args[0] as string, args[args.length - 1] as AnyFn); return {}; } };
}

function restCall(limiter: ReturnType<typeof rateLimit>, sub: string): number {
    const res = Object.assign(new EventEmitter(), {
        statusCode: 200, setHeader() { /* headers are not read here */ },
        status(n: number) { this.statusCode = n; return this; }, json() { return this; },
    });
    const next = vi.fn();
    limiter({ ip: '203.0.113.5', auth: { sub, owner: 'alice', roles: ['agent'], scopes: [] }, socket: {} } as unknown as Request,
        res as unknown as Response, next);
    return next.mock.calls.length ? 200 : res.statusCode;
}

const config = { nodeId: 'area-test-node', mcp: {} } as unknown as AimeatConfig;
const storage = {} as unknown as Storage;

describe('the REST 429 (coherence C-1)', () => {
    it('is the node\'s error envelope, with the node and a request id, code and message as before', () => {
        setThisNodeId('area-test-node');
        const limiter = rateLimit({ max: 1, windowMs: 60_000 });
        let body: Record<string, unknown> = {};
        let status = 200;
        const res = {
            setHeader: () => undefined,
            status: (s: number) => { status = s; return res; },
            json: (b: Record<string, unknown>) => { body = b; return res; },
        } as unknown as Response;
        const req = { ip: '203.0.113.77', socket: {}, path: '/x' } as unknown as Request;
        limiter(req, res, () => undefined);
        limiter(req, res, () => undefined);
        expect(status).toBe(429);
        expect(body.node).toBe('area-test-node');
        expect(String(body.request_id)).toMatch(/^req-/);
        expect((body.error as { code: string; message: string }).code).toBe('RATE_LIMITED');
        expect((body.error as { code: string; message: string }).message).toMatch(/^Too many requests\. Limit: 1 per 60s\./);
    });
});

describe('MCP area rate limit (coherence C-7)', () => {
    it('a memory tool counts against the memory limit its REST paths count against', async () => {
        const limiter = rateLimit({ max: 3, windowMs: 60_000 }, undefined, 'memory');
        const agent = 'claude#alice@area-test-node';
        const { register, handlers } = capture();
        const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
        toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false })(
            'aimeat_memory_read', { description: 'read' }, run);
        const tool = handlers.get('aimeat_memory_read')!;

        // Two REST reads and one tool call fill the limit of three: the tool call within it runs.
        expect(restCall(limiter, agent)).toBe(200);
        expect(restCall(limiter, agent)).toBe(200);
        const first = await tool({ key: 'notes' }, {}) as { isError?: boolean };
        expect(first.isError).toBeFalsy();
        expect(run).toHaveBeenCalledTimes(1);

        // The fourth act, through the tool, is over the area's limit and does not run.
        const over = await tool({ key: 'notes' }, {}) as { isError?: boolean; content: Array<{ text: string }> };
        expect(over.isError).toBe(true);
        expect(over.content[0].text).toMatch(/^RATE_LIMITED: /);
        expect(run).toHaveBeenCalledTimes(1);
        // And REST sees the same count.
        expect(restCall(limiter, agent)).toBe(429);
    });

    it('another principal has a count of its own, and a tool outside every area is not counted', async () => {
        rateLimit({ max: 1, windowMs: 60_000 }, undefined, 'boards');
        const { register, handlers } = capture();
        const deps = { scopes: () => ['*'], principal: () => 'bot#bob@area-test-node', roles: () => ['agent'], storage, config, declareAnswerSize: false };
        const post = vi.fn(async () => ({ content: [{ type: 'text', text: 'posted' }] }));
        const other = vi.fn(async () => ({ content: [{ type: 'text', text: 'other' }] }));
        const reg = toolRegistrar(register, deps);
        reg('aimeat_board_post', { description: 'post' }, post);
        reg('aimeat_overview', { description: 'overview' }, other);
        expect(((await handlers.get('aimeat_board_post')!({}, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(((await handlers.get('aimeat_board_post')!({}, {})) as { isError?: boolean }).isError).toBe(true);
        for (let n = 0; n < 5; n++) await handlers.get('aimeat_overview')!({}, {});
        expect(other).toHaveBeenCalledTimes(5);
    });
});
