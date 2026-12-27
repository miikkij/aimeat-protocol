/**
 * @file test/unit/ai-call-settle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI call cost is recorded, whichever way the call ends: attempts that answered
 *   nothing before a failure, a client that leaves, a call that is cancelled or times out, a provider
 *   that counts no tokens, speech on a provider that reports no charge, and an extension provider asked
 *   in the chat form. And the node's key is marked spent for everybody only when it is (security review
 *   portion 31: F-f485771574, F-30415f996c, F-13ab46aa2d, F-53824357d8, F-67763425b8, F-8ecd957445,
 *   F-dcdc226a4a, and the coherence review's C5 and C7).
 *
 *   The provider is a function of the test; the store, the routes, the plan, the holds and the ledger
 *   are the node's own.
 * @usage cd aimeat && npx vitest run test/unit/ai-call-settle.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-25 — Round 2 runs with the clock at noon: a run that passed midnight was red.
 *   v1.1.0 — 2026-12-22 — Round 2, from the change-prover: a cancelled call is debited by what it holds,
 *     an answer with an HTTP status is no unanswered call, the length a WAV header claims, a usage record
 *     the account broke, and a call answered after its account was erased.
 *   v1.0.0 — 2026-12-22 — Initial, with the fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, catalogAnswer, chatAnswer, gate, jsonAnswer, onNodeKey, providerNet, sseAnswer, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { streamReply, streamSpeech } from '../../src/services/ai/voice.js';
import { transcribeForOwner } from '../../src/services/ai/transcription.js';
import { embedForOwner } from '../../src/services/ai/embed.js';
import { generateForOwner } from '../../src/services/ai/image.js';
import { audioSecondsOf } from '../../src/services/ai/internal/call-estimate.js';
import { nodeKeyRoomUsd } from '../../src/services/ai/node-key-hold.js';
import { runAiFunction } from '../../src/services/ai-functions/run.js';
import { checkDefinition } from '../../src/services/ai-functions-record/definition.js';
import { readRuns } from '../../src/services/ai-functions/internal/trace.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { openAiChat } from '../../src/services/ai/gateway.js';
import { moveAllowancesOnce, readAllowance, remainingOf } from '../../src/services/ai/allowance.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { nodeKeySpent, resetNodeKeyBalanceForTests } from '../../src/services/ai/node-key-balance.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';
import { llmProxyRouter } from '../../src/routes/llm-proxy.js';
import { aiRouter } from '../../src/routes/ai.js';

let node: AiUnitNode;
let n = 0;
async function start(opts: Parameters<typeof aiUnitNode>[0] = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-ai-settle-${n++}`, routers: (c, s) => [llmProxyRouter(c, s), aiRouter(c, s), memoryRouter(c, s)], ...opts });
    await loadCatalog(node.storage, node.config);
}
beforeEach(() => { providerNet.reset(); clearHealth('node', NODE_OPENROUTER_ID); resetNodeKeyBalanceForTests(); });
afterEach(async () => { await node?.close(); resetNodeKeyBalanceForTests(); });

const left = async () => remainingOf(await readAllowance(node.storage, node.config, node.owner));
const ask = (over: Record<string, unknown> = {}) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...over } as never);
const post = (path: string, body: unknown, signal?: AbortSignal) => fetch(`${node.base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
});
const CHAT = { messages: [{ role: 'user', content: 'Summarise the week.' }] };
async function until(done: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400 && !done(); i++) await new Promise(r => setTimeout(r, 10));
    if (!done()) throw new Error(`never happened: ${what}`);
}

/** A provider that takes the call and never answers: it ends when the node cancels it, as fetch does. */
const neverAnswers = (call: SentCall): Promise<Response> => new Promise((_, no) => {
    const stop = () => no(call.signal?.reason instanceof Error ? call.signal.reason : new DOMException('This operation was aborted', 'AbortError'));
    if (call.signal?.aborted) stop(); else call.signal?.addEventListener('abort', stop, { once: true });
});

/** A stream that sends these chunks and then stays open until the node cancels it. */
const staysOpen = (chunks: string[]) => (call: SentCall): Response => {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
        start(c) {
            for (const chunk of chunks) c.enqueue(enc.encode(chunk));
            call.signal?.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch { /* read to its end */ } }, { once: true });
        },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const delta = (content: string, model = 'openai/gpt-4o') => `data: ${JSON.stringify({ model, choices: [{ delta: { content } }] })}\n\n`;

describe('F-f485771574: empty answers that were paid for, before an attempt that failed', () => {
    const emptyThen = (status: number) => () => (providerNet.sent.length <= 2
        ? chatAnswer('', { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300, cost: 0.01 }, 'openai/gpt-4o')
        : jsonAnswer({ error: { message: 'refused' } }, status));

    it.each([429, 500])('DENIAL: two paid empty answers and then HTTP %s are debited from the allowance', async (status) => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.answer = emptyThen(status);
        await expect(ask({ retries: 5 })).rejects.toBeTruthy();
        expect(await left()).toBeCloseTo(0.98, 6);
        expect(node.ledger.map(r => r.costUsd).reduce((a, b) => a + b, 0)).toBeCloseTo(0.02, 6);
    });
});

describe('F-30415f996c, F-53824357d8: the client of the chat proxy leaves', () => {
    it('DENIAL: a stream left before its usage frame counts the tools the call sent, on the node\'s key', async () => {
        await start({ settings: null, config: onNodeKey(5) });
        providerNet.answer = staysOpen([delta('Hei')]);
        const tools = [{ type: 'function', function: { name: 'write', description: 'word '.repeat(8000), parameters: { type: 'object' } } }];
        const stop = new AbortController();
        const res = await post('/v1/llm/chat/completions', { ...CHAT, tools, stream: true }, stop.signal);
        await res.body!.getReader().read();
        stop.abort();
        await until(() => node.ledger.length > 0, 'the usage row');
        // 40 000 characters of tools are 10 000 tokens or more; the messages alone are under 30.
        expect(node.ledger[0].promptTokens).toBeGreaterThanOrEqual(10_000);
        expect(node.ledger[0].source).toBe('llm-proxy:estimated');
        expect(await left()).toBeLessThan(5 - 0.02);
    });

    it('DENIAL: a whole answer is settled at its real cost although its client left', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        let open: () => void = () => {};
        const answered = new Promise<void>(r => { open = r; });
        providerNet.answer = async (call) => {
            await Promise.race([answered, neverAnswers(call)]);
            return chatAnswer('Hei', { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.03 }, 'openai/gpt-4o');
        };
        const stop = new AbortController();
        const gone = post('/v1/llm/chat/completions', CHAT, stop.signal).catch(() => 'left');
        await until(() => providerNet.sent.length === 1, 'the call was sent');
        stop.abort();
        expect(await gone).toBe('left');
        await new Promise(r => setTimeout(r, 60));
        open();
        await until(() => node.ledger.length > 0, 'the usage row');
        expect(node.ledger[0]).toMatchObject({ costUsd: 0.03, source: 'llm-proxy', apiKeyScope: 'node' });
        expect(await left()).toBeCloseTo(0.97, 6);
    });

    it('DENIAL: a stream left before the provider\'s first byte is recorded at its input\'s price', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.answer = neverAnswers;
        const stop = new AbortController();
        const gone = post('/v1/llm/chat/completions', { messages: [{ role: 'user', content: 'word '.repeat(8000) }], stream: true }, stop.signal).catch(() => 'left');
        await until(() => providerNet.sent.length === 1, 'the call was sent');
        stop.abort();
        await gone;
        await until(() => node.ledger.length > 0, 'the usage row');
        expect(node.ledger[0].source).toBe('llm-proxy:failed-cancelled-estimated');
        expect(node.ledger[0].costUsd).toBeGreaterThan(0.01);
        expect(await left()).toBeCloseTo(1 - node.ledger[0].costUsd, 6);
    });

    it('KEPT: a stream still stops the provider when its client leaves', async () => {
        await start();
        providerNet.answer = staysOpen([delta('Hei', 'stub/model')]);
        const stop = new AbortController();
        const res = await post('/v1/llm/chat/completions', { ...CHAT, stream: true }, stop.signal);
        await res.body!.getReader().read();
        stop.abort();
        await until(() => providerNet.sent[0].signal?.aborted === true, 'the provider call was cancelled');
        await until(() => node.ledger.length > 0, 'the usage row');
        expect(node.ledger[0].apiKeyScope).toBe('own');
    });
});

describe('F-13ab46aa2d: the client of a transcription leaves', () => {
    it('DENIAL: the finished transcription is recorded and taken from the allowance', async () => {
        await start({ settings: null, config: onNodeKey(1, { modelDefaultStt: 'stub/listen' } as never) });
        let open: () => void = () => {};
        const answered = new Promise<void>(r => { open = r; });
        providerNet.answer = async (call) => {
            await Promise.race([answered, neverAnswers(call)]);
            return jsonAnswer({ text: 'Hei', usage: { seconds: 120, cost: 0.02 } });
        };
        const stop = new AbortController();
        const gone = post('/v1/ai/transcribe', { audio_base64: Buffer.alloc(40_000).toString('base64'), mime: 'audio/webm' }, stop.signal).catch(() => 'left');
        await until(() => providerNet.sent.length === 1, 'the call was sent');
        stop.abort();
        expect(await gone).toBe('left');
        await new Promise(r => setTimeout(r, 60));
        open();
        await until(() => node.ledger.length > 0, 'the usage row');
        expect(node.ledger[0].costUsd).toBeCloseTo(0.02, 6);
        expect(await left()).toBeCloseTo(0.98, 6);
    });
});

describe('F-67763425b8: a call that is cancelled or times out after it was sent', () => {
    async function cancelled(over: Record<string, unknown> = {}): Promise<void> {
        providerNet.answer = neverAnswers;
        const stop = new AbortController();
        const call = ask({ prompt: 'word '.repeat(8000), signal: stop.signal, ...over }).then(() => 'ran', () => 'failed');
        await until(() => providerNet.sent.length === 1, 'the call was sent');
        stop.abort();
        expect(await call).toBe('failed');
    }

    it('DENIAL: on the node\'s key its input is recorded as an estimate and debited', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        await cancelled();
        expect(node.ledger).toHaveLength(1);
        expect(node.ledger[0].source).toMatch(/:failed-cancelled-estimated$/);
        expect(node.ledger[0].costUsd).toBeGreaterThan(0.01);
        expect(await left()).toBeCloseTo(1 - node.ledger[0].costUsd, 6);
    });

    it('KEPT: on the person\'s own key nothing is estimated: no usage row and no part of the budget', async () => {
        await start();
        await cancelled();
        expect(node.ledger).toHaveLength(0);
        expect(await node.usage()).toBeNull();
    });

    it('KEPT: a call cancelled before anything was sent costs nothing', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        const stop = new AbortController();
        stop.abort();
        await expect(ask({ signal: stop.signal })).rejects.toBeTruthy();
        expect(providerNet.sent).toHaveLength(0);
        expect(await left()).toBe(1);
    });

    it('KEPT: a provider that refuses the connection billed nothing', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }); };
        await expect(ask()).rejects.toBeTruthy();
        expect(await left()).toBe(1);
    });
});

describe('F-8ecd957445: one account\'s too-large request does not end the node\'s key for everybody', () => {
    const balance = (remaining: number | null) => (url: string): Response => (/\/key$/.test(url)
        ? jsonAnswer({ data: { limit: remaining === null ? null : 10, limit_remaining: remaining, usage: 9 } }) : catalogAnswer(url));
    const refused = () => jsonAnswer({ error: { message: 'This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 400.' } }, 402);

    it('DENIAL: a 402 while the key still has money leaves the key open', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.catalog = balance(0.5);
        providerNet.answer = refused;
        await expect(ask()).rejects.toBeTruthy();
        expect(await nodeKeySpent(node.config)).toBe(false);
        // The next call is asked of the provider and answers.
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 }, 'openai/gpt-4o');
        expect((await ask()).content).toBe('Hei');
    });

    it('KEPT: a 402 with nothing left marks the key spent, so the next call is refused without asking', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.catalog = balance(0);
        providerNet.answer = refused;
        await expect(ask()).rejects.toBeTruthy();
        expect(await nodeKeySpent(node.config)).toBe(true);
        const sent = providerNet.sent.length;
        await expect(ask()).rejects.toMatchObject({ status: 402 });
        expect(providerNet.sent).toHaveLength(sent);
    });
});

describe('F-dcdc226a4a: an extension provider\'s charge in the chat form', () => {
    const target = {
        type: 'extension' as const, baseUrl: 'extension:house-ai', key: undefined,
        runExtension: async () => ({ text: 'Hei', usage: { inputTokens: 12, outputTokens: 3, costUsd: 0.04 } }),
    };

    it('DENIAL: the whole answer and the stream both carry what the extension charged', async () => {
        const whole = await (await openAiChat(target, 'house/model', { model: 'house/model', ...CHAT } as never)).json() as { usage: Record<string, unknown> };
        expect(whole.usage).toMatchObject({ prompt_tokens: 12, completion_tokens: 3, cost: 0.04 });
        const text = await (await openAiChat(target, 'house/model', { model: 'house/model', ...CHAT, stream: true, stream_options: { include_usage: true } } as never)).text();
        const usage = text.split('\n').filter(l => l.startsWith('data: {')).map(l => JSON.parse(l.slice(6)) as { usage?: { cost?: number } }).find(f => f.usage)?.usage;
        expect(usage).toMatchObject({ prompt_tokens: 12, completion_tokens: 3, cost: 0.04 });
    });
});

describe('C5: a provider that counts no tokens', () => {
    it('DENIAL: a text call records the tokens it sent and got, and a price', async () => {
        await start();
        providerNet.answer = () => chatAnswer('A long enough answer to count.');
        const r = await ask({ prompt: 'word '.repeat(2000) });
        expect(node.ledger[0].promptTokens).toBeGreaterThan(1000);
        expect(node.ledger[0].completionTokens).toBeGreaterThan(0);
        expect(r.usage.costUsd).toBeGreaterThan(0);
    });

    it.each([false, true])('DENIAL: the chat proxy does too (stream: %s)', async (stream) => {
        await start();
        providerNet.answer = () => (stream
            ? sseAnswer([delta('A long enough answer to count.', 'stub/model'), 'data: [DONE]\n\n']) : chatAnswer('A long enough answer to count.'));
        await (await post('/v1/llm/chat/completions', { messages: [{ role: 'user', content: 'word '.repeat(2000) }], stream })).text();
        await until(() => node.ledger.length > 0, 'the usage row');
        expect(node.ledger[0].promptTokens).toBeGreaterThan(1000);
        expect(node.ledger[0].completionTokens).toBeGreaterThan(0);
        expect(node.ledger[0].costUsd).toBeGreaterThan(0);
    });

    it('KEPT: what the provider counts is recorded as it says, and a model on this machine costs nothing', async () => {
        await start();
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9, cost: 0.001 });
        await ask();
        expect(node.ledger[0]).toMatchObject({ promptTokens: 7, completionTokens: 2, costUsd: 0.001 });
        await node.close();
        await start({ settings: null, config: { aiProviders: JSON.stringify([{
            id: 'here', type: 'local', title: 'On this machine', baseUrl: 'http://127.0.0.1:11434/v1', auth: { type: 'none' },
            capabilities: { text: { enabled: true, model: 'llama3' } },
        }]) } });
        providerNet.answer = () => chatAnswer('Hei', undefined, 'llama3');
        expect((await ask({ provider: 'here' })).usage.costUsd).toBe(0);
    });
});

describe('C7: speech on a provider that reports no charge', () => {
    it('DENIAL: speech on OpenAI is recorded at the catalogue\'s price per character', async () => {
        process.env.AIMEAT_AI_KEY_OPENAI_HOUSE = 'sk-house';
        try {
            await start({ settings: null, config: { chatFreeAllowanceUsd: 1, aiProviders: JSON.stringify([{
                id: 'house-openai', type: 'openai', title: 'OpenAI', auth: { type: 'env', env: 'AIMEAT_AI_KEY_OPENAI_HOUSE' },
                capabilities: { speech: { enabled: true, model: 'tts-1' } },
            }]) } });
            providerNet.answer = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
            await streamSpeech(node.storage, node.config, node.owner, {
                input: 'a'.repeat(2000), response_format: 'mp3', speed: 1, voice: 'alloy', provider: 'house-openai', caller: 'owner',
            } as never, new AbortController().signal, async () => {});
            // 2 000 characters at 15 USD a million.
            expect(node.ledger[0].costUsd).toBeCloseTo(0.03, 6);
            expect(await left()).toBeCloseTo(0.97, 6);
        } finally { delete process.env.AIMEAT_AI_KEY_OPENAI_HOUSE; }
    });
});

describe('round 2: a call that is cancelled or refused costs what it can have cost, never more', () => {
    it('DENIAL: speech cancelled after its price was learned is debited at most what the call held', async () => {
        await start({ settings: null, config: onNodeKey(1, { modelDefaultTts: 'stub/speak' } as never) });
        providerNet.catalog = (url) => (/\/key$/.test(url) ? catalogAnswer(url) : jsonAnswer({ data: [{ id: 'stub/speak', name: 's', pricing: { prompt: '0.00002' } }] }));
        const stop = new AbortController();
        let held = 0;
        providerNet.answer = (call) => { held = -nodeKeyRoomUsd(node.owner, { headroomUsd: 0 }); setTimeout(() => stop.abort(), 20); return neverAnswers(call); };
        await expect(streamSpeech(node.storage, node.config, node.owner, {
            input: 'a'.repeat(5000), app_id: 'reader', voice: 'x', response_format: 'mp3', speed: 1, caller: 'owner',
        } as never, stop.signal, async () => {})).rejects.toBeTruthy();
        // 5 000 characters at the list price of 0.00002 USD.
        expect(held).toBeCloseTo(0.1, 6);
        expect(node.ledger[0].source).toBe('voice-speech:failed-cancelled-estimated');
        expect(1 - await left()).toBeCloseTo(0.1, 6);
    });

    it.each([[504, 'Upstream request timed out'], [408, 'Your request timed out'], [429, 'Rate limited: request timeout'], [400, 'Unsupported parameter: timeout']])(
        'DENIAL: a provider that answered HTTP %s "%s" costs the allowance nothing', async (status, message) => {
            await start({ settings: null, config: onNodeKey(1) });
            providerNet.answer = () => jsonAnswer({ error: { message } }, status);
            await expect(ask({ prompt: 'word '.repeat(20_000) })).rejects.toBeTruthy();
            await (await post('/v1/llm/chat/completions', { messages: [{ role: 'user', content: 'word '.repeat(20_000) }] })).text();
            expect(providerNet.sent.length).toBeGreaterThanOrEqual(2);
            expect(await left()).toBe(1);
        });

    it('KEPT: a request that was sent and got no answer in time is estimated', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        providerNet.answer = () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
        await expect(ask({ prompt: 'word '.repeat(8000) })).rejects.toBeTruthy();
        expect(node.ledger[0].source).toMatch(/:failed-timeout-estimated$/);
        expect(await left()).toBeLessThan(0.99);
    });
});

/** A mono WAV of 8 bits whose header says `rate` samples a second. */
function wav(rate: number, bytes: number): Buffer {
    const b = Buffer.alloc(44 + bytes);
    b.write('RIFF', 0); b.write('WAVE', 8); b.write('fmt ', 12); b.write('data', 36);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28);
    b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
    return b;
}

describe('round 2: the length a sound file\'s header claims', () => {
    async function transcribed(audio: Buffer): Promise<number> {
        process.env.AIMEAT_AI_KEY_OPENAI_HOUSE = 'sk-house';
        try {
            await start({ settings: null, config: { chatFreeAllowanceUsd: 1, aiProviders: JSON.stringify([{
                id: 'house-openai', type: 'openai', title: 'OpenAI', auth: { type: 'env', env: 'AIMEAT_AI_KEY_OPENAI_HOUSE' },
                capabilities: { transcription: { enabled: true, model: 'whisper-1' } },
            }]) } });
            providerNet.answer = () => jsonAnswer({ text: 'hei' });
            await transcribeForOwner(node.storage, node.config, node.owner, { audio: { data: audio, mime: 'audio/wav', filename: 'a.wav' }, caller: 'owner' } as never);
            return node.ledger[0].costUsd;
        } finally { delete process.env.AIMEAT_AI_KEY_OPENAI_HOUSE; }
    }

    it('DENIAL: 200 kB of sound are not recorded as hours because the header says 8 samples a second', async () => {
        // At most 50 seconds, at 0.006 USD a minute.
        expect(await transcribed(wav(8, 200_000))).toBeLessThanOrEqual(0.0051);
        expect(audioSecondsOf(wav(8, 200_000))).toEqual({ seconds: 50, secondsGuessed: false });
    });

    it('KEPT: a phone recording of 8 000 samples a second keeps its real length', async () => {
        expect(await transcribed(wav(8000, 80_000))).toBeCloseTo(0.001, 6);
        expect(audioSecondsOf(wav(8000, 80_000)).seconds).toBe(10);
    });
});

describe('round 2: the node\'s key is debited whatever the account wrote into its own records', () => {
    const day = new Date().toISOString().slice(0, 10);
    // The clock stands at noon of that day: a run that passed midnight wrote its record on one day and called on the next.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T12:00:00.000Z`) }); });
    afterEach(() => { vi.useRealTimers(); });
    const row = (over: Record<string, unknown>) => ({ date: day, total_cost_usd: 0, total_calls: 1, total_tokens: 0, per_app: {}, updated_at: day, ...over });
    const paid = () => chatAnswer('the answer', { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.4 }, 'openai/gpt-4o');
    const app = { cost_usd: 0, calls: 0, tokens: 0 };

    it('DENIAL: a usage record with one empty app entry, written through the memory route, buys no free calls', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        const written = await post('/v1/memory', { key: `ai-usage.${node.owner}.${day}`, value: row({ per_app: { a: app, ' a': null } }) });
        expect(written.status).toBeLessThan(300);
        providerNet.answer = paid;
        for (let i = 0; i < 6; i++) await (await post('/v1/llm/chat/completions', CHAT)).text();
        expect(await left()).toBe(0);
        // Three calls of 0.40 fit an allowance of 1 USD, the last one passing it; the others were refused.
        expect(providerNet.sent.length).toBe(3);
        expect(node.ledger.map(r => r.costUsd)).toEqual([0.4, 0.4, 0.4]);
        expect(await node.usage()).toMatchObject({ total_calls: 4, total_cost_usd: expect.closeTo(1.2, 6) });
    });

    it.each([
        ['an app entry that is text', row({ per_app: { notes: 'x', a: app, ' a': 'y' } })],
        ['app entries that are a text', row({ per_app: 'many' })],
        ['app entries that are a list with null', row({ per_app: [null, null] })],
        ['a total that is text', row({ total_cost_usd: 'abc', total_calls: 'x', total_tokens: null })],
        ['an amount that is an object', row({ per_app: { 'llm-proxy': { cost_usd: {}, calls: [], tokens: 'x' } } })],
        ['an agent entry that is null', row({ per_agent: { scout: null } })],
        ['an agent\'s app entry that is null', row({ per_agent: { scout: { cost_usd: 'x', calls: 1, tokens: 1, per_app: { notes: null } } } })],
        ['agent entries that are a text', row({ per_agent: 'x' })],
        ['a record that is text', 'nothing here'],
        ['a record that is a list', [1, 2]],
        ['a record that is null', null],
    ])('DENIAL: %s: the call answers, is debited and is in the ledger and the day', async (_what, value) => {
        await start({ settings: null, config: onNodeKey(1) });
        await node.record(`ai-usage.${node.owner}.${day}`, value);
        providerNet.answer = paid;
        expect((await ask({ appId: 'notes', agent: 'scout', caller: 'agent' })).content).toBe('the answer');
        expect(await left()).toBeCloseTo(0.6, 6);
        expect(node.ledger.map(r => r.costUsd)).toEqual([0.4]);
        const today = await node.usage() as { total_cost_usd: number; per_app: Record<string, { cost_usd: number }>; per_agent: Record<string, { cost_usd: number }> };
        expect(today.total_cost_usd).toBeCloseTo(0.4, 6);
        expect(today.per_app.notes.cost_usd).toBeCloseTo(0.4, 6);
        expect(today.per_agent.scout.cost_usd).toBeCloseTo(0.4, 6);
    });

    it.each([
        ['settings that are text', 'x'], ['settings that are null', null],
        ['app caps that are text', { app_quotas: 'x', agent_quotas: 'y' }], ['an app cap that is null', { app_quotas: { notes: null, a: { daily_usd: 'x' } }, agent_quotas: { scout: null } }],
        ['a budget that is text', { daily_budget_usd: 'x', max_tokens: 'x', maxRetries: 'x' }],
    ])('DENIAL: %s: the call on the node\'s key is debited', async (_what, value) => {
        await start({ settings: null, config: onNodeKey(1) });
        await node.record('openrouter.settings', value);
        providerNet.answer = paid;
        await ask({ appId: 'notes', agent: 'scout', caller: 'agent' });
        expect(await left()).toBeCloseTo(0.6, 6);
        expect(node.ledger).toHaveLength(1);
    });

    it('DENIAL: a day record that cannot be written takes neither the answer, the debit nor the ledger row away', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        const real = node.storage.createMemoryIfAbsent.bind(node.storage);
        node.storage.createMemoryIfAbsent = async (rec) => { if (rec.key.startsWith(`ai-usage.${node.owner}`)) throw new Error('disk full'); return real(rec); };
        providerNet.answer = paid;
        const r = await ask();
        expect(r.content).toBe('the answer');
        expect(r.budget.spentTodayUsd).toBeCloseTo(0.4, 6);
        expect(await left()).toBeCloseTo(0.6, 6);
        expect(node.ledger.map(e => e.costUsd)).toEqual([0.4]);
    });

    it('KEPT: a day record as the node writes it goes on adding, with every app under one name', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        await node.record(`ai-usage.${node.owner}.${day}`, row({ total_cost_usd: 0.3, total_calls: 2, total_tokens: 9, audio_seconds: 4,
            per_app: { notes: { cost_usd: 0.1, calls: 1, tokens: 4 }, 'notes.html': { cost_usd: 0.2, calls: 1, tokens: 5, audio_seconds: 4 } } }));
        providerNet.answer = paid;
        await ask({ appId: 'notes' });
        expect(await node.usage()).toMatchObject({ total_calls: 3, total_tokens: 159, audio_seconds: 4, per_app: { notes: { calls: 3, tokens: 159, cost_usd: expect.closeTo(0.7, 6) } } });
    });
});

describe('round 2: a node whose id is one word', () => {
    it.each(['mynode', 'localhost'])('DENIAL: a call on the node\'s key answers and is debited on %s', async (nodeId) => {
        await start({ nodeId, settings: null, config: onNodeKey(1) });
        providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.1 }, 'openai/gpt-4o');
        expect((await ask()).content).toBe('Hei');
        expect(await left()).toBeCloseTo(0.9, 6);
    });
});

describe('round 2: a call answered after its account was erased', () => {
    /** Everything stored under alice's name: records, usage rows, provenance and files. */
    async function leftOfAlice(): Promise<string[]> {
        const s = node.storage;
        const rows = (await s.listAllMemory({ archived: 'include' })).items.filter(r => r.ownerGaii.includes('alice')).map(r => `${r.ownerGaii} ${r.key}`);
        return [...rows, ...node.ledger.map(r => `ledger ${r.source}`),
            ...(await s.listAiProvenance()).items.map(p => `provenance ${p.ownerGhii}`),
            ...(await s.listStorageFiles(node.owner)).map(f => `file ${f.key}`)];
    }
    const erase = () => eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
    /** Start `call`, erase the account while the provider works, then let the provider answer. */
    async function erasedMeanwhile(call: () => Promise<unknown>, answer: () => Response, gone: () => Promise<unknown> = erase): Promise<unknown> {
        const g = gate();
        providerNet.answer = async () => { await g.wait; return answer(); };
        const before = providerNet.sent.length;
        const running = call().catch((e: unknown) => e);
        await until(() => providerNet.sent.length > before, 'the call was sent');
        await gone();
        g.open();
        const out = await running;
        await new Promise(r => setTimeout(r, 30));
        return out;
    }
    const cost = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.9 };
    const chat = () => chatAnswer('Hei', cost, 'openai/gpt-4o');
    const audio = () => ({ audio: { data: wav(8000, 8000), mime: 'audio/wav', filename: 'a.wav' }, caller: 'owner' });
    const abort = new AbortController();
    const ops: Record<string, [() => Promise<unknown>, () => Response]> = {
        text: [() => ask(), chat],
        'text through an agent and an app': [() => ask({ agent: 'scout', caller: 'agent', appId: 'notes' }), chat],
        transcription: [() => transcribeForOwner(node.storage, node.config, node.owner, audio() as never), () => jsonAnswer({ text: 'hei', usage: { seconds: 1, cost: 0.9 } })],
        embedding: [() => embedForOwner(node.storage, node.config, node.owner, { input: ['a'], caller: 'owner' } as never),
            () => jsonAnswer({ object: 'list', model: 'openai/text-embedding-3-small', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 1, total_tokens: 1, cost: 0.9 } })],
        picture: [() => generateForOwner(node.storage, node.config, node.owner, { prompt: 'a cat', caller: 'owner' } as never),
            () => jsonAnswer({ data: [{ b64_json: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') }], usage: { cost: 0.9 } })],
        'spoken reply': [() => streamReply(node.storage, node.config, node.owner, { messages: [{ role: 'user', content: 'Hei' }], app_id: 'v', caller: 'owner' } as never, abort.signal, async () => {}),
            () => sseAnswer([delta('Hei'), `data: ${JSON.stringify({ choices: [], usage: cost })}\n\n`, 'data: [DONE]\n\n'])],
        speech: [() => streamSpeech(node.storage, node.config, node.owner, { input: 'moi', app_id: 'v', voice: 'x', response_format: 'mp3', speed: 1, caller: 'owner' } as never, abort.signal, async () => {}),
            () => new Response(new Uint8Array(10), { headers: { 'content-type': 'audio/mpeg' } })],
        'the chat proxy': [async () => (await post('/v1/llm/chat/completions', CHAT)).text(), chat],
        'the chat proxy, streamed': [async () => (await post('/v1/llm/chat/completions', { ...CHAT, stream: true })).text(),
            () => sseAnswer([delta('Hei'), `data: ${JSON.stringify({ choices: [], usage: cost })}\n\n`, 'data: [DONE]\n\n'])],
        'a failure after two paid empty answers': [() => ask({ retries: 5 }), () => (providerNet.sent.length <= 2
            ? chatAnswer('', cost, 'openai/gpt-4o') : jsonAnswer({ error: { message: 'no' } }, 500))],
    };
    const models = { modelDefaultStt: 'openai/whisper-1', modelDefaultImage: 'google/gemini-2.5-flash-image', modelDefaultTts: 'stub/speak', modelDefaultEmbed: 'openai/text-embedding-3-small' } as never;
    const ready = () => start({ settings: null, config: onNodeKey(50, models) });

    it.each(Object.keys(ops))('DENIAL: %s stores nothing under the freed name', async (name) => {
        await ready();
        await moveAllowancesOnce(node.storage, node.config);
        await erasedMeanwhile(...ops[name]);
        expect(await leftOfAlice()).toEqual([]);
    });

    it.each(Object.keys(ops))('KEPT: %s of an account that is there is recorded', async (name) => {
        await ready();
        await erasedMeanwhile(ops[name][0], ops[name][1], async () => {});
        expect(node.ledger.length).toBeGreaterThan(0);
        expect(await left()).toBeLessThan(50);
        expect((await leftOfAlice()).some(r => r.startsWith(`${node.owner} ai-usage.`))).toBe(true);
    });

    it('DENIAL: the next holder of the name receives no usage, no debit and no provenance of the call', async () => {
        await ready();
        await moveAllowancesOnce(node.storage, node.config);
        await erasedMeanwhile(...ops.text, async () => {
            await erase();
            await new Promise(r => setTimeout(r, 5));
            await node.storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk2', roles: ['owner'], createdAt: new Date().toISOString() } as never);
        });
        expect(await leftOfAlice()).toEqual([]);
        expect(await left()).toBe(50);
    });

    it('DENIAL: what the call cost still counts in the node\'s own total of the day', async () => {
        await ready();
        await erasedMeanwhile(...ops.text);
        const total = (await node.storage.getMemory(`system@${node.config.nodeId}`, 'ai-usage.node-day'))?.value;
        expect(total).toMatchObject({ spent_usd: 0.9 });
    });

    it('DENIAL: an AI job whose account is gone when its model answers writes no answer, no record and no day log', async () => {
        await ready();
        const jobs = new AiJobService(node.config, node.storage);
        // The account is gone from the store and the runner has not been told: the time before dropAccountJobs.
        await erasedMeanwhile(() => jobs.startJob({ prompt: 'Hei', result_key: 'notes.answer' } as never, { ownerGhii: node.owner, createdBy: node.owner } as never),
            chat, async () => {
                await node.storage.deleteOwner('alice');
                for (const at of [node.owner, `svc:${node.owner}`]) await node.storage.deleteAllMemory(at, new Date().toISOString());
            });
        await new Promise(r => setTimeout(r, 100));
        expect(await leftOfAlice()).toEqual([]);
    });

    it.each([true, false])('an AI function its owner pays: an erased caller leaves no cached result and no name in the trace (erased: %s)', async (erased) => {
        await ready();
        await node.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
        const bob = `bob@${node.config.nodeId}`;
        const io = { type: 'object', properties: { text: { type: 'string' } } };
        const def = checkDefinition({ name: 'upper', version: '1.0.0', title: 'T', summary: 'S', prompt: 'x', input: io, output: io,
            payers: { allowed: ['owner'], default: 'owner' }, cache: { ttlSeconds: 3600 } });
        if (!def.ok) throw new Error(def.message);
        const at = new Date().toISOString();
        const rec = { spec: 'aimeat.ai-function/v1', name: 'upper', ownerGhii: bob, current: '1.0.0', versions: [{ version: '1.0.0', def: def.value, publishedAt: at, publishedBy: bob }], createdAt: at, updatedAt: at };
        const session = { principal: node.owner, ownerGhii: node.owner, visitor: false, anonymous: false, payer: { payer: node.owner } };
        const out = await erasedMeanwhile(() => runAiFunction(node, { session, ai: { caller: 'owner' }, aiAllowed: true } as never, rec as never, { text: 'hei' }),
            () => chatAnswer('{"text":"HEI"}', cost, 'openai/gpt-4o'), erased ? erase : async () => {});
        expect(out).toMatchObject({ output: { text: 'HEI' } });
        const runs = await readRuns(node.storage, bob, 'upper');
        expect(runs.map(r => r.caller)).toEqual([erased ? 'erased' : node.owner]);
        expect((await leftOfAlice()).filter(r => r.includes('aifn-cache'))).toHaveLength(erased ? 0 : 1);
        expect((await node.storage.listAllMemory({})).items.filter(r => JSON.stringify(r.value).includes(node.owner))).toHaveLength(erased ? 0 : 1);
    });

    it('KEPT: a visitor from another node, and an identity that never had an account row, are recorded as before', async () => {
        await ready();
        providerNet.answer = chat;
        for (const who of ['carol@other-node-001', `guest@${node.config.nodeId}`]) {
            await completeForOwner(node.storage, node.config, who, { prompt: 'Hei', caller: 'owner' } as never);
            const day = new Date().toISOString().slice(0, 10);
            expect((await node.storage.getMemory(who, `ai-usage.${who}.${day}`))?.value).toMatchObject({ total_calls: 1 });
            expect(remainingOf(await readAllowance(node.storage, node.config, who))).toBeCloseTo(49.1, 6);
        }
        expect(node.ledger).toHaveLength(2);
    });

    it('KEPT: a store that cannot say whether the account is there records the call', async () => {
        await ready();
        node.storage.getOwner = async () => { throw new Error('no connection'); };
        providerNet.answer = chat;
        await ask();
        expect(node.ledger).toHaveLength(1);
        expect(await left()).toBeCloseTo(49.1, 6);
    });
});
