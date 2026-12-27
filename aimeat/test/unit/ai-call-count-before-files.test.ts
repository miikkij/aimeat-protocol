/**
 * @file test/unit/ai-call-count-before-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored files of an AI call are read after the call is counted against the account's
 *   AI call limit, and the reading stops at the ceiling of the call (security review portion 31,
 *   F-6e0370d5a2); and a speech test is an agent's own call when an agent runs it (F-2fc13432d1). The
 *   real routes, MCP tools and services on a real SQLite store, with the provider behind the node's own
 *   transport; the bytes loaded are counted at the store.
 *   - DENIAL: a call over the limit loads no file; a set of files over the ceiling loads at most the
 *     ceiling;
 *   - KEPT: the largest legal set of files runs, and each call is counted once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-call-count-before-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPair } from 'jose';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, catalogAnswer, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiRouter } from '../../src/routes/ai.js';
import { messagesRouter } from '../../src/routes/messages.js';
import { registerAiImageTool } from '../../src/mcp/ai-image.js';
import { registerAiCapabilityTools } from '../../src/mcp/ai-capabilities.js';
import { testProvider } from '../../src/services/ai/provider-test.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';

const MB = 1024 * 1024;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let node: AiUnitNode;
let n = 0;
let loaded = 0;

/** A node whose account may start `max` AI calls a minute, with models for every operation. */
async function start(max: number): Promise<void> {
    node = await aiUnitNode({
        nodeId: `aimeat-count-first-${n++}`, settings: null,
        config: onNodeKey(20, { modelDefaultImage: 'stub/picture', modelDefaultStt: 'stub/listen', modelDefaultTts: 'stub/speak', ttsVoiceDefault: 'alloy', sttMaxMb: 5, rateLimits: { openrouter: { windowMs: 60_000, max } } as never }),
        routers: (config, storage) => [aiRouter(config, storage), messagesRouter(config, storage, new Map())],
    });
    const read = node.storage.getStorageFile.bind(node.storage);
    node.storage.getStorageFile = async (owner, key) => { const f = await read(owner, key); loaded += f?.data.length ?? 0; return f; };
    await node.storage.createAgent({ name: 'scout', owner: 'alice', gaii: agentOf(), capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now(), lastSeen: now() } as never);
}
beforeAll(async () => {
    const pair = await generateKeyPair('EdDSA', { extractable: true });
    initDownloadTokenKeys(pair.privateKey as CryptoKey, pair.publicKey as CryptoKey);
});
const now = (): string => new Date().toISOString();
const agentOf = (): string => `scout#${node.owner}`;

beforeEach(() => {
    providerNet.reset(); clearHealth('node', NODE_OPENROUTER_ID); loaded = 0;
    providerNet.catalog = (url) => (url.includes('output_modalities=speech')
        ? jsonAnswer({ data: [{ id: 'stub/speak', pricing: { prompt: '0.000015' }, supported_voices: ['alloy'] }] }) : catalogAnswer(url));
    providerNet.answer = (call) => {
        if (/transcri/.test(call.url)) return jsonAnswer({ text: 'Hei', usage: { seconds: 1, cost: 0.001 } });
        if (/speech/.test(call.url)) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
        if (/image/.test(call.url)) return jsonAnswer({ data: [{ b64_json: PNG.toString('base64') }], usage: { cost: 0.01 } });
        return chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.001 });
    };
});
afterEach(async () => { await node.close(); });

async function file(key: string, bytes: number, mimeType: string, owner = node.owner): Promise<{ storage_key: string }> {
    const data = Buffer.alloc(bytes);
    if (mimeType === 'image/png') PNG.copy(data);
    await node.storage.createStorageFile({ key, ownerGaii: owner, visibility: 'private', mimeType, size: bytes, data, tags: [], createdAt: now() });
    return { storage_key: key };
}
async function post(path: string, body: unknown): Promise<{ status: number; code?: string; retryAfter: string | null; data?: Record<string, unknown> }> {
    const r = await fetch(`${node.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const b = await r.json() as { error?: { code: string }; data?: Record<string, unknown> };
    return { status: r.status, code: b.error?.code, retryAfter: r.headers.get('retry-after'), data: b.data };
}
/** The node MCP tools as the agent scout calls them: the text of the answer. */
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
    const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
    const mcp = { registerTool: (t: string, ...rest: unknown[]) => { tools.set(t, rest[rest.length - 1] as never); } };
    registerAiImageTool(mcp as never, node.storage, node.config, agentOf);
    registerAiCapabilityTools(mcp as never, node.storage, node.config, agentOf);
    return (await tools.get(name)!(args)).content[0]!.text;
}
/** An audio message alice received, with its recording in her storage. */
async function voiceMessage(key: string): Promise<string> {
    await node.storage.createDirectMessage({
        id: 'msg-1', ownerGhii: node.owner, conversationId: 'c', senderGhii: node.owner, recipientGhii: node.owner.replace('alice', 'bob'), body: '',
        direction: 'outbound', status: 'sent', origin: 'local', originNodeId: node.config.nodeId, createdAt: now(),
        attachments: [{ id: 'a1', inline: false, storageKey: key, ownerGhii: node.owner, originNodeId: node.config.nodeId, mode: 'reference', mime: 'audio/webm', size: 4, kind: 'audio' }],
    } as never);
    return '/v1/messages/msg-1/attachments/a1/transcribe';
}

describe('F-6e0370d5a2: a call over the account\'s limit loads no stored file', () => {
    it('DENIAL: POST /v1/ai/image, /v1/ai/transcribe and a message\'s transcription answer 429 with Retry-After, and nothing is loaded', async () => {
        await start(1);
        const picture = await file('a.png', MB, 'image/png');
        const audio = await file('a.webm', MB, 'audio/webm');
        const message = await voiceMessage(audio.storage_key);
        expect((await post('/v1/ai/image', { prompt: 'A cat' })).status).toBe(200);
        loaded = 0;
        for (const [path, body] of [['/v1/ai/image', { prompt: 'A cat', reference_images: [picture] }], ['/v1/ai/transcribe', audio], [message, {}]] as const) {
            const r = await post(path, body);
            expect({ path, status: r.status, code: r.code }).toEqual({ path, status: 429, code: 'RATE_LIMITED' });
            expect(Number(r.retryAfter)).toBeGreaterThan(0);
        }
        expect(loaded).toBe(0);
    });

    it('DENIAL: aimeat_image_generate and aimeat_ai_transcribe refuse the same way', async () => {
        await start(1);
        const picture = await file('a.png', MB, 'image/png', agentOf());
        const audio = await file('a.webm', MB, 'audio/webm', agentOf());
        expect((await post('/v1/ai/image', { prompt: 'A cat' })).status).toBe(200);
        loaded = 0;
        expect(await tool('aimeat_image_generate', { prompt: 'A cat', reference_images: [picture] })).toContain('RATE_LIMITED');
        expect(await tool('aimeat_ai_transcribe', audio)).toContain('RATE_LIMITED');
        expect(loaded).toBe(0);
    });

    it('KEPT: a call with stored files is counted once, on every surface', async () => {
        await start(5);
        const picture = await file('a.png', MB, 'image/png');
        const audio = await file('a.webm', MB, 'audio/webm');
        const own = await file('b.png', MB, 'image/png', agentOf());
        const heard = await file('b.webm', MB, 'audio/webm', agentOf());
        const message = await voiceMessage(audio.storage_key);
        expect(await post('/v1/ai/image', { prompt: 'A cat', reference_images: [picture] })).toMatchObject({ status: 200, data: { reference_count: 1 } });
        expect(await post('/v1/ai/transcribe', audio)).toMatchObject({ status: 200, data: { text: 'Hei' } });
        expect(await post(message, {})).toMatchObject({ status: 200, data: { reused: false } });
        expect(await tool('aimeat_image_generate', { prompt: 'A cat', reference_images: [own] })).toContain('"reference_count":1');
        expect(await tool('aimeat_ai_transcribe', heard)).toContain('"text":"Hei"');
        expect((await post('/v1/ai/transcribe', audio)).code).toBe('RATE_LIMITED');
    });

    it('KEPT: a request with no prompt, an unreadable temperature or an inline recording is answered as before', async () => {
        await start(1);
        const picture = await file('a.png', MB, 'image/png');
        expect(await post('/v1/ai/image', { prompt: ' ', reference_images: [picture] })).toMatchObject({ status: 400, code: 'INVALID_BODY' });
        expect(await post('/v1/ai/transcribe', { storage_key: 'a.png', temperature: 9 })).toMatchObject({ status: 400, code: 'INVALID_BODY' });
        expect(await post('/v1/ai/transcribe', { audio_base64: Buffer.alloc(64).toString('base64') })).toMatchObject({ status: 200 });
    });
});

describe('F-6e0370d5a2: the reading stops at the ceiling', () => {
    it('DENIAL: sixteen pictures of 5 MB load at most 40 MB before the refusal', async () => {
        await start(5);
        const reference_images = await Promise.all(Array.from({ length: 16 }, (_, i) => file(`p${i}.png`, 5 * MB, 'image/png')));
        expect(await post('/v1/ai/image', { prompt: 'A cat', reference_images })).toMatchObject({ status: 400, code: 'FILES_TOO_LARGE' });
        expect(loaded).toBeLessThanOrEqual(40 * MB);
    });

    it('DENIAL: five files of 15 MB and a recording over the node\'s limit load no more than is allowed', async () => {
        await start(5);
        const files = await Promise.all(Array.from({ length: 5 }, (_, i) => file(`d${i}.pdf`, 15 * MB, 'application/pdf')));
        expect(await post('/v1/ai/complete', { prompt: 'Read', files })).toMatchObject({ status: 400, code: 'FILES_TOO_LARGE' });
        expect(loaded).toBeLessThanOrEqual(20 * MB);
        loaded = 0;
        const audio = await file('long.webm', 6 * MB, 'audio/webm');
        expect(await post('/v1/ai/transcribe', audio)).toMatchObject({ status: 400, code: 'AUDIO_TOO_LARGE' });
        expect(await post(await voiceMessage(audio.storage_key), {})).toMatchObject({ status: 400, code: 'AUDIO_TOO_LARGE' });
        expect(loaded).toBe(0);
    });

    it('KEPT: 40 MB of pictures, 20 MB of files and a recording of exactly the limit run', async () => {
        await start(5);
        const pictures = await Promise.all(Array.from({ length: 3 }, (_, i) => file(`p${i}.png`, 10 * MB, 'image/png')));
        const mask = await file('mask.png', 10 * MB, 'image/png');
        expect(await post('/v1/ai/image', { prompt: 'A cat', reference_images: pictures, mask })).toMatchObject({ status: 200, data: { reference_count: 3 } });
        const files = await Promise.all(Array.from({ length: 2 }, (_, i) => file(`d${i}.pdf`, 10 * MB, 'application/pdf')));
        expect(await post('/v1/ai/complete', { prompt: 'Read', files })).toMatchObject({ status: 200, data: { content: 'Hei' } });
        expect(await post('/v1/ai/transcribe', await file('ok.webm', 5 * MB, 'audio/webm'))).toMatchObject({ status: 200, data: { text: 'Hei' } });
    }, 60_000);
});

describe('F-2fc13432d1: a speech test an agent runs is the agent\'s call', () => {
    const run = (): Promise<unknown> => testProvider(node.storage, node.config, node.owner, { provider: NODE_OPENROUTER_ID, capability: 'speech', agent: 'scout', caller: 'agent' });

    it('DENIAL: an agent whose daily cap is used up does not run it', async () => {
        await start(5);
        await node.record('openrouter.settings', { agent_quotas: { scout: { daily_usd: 0 } } });
        await expect(run()).rejects.toMatchObject({ code: 'AGENT_QUOTA_EXHAUSTED', status: 402 });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: under its cap it runs, and the spend is the agent\'s in the day', async () => {
        await start(5);
        await node.record('openrouter.settings', { agent_quotas: { scout: { daily_usd: 1 } } });
        expect(await run()).toMatchObject({ ok: true, capability: 'speech', key_source: 'node' });
        const day = await node.usage() as { per_agent?: Record<string, { calls: number }> };
        expect(day.per_agent?.scout?.calls).toBe(1);
    });
});
