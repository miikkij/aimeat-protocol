/**
 * @file test/unit/ai-gate-allow-address.test.ts
 * @description An agent without `ai:use` refused by the AI-spend gate (auth/ai-gate.ts) gets what
 *   requireScope('ai:use') gives it on the other AI routes: the address where its person allows the
 *   word (`details.allow_url`) and the `insufficient_scope` challenge, with the code FORBIDDEN kept,
 *   which clients and test/e2e-ai-jobs.ts read (coherence C-1b). The owner in person and an agent
 *   holding the word still pass (the designed use).
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import type { Request, Response } from 'express';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertAiUseAllowed } from '../../src/auth/ai-gate.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'ai-gate-node';

function call(auth: Record<string, unknown>): { allowed: boolean; status: number | null; body: any; headers: Record<string, string> } {
    const headers: Record<string, string> = {};
    let status: number | null = null;
    let body: unknown;
    const res = {
        status(n: number) { status = n; return res; },
        json(b: unknown) { body = b; return res; },
        setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; return res; },
    } as unknown as Response;
    const req = { method: 'POST', path: '/v1/ai/decide', headers: {}, auth } as unknown as Request;
    const allowed = assertAiUseAllowed(req, res, NODE);
    return { allowed, status, body, headers };
}

beforeAll(() => {
    setThisNodeId(NODE);
    registerSessionAuth(null, { nodeId: NODE, baseUrl: 'https://node.example.test' } as unknown as AimeatConfig);
});

describe('the AI-spend gate refuses through the shared scope refusal', () => {
    it('an agent without ai:use gets the allow address and the challenge, with the code FORBIDDEN', () => {
        const r = call({ sub: 'helper#alice@ai-gate-node', owner: 'alice', node: NODE, roles: ['agent'], scopes: ['memory:read'], exp: 0 });
        expect(r.allowed).toBe(false);
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('FORBIDDEN');
        expect(r.body.error.message).toBe('AI completion requires an owner session or a token with the ai:use scope.');
        expect(String(r.body.error.details?.allow_url)).toContain('https://node.example.test');
        expect(r.headers['www-authenticate']).toContain('insufficient_scope');
        expect(r.headers['www-authenticate']).toContain('scope="ai:use"');
        expect(r.body.node).toBe(NODE);
    });

    it('the owner in person and an agent holding ai:use pass', () => {
        expect(call({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: [], exp: 0 }).allowed).toBe(true);
        expect(call({ sub: 'helper#alice@ai-gate-node', owner: 'alice', node: NODE, roles: ['agent'], scopes: ['ai:use'], exp: 0 }).allowed).toBe(true);
    });
});
