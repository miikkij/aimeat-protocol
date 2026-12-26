/**
 * @file test/unit/cli-dispatch-route-decides.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch handlers (behind /local/call, `aimeat connect call` and the connector
 *   MCP) leave the decision to the route, as the node MCP tool leaves it to the service: run against a
 *   recording client, each one sends what the route needs to decide and nothing it would decide on
 *   wrongly. aimeat_app_tool_invoke sends another node's owner whole (F-3c4c218456);
 *   aimeat_company_update sends only the fields the caller gave (F-068261b507); the two visibility
 *   tools answer a refused settings write and make no second call (F-73269978ed);
 *   aimeat_storage_delete sends the key as one path segment (coherence C2). Security review portion 75.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cli-dispatch-route-decides.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 75).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }
type Answer = { ok: boolean; data?: unknown; error?: { code: string; message: string } };

/** Runs one handler; `answer` gives the reply to each request (default: ok with no data). */
async function run(name: string, input: JsonObject, answer: (s: Sent) => Answer = () => ({ ok: true, data: {} })) {
    const sent: Sent[] = [];
    const push = (method: string, path: string, body?: unknown) => {
        const s = { method, path, ...(body !== undefined ? { body } : {}) };
        sent.push(s);
        return Promise.resolve(answer(s) as never);
    };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'carol', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
    const result = await tool.handler(ctx as never, input);
    return { sent, result: result as Answer };
}

describe('aimeat_app_tool_invoke: the route reads the owner', () => {
    const pathFor = async (owner: string) =>
        (await run('aimeat_app_tool_invoke', { owner, app: 'club.html', tool: 'lookup', input: { q: 'x' } })).sent[0];

    it('sends an owner of another node whole, so the route does not find the local namesake', async () => {
        expect(await pathFor('alice@other-node'))
            .toEqual({ method: 'POST', path: '/v1/apps/alice%40other-node/club.html/webmcp/tools/lookup', body: { input: { q: 'x' } } });
    });
    it('keeps the bare name, and reads `user:alice` as alice, as the node MCP tool does', async () => {
        expect((await pathFor('alice')).path).toBe('/v1/apps/alice/club.html/webmcp/tools/lookup');
        expect((await pathFor('user:alice')).path).toBe('/v1/apps/alice/club.html/webmcp/tools/lookup');
    });
});

describe('aimeat_company_update: only the fields the caller gave', () => {
    const stored = {
        id: 'c1', name: 'Alice Oy', businessId: '1234567-8', city: 'Helsinki',
        iban: 'FI2112345600000785', bic: 'NDEAFIHH', einvoiceAddress: '003712345678',
    };
    const answer = (s: Sent): Answer => (s.method === 'GET' ? { ok: true, data: { company: stored } } : { ok: true, data: { company: stored } });

    it('a one-field change sends that field alone, so a value stored in between is not written back', async () => {
        const { sent, result } = await run('aimeat_company_update', { company_id: 'c1', city: 'Espoo' }, answer);
        expect(sent.find(s => s.method === 'PUT')).toEqual({ method: 'PUT', path: '/v1/companies/c1', body: { city: 'Espoo' } });
        expect((result.data as { updated_fields: string[] }).updated_fields).toEqual(['city']);
    });
    it('a new name and a second field travel as given', async () => {
        const { sent } = await run('aimeat_company_update', { company_id: 'c1', name: 'Alice Ab', bic: 'OKOYFIHH' }, answer);
        expect(sent.find(s => s.method === 'PUT')?.body).toEqual({ name: 'Alice Ab', bic: 'OKOYFIHH' });
    });
});

describe('the visibility tools answer a refused settings write', () => {
    // The route's refusal, as the recording client answers it for a valid input.
    const refusal: Answer = { ok: false, error: { code: 'FEED_PRODUCT_UNKNOWN', message: 'No product with that sku.' } };

    it('aimeat_visibility_feed: a refused change is the answer, and nothing is pushed to Stripe', async () => {
        const { sent, result } = await run('aimeat_visibility_feed', { currency: 'USD', stripe_sync: 'send' },
            s => (s.method === 'PUT' ? refusal : { ok: true, data: { pushed: 3 } }));
        expect(result).toEqual(refusal);
        expect(sent.map(s => `${s.method} ${s.path}`)).toEqual(['PUT /v1/visibility/feed']);
    });
    it('aimeat_visibility_settings_set: a refused change is the answer, and the answer test does not run', async () => {
        const { sent, result } = await run('aimeat_visibility_settings_set', { answer_test_company: 'x', answer_test_run: true },
            s => (s.method === 'PUT' ? refusal : { ok: true, data: { ran: true } }));
        expect(result).toEqual(refusal);
        expect(sent.map(s => `${s.method} ${s.path}`)).toEqual(['PUT /v1/visibility/settings']);
    });
    it('a stored change still runs the second step and answers it', async () => {
        const feed = await run('aimeat_visibility_feed', { currency: 'EUR', stripe_sync: 'check' },
            s => (s.method === 'PUT' ? { ok: true, data: {} } : { ok: true, data: { last_import: 'none' } }));
        expect(feed.sent.map(s => `${s.method} ${s.path}`)).toEqual(['PUT /v1/visibility/feed', 'POST /v1/visibility/feed/stripe-sync']);
        expect(feed.result).toEqual({ ok: true, data: { last_import: 'none' } });
        const settings = await run('aimeat_visibility_settings_set', { answer_test: true, answer_test_run: true },
            s => (s.method === 'PUT' ? { ok: true, data: {} } : { ok: true, data: { ran: true } }));
        expect(settings.sent.map(s => `${s.method} ${s.path}`)).toEqual(['PUT /v1/visibility/settings', 'POST /v1/visibility/answer-test/run']);
        expect(settings.result).toEqual({ ok: true, data: { ran: true } });
    });
});

describe('aimeat_storage_delete: the key is one path segment', () => {
    const pathFor = async (key: string) => (await run('aimeat_storage_delete', { key })).sent[0];

    it('`upload/<name>` reaches DELETE /v1/storage/{*key}, not the chunked-upload cancel route', async () => {
        expect(await pathFor('upload/contract.pdf')).toEqual({ method: 'DELETE', path: '/v1/storage/upload%2Fcontract.pdf' });
    });
    it('a key of one segment, and one of several, are sent the way the download sends them', async () => {
        expect((await pathFor('notes.txt')).path).toBe('/v1/storage/notes.txt');
        expect((await pathFor('docs/2026/report.pdf')).path).toBe('/v1/storage/docs%2F2026%2Freport.pdf');
    });
});
