/**
 * @file test/unit/ai-call-hold.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI call must fit before it is sent, and what it holds while it runs (security
 *   review portion 31): every operation on a key the operator pays, the empty answer that is asked
 *   again, a call that names no length, and the owner's daily budget and app caps. The real services
 *   on a real SQLite store; the provider is a function behind the node's own transport, so a test
 *   counts what was really sent.
 *   - DENIAL: calls side by side that together pass a limit; a spent allowance on a provider the
 *     operator set with an environment key; a system prompt that is not text;
 *   - KEPT: a call that fits runs, alone and beside others.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-call-hold.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, providerNet, jsonAnswer, chatAnswer, catalogAnswer, gate, onNodeKey, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { embedForOwner } from '../../src/services/ai/embed.js';
import { generateForOwner } from '../../src/services/ai/image.js';
import { transcribeForOwner } from '../../src/services/ai/transcription.js';
import { streamReply, streamSpeech } from '../../src/services/ai/voice.js';
import { debitAllowance, readAllowance, remainingOf } from '../../src/services/ai/allowance.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { chatCallInputTokens, textCallInputTokens } from '../../src/services/ai/call-size.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';

let node: AiUnitNode;
let n = 0;
/** A node of its own per test: the holds and the call limit are kept per account in the process. */
async function start(opts: Parameters<typeof aiUnitNode>[0] = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-ai-hold-${n++}`, ...opts });
    await loadCatalog(node.storage, node.config);
}
beforeEach(() => { providerNet.reset(); clearHealth('node', NODE_OPENROUTER_ID); });
afterEach(async () => { await node.close(); });

/** 'ran', or the refusal's code. */
const outcome = (p: Promise<unknown>): Promise<string> => p.then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));

/** Start `count` calls together and open the provider once every one is sent or refused. */
async function together(count: number, call: () => Promise<unknown>, answer: () => Response): Promise<string[]> {
    const g = gate();
    providerNet.answer = async () => { await g.wait; return answer(); };
    let refused = 0;
    const all = Array.from({ length: count }, () => outcome(call()).then(o => { if (o !== 'ran') refused++; return o; }));
    for (let i = 0; i < 400 && providerNet.sent.length + refused < count; i++) await new Promise(r => setTimeout(r, 25));
    g.open();
    return Promise.all(all);
}

const count = (out: string[], what: string): number => out.filter(o => o === what).length;
const none = new AbortController().signal;
const quiet = async (): Promise<void> => {};

/** One minute of silence as a WAV: 8000 samples a second, one byte each. */
function wav(seconds: number): Buffer {
    const rate = 8000, data = rate * seconds;
    const b = Buffer.alloc(44 + data);
    b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
    b.write('data', 36); b.writeUInt32LE(data, 40);
    return b;
}

/** Every operation on the node's key: an allowance one call takes whole. A model with no listed price is
 *  held at a rate that is a guess, and a guess takes what is left instead of refusing the call. */
const OPERATIONS: Array<{ name: string; allowance: number; config: Record<string, unknown>; call: () => Promise<unknown>; answer: () => Response }> = [
    {
        name: 'pictures on a model with no listed price', allowance: 0.2, config: { modelDefaultImage: 'stub/picture' },
        call: () => generateForOwner(node.storage, node.config, node.owner, { prompt: 'A cat', caller: 'owner' } as never),
        answer: () => jsonAnswer({ data: [{ b64_json: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') }], usage: { cost: 0.01 } }),
    },
    {
        name: 'transcriptions', allowance: 0.05, config: { modelDefaultStt: 'stub/listen' },
        call: () => transcribeForOwner(node.storage, node.config, node.owner, { audio: { data: wav(200), mime: 'audio/wav', filename: 'a.wav' }, caller: 'owner' } as never),
        answer: () => jsonAnswer({ text: 'Hei', usage: { seconds: 200, cost: 0.01 } }),
    },
    {
        name: 'embeddings', allowance: 0.003, config: { modelDefaultEmbed: 'openai/text-embedding-3-small' },
        call: () => embedForOwner(node.storage, node.config, node.owner, { input: ['a'.repeat(400_000)], caller: 'owner' } as never),
        answer: () => jsonAnswer({ object: 'list', model: 'openai/text-embedding-3-small', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 100_000, total_tokens: 100_000, cost: 0.0005 } }),
    },
    {
        name: 'speech', allowance: 0.03, config: { modelDefaultTts: 'stub/speak', modelDefaultTtsVoice: 'alloy' },
        call: () => streamSpeech(node.storage, node.config, node.owner, { input: 'a'.repeat(1000), response_format: 'mp3', speed: 1, voice: 'alloy', caller: 'owner' } as never, none, quiet),
        answer: () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
    },
    {
        name: 'spoken replies', allowance: 0.015, config: {},
        call: () => streamReply(node.storage, node.config, node.owner, { messages: [{ role: 'user', content: 'Hei' }], caller: 'owner' } as never, none, quiet),
        answer: () => new Response(
            `data: ${JSON.stringify({ model: 'openai/gpt-4o', choices: [{ delta: { content: 'Hei' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.001 } })}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    },
];

describe('F-6857f5f329: every operation on the node\'s key is held against the allowance while it runs', () => {
    it.each(OPERATIONS)('DENIAL: of three $name side by side one is sent, and the rest are refused 402', async (op) => {
        await start({ settings: null, config: onNodeKey(op.allowance, op.config as never) });
        // OpenRouter's speech price list; every other list is empty.
        providerNet.catalog = (url) => (url.includes('output_modalities=speech')
            ? jsonAnswer({ data: [{ id: 'stub/speak', name: 'stub', pricing: { prompt: '0.00002' } }] }) : catalogAnswer(url));
        const out = await together(3, op.call, op.answer);
        expect({ ran: count(out, 'ran'), refused: count(out, 'QUOTA_EXHAUSTED'), out }).toEqual({ ran: 1, refused: 2, out });
        expect(providerNet.sent).toHaveLength(1);
        // KEPT: the hold ends with its call, so the next one runs on what is left.
        providerNet.answer = op.answer;
        expect(await outcome(op.call())).toBe('ran');
    });
});

describe('F-dcb0509f9a: a provider the operator pays with an environment key asks the allowance', () => {
    const operator = {
        aiProviders: JSON.stringify([{
            id: 'op-b', type: 'openai-compatible', title: 'House model', baseUrl: 'https://op.test/v1', auth: { type: 'env', env: 'AIMEAT_AI_KEY_OP_B' },
            capabilities: { text: { enabled: true, model: 'op/model' } },
        }]),
    };
    const ask = (over: Record<string, unknown> = {}) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', provider: 'op-b', caller: 'owner', ...over } as never);
    beforeEach(() => {
        process.env.AIMEAT_AI_KEY_OP_B = 'sk-operator';
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 }, 'op/model');
    });
    afterEach(() => { delete process.env.AIMEAT_AI_KEY_OP_B; });

    it('DENIAL: with the allowance spent the call is refused 402 and nothing is sent', async () => {
        await start({ config: { ...operator, chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse' } });
        await debitAllowance(node.storage, node.config, node.owner, 1);
        await expect(ask()).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED', status: 402 });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: while the allowance lasts it answers, and the call is taken from the allowance', async () => {
        await start({ config: { ...operator, chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse' } });
        expect((await ask()).content).toBe('Hei');
        const left = remainingOf(await readAllowance(node.storage, node.config, node.owner));
        expect(left).toBeCloseTo(1 - 0.02, 6);
    });

    it('KEPT: on a node that gives nobody an allowance it answers, as before, and sends no length nobody named', async () => {
        await start({ config: { ...operator, chatFreeAllowanceUsd: 0, aiNodeKeyWhenSpent: 'refuse' } });
        expect((await ask()).content).toBe('Hei');
        expect(providerNet.sent[0].body.max_tokens).toBeUndefined();
    });
});

describe('F-2602bbefc0, F-ba23965b62: an empty answer is asked again only while another attempt fits', () => {
    const empty = () => chatAnswer('', { prompt_tokens: 100, completion_tokens: 1000, total_tokens: 1100, cost: 0.012 }, 'openai/gpt-4o');
    const ask = () => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', retries: 5, caller: 'owner' } as never);

    it('DENIAL: with room for two attempts of 0.012 USD the third is not sent', async () => {
        await start({ settings: null, config: onNodeKey(0.03) });
        providerNet.answer = empty;
        await expect(ask()).rejects.toMatchObject({ code: 'EMPTY_COMPLETION' });
        expect(providerNet.sent).toHaveLength(2);
        expect(remainingOf(await readAllowance(node.storage, node.config, node.owner))).toBeCloseTo(0.006, 6);
    });

    it('KEPT: the call starts when one attempt fits, and with room it is asked again until it answers', async () => {
        await start({ settings: null, config: onNodeKey(0.0125) });
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 100, completion_tokens: 4, total_tokens: 104, cost: 0.001 }, 'openai/gpt-4o');
        expect((await ask()).content).toBe('Hei');
        await node.close();
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.sent = [];
        providerNet.answer = () => (providerNet.sent.length < 4 ? empty() : chatAnswer('Hei', { prompt_tokens: 100, completion_tokens: 4, total_tokens: 104, cost: 0.001 }, 'openai/gpt-4o'));
        expect((await ask()).content).toBe('Hei');
        expect(providerNet.sent).toHaveLength(4);
    });
});

describe('F-16d70d9927, F-f82774d1d0: calls side by side are held against the owner\'s own limits', () => {
    const answer = () => chatAnswer('Hei', { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: 0.02 });
    const ask = (over: Record<string, unknown> = {}) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...over } as never);

    it('DENIAL: an agent\'s first calls of the day that name no length do not all pass its cap', async () => {
        await start({ settings: { agent_quotas: { scout: { daily_usd: 0.05 } } } });
        const out = await together(4, () => ask({ agent: 'scout', caller: 'agent' }), answer);
        expect({ ran: count(out, 'ran'), refused: count(out, 'AGENT_QUOTA_EXHAUSTED') }).toEqual({ ran: 1, refused: 3 });
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: calls together past the daily budget are refused 402', async () => {
        await start({ settings: { daily_budget_usd: 0.05 } });
        const out = await together(4, ask, answer);
        expect({ ran: count(out, 'ran'), refused: count(out, 'QUOTA_EXHAUSTED') }).toEqual({ ran: 1, refused: 3 });
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: calls of one app together past the app\'s cap are refused 402, and another app still runs', async () => {
        await start({ settings: { app_quotas: { 'notes.html': { daily_usd: 0.05 } } } });
        const g = gate();
        providerNet.answer = async () => { await g.wait; return answer(); };
        const mine = [0, 1, 2].map(() => outcome(ask({ appId: 'notes.html' })));
        const other = outcome(ask({ appId: 'maps.html' }));
        await new Promise(r => setTimeout(r, 400));
        g.open();
        const out = await Promise.all(mine);
        expect({ ran: count(out, 'ran'), refused: count(out, 'APP_QUOTA_EXHAUSTED'), other: await other }).toEqual({ ran: 1, refused: 2, other: 'ran' });
    });

    it('KEPT: calls that fit run side by side, and one after another up to the budget', async () => {
        await start({ settings: { daily_budget_usd: 5 } });
        expect(count(await together(6, ask, answer), 'ran')).toBe(6);
        await node.close();
        await start({ settings: { daily_budget_usd: 0.05 } });
        providerNet.answer = answer;
        const out: string[] = [];
        for (let i = 0; i < 4; i++) out.push(await outcome(ask()));
        expect(out).toEqual(['ran', 'ran', 'ran', 'QUOTA_EXHAUSTED']);
    });
});

describe('F-89a2dea6d4, F-4e31489954: a call\'s size is what it sends', () => {
    const ask = (systemPrompt: unknown) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', systemPrompt, caller: 'owner' } as never);

    it('DENIAL: a system prompt that is a list, an object or longer than a prompt may be is refused before anything is sent', async () => {
        await start();
        providerNet.answer = () => chatAnswer('Hei');
        for (const wrong of [[{ role: 'system', content: 'x'.repeat(1000) }], { content: 'x', length: 0 }]) {
            await expect(ask(wrong)).rejects.toMatchObject({ code: 'INVALID_BODY', status: 400 });
        }
        await expect(ask('x'.repeat(200_001))).rejects.toMatchObject({ code: 'PROMPT_TOO_LONG', status: 400 });
        expect(providerNet.sent).toHaveLength(0);
        // KEPT: text is sent, an empty one and none too.
        for (const right of ['You are brief.', '', undefined]) expect((await ask(right)).content).toBe('Hei');
    });

    it('a picture or a file named by its address counts as a picture or a file, not as its address', () => {
        const picture = { type: 'image_url', image_url: { url: 'https://example.org/a.png' } };
        const file = { type: 'file', file: { filename: 'a.pdf', file_data: 'https://example.org/a.pdf' } };
        expect(chatCallInputTokens({ messages: [{ role: 'user', content: Array(20).fill(picture) }] })).toBeGreaterThanOrEqual(20_000);
        expect(chatCallInputTokens({ messages: [{ role: 'user', content: [file] }] })).toBeGreaterThanOrEqual(50_000);
    });

    it('a text file counts its characters whatever type the caller calls it', () => {
        const text = Buffer.from('word '.repeat(20_000));
        const tokens = (mediaType: string) => textCallInputTokens({ prompt: 'Hei', files: [{ data: new Uint8Array(text), mediaType, filename: 'a' } as never] });
        expect(tokens('application/octet-stream')).toBeGreaterThanOrEqual(tokens('text/plain'));
        expect(tokens('text/plain')).toBeGreaterThanOrEqual(25_000);
    });
});
