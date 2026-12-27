/**
 * @file test/unit/ai-agent-records-removed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing an agent removes everything its owner's AI settings hold about it
 *   (services/agent/internal/forget-ai-settings.ts, called by services/agents/remove-agent.ts; security review
 *   portion 31, F-a5a5de40fe, coherence Q3). The settings name an agent by its bare name, so until
 *   2026-12-22 a new agent of the same name paid with the removed one's keys and used its model, its
 *   cap, its gate and its exemptions. The records are written by the services that own them, and read
 *   back with the same services for the new agent.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-agent-records-removed.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The model the owner chose for the agent's crew, and what the owner set
 *     outside the AI settings: skill links, the workspace, the purchase limit, the permissions it used.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { agentAiView, readAgentKey, writeAgentCap, writeAgentKey } from '../../src/services/ai/agent-keys.js';
import { agentProviderKeys, putOwnerAiProvider, setAgentProviderKey } from '../../src/services/ai/provider-store.js';
import { readOwnerAiPolicy, setOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { setOwnerGenRules } from '../../src/services/ai/gen-rules-store.js';
import { readOwnerGenRulesRecord } from '../../src/services/ai-provenance/arrival-rules.js';
import { readRouting, setRouting } from '../../src/services/ai/routing.js';
import { LLM_DEFAULT_KEY, readLlmChoice, writeLlmChoice } from '../../src/services/crews/menu.js';
import { gateSettingOf, writeAgentGate } from '../../src/services/decide/gate.js';
import { listProviders, readProviderChoice, writeProviderChoice } from '../../src/services/decide/providers.js';
import { LIMITS_KEY, reserveAgentPurchase, setPurchaseLimit, storedPurchaseLimits } from '../../src/commerce/agent-purchase-limit.js';
import { WORKPLACE_SPEC, workplaceKey } from '../../src/services/agent/ties.js';
import { readScopeUse, SCOPE_USE_KEY } from '../../src/services/scope/use.js';
import { getAgentSkillLinks, updateAgentSkillLinks } from '../../src/services/skill/agent-link-records.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const owner = { kind: 'owner' } as const;
let storage: Storage;
let config: AimeatConfig;
let decider: string;

async function agent(name: string): Promise<void> {
  const at = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at, registeredBy: 'alice',
  } as never);
}
const remove = (name: string) => removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, name);

/** Everything the owner can set for one agent among their AI settings. */
async function settingsFor(name: string): Promise<void> {
  await writeAgentKey(storage, config, ALICE, name, 'openrouter', { apiKey: `sk-or-${name}-key` });
  await writeAgentKey(storage, config, ALICE, name, 'decide', { apiKey: `sk-decide-${name}-key` });
  await setAgentProviderKey(storage, config, ALICE, name, 'alpha', `sk-alpha-${name}-key`);
  await setRouting(storage, ALICE, { agent: name, defaults: { text: ['alpha'] }, model: 'vendor/costly' }, new Set(['alpha']), owner);
  await writeAgentCap(storage, ALICE, name, 40);
  await writeAgentGate(storage, ALICE, name, 'off');
  await writeProviderChoice(storage, config, ALICE, { agents: { [name]: decider } });
}
/** What an agent of this name has, read with the services its calls read it with. */
async function has(name: string): Promise<Record<string, unknown>> {
  const routing = await readRouting(storage, ALICE, name);
  return {
    openrouter: await readAgentKey(storage, config, ALICE, name, 'openrouter', 'https://openrouter.ai/api/v1'),
    decide: await readAgentKey(storage, config, ALICE, name, 'decide', config.decideBaseUrl),
    providerKeys: Object.keys(await agentProviderKeys(storage, ALICE, name)),
    model: routing.agentModel ?? null,
    routing: routing.agent ?? null,
    cap: (await agentAiView(storage, ALICE, name) as { daily_usd: number | null }).daily_usd,
    gate: await gateSettingOf(storage, ALICE, name),
    decider: (await readProviderChoice(storage, ALICE)).agents[name] ?? null,
    models: (await readOwnerAiPolicy(storage, ALICE)).agents?.[name]?.allow ?? null,
    exempt: (await readOwnerGenRulesRecord(storage, ALICE)).exceptions.filter(e => e.agent === name).length,
  };
}
const NOTHING = { openrouter: null, decide: null, providerKeys: [], model: null, routing: null, cap: null, gate: 'rule', decider: null, models: null, exempt: 0 };

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', aiProviderAllowlist: [], aiGenRules: '',
    encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
  } as AimeatConfig;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
  } as never);
  decider = (await listProviders(storage, config, ALICE))[0].id;
  await putOwnerAiProvider(storage, config, ALICE, 'alpha', {
    title: 'Alpha', type: 'openai-compatible', baseUrl: 'https://alpha.test/v1', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'one' } },
  });
  for (const name of ['scout', 'painter']) { await agent(name); await settingsFor(name); }
  await setOwnerAiPolicy(storage, ALICE, { mode: 'open', agents: { scout: { allow: ['openai:big'] }, painter: { allow: ['openai:small'] } } }, owner);
  await setOwnerGenRules(storage, config, ALICE, {
    exceptions: [{ rule: 'people-artistic', agent: 'scout', reason: 'maps' }, { rule: 'people-artistic', agent: 'painter', reason: 'portraits' }],
  }, owner);
});

describe('the model the owner chose for an agent\'s crew (crews.llm.<agent>)', () => {
  const model = (name: string) => ({ kind: 'model', provider: { type: 'openai', model: name, base_url: 'https://openrouter.ai/api/v1', api_key_env: 'OPENROUTER_API_KEY' } });
  const choose = async (name: string, of: string) => expect(await writeLlmChoice({ storage, config }, { owner: 'alice', principal: ALICE, roles: ['owner'] } as never, of, model(name))).toMatchObject({ ok: true });
  const chosen = async (of: string) => (await readLlmChoice({ storage, config }, 'alice', of) as { value?: { provider?: { model?: string } } } | null)?.value?.provider?.model ?? null;

  it('goes with the agent: a new one of the same name starts without it, and another agent keeps its own', async () => {
    await choose('costly/model', 'scout');
    await choose('small/model', 'painter');
    expect(await chosen('scout')).toBe('costly/model');
    expect(await remove('scout')).toMatchObject({ ok: true });
    await agent('scout');
    expect(await chosen('scout')).toBeNull();
    expect(await chosen('painter')).toBe('small/model');
  });

  it('use kept: the owner\'s choice for all agents stays when an agent named default is removed', async () => {
    await storage.setMemory({
      key: LLM_DEFAULT_KEY, ownerGaii: ALICE, value: model('everyone/model'), visibility: 'private', tags: [], ttlHours: null, version: 1,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as never);
    await agent('default');
    expect(await remove('default')).toMatchObject({ ok: true });
    expect((await storage.getMemory(ALICE, LLM_DEFAULT_KEY))?.value).toEqual(model('everyone/model'));
  });
});

describe('what the owner set for an agent outside the AI settings (forget-owner-records.ts)', () => {
  const put = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'owner', tags: ['test'], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as never);
  const place = (ws: string) => ({
    type: 'aimeat.agent.workplace', spec: WORKPLACE_SPEC, organismId: 'org-1', workspaceId: ws, setBy: ALICE, setAt: '2026-12-01T00:00:00.000Z',
  });
  const read = async (name: string) => ({
    skills: (await getAgentSkillLinks(storage, config, 'alice', name)).map(l => l.ref),
    limit: storedPurchaseLimits((await storage.getMemory(ALICE, LIMITS_KEY))?.value)[`${name}#${ALICE}`] ?? null,
    workplace: (await storage.getMemory(ALICE, workplaceKey(name)))?.value ?? null,
    used: Object.keys((await readScopeUse(storage, ALICE)).agents[name]?.words ?? {}),
  });
  beforeEach(async () => {
    const use = (word: string) => ({ since: '2026-12-01T00:00:00.000Z', words: { [word]: '2026-12-20T00:00:00.000Z' } });
    await put(SCOPE_USE_KEY, { agents: { scout: use('memory:read'), painter: use('ai:use') } });
    for (const name of ['scout', 'painter']) {
      await updateAgentSkillLinks(storage, config, 'alice', name, links => [...links, { ref: `user:alice/${name}-guide`, name, description: '', linkedAt: '2026-12-01T00:00:00.000Z', linkedBy: 'alice' }]);
      await setPurchaseLimit(storage, ALICE, `${name}#${ALICE}`, 'EUR', 50_000_000);
      await put(workplaceKey(name), place(`ws-${name}`));
    }
  });

  it('goes with the agent: a new one of the same name has no purchase limit, no workspace, no skill link and no use on record', async () => {
    expect(await read('scout')).toMatchObject({ skills: ['user:alice/scout-guide'], limit: { EUR: 50_000_000 }, used: ['memory:read'] });
    expect(await remove('scout')).toMatchObject({ ok: true });
    await agent('scout');
    expect(await read('scout')).toEqual({ skills: [], limit: null, workplace: null, used: [] });
  });

  it('use kept: what the removed agent bought renews under the limit it had, before and after a new agent has its name', async () => {
    const boughtAt = new Date().toISOString();
    const pays = async (total: number, more: { boughtAt?: string } = {}) =>
      (await reserveAgentPurchase(storage, config, { buyerGhii: ALICE, currency: 'EUR', total, ...more }, { sub: `scout#${ALICE}`, roles: ['agent'] }))?.code ?? 'ok';
    const tick = () => new Promise(done => { setTimeout(done, 5); });
    await tick();
    expect(await remove('scout')).toMatchObject({ ok: true });
    expect(await pays(1_000_000, { boughtAt })).toBe('ok');
    await tick();
    await agent('scout');
    await tick();
    expect(await pays(1_000_000, { boughtAt })).toBe('ok');
    expect(await pays(60_000_000, { boughtAt })).toBe('PURCHASE_LIMIT_REACHED');
    expect(await pays(1_000_000), 'a purchase of the new agent').toBe('PURCHASE_LIMIT_NOT_SET');
  });

  it('use kept: another agent keeps its own, and the owner still reads the limits', async () => {
    const painter = await read('painter');
    expect(await remove('scout')).toMatchObject({ ok: true });
    expect(await read('painter')).toEqual(painter);
    expect(painter).toMatchObject({ skills: ['user:alice/painter-guide'], limit: { EUR: 50_000_000 }, workplace: place('ws-painter'), used: ['ai:use'] });
    expect((await storage.getMemory(ALICE, LIMITS_KEY))?.visibility).toBe('owner');
  });
});

describe('removing an agent (F-a5a5de40fe)', () => {
  it('a new agent of the same name starts with no AI key and no AI setting of the removed one', async () => {
    const before = await has('scout');
    expect(before).toMatchObject({ openrouter: 'sk-or-scout-key', decide: 'sk-decide-scout-key', providerKeys: ['alpha'], model: 'vendor/costly', cap: 40, gate: 'off', decider, exempt: 1 });
    expect(await remove('scout')).toMatchObject({ ok: true });
    await agent('scout');
    expect(await has('scout')).toEqual(NOTHING);
    const left = (await storage.listMemory(ALICE, { prefix: '' })).filter(r => /\.agent\.scout(\.|$)/.test(r.key)).map(r => r.key);
    expect(left).toEqual([]);
  });

  it('use kept: the owner\'s other agents and the owner\'s own settings stay as they were', async () => {
    const painter = await has('painter');
    expect(await remove('scout')).toMatchObject({ ok: true });
    expect(await has('painter')).toEqual(painter);
    expect(painter).toMatchObject({ openrouter: 'sk-or-painter-key', models: ['openai:small'], exempt: 1 });
    expect((await readOwnerAiPolicy(storage, ALICE)).mode).toBe('open');
  });
});
