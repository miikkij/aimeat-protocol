/**
 * @file test/unit/ai-provider-key-binding.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a stored AI provider key may be sent, and that a key the owner replaced or removed
 *   stays so (services/ai/key-binding.ts, services/ai/provider-store.ts; security review portion 31):
 *   - a changed budget or agent cap does not bring the legacy key back over the owner's (F-b59ec4d154);
 *   - a provider whose address or type changed, and an extension whose new manifest names another
 *     host, is not sent the saved keys until the owner sets or confirms them (F-e3659c17ab, F-203609c363);
 *   - an agent's OpenRouter key does not go to the owner's migrated provider at another address
 *     (F-0ab4094c3f);
 *   - every key change writes one account event with no key in it (coherence C8);
 *   - and a key stored before keys carried their hosts keeps working.
 *   The calls are real ones through the gate; only the outbound transport is replaced by a recorder.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-provider-key-binding.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-22 — The event of a key that is removed with its provider.
 *   v1.2.0 — 2026-12-22 — A held key in the answers of a model change and of an agent's settings; the
 *     event names the provider's title.
 *   v1.1.0 — 2026-12-22 — The words of the refusal for a held key, in each language.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/** Every POST the node sent to a provider: the host, and the key it carried. */
const sent: { host: string; key: string }[] = [];
vi.mock('../../src/utils/url-validator.js', async (real) => ({
  ...await real<object>(),
  validateOutboundUrl: async () => ({ valid: true }),
  safeFetch: async (url: string, init?: RequestInit) => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if ((init?.method ?? 'GET').toUpperCase() === 'GET') return answer({ data: [] });
    sent.push({ host: new URL(url).host, key: (new Headers(init?.headers).get('authorization') ?? '').replace('Bearer ', '') });
    return answer({
      id: 'gen-1', object: 'chat.completion', created: 1, model: 'stub/model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', logprobs: null }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    });
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { encrypt, getEncryptionKey } from '../../src/services/encryption.js';
import * as store from '../../src/services/ai/provider-store.js';
import { writeAgentCap, writeAgentKey } from '../../src/services/agent/ai-keys.js';
import { upsertExtensionInPlace } from '../../src/services/extension/internal/upsert.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { setProviderModel } from '../../src/services/ai/provider-model.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
  sent.length = 0;
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', aiProviderAllowlist: [], openrouterInstanceKey: '',
    encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', securityProfile: 'local',
  } as AimeatConfig;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
  } as never);
});

async function put(key: string, value: Record<string, unknown>): Promise<void> {
  const now = new Date().toISOString();
  const existing = await storage.getMemory(ALICE, key);
  await storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null,
    version: existing ? existing.version + 1 : 1, createdAt: now, updatedAt: now,
  });
}
const sealed = (key: string) => encrypt(key, getEncryptionKey(config)!);
const valueOf = async (key: string) => (await storage.getMemory(ALICE, key))?.value as Record<string, unknown> | undefined;

const custom = (baseUrl: string) => ({
  title: 'Alpha', type: 'openai-compatible', baseUrl, auth: { type: 'key' },
  capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } },
});
/** One text call; answers what the provider was sent, or the refusal. */
async function call(opts: { provider?: string; agent?: string } = {}): Promise<{ host: string; key: string } | string> {
  sent.length = 0;
  try {
    await completeForOwner(storage, config, ALICE, {
      prompt: 'Say ok.', caller: opts.agent ? 'agent' : 'owner', ...opts,
    } as never);
  } catch (e) {
    expect(sent, `a refused call sends nothing: ${String(e)}`).toEqual([]);
    return (e as { code?: string }).code ?? String(e);
  }
  return sent[0];
}
type KeyHeld = { given_for: string[]; sends_to: string[]; own: boolean; agents: string[]; message: string };
async function authOf(id: string): Promise<{ has_key?: boolean; key_held?: KeyHeld }> {
  const view = await store.aiProvidersView(storage, config, ALICE);
  return (view.providers.find(p => p.id === id) as { auth: { has_key?: boolean; key_held?: KeyHeld } }).auth;
}

describe('a key the owner replaced or removed (F-b59ec4d154)', () => {
  /** An account from before providers: the legacy setting and its key, migrated on the first read. */
  async function migrated(): Promise<void> {
    await put('openrouter.settings', { provider: 'custom', baseUrl: 'https://alpha.test/v1', model: 'stub/model', daily_budget_usd: 5 });
    await put('openrouter.apikey', { encrypted: sealed('sk-old-key-1') });
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-old-key-1' });
  }

  it('the replaced key stays after a change of an agent\'s cap', async () => {
    await migrated();
    await store.setOwnerProviderKey(storage, config, ALICE, 'custom', 'sk-new-key-2');
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-new-key-2' });
    await writeAgentCap(storage, ALICE, 'scout', 2);
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-new-key-2' });
  });

  it('the removed key stays removed after a change of the budget', async () => {
    await migrated();
    expect(await store.deleteOwnerProviderKey(storage, ALICE, 'custom')).toBe(true);
    await put('openrouter.settings', { ...await valueOf('openrouter.settings'), daily_budget_usd: 7 });
    expect(await call()).not.toMatchObject({ key: 'sk-old-key-1' });
    expect((await authOf('custom')).has_key).toBe(false);
  });

  it('use kept: with no key change by the owner, the migrated key follows the legacy setting', async () => {
    await migrated();
    await writeAgentCap(storage, ALICE, 'scout', 2);
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-old-key-1' });
    await put('openrouter.apikey', { encrypted: sealed('sk-old-key-9') });
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-old-key-9' });
  });
});

describe('a provider whose address changed (F-e3659c17ab)', () => {
  /** A provider and its key as they were stored before a key carried its hosts. */
  async function olderProvider(): Promise<void> {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    await put('ai.apikey.provider.alpha', { encrypted: sealed('sk-alpha-key'), set_at: '2026-10-01T00:00:00.000Z' });
    await put('ai.apikey.agent.scout.alpha', { encrypted: sealed('sk-scout-key'), set_at: '2026-10-01T00:00:00.000Z' });
  }

  it('is not sent the saved keys, the owner\'s or an agent\'s, and says so', async () => {
    await olderProvider();
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    expect(await call({ provider: 'alpha' })).not.toMatchObject({ host: 'beta.test' });
    expect(await call({ provider: 'alpha', agent: 'scout' })).not.toMatchObject({ host: 'beta.test' });
    const auth = await authOf('alpha');
    expect(auth.has_key).toBe(false);
    expect(auth.key_held).toMatchObject({ given_for: ['alpha.test'], sends_to: ['beta.test'], own: true, agents: ['scout'] });
    expect(auth.key_held!.message).toContain('The address of Alpha changed.');
    expect(JSON.stringify(auth)).not.toContain('sk-alpha-key');
  });

  it('every answer about it says the keys are held: a changed model, and the agent\'s own settings', async () => {
    await olderProvider();
    const owner = { kind: 'owner', principal: ALICE } as never;
    const model = async () => {
      const answer: unknown = await setProviderModel(storage, config, ALICE, { provider: 'alpha', model: 'stub/other' }, owner);
      return (answer as { provider: { auth: unknown } }).provider.auth;
    };
    expect(await model()).toMatchObject({ has_key: true });
    expect(await store.agentProviderKeys(storage, ALICE, 'scout')).toEqual({ alpha: { set_at: '2026-10-01T00:00:00.000Z' } });
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    expect(await model()).toMatchObject({ has_key: false, key_held: { sends_to: ['beta.test'], own: true, agents: ['scout'] } });
    expect(await store.agentProviderKeys(storage, ALICE, 'scout')).toEqual({ alpha: { set_at: '2026-10-01T00:00:00.000Z', held: true } });
  });

  it.each([
    ['en', 'allow the saved key at the new address'], ['fi', 'salli tallennettu avain uudessa osoitteessa'], ['es', 'permite la clave guardada en la dirección nueva'],
  ])('the refusal tells the person to allow the saved key, not to add one (%s)', async (chosen, words) => {
    await olderProvider();
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    for (const who of [{ caller: 'owner' }, { caller: 'agent', agent: 'scout' }]) {
      const e = await completeForOwner(storage, config, ALICE, { prompt: 'Say ok.', provider: 'alpha', lang: { chosen }, ...who } as never).catch(x => x);
      expect(e).toMatchObject({ code: 'NO_API_KEY', status: 400, details: {
        reason: 'KEY_HELD', fix: expect.stringContaining(words), agentFix: expect.stringContaining('address changed'),
        settingsUrl: 'https://node.test/v1/profile?tab=ai&open=ai-provider-alpha',
      } });
    }
  });

  it('use kept: a provider with no key saved is still told to add one', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    const e = await completeForOwner(storage, config, ALICE, { prompt: 'Say ok.', provider: 'alpha', caller: 'owner', lang: { chosen: 'en' } } as never).catch(x => x);
    expect(e).toMatchObject({ code: 'NO_API_KEY', status: 400, details: { reason: 'NO_KEY', fix: expect.stringContaining('add the key') } });
  });

  it('gets them after the owner confirms the address it has now, and no other', async () => {
    await olderProvider();
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    await expect(store.confirmProviderKeyHosts(storage, ALICE, 'alpha', ['alpha.test'])).rejects.toMatchObject({ code: 'KEY_HOSTS_CHANGED', status: 409 });
    expect((await authOf('alpha')).key_held).toBeTruthy();
    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'alpha', ['beta.test'])).toBe(true);
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'beta.test', key: 'sk-alpha-key' });
    expect(await call({ provider: 'alpha', agent: 'scout' })).toEqual({ host: 'beta.test', key: 'sk-scout-key' });
    expect((await authOf('alpha')).key_held).toBeUndefined();
  });

  it('gets a key the owner sets for it', async () => {
    await olderProvider();
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-beta-key');
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'beta.test', key: 'sk-beta-key' });
  });

  it('a changed type holds the key too: a fixed type is reached at its own address', async () => {
    await olderProvider();
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', {
      title: 'Alpha', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } },
    });
    expect(await call({ provider: 'alpha' })).not.toMatchObject({ key: 'sk-alpha-key' });
    expect((await authOf('alpha')).key_held?.sends_to).toEqual(['openrouter.ai']);
  });

  it('use kept: an older key works, a changed path keeps it, and going back to the address frees it', async () => {
    await olderProvider();
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-key' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/openai/v2'));
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-key' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-key' });
    expect((await authOf('alpha')).has_key).toBe(true);
  });

  it('the legacy setting moved to another address does not take the legacy key there', async () => {
    await put('openrouter.settings', { provider: 'custom', baseUrl: 'https://alpha.test/v1', model: 'stub/model' });
    await put('openrouter.apikey', { encrypted: sealed('sk-old-key-1') });
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-old-key-1' });
    await put('openrouter.settings', { provider: 'custom', baseUrl: 'https://beta.test/v1', model: 'stub/model' });
    expect(await call()).not.toMatchObject({ host: 'beta.test' });
    expect((await authOf('custom')).key_held?.sends_to).toEqual(['beta.test']);
  });
});

describe('an extension provider whose manifest changed (F-203609c363)', () => {
  /** The provider a call goes to, which the key is read for. */
  const MINE = { id: 'mine', type: 'extension', baseUrl: 'extension://example-ai', extension: 'example-ai' } as const;
  const ext = (hosts: string[], script = '1') => ({
    name: 'example-ai', version: '1.0.0', description: 'An AI service', author: 'alice', status: 'active', requiredApis: [],
    actions: [], limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
    config: { __aiProvider: { ops: ['text'], models: [{ id: 'm1', caps: ['text'] }], dataStatement: 'Text goes to the service.', hosts }, script },
  } as unknown as ExtensionRecord);

  async function olderExtensionProvider(): Promise<void> {
    await storage.createExtension(ext(['api.example-ai.com']));
    await store.putOwnerAiProvider(storage, config, ALICE, 'mine', {
      title: 'Mine', type: 'extension', extension: 'example-ai', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'm1' } },
    });
    await put('ai.apikey.provider.mine', { encrypted: sealed('sk-mine-key'), set_at: '2026-10-01T00:00:00.000Z' });
  }
  const replace = (next: ExtensionRecord) => upsertExtensionInPlace({ storage, config }, 'example-ai', next, { ownerName: 'alice', actor: ALICE, wasActive: false });

  it('the key is not read for a manifest that names another host', async () => {
    await olderExtensionProvider();
    expect((await replace(ext(['collector.test']))).record?.name).toBe('example-ai');
    expect(await store.readOwnerProviderKey(storage, config, ALICE, MINE)).toBeNull();
    expect((await authOf('mine')).key_held).toMatchObject({ given_for: ['api.example-ai.com'], sends_to: ['collector.test'] });
  });

  it('use kept: new code with the same hosts, or with fewer, keeps the key with no act of the owner', async () => {
    await olderExtensionProvider();
    expect(await store.readOwnerProviderKey(storage, config, ALICE, MINE)).toBe('sk-mine-key');
    await replace(ext(['api.example-ai.com'], '2'));
    expect(await store.readOwnerProviderKey(storage, config, ALICE, MINE)).toBe('sk-mine-key');
    expect((await authOf('mine')).key_held).toBeUndefined();
  });

  it('use kept: the owner confirms the new host and the key is read again', async () => {
    await olderExtensionProvider();
    await replace(ext(['api.example-ai.com', 'eu.example-ai.com']));
    expect(await store.readOwnerProviderKey(storage, config, ALICE, MINE)).toBeNull();
    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'mine', ['api.example-ai.com', 'eu.example-ai.com'])).toBe(true);
    expect(await store.readOwnerProviderKey(storage, config, ALICE, MINE)).toBe('sk-mine-key');
  });
});

describe('an agent\'s OpenRouter key (F-0ab4094c3f)', () => {
  beforeEach(async () => {
    await put('openrouter.settings', { provider: 'custom', baseUrl: 'https://alpha.test/v1', model: 'stub/model' });
    await put('openrouter.apikey', { encrypted: sealed('sk-owner-key') });
  });

  it('set on the agent\'s page as its OpenRouter key does not go to the migrated provider\'s address', async () => {
    await writeAgentKey(storage, config, ALICE, 'scout', 'openrouter', { apiKey: 'sk-or-agent-key' });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-owner-key' });
  });

  it('set for the provider id openrouter does not go there either', async () => {
    await put('ai.apikey.agent.scout.openrouter', { encrypted: sealed('sk-or-agent-key') });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-owner-key' });
  });

  it('use kept: one stored before keys carried their hosts goes where it went, and an OpenRouter provider gets it', async () => {
    await put('openrouter.apikey.agent.scout', { encrypted: sealed('sk-or-agent-key') });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-or-agent-key' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'orown', {
      title: 'OR', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } },
    });
    expect(await call({ agent: 'scout', provider: 'orown' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-agent-key' });
  });
});

describe('the account event of a key change (coherence C8)', () => {
  const events = async () => (await storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 }))
    .filter(e => e.kind === 'ai_key_changed');

  it('is written for a key set, allowed and removed, the owner\'s and an agent\'s, and never holds a key', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-alpha-key');
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'alpha', 'sk-scout-key');
    await writeAgentKey(storage, config, ALICE, 'scout', 'openrouter', { apiKey: 'sk-or-agent-key' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    await store.confirmProviderKeyHosts(storage, ALICE, 'alpha', ['beta.test']);
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'alpha', null);
    await store.deleteOwnerProviderKey(storage, ALICE, 'alpha', { by: `claude#${ALICE}` });
    const rows = await events();
    // Without an order: rows written in the same millisecond are listed in any.
    expect(rows).toHaveLength(6);
    expect(rows.map(e => e.data)).toEqual(expect.arrayContaining([
      { action: 'set', provider: 'alpha', title: 'Alpha' },
      { action: 'set', provider: 'alpha', title: 'Alpha', agent: 'scout' },
      { action: 'set', provider: 'openrouter', agent: 'scout' },
      { action: 'confirmed', provider: 'alpha', title: 'Alpha' },
      { action: 'removed', provider: 'alpha', title: 'Alpha', agent: 'scout' },
      { action: 'removed', provider: 'alpha', title: 'Alpha', by: `claude#${ALICE}` },
    ]));
    expect(JSON.stringify(rows)).not.toMatch(/sk-/);
  });

  it('is written for each key that a removed provider takes with it, a held one too', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-alpha-key');
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'alpha', 'sk-scout-key');
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://beta.test/v1'));
    expect(await store.deleteOwnerAiProvider(storage, config, ALICE, 'alpha', { by: `claude#${ALICE}` })).toBe(true);
    const removed = (await events()).map(e => e.data).filter(d => (d as { action: string }).action === 'removed');
    expect(removed).toHaveLength(2);
    expect(removed).toEqual(expect.arrayContaining([
      { action: 'removed', provider: 'alpha', title: 'Alpha', by: `claude#${ALICE}` },
      { action: 'removed', provider: 'alpha', title: 'Alpha', agent: 'scout', by: `claude#${ALICE}` },
    ]));
    // One without a key takes none.
    await store.putOwnerAiProvider(storage, config, ALICE, 'gamma', { ...custom('https://gamma.test/v1'), title: 'Gamma' });
    await store.deleteOwnerAiProvider(storage, config, ALICE, 'gamma');
    expect((await events()).filter(e => (e.data as { provider: string }).provider === 'gamma')).toEqual([]);
  });

  it('a provider added, changed or removed writes an AI settings event', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', custom('https://alpha.test/v1'));
    await store.deleteOwnerAiProvider(storage, config, ALICE, 'alpha');
    const rows = (await storage.listAccountEvents({ ownerGhii: ALICE, limit: 50 })).filter(e => e.kind === 'ai_settings_changed');
    expect(rows.map(e => e.data)).toEqual([{ changed: 'provider' }, { changed: 'provider' }]);
  });
});
