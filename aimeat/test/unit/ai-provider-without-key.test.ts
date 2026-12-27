/**
 * @file test/unit/ai-provider-without-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A provider of the owner's that takes a key and has none saved is not a provider the
 *   owner listed: the node's own provider answers, as it does for an owner who set up nothing. Removing
 *   only the key had left the owner's agents and chat without a model on a node that has a key.
 *   What stays: a saved key that is held keeps its refusal, a call that names the provider is told that
 *   it has no key, a working provider answers first, and a prompt the rules keep on this machine does
 *   not leave it.
 * @usage cd aimeat && npx vitest run test/unit/ai-provider-without-key.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — A saved key that cannot be used is not a missing one, and an embedding follows to
 *     the node only with the same model, whatever the model policy picks there (security review portion 31, round 12).
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { embedForOwner } from '../../src/services/ai/embed.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { resetRegionModelsForTests } from '../../src/services/ai/openrouter-region.js';
import { resetNodeKeyBalanceForTests } from '../../src/services/ai/node-key-balance.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';
import { uninstallExtension } from '../../src/services/extension/lifecycle.js';
import { deleteOwnerProviderKey, putOwnerAiProvider, setAgentProviderKey, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';

const encryptionKey = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
let node: AiUnitNode;
let n = 0;
async function start(config: Record<string, unknown> = onNodeKey(1)): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-ai-nokey-${n++}`, settings: null, config: { encryptionKey, ...config } as never });
    await loadCatalog(node.storage, node.config);
    await routing();
}
const put = (id: string, over: Record<string, unknown> = {}) => putOwnerAiProvider(node.storage, node.config, node.owner, id, {
    title: id, type: 'openai-compatible', baseUrl: `https://${id}.test/v1`, auth: { type: 'key' },
    capabilities: { text: { enabled: true, pool: true, model: `${id}/model` } }, ...over,
});
const setKey = (id: string, key = `sk-${id}`) => setOwnerProviderKey(node.storage, node.config, node.owner, id, key);
const removeKey = (id: string) => deleteOwnerProviderKey(node.storage, node.owner, id);
/** The test providers have no test result, so the rule that asks for one is off. */
const routing = (over: { defaults?: Record<string, unknown>; rules?: Record<string, unknown> } = {}) => node.record('ai.routing.owner', {
    version: 1, defaults: over.defaults ?? {}, rules: { onlyTested: false, ...over.rules },
});
const ask = (over: Record<string, unknown> = {}) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...over } as never);
const hosts = () => providerNet.sent.map(c => new URL(c.url).hostname);

beforeEach(() => {
    providerNet.reset(); resetRegionModelsForTests(); resetNodeKeyBalanceForTests(); clearHealth('node', NODE_OPENROUTER_ID);
    providerNet.answer = (call) => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 }, String(call.body.model));
});
afterEach(async () => { await node?.close(); resetRegionModelsForTests(); resetNodeKeyBalanceForTests(); });

describe('the node answers for an owner whose own provider has no key', () => {
    it('after the owner removes only the key, for the owner, an agent and the chat', async () => {
        await start();
        await put('alpha');
        await setKey('alpha');
        await ask();
        expect(hosts()).toEqual(['alpha.test']);
        await removeKey('alpha');
        providerNet.sent = [];
        await ask();
        await ask({ caller: 'agent', agent: 'scout' });
        await ask({ caller: 'chat' });
        expect(hosts()).toEqual(['openrouter.ai', 'openrouter.ai', 'openrouter.ai']);
    });

    it('also for the owner\'s own OpenRouter provider, a default in the routing, and a call that names a model', async () => {
        await start();
        await put('mine', { type: 'openrouter', baseUrl: undefined, capabilities: { text: { enabled: true, pool: true, model: 'openai/gpt-4o' } } });
        await routing({ defaults: { text: ['mine'] } });
        await ask();
        await ask({ model: 'openai/gpt-4o' });
        expect(hosts()).toEqual(['openrouter.ai', 'openrouter.ai']);
        expect(node.ledger.map(r => r.apiKeyScope)).toEqual(['node', 'node']);
    });

    it('and an embedding, when the node offers the same model', async () => {
        await start({ ...onNodeKey(1), modelDefaultEmbed: 'openai/text-embedding-3-small' });
        providerNet.answer = (call) => jsonAnswer({ object: 'list', model: String(call.body.model), data: [{ index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 3, total_tokens: 3, cost: 0.00001 } });
        const embed = (model: string) => put('alpha', { capabilities: { embed: { enabled: true, pool: true, model } } });
        const ask1 = () => embedForOwner(node.storage, node.config, node.owner, { input: ['a'], caller: 'owner' } as never);
        await embed('alpha/embed-large');
        await expect(ask1()).rejects.toMatchObject({ code: 'NO_API_KEY' });
        expect(providerNet.sent).toHaveLength(0);
        await embed('openai/text-embedding-3-small');
        await ask1().catch(() => undefined);
        expect(providerNet.sent.map(c => c.body.model)).toEqual(['openai/text-embedding-3-small']);
    });
});

describe('an embedding under a model policy that names a model for each kind of provider', () => {
    const SMALL = 'openai/text-embedding-3-small', LARGE = 'openai/text-embedding-3-large';
    const embedding = () => embedForOwner(node.storage, node.config, node.owner, { input: ['a'], caller: 'owner' } as never);
    const allow = (...refs: string[]) => node.record('ai.policy.models', { version: 1, mode: 'custom', allow: refs, appliesTo: { owner: true, chat: true, agents: true, apps: true }, apps: {}, agents: {} });
    const serving = (model: string) => ({ capabilities: { embed: { enabled: true, pool: true, model } } });
    beforeEach(async () => {
        await start({ ...onNodeKey(1), modelDefaultEmbed: SMALL });
        providerNet.answer = (call) => jsonAnswer({ object: 'list', model: String(call.body.model), data: [{ index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 3, total_tokens: 3, cost: 0.00001 } });
    });

    it('is not answered by the node with another model than the provider without a key has', async () => {
        await put('alpha', serving(SMALL));
        await allow(`openai-compatible:${SMALL}`, `openrouter:${LARGE}`);
        await expect(embedding()).rejects.toMatchObject({ code: 'NO_API_KEY' });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: another provider of the owner\'s that works answers with its own model, after one without a key', async () => {
        await put('alpha', { type: 'openrouter', baseUrl: undefined, ...serving(LARGE) });
        await put('beta', serving(SMALL));
        await setKey('beta');
        await routing({ defaults: { embed: ['alpha', 'beta'] } });
        await embedding();
        expect(providerNet.sent.map(c => [new URL(c.url).hostname, c.body.model])).toEqual([['beta.test', SMALL]]);
    });
});

describe('a provider whose extension was uninstalled', () => {
    it('with a key still saved, is refused and nothing goes to the node', async () => {
        await start();
        await node.storage.createExtension({
            name: 'example-ai', version: '1.0.0', description: 'An AI service', author: 'alice', status: 'active', requiredApis: [],
            actions: [], limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
            installedBy: 'alice', installedAt: new Date().toISOString(),
            config: { __aiProvider: { ops: ['text'], models: [{ id: 'm1', caps: ['text'] }], dataStatement: 'Text goes to the service.', hosts: ['api.example-ai.com'] }, script: '1' },
        } as never);
        await put('mine', { type: 'extension', extension: 'example-ai', baseUrl: undefined, capabilities: { text: { enabled: true, pool: true, model: 'm1' } } });
        await setKey('mine');
        await uninstallExtension({ storage: node.storage, config: node.config } as never, 'example-ai');
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY', message: expect.stringContaining('cannot be used now') });
        expect(providerNet.sent).toHaveLength(0);
    });
});

describe('KEPT', () => {
    it.each([
        ['only the chosen providers are tried', { extendToPool: false }],
        ['an error is shown instead of another provider', { fallback: false }],
    ])('with the owner\'s rule that %s, the call says that the provider has no key', async (_rule, rules) => {
        await start();
        await put('alpha');
        await routing({ defaults: { text: ['alpha'] }, rules });
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY' });
        await expect(ask({ caller: 'chat' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('a provider with a key answers, before and beside one without', async () => {
        await start();
        await put('alpha');
        await put('beta');
        await setKey('beta');
        await ask();
        expect(hosts()).toEqual(['beta.test']);
    });

    it('an agent\'s own key for the provider pays for that agent, and the node for the others', async () => {
        await start();
        await put('alpha');
        await setAgentProviderKey(node.storage, node.config, node.owner, 'scout', 'alpha', 'sk-scout');
        await ask({ caller: 'agent', agent: 'scout' });
        await ask({ caller: 'agent', agent: 'other' });
        expect(hosts()).toEqual(['alpha.test', 'openrouter.ai']);
    });

    it('a saved key that is held keeps its refusal, and nothing is sent', async () => {
        await start();
        await put('alpha');
        await setKey('alpha');
        await put('alpha', { baseUrl: 'https://moved.test/v1' });
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY', message: expect.stringContaining('The address of alpha changed.') as unknown as string });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('a call that names the provider is told that it has no key', async () => {
        await start();
        await put('alpha');
        await expect(ask({ provider: 'alpha' })).rejects.toMatchObject({ code: 'NO_API_KEY', message: expect.stringContaining('No API key is set for your provider') as unknown as string });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('another provider of the owner\'s that refuses for another reason keeps the call from the node', async () => {
        await start();
        await put('alpha');
        await put('beta');
        await setKey('beta');
        await routing({ rules: { onlyTested: true } });
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY' });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('a node with no key of its own still says that the provider has none', async () => {
        await start({});
        await put('alpha');
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY', message: expect.stringContaining('No API key is set for your provider') as unknown as string });
    });

    it('a prompt the rules keep on this machine stays there', async () => {
        await start();
        await put('here', { type: 'local', baseUrl: 'http://127.0.0.1:11434/v1' });
        await expect(ask()).rejects.toMatchObject({ code: 'NO_API_KEY' });
        expect(providerNet.sent).toHaveLength(0);
        // The owner's own rule opens the way out.
        await routing({ rules: { fallbackMayLeaveMachine: true } });
        await ask();
        expect(hosts()).toEqual(['openrouter.ai']);
    });
});
