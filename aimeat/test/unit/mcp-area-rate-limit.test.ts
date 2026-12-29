/**
 * @file test/unit/mcp-area-rate-limit.test.ts
 * @description An MCP tool of a limited area (memory, work, boards, flags, appeals, catalogue) counts
 *   against the same limit, in the same store and on the same principal, as the area's REST paths
 *   (coherence C-7). The tool is registered through the node's own wrapper chain (mcp/tool-registrar.ts)
 *   and the REST side is the limiter server.ts mounts on /v1/memory. A call within the limit runs the
 *   tool (the designed use); a tool outside every area is not counted.
 * @version-history
 *   2026-12-29 — The storage double answers the read of the account that a tool which writes asks (services/account/read-only.ts).
 *   2026-12-16 — aimeat_provenance_embed counts in the limit of POST /v1/provenance and /embed, the company
 *     create, signatory proposal and statement in their routes' limits (an update or a register check is not
 *     counted), and aimeat_docsign_validate and _lookup in theirs (security review portion 17,
 *     F-d0224e6276, F-9a84c76d70, F-31ce1d03d7); failed before the fix.
 *   2026-12-16 — aimeat_app_template_propose and aimeat_appdev_proof_attach count in the limits of
 *     their REST routes, each in its own (security review portion 16, coherence C1); failed before the fix.
 *   2026-12-15 — The MCP twins of the named workspace-writes route limits count in them: an access
 *     request only, and a draft write once per call (coherence C4, security review M16); both tests
 *     failed before the fix.
 *   2026-12-15 — The storage tools and the aimeat://memory and aimeat://storage resource reads count
 *     against the memory limit (security review M15, F-93a447f2a2); both tests failed before the fix.
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { rateLimit } from '../../src/middleware/rate-limit.js';
import { toolRegistrar } from '../../src/mcp/tool-registrar.js';
import { withResourceGate } from '../../src/mcp/resource-gate.js';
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
const storage = { getOwner: async () => null } as unknown as Storage;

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

    // F-93a447f2a2: the storage tools do what /v1/memory/files does, which the memory limit counts.
    it('the storage tools count against the memory limit, once per call; a call within it runs', async () => {
        const limiter = rateLimit({ max: 3, windowMs: 60_000 }, undefined, 'memory');
        const agent = 'files#carol@area-test-node';
        const { register, handlers } = capture();
        const runs = { upload: vi.fn(async () => ({ content: [{ type: 'text', text: 'stored' }] })), download: vi.fn(async () => ({ content: [{ type: 'text', text: 'bytes' }] })) };
        const reg = toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false });
        reg('aimeat_storage_upload', { description: 'upload' }, runs.upload);
        reg('aimeat_storage_download', { description: 'download' }, runs.download);

        expect(restCall(limiter, agent)).toBe(200);
        expect(((await handlers.get('aimeat_storage_upload')!({ key: 'a.txt' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(((await handlers.get('aimeat_storage_download')!({ key: 'a.txt' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(runs.upload).toHaveBeenCalledTimes(1);
        expect(runs.download).toHaveBeenCalledTimes(1);
        // The fourth act is over the limit: the tool does not run, and REST sees the same count.
        const over = await handlers.get('aimeat_storage_download')!({ key: 'a.txt' }, {}) as { isError?: boolean; content: Array<{ text: string }> };
        expect(over.isError).toBe(true);
        expect(over.content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 3 per 60s\./);
        expect(runs.download).toHaveBeenCalledTimes(1);
        expect(restCall(limiter, agent)).toBe(429);
    });

    // Coherence C4 (security review M16): a route-level limit, named, is counted by its MCP twin.
    it('aimeat_workspace_access counts a request in the limit of POST /workspace-access, and nothing else of the tool', async () => {
        const limiter = rateLimit({ max: 2, windowMs: 60_000 }, undefined, 'workspace.access-request');
        const agent = 'asker#erin@area-test-node';
        const { register, handlers } = capture();
        const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'requested' }] }));
        toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false })(
            'aimeat_workspace_access', { description: 'access' }, run);
        const tool = handlers.get('aimeat_workspace_access')!;

        expect(((await tool({ action: 'request', ws: 'w1' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        // A list and a decision are not the route's act: not counted.
        for (let n = 0; n < 4; n++) await tool({ action: 'list', ws: 'w1' }, {});
        expect(restCall(limiter, agent)).toBe(200);
        const over = await tool({ action: 'request', ws: 'w1' }, {}) as { isError?: boolean; content: Array<{ text: string }> };
        expect(over.isError).toBe(true);
        expect(over.content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 2 per 60s\./);
        expect(run).toHaveBeenCalledTimes(5);
        expect(restCall(limiter, agent)).toBe(429);
        // A list still runs while requests are over the limit.
        await tool({ action: 'list', ws: 'w1' }, {});
        expect(run).toHaveBeenCalledTimes(6);
    });

    it('aimeat_workspace_write counts in the drafts route\'s limit, once per call', async () => {
        const limiter = rateLimit({ max: 2, windowMs: 60_000 }, undefined, 'workspace.drafts');
        const agent = 'writer#erin@area-test-node';
        const { register, handlers } = capture();
        const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'written' }] }));
        toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false })(
            'aimeat_workspace_write', { description: 'write' }, run);
        expect(((await handlers.get('aimeat_workspace_write')!({ ws: 'w1' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(restCall(limiter, agent)).toBe(200);
        expect(((await handlers.get('aimeat_workspace_write')!({ ws: 'w1' }, {})) as { isError?: boolean }).isError).toBe(true);
        expect(run).toHaveBeenCalledTimes(1);
    });

    // Security review portion 16, coherence C1: the appdev template proposal and proof routes.
    it('aimeat_app_template_propose and aimeat_appdev_proof_attach count in their routes\' limits, each in its own', async () => {
        const templates = rateLimit({ max: 2, windowMs: 60_000 }, undefined, 'appdev.templates');
        const proofs = rateLimit({ max: 2, windowMs: 60_000 }, undefined, 'appdev.proofs');
        const agent = 'builder#carol@area-test-node';
        const { register, handlers } = capture();
        const runs = { propose: vi.fn(async () => ({ content: [{ type: 'text', text: 'proposed' }] })), attach: vi.fn(async () => ({ content: [{ type: 'text', text: 'attached' }] })) };
        const reg = toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false });
        reg('aimeat_app_template_propose', { description: 'propose' }, runs.propose);
        reg('aimeat_appdev_proof_attach', { description: 'attach' }, runs.attach);

        expect(((await handlers.get('aimeat_app_template_propose')!({ id: 't' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(restCall(templates, agent)).toBe(200);
        const over = await handlers.get('aimeat_app_template_propose')!({ id: 't' }, {}) as { isError?: boolean; content: Array<{ text: string }> };
        expect(over.isError).toBe(true);
        expect(over.content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 2 per 60s\./);
        expect(runs.propose).toHaveBeenCalledTimes(1);
        // The proof limit is a store of its own: a full template limit leaves it untouched.
        expect(((await handlers.get('aimeat_appdev_proof_attach')!({ subject_id: 't' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(((await handlers.get('aimeat_appdev_proof_attach')!({ subject_id: 't' }, {})) as { isError?: boolean }).isError).toBeFalsy();
        expect(runs.attach).toHaveBeenCalledTimes(2);
        expect(restCall(proofs, agent)).toBe(429);
    });

    // Security review portion 17: the MCP twins of route limits that met only the global limit.
    /** Register `tools` for `agent` through the node's wrapper chain; each runs a counted stub. */
    const twins = (agent: string, tools: string[]) => {
        const { register, handlers } = capture();
        const runs = new Map(tools.map(t => [t, vi.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }))]));
        const reg = toolRegistrar(register, { scopes: () => ['*'], principal: () => agent, roles: () => ['agent'], storage, config, declareAnswerSize: false });
        for (const t of tools) reg(t, { description: t }, runs.get(t)!);
        const call = async (t: string, args: Record<string, unknown>) => handlers.get(t)!(args, {}) as Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
        return { runs, call };
    };

    it('aimeat_provenance_embed counts in the limit POST /v1/provenance/embed and POST /v1/provenance share (F-d0224e6276)', async () => {
        const declare = rateLimit({ max: 2, windowMs: 60_000 }, undefined, 'provenance.declare');
        const agent = 'marker#alice@area-test-node';
        const { runs, call } = twins(agent, ['aimeat_provenance_embed']);
        expect((await call('aimeat_provenance_embed', { storage_key: 'a.png', provenance_ids: ['p1'] })).isError).toBeFalsy();
        expect(restCall(declare, agent)).toBe(200);
        const over = await call('aimeat_provenance_embed', { storage_key: 'a.png', provenance_ids: ['p1'] });
        expect(over.isError).toBe(true);
        expect(over.content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 2 per 60s\./);
        expect(runs.get('aimeat_provenance_embed')).toHaveBeenCalledTimes(1);
        expect(restCall(declare, agent)).toBe(429);
    });

    it('a company create, a signatory proposal and a statement count in their routes\' limits; an update and a register check do not (F-9a84c76d70)', async () => {
        const create = rateLimit({ max: 1, windowMs: 60_000 }, undefined, 'companies.create');
        const proposal = rateLimit({ max: 1, windowMs: 60_000 }, undefined, 'companies.signatories-proposal');
        const statement = rateLimit({ max: 1, windowMs: 60_000 }, undefined, 'companies.statement');
        const agent = 'books#bob@area-test-node';
        const { runs, call } = twins(agent, ['aimeat_company_create', 'aimeat_company_update']);
        expect((await call('aimeat_company_create', { name: 'Acme' })).isError).toBeFalsy();
        expect((await call('aimeat_company_create', { name: 'Acme 2' })).content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 1 per 60s\./);
        expect(restCall(create, agent)).toBe(429);
        expect(runs.get('aimeat_company_create')).toHaveBeenCalledTimes(1);

        expect((await call('aimeat_company_update', { company_id: 'c1', action: 'signatories_propose', storage_key: 'x.pdf' })).isError).toBeFalsy();
        expect((await call('aimeat_company_update', { company_id: 'c1', action: 'signatories_propose', storage_key: 'x.pdf' })).isError).toBe(true);
        expect(restCall(proposal, agent)).toBe(429);
        expect((await call('aimeat_company_update', { company_id: 'c1', action: 'statement' })).isError).toBeFalsy();
        expect((await call('aimeat_company_update', { company_id: 'c1', action: 'statement' })).isError).toBe(true);
        expect(restCall(statement, agent)).toBe(429);
        // A change of the details, a register check and a discard are no route limit's act: they still run.
        for (const args of [{ company_id: 'c1', name: 'Acme Oy' }, { company_id: 'c1', action: 'verify' }, { company_id: 'c1', action: 'signatories_discard' }]) {
            expect((await call('aimeat_company_update', args)).isError).toBeFalsy();
        }
        expect(runs.get('aimeat_company_update')).toHaveBeenCalledTimes(5);
    });

    it('aimeat_docsign_validate and aimeat_docsign_lookup count in their routes\' limits, each in its own (F-31ce1d03d7)', async () => {
        rateLimit({ max: 1, windowMs: 60_000, keyBy: 'ip' }, undefined, 'docsign.validate');
        rateLimit({ max: 2, windowMs: 60_000, keyBy: 'ip' }, undefined, 'docsign.lookup');
        const agent = 'signer#carol@area-test-node';
        const { runs, call } = twins(agent, ['aimeat_docsign_validate', 'aimeat_docsign_lookup']);
        expect((await call('aimeat_docsign_validate', { content_base64: 'aGk=' })).isError).toBeFalsy();
        expect((await call('aimeat_docsign_validate', { content_base64: 'aGk=' })).content[0].text).toMatch(/^RATE_LIMITED: Too many requests\. Limit: 1 per 60s\./);
        expect((await call('aimeat_docsign_lookup', { sha256: 'a'.repeat(64) })).isError).toBeFalsy();
        expect((await call('aimeat_docsign_lookup', { sha256: 'a'.repeat(64) })).isError).toBeFalsy();
        expect((await call('aimeat_docsign_lookup', { sha256: 'a'.repeat(64) })).isError).toBe(true);
        expect(runs.get('aimeat_docsign_validate')).toHaveBeenCalledTimes(1);
        expect(runs.get('aimeat_docsign_lookup')).toHaveBeenCalledTimes(2);
        // Another agent has a count of its own.
        const other = twins('signer#dave@area-test-node', ['aimeat_docsign_validate']);
        expect((await other.call('aimeat_docsign_validate', { content_base64: 'aGk=' })).isError).toBeFalsy();
    });

    it('a resource read of aimeat://memory or aimeat://storage counts as its read tool, once per read', async () => {
        const limiter = rateLimit({ max: 3, windowMs: 60_000 }, undefined, 'memory');
        const agent = 'reader#dave@area-test-node';
        const reads = new Map<string, AnyFn>();
        const registerResource = (...args: unknown[]) => { reads.set(args[0] as string, args[args.length - 1] as AnyFn); return {}; };
        const gate = withResourceGate(registerResource, { allows: () => true, agentGaii: () => agent, storage: { getOrganism: async () => null } as never, roles: () => ['agent'] });
        const read = vi.fn(async (uri: URL) => ({ contents: [{ uri: uri.toString(), text: 'the record' }] }));
        gate('agent-memory', 'aimeat://memory/{key}', {}, read);
        gate('agent-storage', 'aimeat://storage/{key}', {}, read);

        const memory = await reads.get('agent-memory')!(new URL('aimeat://memory/notes'), { key: 'notes' }) as { contents: Array<{ text: string }> };
        expect(memory.contents[0].text).toBe('the record');
        await reads.get('agent-storage')!(new URL('aimeat://storage/a.txt'), { key: 'a.txt' });
        expect(restCall(limiter, agent)).toBe(200);
        expect(read).toHaveBeenCalledTimes(2);
        // The fourth act, a resource read, is over the limit and reads nothing.
        const over = await reads.get('agent-storage')!(new URL('aimeat://storage/a.txt'), { key: 'a.txt' }) as { contents: Array<{ text: string }> };
        expect(over.contents[0].text).toMatch(/^RATE_LIMITED: Too many requests\./);
        expect(read).toHaveBeenCalledTimes(2);
    });
});
