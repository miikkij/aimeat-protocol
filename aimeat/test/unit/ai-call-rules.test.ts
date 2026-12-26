/**
 * @file test/unit/ai-call-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules a call is planned under hold for every model it can reach (security review
 *   portion 31): the EU's own model that replaces one the EU does not offer (F-e9114ed9cf), the next
 *   provider when the one on this machine is passed over (F-ae08eb212c), the tools a provider runs on
 *   a model of its own, the chat agent's cap on a chat call that names no agent (C2), a restricted app
 *   that calls for itself (F-e3d4f08a66), the refusal of a call whose saved key is held
 *   (F-e3659c17ab), and a decision on a key the operator pays (C9).
 * @usage cd aimeat && npx vitest run test/unit/ai-call-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, catalogAnswer, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { completeForOwner, prepareAiCall } from '../../src/services/ai/completion.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { clearHealth, healthKey, recordFailure } from '../../src/services/ai/internal/health.js';
import { EU_ONLY_TEXT_MODEL, resetRegionModelsForTests } from '../../src/services/ai/openrouter-region.js';
import { markNodeKeySpent, resetNodeKeyBalanceForTests } from '../../src/services/ai/node-key-balance.js';
import { debitAllowance } from '../../src/services/ai/allowance.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';
import { confirmProviderKeyHosts, putOwnerAiProvider, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';
import { decideForOwner } from '../../src/services/decide/service.js';
import { llmProxyRouter } from '../../src/routes/llm-proxy.js';

let node: AiUnitNode;
let n = 0;
async function start(opts: Parameters<typeof aiUnitNode>[0] = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-ai-rules-${n++}`, routers: (c, s) => [llmProxyRouter(c, s)], ...opts });
    await loadCatalog(node.storage, node.config);
}
beforeEach(() => {
    providerNet.reset(); resetRegionModelsForTests(); resetNodeKeyBalanceForTests(); clearHealth('node', NODE_OPENROUTER_ID);
    providerNet.answer = (call) => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 }, String(call.body.model));
});
afterEach(async () => { await node?.close(); resetRegionModelsForTests(); resetNodeKeyBalanceForTests(); });
const ask = (over: Record<string, unknown> = {}) => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...over } as never);

describe('F-e9114ed9cf: the EU\'s own model is under the same rules as the model it replaces', () => {
    const WANTED = 'openai/gpt-4o';
    const euOnly = (over: Record<string, unknown> = {}) => onNodeKey(1, { aiRegionMode: 'eu-only', aiOpenrouterRegion: 'eu', ...over } as never);
    beforeEach(() => {
        providerNet.catalog = (url) => (url.includes('eu.openrouter.ai') && !/\/key$/.test(url)
            ? jsonAnswer({ data: [{ id: EU_ONLY_TEXT_MODEL, supported_parameters: ['tools', 'temperature'] }] }) : catalogAnswer(url));
    });

    it('DENIAL: a replacement outside the operator\'s allowed list is not sent', async () => {
        await start({ settings: null, config: euOnly({ aiAllowedModels: `openrouter:${WANTED}` }) });
        await expect(ask()).rejects.toMatchObject({ code: 'AI_MODEL_NOT_ALLOWED', status: 403 });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: nor one outside the owner\'s own policy', async () => {
        await start({ settings: null, config: euOnly() });
        await node.record('ai.policy.models', { version: 1, mode: 'custom', allow: [`openrouter:${WANTED}`], appliesTo: { owner: true, chat: true, agents: true, apps: true }, apps: {}, agents: {} });
        await expect(ask()).rejects.toMatchObject({ code: 'AI_MODEL_NOT_ALLOWED', status: 403 });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: nor one over the owner\'s price ceiling per call, when the replaced model had no price', async () => {
        await start({ settings: null, config: euOnly({ modelDefaultChat: 'stub/unpriced', modelDefaultExecution: 'stub/unpriced' }) });
        await node.record('ai.routing.owner', { version: 1, defaults: {}, rules: { maxCostPerCallUsd: 0.0000001 } });
        await expect(ask()).rejects.toMatchObject({ message: expect.stringContaining(EU_ONLY_TEXT_MODEL) as unknown as string });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: with no rule, or a rule that allows it, the EU\'s model answers', async () => {
        await start({ settings: null, config: euOnly() });
        await ask();
        expect(providerNet.sent[0].body.model).toBe(EU_ONLY_TEXT_MODEL);
        await node.close();
        providerNet.sent = [];
        await start({ settings: null, config: euOnly({ aiAllowedModels: `openrouter:${WANTED},openrouter:${EU_ONLY_TEXT_MODEL}` }) });
        await ask();
        expect(providerNet.sent[0].body.model).toBe(EU_ONLY_TEXT_MODEL);
    });
});

describe('F-ae08eb212c: a provider on this machine that is passed over does not open the way out', () => {
    const providers = JSON.stringify([
        { id: 'here', type: 'local', title: 'On this machine', baseUrl: 'http://127.0.0.1:11434/v1', auth: { type: 'none' }, capabilities: { text: { enabled: true, model: 'llama3' } } },
        { id: 'outside', type: 'openai-compatible', title: 'Outside', baseUrl: 'https://out.test/v1', auth: { type: 'env', env: 'AIMEAT_AI_KEY_OUTSIDE' }, capabilities: { text: { enabled: true, model: 'out/model' } } },
    ]);
    const routing = (rules: Record<string, unknown> = {}) => node.record('ai.routing.owner', { version: 1, defaults: { text: ['here', 'outside'] }, rules });
    const failing = () => { for (let i = 0; i < 3; i++) recordFailure(healthKey('node', 'here', 'text'), 'unavailable'); };
    beforeEach(() => { process.env.AIMEAT_AI_KEY_OUTSIDE = 'sk-out'; clearHealth('node', 'here'); });
    afterEach(() => { delete process.env.AIMEAT_AI_KEY_OUTSIDE; clearHealth('node', 'here'); });

    it('DENIAL: while the local provider is failing nothing is sent outside', async () => {
        await start({ settings: null, config: { aiProviders: providers } });
        await routing();
        failing();
        await ask().catch(() => undefined);
        expect(providerNet.sent.filter(c => c.url.startsWith('https://out.test'))).toHaveLength(0);
    });

    it('KEPT: with fallbackMayLeaveMachine on, the outside provider answers', async () => {
        await start({ settings: null, config: { aiProviders: providers } });
        await routing({ fallbackMayLeaveMachine: true });
        failing();
        expect((await ask()).content).toBe('Hei');
        expect(providerNet.sent[0].url).toContain('https://out.test');
    });

    it('KEPT: a working local provider answers, and an outside provider the owner put first is used', async () => {
        await start({ settings: null, config: { aiProviders: providers } });
        await routing();
        await ask();
        expect(providerNet.sent[0].url).toContain('127.0.0.1:11434');
        expect((await ask({ provider: 'outside' })).content).toBe('Hei');
    });
});

describe('a tool the provider runs on a model of its own follows the model rules', () => {
    const chat = (tools: unknown) => fetch(`${node.base}/v1/llm/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'Hei' }], tools }),
    });
    const tool = (name: string, parameters?: Record<string, unknown>) => ({ type: `openrouter:${name}`, ...(parameters ? { parameters } : {}) });

    it.each([
        ['image_generation', tool('image_generation', { model: 'openai/gpt-image-1' })],
        ['fusion', tool('fusion', { analysis_models: ['openai/gpt-4o', 'anthropic/claude-opus-5.5'], model: 'openai/gpt-4o' })],
        ['advisor without a name', tool('advisor')],
        ['subagent', tool('subagent', { config: { model: 'anthropic/claude-opus-5.5' } })],
    ])('DENIAL: %s is refused 403 under the operator\'s allowed list, and nothing is sent', async (_name, entry) => {
        await start({ settings: null, config: onNodeKey(1, { aiAllowedModels: 'openrouter:openai/gpt-4o' } as never) });
        const res = await chat([entry]);
        expect({ status: res.status, code: ((await res.json()) as { error: { code: string } }).error.code }).toEqual({ status: 403, code: 'AI_MODEL_NOT_ALLOWED' });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: and under a list the owner made for the calls', async () => {
        await start({ settings: null, config: onNodeKey(1) });
        await node.record('ai.policy.models', { version: 1, mode: 'custom', allow: ['openrouter:openai/gpt-4o'], appliesTo: { owner: true, chat: true, agents: true, apps: true }, apps: {}, agents: {} });
        const res = await chat([tool('image_generation', { model: 'openai/gpt-image-1' })]);
        expect(res.status).toBe(403);
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: an allowed model, a search tool and a function of the caller pass; with no rule every tool passes', async () => {
        await start({ settings: null, config: onNodeKey(1, { aiAllowedModels: 'openrouter:openai/gpt-4o' } as never) });
        const fine = [tool('fusion', { model: 'openai/gpt-4o' }), tool('web_search'), { type: 'function', function: { name: 'pick_model', parameters: { type: 'object', properties: { model: { type: 'string' } } } } }];
        expect((await chat(fine)).status).toBe(200);
        expect(providerNet.sent[0].body.tools).toEqual(fine);
        await node.close();
        await start({ settings: null, config: onNodeKey(1) });
        expect((await chat([tool('image_generation', { model: 'openai/gpt-image-1' }), tool('advisor')])).status).toBe(200);
    });
});

describe('C2: a chat call that names no agent is the chat agent\'s', () => {
    it('DENIAL: the chat agent\'s cap of 0 refuses it 402', async () => {
        await start({ settings: { agent_quotas: { chat: { daily_usd: 0 } } } });
        await expect(prepareAiCall(node.storage, node.config, node.owner, { caller: 'chat' } as never)).rejects.toMatchObject({ code: 'AGENT_QUOTA_EXHAUSTED', status: 402 });
        // KEPT: the owner's own call is not the chat's.
        await expect(prepareAiCall(node.storage, node.config, node.owner, { caller: 'owner' } as never)).resolves.toBeTruthy();
    });
});

describe('F-e3d4f08a66: a restricted app that calls for itself is bound by what it declares', () => {
    /** An app of bob's that only the members of an organism may open, so alice may not. */
    async function restrictedApp(filename: string, aiPosture: Record<string, unknown>): Promise<string> {
        await node.storage.createApp({
            ownerGaii: `bob@${node.config.nodeId}`, ownerName: 'bob', filename, versionNumber: 1,
            manifest: { name: filename, description: 'An app.', aiPosture } as never, access: 'organism:8a4f0f52-3c0e-4a5e-9a52-0d8a3a1c7b11',
            mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(),
        });
        return `bob/${filename}`;
    }
    const asItself = (app: string) => ask({ caller: 'app', verifiedApp: app, appId: app });

    it('DENIAL: its own "this machine only" keeps the call from an outside provider', async () => {
        await start();
        await expect(asItself(await restrictedApp('local.html', { local: ['text'] }))).rejects.toMatchObject({ code: 'AI_CAPABILITY_UNAVAILABLE', status: 400 });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: its declared model answers it, and another caller\'s mention of the app changes nothing', async () => {
        await start();
        expect((await asItself(await restrictedApp('models.html', { models: ['openai-compatible:other/model'] }))).content).toBe('Hei');
        expect(providerNet.sent[0].body.model).toBe('other/model');
        const app = await restrictedApp('named.html', { local: ['text'] });
        expect((await ask({ appId: app })).content).toBe('Hei');
    });
});

describe('F-e3659c17ab: a call refused because the saved key is held says so', () => {
    const alpha = (baseUrl: string) => ({
        title: 'Alpha', type: 'openai-compatible', baseUrl, auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } },
    });
    const put = (baseUrl: string) => putOwnerAiProvider(node.storage, node.config, node.owner, 'alpha', alpha(baseUrl));
    const withKeys = { settings: null, config: { encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20' } };

    it('DENIAL: the refusal names the changed address and the way to approve the key, and nothing is sent', async () => {
        await start(withKeys);
        await put('https://alpha.test/v1');
        await setOwnerProviderKey(node.storage, node.config, node.owner, 'alpha', 'sk-alpha-key');
        await put('https://beta.test/v1');
        const refused = await ask({ provider: 'alpha' }).then(() => null, (e: unknown) => e as { code: string; status: number; message: string });
        expect(refused).toMatchObject({ code: 'NO_API_KEY', status: 400 });
        expect(refused!.message).toContain('The address of Alpha changed.');
        expect(refused!.message).toContain('beta.test');
        expect(refused!.message).not.toContain('sk-alpha-key');
        expect(providerNet.sent).toHaveLength(0);
        // KEPT: the owner approves the address, and the same call is answered with the saved key.
        await confirmProviderKeyHosts(node.storage, node.owner, 'alpha', ['beta.test']);
        expect((await ask({ provider: 'alpha' })).content).toBe('Hei');
        expect(providerNet.sent[0].url).toContain('https://beta.test');
    });

    it('KEPT: a provider with no key at all is still told that no key is set', async () => {
        await start(withKeys);
        await put('https://alpha.test/v1');
        await expect(ask({ provider: 'alpha' })).rejects.toMatchObject({ code: 'NO_API_KEY', message: expect.stringContaining('No API key is set for your provider') as unknown as string });
    });
});

describe('C9: a decision on a key the operator pays', () => {
    const answers = { urgent: { type: 'noul', noul: 0.82 } };
    const decide = (over: Record<string, unknown> = {}) => decideForOwner(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true } as never, {
        state: { text: 'The invoice is due today.' }, questions: { urgent: { type: 'noul', instructions: 'Is this urgent?' } }, ...over,
    } as never);
    const onDecisionKey = { decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderKind: 'hosted', decideProviderId: 'typesafe', chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse' };
    beforeEach(() => {
        providerNet.answer = () => jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 120, output_tokens: 3 }, request_id: 'r1' });
        providerNet.catalog = (url) => (/\/key$/.test(url) ? jsonAnswer({ data: { limit: 10, limit_remaining: 0, usage: 10 } }) : catalogAnswer(url));
    });

    it('DENIAL: a spent OpenRouter key does not refuse a decision, which another vendor\'s key pays', async () => {
        await start({ settings: null, config: { ...onDecisionKey, openrouterInstanceKey: 'sk-node-stub' } as never });
        markNodeKeySpent();
        expect((await decide()).answers).toBeTruthy();
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: a decision provider with the operator\'s variable asks the allowance: spent is 402, and nothing is sent', async () => {
        process.env.AIMEAT_AI_KEY_DECIDER = 'sk-decider';
        try {
            await start({ settings: null, config: {
                ...onDecisionKey, decideInstanceKey: '',
                decideProviders: JSON.stringify([{ id: 'house', title: 'House', kind: 'hosted', url: 'https://decide.test/v1/systemone', model: 'jev', auth: { type: 'env', env: 'AIMEAT_AI_KEY_DECIDER' }, price_per_mtok: 1 }]),
            } as never });
            expect((await decide({ provider: 'house' })).answers).toBeTruthy();
            await debitAllowance(node.storage, node.config, node.owner, 1);
            await expect(decide({ provider: 'house', state: { text: 'Another invoice.' } })).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED', status: 402 });
            expect(providerNet.sent).toHaveLength(1);
        } finally { delete process.env.AIMEAT_AI_KEY_DECIDER; }
    });
});
