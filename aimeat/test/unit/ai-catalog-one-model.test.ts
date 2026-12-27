/**
 * @file test/unit/ai-catalog-one-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the model catalogue says of ONE model, wherever it is read, over the shipped seed and
 *   a real SQLite storage (security review portion 38).
 *   DENIAL: a call that names a dated model is not answered by another date, nor by a `:free` variant
 *   it did not name; a process uses the prices another process refreshed; a reported call without a
 *   cost has the catalogue's price; a listed `ref` is one a policy takes; a crew's model that the
 *   policy allows only as `:free` is warned about.
 *   KEPT: an undated name still answers for a dated one, the provider's own price wins, a model the
 *   catalogue does not know keeps the old table, and a row of a type without a provider keeps its
 *   type, id and price.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-catalog-one-model.test.ts
 * @version-history
 *   2026-12-24 — A call that names a `:free` model is not answered by another provider's paid one.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-53615d6e54, F-13df928844, coherence C4 and C5).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import * as relay from '../../src/server-bootstrap/bus-relay-start.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { equivalentModels } from '../../src/services/ai/catalog/equivalence.js';
import { callCost } from '../../src/services/ai-catalog/price.js';
import { modelView } from '../../src/services/ai/catalog/query.js';
import { catalogKey, catalogMeta, catalogModel, catalogModels, catalogSnapshot, loadCatalog, writeCatalog } from '../../src/services/ai-catalog/store.js';
import type { CatalogModel } from '../../src/services/ai-catalog/types.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { isModelRef } from '../../src/services/ai/policy.js';
import { NODE_OPENROUTER_ID } from '../../src/services/ai/providers.js';
import { putOwnerAiProvider, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';
import { writeLlmChoice } from '../../src/services/crews/menu.js';
import { recordUsageEvent } from '../../src/services/usage-metering/metering.js';

const encryptionKey = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
let node: AiUnitNode;
let n = 0;

beforeEach(async () => {
  providerNet.reset();
  clearHealth('node', NODE_OPENROUTER_ID);
  node = await aiUnitNode({ nodeId: `aimeat-one-model-${n++}`, settings: null, config: { encryptionKey, ...onNodeKey(5) } as never });
  await loadCatalog(node.storage, node.config);
});
afterEach(async () => { await node.close(); });

/** The catalogue with these OpenRouter rows added, as a refresh would write it. */
async function withModels(...added: CatalogModel[]): Promise<void> {
  await writeCatalog(node.storage, node.config, [...catalogModels(), ...added], { ...catalogMeta()!, snapshot: 'catalog@test' });
}
const variantOf = (type: string, id: string, as: string): CatalogModel => ({ ...catalogModel(type, id)!, type: 'openrouter', id: as });

describe('F-53615d6e54: the same model under another provider\'s name', () => {
  it('DENIAL: a dated model has only its own date and the undated name as equivalents', () => {
    expect(equivalentModels('openai', 'gpt-4o-2024-05-13').map(m => m.id)).toEqual(['openai/gpt-4o-2024-05-13', 'openai/gpt-4o']);
  });

  it('DENIAL: a `:free` variant does not answer for a model that was named without it', async () => {
    await withModels(variantOf('openai', 'gpt-4o', 'openai/gpt-4o:free'));
    expect(equivalentModels('openai', 'gpt-4o').map(m => m.id)).not.toContain('openai/gpt-4o:free');
  });

  it('DENIAL: a paid model does not answer for the `:free` one a call named, and the call says why it failed', async () => {
    await withModels(variantOf('openai', 'gpt-4o', 'openai/gpt-4o:free'));
    expect(equivalentModels('openrouter', 'openai/gpt-4o:free')).toEqual([]);
    await putOwnerAiProvider(node.storage, node.config, node.owner, 'mine', {
      title: 'mine', type: 'openai', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'gpt-4o' } },
    } as never);
    await setOwnerProviderKey(node.storage, node.config, node.owner, 'mine', 'sk-mine');
    await node.record('ai.routing.owner', { version: 1, defaults: {}, rules: { onlyTested: false } });
    providerNet.answer = (call) => (new URL(call.url).hostname === 'openrouter.ai'
      ? jsonAnswer({ error: { message: 'the free model is busy' } }, 503)
      : chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }, String(call.body.model)));
    await expect(completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', model: 'openrouter:openai/gpt-4o:free' } as never))
      .rejects.toThrow(/free model is busy/);
    expect(providerNet.sent.map(c => c.body.model)).toEqual(expect.arrayContaining(['openai/gpt-4o:free']));
    expect(providerNet.sent.map(c => c.body.model)).not.toContain('gpt-4o');
  });

  it('KEPT: a `:free` model answers for the same `:free` model of another provider', async () => {
    await withModels(variantOf('openai', 'gpt-4o', 'openai/gpt-4o:free'));
    expect(equivalentModels('requesty', 'openai/gpt-4o:free').map(m => m.id)).toEqual(['openai/gpt-4o:free']);
  });

  it('DENIAL: a call that names a dated model goes to that date at the next provider', async () => {
    await putOwnerAiProvider(node.storage, node.config, node.owner, 'mine', {
      title: 'mine', type: 'openai', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'gpt-4o-2024-05-13' } },
    } as never);
    await setOwnerProviderKey(node.storage, node.config, node.owner, 'mine', 'sk-mine');
    await node.record('ai.routing.owner', { version: 1, defaults: {}, rules: { onlyTested: false } });
    providerNet.answer = (call) => (new URL(call.url).hostname === 'openrouter.ai'
      ? chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 }, String(call.body.model))
      : jsonAnswer({ error: { message: 'down' } }, 503));
    await completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', model: 'openai:gpt-4o-2024-05-13' } as never);
    const last = providerNet.sent[providerNet.sent.length - 1];
    expect([new URL(last.url).hostname, last.body.model]).toEqual(['openrouter.ai', 'openai/gpt-4o-2024-05-13']);
  });

  it('KEPT: an undated name answers for a dated one and the other way, the undated first', () => {
    expect(equivalentModels('anthropic', 'claude-haiku-4-5-20251001').map(m => m.id)).toContain('anthropic/claude-haiku-4.5');
    expect(equivalentModels('openai', 'gpt-4o').map(m => m.id)).toEqual(
      ['openai/gpt-4o', 'openai/gpt-4o-2024-11-20', 'openai/gpt-4o-2024-08-06', 'openai/gpt-4o-2024-05-13']);
  });
});

describe('F-13df928844: a catalogue another process of the node refreshed', () => {
  it('DENIAL: the reload of the event `ai-catalog` prices calls with the refreshed records', async () => {
    const use = { type: 'anthropic', model: 'claude-opus-5-5', promptTokens: 1_000_000, completionTokens: 0 };
    expect(callCost(use).costUsd).toBe(4);
    // The other process: it writes the record, and this process's memory does not change.
    const system = `system@${node.config.nodeId}`;
    const rec = (await node.storage.getMemory(system, catalogKey('anthropic')))!;
    const value = rec.value as { models: CatalogModel[] };
    await node.storage.setMemory({
      ...rec, value: { ...value, models: value.models.map(m => (m.id === 'claude-opus-5-5' ? { ...m, price: { ...m.price, inPerMtok: 6 } } : m)) },
    });
    expect(callCost(use).costUsd).toBe(4);
    const reloads = relay.registryReloads({ storage: node.storage, config: node.config } as never, async () => undefined);
    const catalogue = reloads.filter(r => r.domains.includes('ai-catalog'));
    expect(catalogue).toHaveLength(1);
    await catalogue[0].run();
    expect(callCost(use).costUsd).toBe(6);
  });

  it('KEPT: the registries that were read again before are still in the list', () => {
    const reloads = relay.registryReloads({ storage: node.storage, config: node.config } as never, async () => undefined);
    expect(reloads.flatMap(r => r.domains).sort()).toEqual(['ai-catalog', 'app-domains', 'config', 'federation', 'internet-openings', 'maintenance']);
  });
});

describe('C4: a call an agent reports', () => {
  const report = (over: Partial<Parameters<typeof recordUsageEvent>[1]>) => recordUsageEvent(node.storage, {
    agentGaii: `scout#alice@${node.config.nodeId}`, ownerGhii: node.owner, model: 'claude-opus-5-5', provider: 'anthropic',
    promptTokens: 1_000_000, completionTokens: 1_000_000, source: 'agent', ...over,
  } as Parameters<typeof recordUsageEvent>[1]);

  it('DENIAL: without a cost it has the catalogue\'s price, as a call the node makes', async () => {
    const event = await report({});
    expect(event.costUsd).toBe(24);
    expect(event.priceRef).toBe(callCost({ type: 'anthropic', model: 'claude-opus-5-5', promptTokens: 1, completionTokens: 1 }).priceRef);
    expect(event.priceRef).toContain(catalogSnapshot()!);
    expect((await report({ model: 'anthropic/claude-opus-5-5' })).costUsd).toBe(24);
  });

  it('KEPT: a reported cost wins, a local model costs what the table says, and an unknown model has no guess', async () => {
    expect((await report({ providerCostUsd: 0.5 })).costUsd).toBe(0.5);
    expect((await report({ providerCostUsd: 0 })).costUsd).toBe(0);
    expect((await report({ model: 'house-model-1', provider: 'example' })).costUsd).toBeNull();
    expect((await report({ model: 'claude-opus-5-5', provider: 'local' })).priceRef).not.toContain(catalogSnapshot()!);
  });
});

describe('C5: the `ref` of a listed model', () => {
  it('DENIAL: every `ref` is one a call and a policy read as a model of that type', () => {
    const views = catalogModels().map(modelView);
    expect(views.length).toBeGreaterThan(500);
    expect(views.filter(v => 'ref' in v && !isModelRef(v.ref as string))).toEqual([]);
  });

  it('KEPT: a deepseek row keeps its type, id and price, and says which provider type reaches it', () => {
    expect(modelView(catalogModel('deepseek', 'deepseek-chat')!)).toMatchObject({
      type: 'deepseek', id: 'deepseek-chat', reached_as: 'openai-compatible', price: expect.objectContaining({ inPerMtok: expect.any(Number) as number }) as object,
    });
    expect(modelView(catalogModel('openai', 'gpt-4o')!)).toMatchObject({ ref: 'openai:gpt-4o' });
  });
});

describe('the warning for a crew\'s model', () => {
  const choose = (model: string) => writeLlmChoice({ storage: node.storage, config: node.config } as never, {
    principal: node.owner, owner: 'alice', scopes: ['*'], roles: ['owner'], pipeline: 'unit',
  }, 'scout', { kind: 'model', label: 'x', provider: { type: 'openai', model, base_url: 'https://openrouter.ai/api/v1', api_key_env: 'OPENROUTER_API_KEY' } });
  const allow = (...refs: string[]) => node.record('ai.policy.models', {
    version: 1, mode: 'custom', allow: refs, appliesTo: { owner: true, chat: true, agents: true, apps: true }, apps: {}, agents: {},
  });

  it('DENIAL: a policy with only the `:free` variant warns about the paid model', async () => {
    await allow('openrouter:thinkingmachines/inkling-small:free');
    expect(await choose('thinkingmachines/inkling-small')).toMatchObject({ ok: true, warning: expect.stringContaining('does not allow thinkingmachines/inkling-small') as string });
  });

  it('KEPT: a model the policy names under its provider\'s name is not warned about', async () => {
    await allow('openrouter:openai/gpt-4o');
    const out = await choose('gpt-4o');
    expect(out).toMatchObject({ ok: true });
    expect('warning' in out).toBe(false);
  });
});
