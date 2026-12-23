/**
 * @file test/unit/ai-connection-legacy-switch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description public/js/services/ai-connection.js, executed against a stubbed fetch through the real
 *   js/api.js: the owner's connection is read, saved and removed through the provider routes, and the
 *   settings routes node 4.0.0 removed are never asked. Each test loads the module afresh.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-connection-legacy-switch.test.ts
 * @version-history
 *   v2.0.0 — 2026-12-23 — The switch between the removed routes and the provider routes is deleted
 *     (decision decision-security-review-portion-31-six-follow-up-changes-approved, D2), so its cases are
 *     replaced by one that says no removed route is asked.
 *   v1.0.0 — 2026-10-13 — Initial (the 4.0.0 sweep: 3.x calls the legacy routes, 4.0.0 the providers).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'owner-token' }) }));

type Connection = typeof import('../../public/js/services/ai-connection.js');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A node: what each path answers, and every path asked, in order. */
function node(answers: Record<string, () => Response>) {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
        asked.push(path);
        const answer = answers[path];
        return answer ? answer() : json(404, { ok: false, error: { code: 'NOT_FOUND', message: path } });
    }));
    return asked;
}

let sw: Connection;
beforeEach(async () => {
    vi.resetModules();
    sw = await import('../../public/js/services/ai-connection.js');
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the connection is read from the provider routes only', () => {
    it('one read asks GET /v1/ai/providers and no removed route', async () => {
        const asked = node({ '/v1/ai/providers': () => json(200, { ok: true, data: { providers: [{
            id: 'openrouter', source: 'owner', type: 'openrouter', title: 'OpenRouter',
            auth: { type: 'key', has_key: true }, capabilities: { text: { enabled: true, pool: true, model: 'openrouter/free' } }, health: {},
        }] } }) });
        const { settings } = await sw.readConnection();
        expect(settings).toMatchObject({ provider: 'openrouter', hasApiKey: true, model: 'openrouter/free' });
        expect(asked).toEqual(['/v1/ai/providers']);
    });

    it('a failed read is thrown as the node refused it', async () => {
        const asked = node({ '/v1/ai/providers': () => json(403, { ok: false, error: { code: 'ACCESS_DENIED', message: 'No.' } }) });
        await expect(sw.readConnection()).rejects.toMatchObject({ status: 403, code: 'ACCESS_DENIED' });
        expect(asked).toEqual(['/v1/ai/providers']);
    });
});

describe('the provider path keeps a connection in use, as the old setting was', () => {
    it('a new OpenRouter connection takes the node\'s models, joins the pool, and its untested capabilities are tested once', async () => {
        const puts: Array<{ path: string; body: any }> = [];
        const tests: string[] = [];
        let saved: any = null;
        vi.stubGlobal('fetch', vi.fn(async (path: string, opts: RequestInit) => {
            const method = (opts?.method || 'GET').toUpperCase();
            if (path === '/v1/ai/capabilities') {
                return json(200, { ok: true, data: { capabilities: {
                    text: { on: true, model: 'openrouter:openrouter/free', providerType: 'openrouter' },
                    vision: { on: true, model: 'openrouter:google/vision-default', providerType: 'openrouter' },
                } } });
            }
            if (path === '/v1/ai/providers/openrouter' && method === 'PUT') {
                saved = JSON.parse(String(opts.body));
                puts.push({ path, body: saved });
                return json(200, { ok: true, data: {} });
            }
            if (path === '/v1/ai/providers/openrouter/key' && method === 'PUT') { puts.push({ path, body: JSON.parse(String(opts.body)) }); return json(200, { ok: true, data: { saved: true } }); }
            if (path === '/v1/ai/providers') {
                return json(200, { ok: true, data: { providers: [{
                    id: 'openrouter', source: 'owner', type: 'openrouter', title: 'OpenRouter',
                    auth: { type: 'key', has_key: true }, capabilities: saved.capabilities, health: {},
                }] } });
            }
            if (path === '/v1/ai/providers/openrouter/test') { tests.push(JSON.parse(String(opts.body)).capability); return json(200, { ok: true, data: { ok: true } }); }
            return json(404, { ok: false, error: { code: 'NOT_FOUND', message: path } });
        }));
        await sw.saveConnection(null, { provider: 'openrouter', baseUrl: '', apiKey: 'sk-or-v1-test' });
        expect(saved.capabilities.text).toEqual({ enabled: true, pool: true, model: 'openrouter/free' });
        expect(saved.capabilities.vision).toEqual({ enabled: true, pool: true, model: 'google/vision-default' });
        expect(saved.capabilities.image).toEqual({ enabled: true, pool: false });
        expect(puts.map(p => p.path)).toEqual(['/v1/ai/providers/openrouter', '/v1/ai/providers/openrouter/key']);
        expect(tests.sort()).toEqual(['text', 'vision']);
    });

    it('removing a connection no agent keeps a key for deletes it; with an agent\'s key it stays, keyless and out of the pool', async () => {
        const current = {
            id: 'openrouter', source: 'owner', type: 'openrouter', title: 'OpenRouter', auth: { type: 'key', has_key: true },
            capabilities: { text: { enabled: true, pool: true, model: 'openrouter/free' } }, health: {},
        };
        for (const agentHasKey of [false, true]) {
            const calls: string[] = [];
            let put: any = null;
            vi.stubGlobal('fetch', vi.fn(async (path: string, opts: RequestInit) => {
                const method = (opts?.method || 'GET').toUpperCase();
                calls.push(`${method} ${path}`);
                if (path === '/v1/agents') return json(200, { ok: true, data: { agents: [{ name: 'bot' }] } });
                if (path === '/v1/agents/bot/ai-keys') return json(200, { ok: true, data: { providers: agentHasKey ? { openrouter: { set_at: null } } : {} } });
                if (method === 'PUT') put = JSON.parse(String(opts.body));
                return json(200, { ok: true, data: {} });
            }));
            await sw.removeConnection(current);
            if (!agentHasKey) expect(calls).toEqual(['GET /v1/agents', 'GET /v1/agents/bot/ai-keys', 'DELETE /v1/ai/providers/openrouter']);
            else {
                expect(calls).toEqual(['GET /v1/agents', 'GET /v1/agents/bot/ai-keys', 'DELETE /v1/ai/providers/openrouter/key', 'PUT /v1/ai/providers/openrouter']);
                expect(put.capabilities.text).toEqual({ enabled: true, pool: false, model: 'openrouter/free' });
            }
        }
    });
});
