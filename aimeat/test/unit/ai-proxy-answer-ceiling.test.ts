/**
 * @file test/unit/ai-proxy-answer-ceiling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The chat proxy (POST /v1/llm/chat/completions) reads a provider's answer under the
 *   ceilings the other AI calls have, and reads the usage out of any stream an OpenAI-shaped
 *   provider may send (security review portion 31, F-a5fa0eb00a and C6). The real route on a real
 *   SQLite store; the provider is a function behind the node's own transport.
 *   - DENIAL: a whole answer past 64 MB is refused and the rest is never read; a stream with one line
 *     past 32 MB, and a stream past 64 MB in all, are cut off;
 *   - USAGE: CRLF line ends, and a usage frame the provider closes the connection after, are counted;
 *   - KEPT: an ordinary stream and an ordinary answer reach the client as the provider sent them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-proxy-answer-ceiling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, providerNet, jsonAnswer, sseAnswer, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { llmProxyRouter } from '../../src/routes/llm-proxy.js';
import { SseLineReader, SseTooLargeError } from '../../src/services/ai/sse.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const MB = 1024 * 1024;
let node: AiUnitNode;
beforeEach(async () => { providerNet.reset(); node = await aiUnitNode({ routers: (c, s) => [llmProxyRouter(c, s)] }); });
afterEach(async () => { await node.close(); });

const ask = (body: Record<string, unknown> = {}) => fetch(`${node.base}/v1/llm/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Summarise the week.' }], ...body }),
});

/** A body of `count` pieces, each asked for one at a time, so the test sees how much was read. */
function pieces(count: number, piece: (i: number) => string, type: string): { response: Response; read: () => number } {
    let i = 0;
    const enc = new TextEncoder();
    const stream = new ReadableStream({
        pull(c) { if (i >= count) { c.close(); return; } c.enqueue(enc.encode(piece(i))); i++; },
    }, { highWaterMark: 0 });
    return { response: new Response(stream, { status: 200, headers: { 'content-type': type } }), read: () => i };
}

describe('the chat proxy reads a provider\'s answer under a ceiling', () => {
    it('DENIAL: a whole answer past 64 MB is refused 502 and the rest of it is not read', async () => {
        const fill = 'a'.repeat(MB);
        const big = pieces(82, (i) => (i === 0 ? '{"model":"stub/model","choices":[{"message":{"content":"ok"}}],"pad":"' : i === 81 ? '"}' : fill), 'application/json');
        providerNet.answer = () => big.response;
        const res = await ask();
        const body = await res.json() as { error?: { code?: string } };
        expect({ status: res.status, code: body.error?.code }).toEqual({ status: 502, code: 'PROVIDER_ERROR' });
        expect(big.read()).toBeLessThanOrEqual(67);
    });

    it('DENIAL: a stream whose one line never ends is cut off at 32 MB', async () => {
        const fill = 'a'.repeat(MB);
        const big = pieces(48, (i) => (i === 0 ? 'data: ' : fill), 'text/event-stream');
        providerNet.answer = () => big.response;
        const res = await ask({ stream: true });
        expect(res.status).toBe(200);
        await res.arrayBuffer();
        expect(big.read()).toBeLessThanOrEqual(35);
    });

    it('DENIAL: a stream of ordinary lines is cut off at 64 MB in all', async () => {
        const frame = `data: ${JSON.stringify({ model: 'stub/model', pad: 'a'.repeat(MB - 100) })}\n\n`;
        const big = pieces(80, () => frame, 'text/event-stream');
        providerNet.answer = () => big.response;
        const res = await ask({ stream: true });
        await res.arrayBuffer();
        expect(big.read()).toBeLessThanOrEqual(67);
    });
});

const text = (t: string) => JSON.stringify({ model: 'stub/model', choices: [{ delta: { content: t } }] });
const usage = JSON.stringify({ model: 'stub/model', choices: [], usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, cost: 0.02 } });

describe('the chat proxy counts the usage of every form of stream', () => {
    it.each([
        ['CRLF line ends', [`data: ${text('Hei')}\r\n\r\n`, `data: ${usage}\r\n\r\n`, 'data: [DONE]\r\n\r\n']],
        ['a usage frame the provider closes the connection after', [`data: ${text('Hei')}\n\n`, `data: ${usage}`]],
        ['a line end split between two chunks', [`data: ${text('Hei')}\r`, `\n\r\ndata: ${usage.slice(0, 20)}`, `${usage.slice(20)}\r\n\r\n`]],
        ['LF line ends', [`data: ${text('Hei')}\n\n`, `data: ${usage}\n\n`, 'data: [DONE]\n\n']],
    ])('%s: tokens and the reported charge are recorded', async (_name, chunks) => {
        providerNet.answer = () => sseAnswer(chunks);
        const res = await ask({ stream: true });
        const got = await res.text();
        expect(got.startsWith(chunks.join(''))).toBe(true);
        expect(await node.usage()).toMatchObject({ total_calls: 1, total_tokens: 140, total_cost_usd: 0.02 });
    });

    it('KEPT: the record is named in a comment of its own, also after a last frame without a line end', async () => {
        providerNet.answer = () => sseAnswer([`data: ${text('Hei')}\n\n`, `data: ${usage}`]);
        const got = await (await ask({ stream: true })).text();
        const lines = got.split('\n');
        expect(lines).toContain(`data: ${usage}`);
        expect(lines.some(l => l.startsWith(': aimeat-provenance id='))).toBe(true);
    });

    it('KEPT: a whole answer reaches the client as the provider sent it', async () => {
        const answer = { id: 'x', model: 'stub/model', choices: [{ message: { role: 'assistant', content: 'Hei' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.01 } };
        providerNet.answer = () => jsonAnswer(answer);
        const res = await ask();
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(answer);
        expect(await node.usage()).toMatchObject({ total_calls: 1, total_tokens: 15, total_cost_usd: 0.01 });
    });
});

describe('SseLineReader', () => {
    it('reads a character split between two chunks, skips comments, and names its ceiling', () => {
        const bytes = new TextEncoder().encode(': hello\nevent: x\ndata: "yö"\n');
        const r = new SseLineReader();
        const at = bytes.indexOf(0xc3) + 1;
        expect([...r.push(bytes.slice(0, at)), ...r.push(bytes.slice(at))]).toEqual(['"yö"']);
        expect(r.end()).toBeUndefined();
        expect(() => new SseLineReader({ lineChars: 10 }).push(new TextEncoder().encode('data: 0123456789'))).toThrow(SseTooLargeError);
    });

    it('takes time in proportion to one long line, not to its square', () => {
        const chunk = new TextEncoder().encode('a'.repeat(1024));
        const r = new SseLineReader();
        // CPU time of this thread, so waiting for a core beside other runs does not count.
        expect(cpuMs(() => { for (let i = 0; i < 20_000; i++) r.push(chunk); })).toBeLessThan(2000);
    });
});
