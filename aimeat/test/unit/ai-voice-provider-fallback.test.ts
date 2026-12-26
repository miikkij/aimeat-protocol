/**
 * @file test/unit/ai-voice-provider-fallback.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/ai/stream and POST /v1/ai/speak take `provider` and `fallback`, as
 *   POST /v1/ai/complete does:
 *     - `fallback: false` keeps the call on its first provider, and a named provider answers alone;
 *     - neither field reaches further than the person's own rules: `fallback: true` turns no fallback on
 *       that is off, a named provider answers under the model list, and an unknown one is refused;
 *     - a call without them answers as before, on the next provider when the first one fails.
 *
 *   The two providers are functions of the test; the routes, the plan and the rules are the node's own.
 * @usage cd aimeat && npx vitest run test/unit/ai-voice-provider-fallback.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 56, decision of 2026-12-26).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, jsonAnswer, providerNet, sseAnswer, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { aiRouter } from '../../src/routes/ai.js';

const PROVIDERS = JSON.stringify(['one', 'two'].map(id => ({
    id, type: 'openai-compatible', title: id, baseUrl: `https://${id}.test/v1`, auth: { type: 'env', env: 'AIMEAT_AI_KEY_VOICE_STUB' },
    capabilities: { text: { enabled: true, model: `${id}/text` }, speech: { enabled: true, model: `${id}/speech`, voice: 'nova' } },
})));

let node: AiUnitNode;
let n = 0;
/** Alice's order is `one`, then `two`. Provider `one` is down. */
async function start(rules: Record<string, unknown> = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-voice-route-${n++}`, settings: null, config: { aiProviders: PROVIDERS }, routers: (c, s) => [aiRouter(c, s)] });
    await loadCatalog(node.storage, node.config);
    await node.record('ai.routing.owner', { version: 1, defaults: { text: ['one', 'two'], speech: ['one', 'two'] }, rules: { onlyTested: false, speechVoiceMayChange: true, ...rules } });
}
const reset = () => { for (const id of ['one', 'two']) clearHealth('node', id); };
beforeEach(() => {
    process.env.AIMEAT_AI_KEY_VOICE_STUB = 'sk-stub';
    providerNet.reset(); reset();
    providerNet.answer = (call: SentCall) => {
        if (call.url.startsWith('https://one.test')) return jsonAnswer({ error: { message: 'down for a moment' } }, 503);
        if (call.url.endsWith('/audio/speech')) return new Response(new Uint8Array(480), { status: 200, headers: { 'content-type': 'audio/pcm' } });
        return sseAnswer([`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hei' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\n`, 'data: [DONE]\n\n']);
    };
});
afterEach(async () => { await node?.close(); reset(); delete process.env.AIMEAT_AI_KEY_VOICE_STUB; });

type Said = { status: number; code?: string; model?: string };
const CALLS: Array<[string, Record<string, unknown>]> = [
    ['/v1/ai/stream', { app_id: 'shop', messages: [{ role: 'user', content: 'Hei' }] }],
    ['/v1/ai/speak', { app_id: 'shop', input: 'Hei', response_format: 'pcm' }],
];
async function post(path: string, body: Record<string, unknown>): Promise<Said> {
    const res = await fetch(node.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) return { status: res.status, code: (JSON.parse(text) as { error: { code: string } }).error.code };
    const last = JSON.parse(text.trim().split('\n').at(-1)!) as { type: string; model: string };
    expect(last.type, text).toBe('done');
    return { status: res.status, model: last.model };
}
/** The providers the node asked, in order. */
const asked = () => providerNet.sent.map(c => new URL(c.url).hostname.split('.')[0]);

describe.each(CALLS)('%s', (path, body) => {
    const kind = path.endsWith('speak') ? 'speech' : 'text';

    it('without the fields, and with fallback: true, the next provider answers', async () => {
        await start();
        expect(await post(path, body)).toEqual({ status: 200, model: `two/${kind}` });
        reset();
        expect(await post(path, { ...body, fallback: true })).toEqual({ status: 200, model: `two/${kind}` });
        expect(asked()).toEqual(['one', 'two', 'one', 'two']);
    });

    it('fallback: false keeps the call on its first provider', async () => {
        await start();
        expect(await post(path, { ...body, fallback: false })).toMatchObject({ status: 502 });
        expect(asked()).toEqual(['one']);
    });

    it('a named provider answers, and answers alone', async () => {
        await start();
        expect(await post(path, { ...body, provider: 'two', fallback: false })).toEqual({ status: 200, model: `two/${kind}` });
        expect(await post(path, { ...body, provider: 'one', fallback: true })).toMatchObject({ status: 502 });
        expect(asked()).toEqual(['two', 'one']);
    });

    it('fallback: true does not turn on a fallback the person turned off', async () => {
        await start({ fallback: false });
        expect(await post(path, { ...body, fallback: true })).toMatchObject({ status: 502 });
        expect(asked()).toEqual(['one']);
    });

    it('a model outside the person\'s list at a named provider, and a provider nobody has, are refused before any call', async () => {
        await start();
        await node.record('ai.policy.models', { version: 1, mode: 'custom', allow: [`openai-compatible:one/${kind}`], appliesTo: { owner: true, chat: true, agents: true, apps: true }, apps: {}, agents: {} });
        expect(await post(path, { ...body, provider: 'two', model: `two/${kind}`, fallback: false })).toEqual({ status: 403, code: 'AI_MODEL_NOT_ALLOWED' });
        expect((await post(path, { ...body, provider: 'nobody', fallback: false })).status).toBe(400);
        expect(asked()).toEqual([]);
    });

    it('a fallback that is not true or false is refused', async () => {
        await start();
        expect(await post(path, { ...body, fallback: 'no' })).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(asked()).toEqual([]);
    });
});
