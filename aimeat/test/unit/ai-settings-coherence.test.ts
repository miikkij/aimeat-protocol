/**
 * @file test/unit/ai-settings-coherence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One rule for an owner's AI, asked in several places (security review portion 31):
 *   - the policy of the person whose data is sent judges the type of the provider that answers (C4);
 *   - an app in custody makes no decision call either, as it makes no completion (C3), and the usage
 *     ledger names the ecosystem app that asked for a decision (remark 14);
 *   - the model list of the node's own chat follows the chat agent's own list (C2);
 *   - the notebook uses the model a person set on their provider (C1, cases 2 and 3);
 *   - an applied change of the AI settings through aimeat_operator_ai_config is an account event (C8);
 *   - a provider's model list has a time limit (F-b83430d65e).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-settings-coherence.test.ts
 * @version-history
 *   2026-12-24 — The ecosystem app of the ledger case is connected and names the decision service in its data
 *     map, as the node asks of an outside app before a decision (Jouni, 2026-12-24); what the case expects is unchanged.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

/** The signal of every GET the node sent to a provider. */
const readSignals: Array<AbortSignal | null | undefined> = [];
vi.mock('../../src/utils/url-validator.js', async (real) => ({
  ...await real<object>(),
  validateOutboundUrl: async () => ({ valid: true }),
  safeFetch: (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'GET') readSignals.push(init?.signal);
    return providerNet.fetch(url, init);
  },
}));

import { aiUnitNode, chatAnswer, jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { putOwnerAiProvider } from '../../src/services/ai/provider-store.js';
import { setOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { queryModels } from '../../src/services/ai/catalog/query.js';
import { assertDataOwnerPolicy, type PayContext } from '../../src/services/ai-functions/internal/pay.js';
import type { AiFunctionDefinition } from '../../src/services/ai-functions-record/definition.js';
import { decideForOwner } from '../../src/services/decide/service.js';
import { OUTSIDE_APP_MAP_KEY } from '../../src/services/data-map/outside-app-map.js';
import { DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { completeOwner, resolveOwnerModel } from '../../src/services/notebook/ai.js';
import { operatorAiConfig } from '../../src/services/operator-ai/operator-ai-config.js';
import { listModels } from '../../src/services/ai/openrouter.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let node: AiUnitNode;

beforeEach(async () => {
  providerNet.reset();
  readSignals.length = 0;
  node = await aiUnitNode({
    nodeId: NODE, settings: null,
    config: { encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', decideInstanceKey: 'ts-node-stub', chatFreeAllowanceUsd: 5 },
  });
});
afterEach(() => node.close());

/** A provider that needs no key, at an address of its own. */
const ownBox = (over: Record<string, unknown> = {}) => ({
  title: 'My box', type: 'openai-compatible', baseUrl: 'https://box.test/v1', auth: { type: 'none' },
  capabilities: { text: { enabled: true, pool: true, model: 'box/model' } }, ...over,
});

describe('the policy of the person whose data is sent (C4)', () => {
  const REF = 'aifn:bob/summary';
  const run = (pay: Partial<PayContext>) => assertDataOwnerPolicy(
    node, REF, {} as AiFunctionDefinition, ALICE, { caller: 'owner' },
    { payer: BOB, ai: { caller: 'owner' }, reveal: false, ...pay } as PayContext);
  const allow = (...refs: string[]) => setOwnerAiPolicy(node.storage, ALICE, { mode: 'custom', allow: refs }, { kind: 'owner' });
  beforeEach(async () => { await putOwnerAiProvider(node.storage, node.config, BOB, 'mybox', ownBox()); });

  it('a payer\'s own address does not pass as OpenRouter because the model has the same name', async () => {
    await allow('openrouter:vendor/model');
    await expect(run({ provider: 'mybox', model: 'vendor/model' })).rejects.toMatchObject({ code: 'DATA_OWNER_POLICY', statusCode: 409 });
  });

  it('a model with no provider is judged by the providers that may answer', async () => {
    await allow('openrouter:vendor/model');
    await expect(run({ model: 'vendor/model' })).rejects.toMatchObject({ code: 'DATA_OWNER_POLICY', statusCode: 409 });
  });

  it('use kept: a provider of an allowed type runs, whatever its id is', async () => {
    await allow('openai-compatible:vendor/model');
    await expect(run({ provider: 'mybox', model: 'vendor/model' })).resolves.toBeUndefined();
    await expect(run({ model: 'vendor/model' })).resolves.toBeUndefined();
  });

  it('use kept: a person with no model rules is asked nothing', async () => {
    await expect(run({ provider: 'mybox', model: 'vendor/model' })).resolves.toBeUndefined();
  });
});

describe('the decision model (C3, remark 14)', () => {
  const decide = (over: Record<string, unknown> = {}) => decideForOwner(node.storage, node.config,
    { gaii: ALICE, principal: ALICE, isOwner: true, ...over },
    { state: { body: 'The invoice is twice what we agreed.' }, questions: { urgent: { type: 'noul', instructions: 'Is it urgent?' } }, cache: false } as never);
  beforeEach(async () => {
    providerNet.answer = (call) => call.url.includes('systemone')
      ? jsonAnswer({ model: 'jev-1', answers: { urgent: { type: 'noul', noul: 0.8 } }, usage: { input_tokens: 100, output_tokens: 1 }, request_id: 'r1', evaluation_time_ms: 1 })
      : chatAnswer('ok', { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    for (const filename of ['kept.html', 'shop.html']) {
      await node.storage.ensureAppIdentity({ ownerGhii: BOB, ownerName: 'bob', filename, appId: `id-${filename}`, createdAt: new Date().toISOString() });
    }
    await node.storage.setAppCustody('id-kept.html', 'operator');
  });

  it('an app in custody is refused with the code a completion answers, and nothing is sent', async () => {
    await expect(decide({ appId: 'bob/kept.html' })).rejects.toMatchObject({ code: 'APP_IN_CUSTODY', status: 423 });
    await putOwnerAiProvider(node.storage, node.config, ALICE, 'mybox', ownBox());
    await expect(completeForOwner(node.storage, node.config, ALICE, { caller: 'owner', provider: 'mybox', prompt: 'hi', appId: 'bob/kept.html' }))
      .rejects.toMatchObject({ code: 'APP_IN_CUSTODY', status: 423 });
    expect(providerNet.sent).toEqual([]);
    expect(node.ledger).toEqual([]);
  });

  it('use kept: an app with a holder, and a call of no app, are decided', async () => {
    await expect(decide({ appId: 'bob/shop.html' })).resolves.toMatchObject({ cached: false });
    await expect(decide()).resolves.toMatchObject({ cached: false });
    expect(providerNet.sent).toHaveLength(2);
  });

  it('the ledger names the ecosystem app that asked, and the owner for a call of their own', async () => {
    const at = new Date().toISOString();
    await node.storage.createEcosystemApp({
      app: 'news', owner: 'alice', geai: `eco:news#${ALICE}`, displayName: 'News', publicKey: 'pk-news', scopes: ['ai:use'], status: 'active', morselBalance: 0,
      createdAt: at, lastSeen: at,
    } as never);
    await node.record(OUTSIDE_APP_MAP_KEY, {
      spec: DATA_MAP_SPEC, what: 'News', usedFor: 'A digest', form: 'private', arrangement: 'Outside.', machinery: [], held: [], elsewhere: [],
      leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }], source: 'declared', at: '2026-12-24',
    }, `eco:news#${ALICE}`);
    await decide({ principal: `eco:news#${ALICE}`, isOwner: false });
    await decide();
    const askers = node.ledger.map(r => (r as unknown as { agentGaii: string }).agentGaii);
    expect(askers).toEqual([`eco:news#${ALICE}`, ALICE]);
  });
});

describe('the model list of the node\'s own chat (C2)', () => {
  it('shows what the chat agent\'s own list allows, and the owner still sees every model', async () => {
    await loadCatalog(node.storage, node.config);
    await putOwnerAiProvider(node.storage, node.config, ALICE, 'router', {
      title: 'OpenRouter', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'openrouter/free' } },
    });
    const list = async (caller: 'chat' | 'owner') => (await queryModels(node.storage, node.config, { payer: ALICE, caller }, { allowed: true, capability: 'text' }))
      .models as Array<{ ref?: string; id: string; type: string }>;
    const all = await list('owner');
    expect(all.length).toBeGreaterThan(1);
    const one = `${all[0].type}:${all[0].id}`;
    await setOwnerAiPolicy(node.storage, ALICE, { mode: 'open', agents: { chat: { allow: [one] } } }, { kind: 'owner' });
    expect((await list('chat')).map(m => `${m.type}:${m.id}`)).toEqual([one]);
    expect(await list('owner')).toHaveLength(all.length);
  });
});

describe('the notebook on the person\'s own provider (C1)', () => {
  const ask = async () => {
    providerNet.answer = () => chatAnswer('ok', { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    await completeOwner(await resolveOwnerModel(node.storage, node.config, ALICE, 'notebook'), 'Sort these notes.', 'Answer briefly.');
    return providerNet.sent.map(c => ({ host: new URL(c.url).host, model: c.body.model }));
  };

  it('uses the model set on the provider, not OpenRouter\'s free model', async () => {
    await node.record('openrouter.settings', { provider: 'custom' });
    await putOwnerAiProvider(node.storage, node.config, ALICE, 'mybox', ownBox());
    expect(await ask()).toEqual([{ host: 'box.test', model: 'box/model' }]);
  });

  it('a model chosen in the older settings is not sent to another provider that has its own', async () => {
    await node.record('openrouter.settings', { provider: 'custom', model: 'older/model' });
    await putOwnerAiProvider(node.storage, node.config, ALICE, 'mybox', ownBox({ capabilities: { text: { enabled: true, pool: false, model: 'box/model' } } }));
    expect(await ask()).toEqual([{ host: 'box.test', model: 'box/model' }]);
  });

  it('use kept: the older settings still choose the model of the provider they describe', async () => {
    await node.record('openrouter.settings', { provider: 'custom', baseUrl: 'https://stub.test/v1', model: 'older/model' });
    expect(await ask()).toEqual([{ host: 'stub.test', model: 'older/model' }]);
  });
});

describe('the account event of aimeat_operator_ai_config (C8)', () => {
  const change = (input: Record<string, unknown>) => operatorAiConfig(node, {
    agentGaii: ALICE, ownerName: 'alice', scopes: [], inPerson: true,
    principalView: { principal: ALICE, owner: 'alice', roles: ['owner'], scopes: [] },
  } as never, { pipeline: 'test', ...input } as never);
  const events = async () => (await node.storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 })).filter(e => e.kind === 'ai_settings_changed');

  it('an applied change is written there, and a proposal is not', async () => {
    const { getNodeCryptoKeys, initNodeKeys } = await import('../../src/auth/jwt.js');
    const { generateKeyPair } = await import('../../src/auth/keypair.js');
    const { initConfirmTokenKeys } = await import('../../src/services/operator-record/confirm.js');
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const crypto = getNodeCryptoKeys();
    initConfirmTokenKeys(crypto.privateKey, crypto.publicKey);

    const proposed = await change({ daily_budget_usd: 7 });
    expect(proposed).toMatchObject({ ok: true, data: { mode: 'proposal' } });
    expect(await events()).toHaveLength(0);
    const token = proposed.ok ? proposed.data.confirm_token : undefined;
    expect(await change({ daily_budget_usd: 7, confirm_token: token })).toMatchObject({ ok: true, data: { mode: 'applied' } });
    expect((await node.storage.getMemory(ALICE, 'openrouter.settings'))?.value).toMatchObject({ daily_budget_usd: 7 });
    expect(await events()).toHaveLength(1);
  });
});

describe('a provider\'s model list (F-b83430d65e)', () => {
  it('is asked with a time limit, and still answers the models', async () => {
    providerNet.catalog = () => jsonAnswer({ data: [{ id: 'box/model' }] });
    expect((await listModels(undefined, 'https://box.test/v1')).map(m => m.id)).toEqual(['box/model']);
    expect(readSignals).toHaveLength(1);
    expect(readSignals[0]).toBeInstanceOf(AbortSignal);
  });
});
