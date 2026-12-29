/**
 * @file test/unit/chat-local-only-attachment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file whose label lets only a model of this server read it, attached to a chat message
 *   (services/chat/model-holds.ts). The chat of a person whose text model runs on this server reads it; the
 *   chat of a person whose model is elsewhere does not, and says so; and after it was read, no later call of
 *   that process takes its words to an outside model.
 *
 *   Everything is the real one but goose and the provider: goose is a stand-in that keeps its session's
 *   words and makes its model call the way goose does, over POST /v1/llm/chat/completions with the token
 *   the node gave its process. Two providers: `here` on this machine and `outside` beyond it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/chat-local-only-attachment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const goose = vi.hoisted(() => ({ llm: '', prompts: [] as string[], started: 0 }));

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet: net } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => net.fetch(url, init) };
});
vi.mock('../../src/services/goose/acp.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../src/services/goose/acp.js')>();
    class FakeClient {
        isClosed = false;
        private sessions = new Map<string, Array<{ role: string; content: string }>>();
        constructor(private token: string) {}
        static async start(_config: unknown, personal?: { token: string }): Promise<FakeClient> { goose.started++; return new FakeClient(personal?.token ?? ''); }
        async newSession(): Promise<string> { const id = `s-${goose.started}-${this.sessions.size}`; this.sessions.set(id, []); return id; }
        async *prompt(session: string, text: string): AsyncGenerator<unknown> {
            goose.prompts.push(text);
            const messages = this.sessions.get(session)!;
            messages.push({ role: 'user', content: text });
            if (!this.token) { yield { kind: 'text', text: 'Shared.' }; yield { kind: 'done', stopReason: 'end_turn' }; return; }
            const res = await fetch(`${goose.llm}/v1/llm/chat/completions`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
                body: JSON.stringify({ messages, tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }] }),
            });
            if (!res.ok) { yield { kind: 'error', message: `HTTP ${res.status}` }; return; }
            const words = ((await res.json()) as { choices: Array<{ message: { content: string } }> }).choices[0].message.content;
            messages.push({ role: 'assistant', content: words });
            yield { kind: 'text', text: words };
            yield { kind: 'done', stopReason: 'end_turn' };
        }
        async cancel(): Promise<void> { /* nothing to cancel */ }
        close(): void { this.isClosed = true; }
    }
    return { ...real, GooseAcpClient: FakeClient };
});

import { chatAnswer, jsonAnswer, providerNet } from '../helpers/ai-unit-node.js';
import { SYSTEM, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';
import { llmProxyRouter } from '../../src/routes/llm-proxy.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { noteChatAgentUp } from '../../src/services/chat/internal/agent-health.js';
import { runChatTurn, shutdownChat } from '../../src/services/chat/session.js';
import { createThread } from '../../src/services/chat/threads.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { fileTarget, setLabel } from '../../src/services/classification/labels.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';

const TEXT = 'The harbour price is 1000 euros.';
const HERE = 'http://127.0.0.1:11434';
const OUT = 'https://out.test';
const CAROL = ghii('carol');
const LOCAL_ONLY = 'chat-files/harbour.txt';
const PLAIN = 'chat-files/plain.txt';
const LABEL = DEFAULT_LABELS.at(-1)!.id;
const PROVIDERS = JSON.stringify([
    { id: 'here', type: 'local', title: 'On this machine', baseUrl: `${HERE}/v1`, auth: { type: 'none' }, capabilities: { text: { enabled: true, model: 'llama3' } } },
    { id: 'outside', type: 'openai-compatible', title: 'Outside', baseUrl: `${OUT}/v1`, auth: { type: 'env', env: 'AIMEAT_AI_KEY_OUTSIDE' }, capabilities: { text: { enabled: true, model: 'anthropic/claude' } } },
]);

let w: RiskWorld;
let server: http.Server;
let thread = '';
const down = () => jsonAnswer({ error: { message: 'down' } }, 503);
const sentTo = (base: string) => providerNet.sent.filter(c => c.url.startsWith(base)).map(c => JSON.stringify(c.body));
/** The providers carol's chat tries, in order; a fallback may leave this machine. */
const routing = (...text: string[]) => w.put(CAROL, 'ai.routing.owner', { version: 1, defaults: { text }, rules: { fallbackMayLeaveMachine: true } });
const holds = async () => (await w.storage.listMemory(SYSTEM, { prefix: 'chat.models.' })).map(r => r.value as { models: string[] });

async function say(text: string, files: string[] = [], in_ = thread): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = [];
    for await (const u of runChatTurn({ storage: w.storage, config: w.config }, 'carol', in_, text, undefined, files)) out.push(u as unknown as Record<string, unknown>);
    return out;
}
const ended = (out: Array<Record<string, unknown>>) => out.at(-1);

beforeAll(async () => { const kp = await generateKeyPair(); await initNodeKeys(kp.publicKey, kp.privateKey); });
beforeEach(async () => {
    process.env.AIMEAT_AI_KEY_OUTSIDE = 'sk-out';
    Object.assign(goose, { prompts: [], started: 0 });
    providerNet.reset();
    providerNet.answer = (call) => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }, String(call.body.model));
    for (const id of ['here', 'outside']) clearHealth('node', id);
    w = await makeRiskWorld({
        aiProviders: PROVIDERS, aiProviderAllowlist: [], openrouterInstanceKey: '', classificationMode: 'all', gooseBin: 'a-stand-in', goosePathRoot: '',
        gooseProviderApiKey: '', chatMaxLiveThreads: 50, maxAgentScopes: [], agentJwtTtlSeconds: 3600,
    } as never);
    await loadCatalog(w.storage, w.config);
    await w.put(SYSTEM, NODE_POLICY_KEY, {
        policy: { labels: DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, ...(l.id === LABEL ? { externalAi: 'refused' as const } : {}) })) }, history: [], proposal: null,
    });
    for (const [key, words] of [[LOCAL_ONLY, TEXT], [PLAIN, 'The weather is fine.']]) {
        await w.storage.createStorageFile({
            key, ownerGaii: CAROL, mimeType: 'text/plain', size: words.length, visibility: 'private', data: Buffer.from(words), createdAt: new Date().toISOString(),
        } as never);
    }
    await setLabel(w.deps, { principal: CAROL, ownerGhii: CAROL, ownerName: 'carol', kind: 'human' }, fileTarget(CAROL, LOCAL_ONLY), { label: LABEL });
    noteChatAgentUp(w.config);
    thread = (await createThread(w.storage, w.config, CAROL)).id;

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { void verifyJWT(String(req.headers.authorization).slice(7)).then((auth) => { req.auth = auth as never; next(); }, next); });
    app.use(llmProxyRouter(w.config, w.storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    goose.llm = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
    delete process.env.AIMEAT_AI_KEY_OUTSIDE;
    shutdownChat();
    await new Promise(r => setTimeout(r, 20));
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    for (const id of ['here', 'outside']) clearHealth('node', id);
    w.close();
});

describe('a chat attachment that only a model of this server may read', () => {
    it('is read when the chat\'s model runs on this server', async () => {
        await routing('here');
        expect(ended(await say('What is the price?', [LOCAL_ONLY]))).toMatchObject({ kind: 'done' });
        expect(goose.prompts[0]).toContain(TEXT);
        expect(sentTo(HERE).join()).toContain(TEXT);
        expect(await holds()).toEqual([{ models: ['local:llama3'] }]);
    });

    it('KEPT: is not read by an outside model; the agent is told, and the turn goes on with the other file', async () => {
        await routing('outside');
        expect(ended(await say('What is the price?', [LOCAL_ONLY, PLAIN]))).toMatchObject({ kind: 'done' });
        expect(goose.prompts[0]).not.toContain(TEXT);
        expect(goose.prompts[0]).toContain('The weather is fine.');
        expect(goose.prompts[0]).toMatch(/An attached file \(chat-files\/harbour\.txt\) was not given to you/);
        expect(sentTo(OUT).join()).not.toContain(TEXT);
        expect(await holds()).toEqual([]);
    });

    it('an outside model first in the order is passed over for the local one, from this message on', async () => {
        await routing('outside', 'here');
        await say('Hello');
        expect(sentTo(OUT)).toHaveLength(1);
        await say('What is the price?', [LOCAL_ONLY]);
        await say('And again?');
        expect(sentTo(HERE)).toHaveLength(2);
        expect(sentTo(OUT)).toHaveLength(1);
    });

    it('when the local model fails, the outside fallback is not given the words, in this message or a later one', async () => {
        await routing('here', 'outside');
        await say('What is the price?', [LOCAL_ONLY]);
        providerNet.answer = (call) => (call.url.startsWith(HERE) ? down() : chatAnswer('Hei'));
        await say('And again?');
        await say('And once more?');
        expect(sentTo(OUT).join()).not.toContain(TEXT);
    });

    it('when the owner changes to an outside model, the chat goes on in a new process that has not seen the file', async () => {
        await routing('here');
        await say('What is the price?', [LOCAL_ONLY]);
        await routing('outside');
        expect(ended(await say('Hello again'))).toMatchObject({ kind: 'done' });
        expect(goose.started).toBe(2);
        expect(sentTo(OUT)).toHaveLength(1);
        expect(sentTo(OUT).join()).not.toContain(TEXT);
        // The old process has ended, and its list with it.
        await vi.waitFor(async () => expect(await holds()).toEqual([]));
    });

    it('holds the other conversations of the same process too', async () => {
        await routing('here', 'outside');
        await say('What is the price?', [LOCAL_ONLY]);
        providerNet.answer = (call) => (call.url.startsWith(HERE) ? down() : chatAnswer('Hei'));
        const other = (await createThread(w.storage, w.config, CAROL)).id;
        await say('Hello', [], other);
        expect(sentTo(OUT).join()).not.toContain(TEXT);
    });

    it('KEPT: a file with no such rule limits nothing', async () => {
        await routing('here', 'outside');
        await say('What is the weather?', [PLAIN]);
        expect(await holds()).toEqual([]);
        providerNet.answer = (call) => (call.url.startsWith(HERE) ? down() : chatAnswer('Hei'));
        expect(ended(await say('And again?'))).toMatchObject({ kind: 'done' });
        expect(sentTo(OUT).join()).toContain('The weather is fine.');
    });

    it('on the operator\'s shared key, whose model the node does not choose, it is not read', async () => {
        await routing('here');
        w.config.gooseProviderApiKey = 'sk-shared';
        expect(ended(await say('What is the price?', [LOCAL_ONLY]))).toMatchObject({ kind: 'done' });
        expect(goose.prompts[0]).not.toContain(TEXT);
        expect(goose.prompts[0]).toContain('was not given to you');
    });
});
