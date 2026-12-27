/**
 * @file test/unit/ai-key-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored AI key stays with the hosts it was given for on every code path that can move
 *   its provider (services/ai/key-binding.ts, services/ai/provider-store.ts, services/ai/
 *   bind-stored-keys-once.ts; security review portion 31):
 *   - the older settings record names another host after the owner saved the provider on the page, or
 *     while two requests move the provider side by side;
 *   - a provider record is changed through the memory API and its key was stored before a key carried
 *     its hosts: bound at its first use, and at the start of the node for a key not used yet;
 *   - an agent's own key for a provider of the node, when the operator changes its address.
 *   The calls are real ones through the gate; only the outbound transport is replaced by a recorder.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-key-move.test.ts
 * @version-history
 *   v1.2.1 — 2026-12-23 — An agent's OpenRouter key of an account that has no OpenRouter provider of its own.
 *   v1.2.0 — 2026-12-23 — A key whose provider has no address at the start of the node is held until the
 *     owner allows one; the case that said it was left as it was follows that decision
 *     (decision-security-review-portion-31-six-follow-up-changes-approved, D7).
 *   v1.1.0 — 2026-12-22 — Thirty first calls at once after a change of the older settings.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { encrypt, getEncryptionKey } from '../../src/services/encryption.js';
import * as store from '../../src/services/ai/provider-store.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { confirmOwnerProviderKeyHosts, putOwnerProvider, readOwnerProviderKey } from '../../src/services/decide/providers.js';
import { bindStoredAiKeysOnce } from '../../src/services/decide/bind-stored-keys-once.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const HOUSE_ENV = 'AIMEAT_AI_KEY_HOUSE';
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
afterEach(() => { delete process.env[HOUSE_ENV]; });

/** A write of the owner's memory, as POST /v1/memory stores it for an agent that may write there. */
async function put(key: string, value: Record<string, unknown>, owner = ALICE): Promise<void> {
  const now = new Date().toISOString();
  const existing = await storage.getMemory(owner, key);
  await storage.setMemory({
    key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null,
    version: existing ? existing.version + 1 : 1, createdAt: now, updatedAt: now,
  });
}
const sealed = (key: string) => encrypt(key, getEncryptionKey(config)!);
const valueOf = async (key: string, owner = ALICE) => (await storage.getMemory(owner, key))?.value as Record<string, unknown> | undefined;
/** One text call; answers what the provider was sent, or the code of the refusal. */
async function call(opts: { provider?: string; agent?: string } = {}): Promise<{ host: string; key: string } | string> {
  sent.length = 0;
  try {
    await completeForOwner(storage, config, ALICE, { prompt: 'Say ok.', caller: opts.agent ? 'agent' : 'owner', ...opts } as never);
  } catch (e) {
    expect(sent, `a refused call sends nothing: ${String(e)}`).toEqual([]);
    return (e as { code?: string }).code ?? String(e);
  }
  return sent[0];
}
type KeyHeld = { given_for: string[]; sends_to: string[]; own: boolean; agents: string[] };
const heldOf = async (id: string): Promise<KeyHeld | undefined> => {
  const view = await store.aiProvidersView(storage, config, ALICE);
  return (view.providers.find(p => p.id === id) as { auth: { key_held?: KeyHeld } } | undefined)?.auth.key_held;
};

const TEXT = { capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } }, auth: { type: 'key' } };
const OPENROUTER = { title: 'OpenRouter', type: 'openrouter', ...TEXT };
const at = (host: string) => ({ title: 'Alpha', type: 'openai-compatible', baseUrl: `https://${host}/v1`, ...TEXT });
const AT_OPENROUTER = { model: 'stub/model', daily_budget_usd: 5 };
const MOVED = { provider: 'custom', baseUrl: 'https://other.test/v1', model: 'stub/model', daily_budget_usd: 5 };

/** An account from before AI providers, with a key that pays at OpenRouter. */
async function olderAccount(): Promise<void> {
  await put('openrouter.settings', AT_OPENROUTER);
  await put('openrouter.apikey', { encrypted: sealed('sk-or-alice-1') });
  expect(await call()).toEqual({ host: 'openrouter.ai', key: 'sk-or-alice-1' });
}

describe('the older settings record names another host', () => {
  it('after the owner saved the provider on the page, its key is not sent there, and the owner is asked', async () => {
    await olderAccount();
    await store.putOwnerAiProvider(storage, config, ALICE, 'openrouter', OPENROUTER);
    expect(await call()).toEqual({ host: 'openrouter.ai', key: 'sk-or-alice-1' });
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
    expect(await heldOf('custom')).toMatchObject({ given_for: ['openrouter.ai'], sends_to: ['other.test'], own: true });
    // The provider the owner saved keeps paying with it.
    expect(await call({ provider: 'openrouter' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-alice-1' });
  });

  it('use kept: the owner allows the new host, and the key goes there', async () => {
    await olderAccount();
    await store.putOwnerAiProvider(storage, config, ALICE, 'openrouter', OPENROUTER);
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'custom', ['other.test'])).toBe(true);
    expect(await call({ provider: 'custom' })).toEqual({ host: 'other.test', key: 'sk-or-alice-1' });
  });

  it('a key nothing tells the host of is held: the account has moved before, and the key came without hosts', async () => {
    await olderAccount();
    await store.putOwnerAiProvider(storage, config, ALICE, 'openrouter', OPENROUTER);
    // The older key the way a restored backup writes it: no hosts, and no copy of it in a provider.
    await put('openrouter.apikey', { encrypted: sealed('sk-or-alice-2') });
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
    expect(await heldOf('custom')).toMatchObject({ given_for: [], sends_to: ['other.test'], own: true });
  });

  it('while two requests move the provider side by side, the key is not bound to the new host at any offset', async () => {
    await olderAccount();
    const wrong: string[] = [];
    for (let k = 0; k < 60; k++) {
      await put('openrouter.settings', AT_OPENROUTER);
      expect(await call(), `offset ${k}: back at OpenRouter it pays`).toEqual({ host: 'openrouter.ai', key: 'sk-or-alice-1' });
      await put('openrouter.settings', MOVED);
      const first = store.aiProvidersView(storage, config, ALICE);
      for (let i = 0; i < k; i++) await Promise.resolve();
      await Promise.all([first, store.aiProvidersView(storage, config, ALICE)]);
      const hosts = (await valueOf('ai.apikey.provider.custom'))?.hosts;
      if (JSON.stringify(hosts) !== '["openrouter.ai"]') wrong.push(`${k}: ${JSON.stringify(hosts)}`);
      const ids = (await storage.listMemory(ALICE, { prefix: 'ai.providers.' })).map(r => r.key);
      if (ids.join() !== 'ai.providers.custom') wrong.push(`${k}: ${ids.join()}`);
    }
    expect(wrong).toEqual([]);
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
  });

  it('thirty first calls at once after a change of the older settings all go out', async () => {
    const alpha = { ...MOVED, baseUrl: 'https://alpha.test/v1' };
    await put('openrouter.apikey', { encrypted: sealed('sk-alpha-1') });
    const atOnce = async () => {
      sent.length = 0;
      const calls = await Promise.allSettled(Array.from({ length: 30 }, () => completeForOwner(storage, config, ALICE, { prompt: 'Say ok.', caller: 'owner' } as never)));
      expect(calls.flatMap(c => (c.status === 'rejected' ? [String(c.reason)] : []))).toEqual([]);
      expect(sent).toEqual(Array.from({ length: 30 }, () => ({ host: 'alpha.test', key: 'sk-alpha-1' })));
    };
    const followed = async () => (await storage.getMemory(ALICE, 'ai.providers.custom'))!.value as { legacy: { settingsVersion: number }; capabilities: { text: { model: string } } };
    // The first use of the account, a change of the model, and a change back.
    for (const [i, model] of ['stub/model', 'stub/other', 'stub/model'].entries()) {
      await put('openrouter.settings', { ...alpha, model });
      await atOnce();
      expect(await followed()).toMatchObject({ legacy: { settingsVersion: i + 1 }, capabilities: { text: { model } } });
    }
  });

  it('a request beside the move finds the provider with its key, the old one or the new one', async () => {
    await put('openrouter.settings', { ...MOVED, baseUrl: 'https://alpha.test/v1' });
    await put('openrouter.apikey', { encrypted: sealed('sk-alpha-1') });
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-alpha-1' });
    const wrong: string[] = [];
    for (let k = 0; k < 40; k++) {
      // The same address under the other older name: the key goes on paying through the move.
      await put('openrouter.settings', { ...MOVED, baseUrl: 'https://alpha.test/v1', provider: k % 2 ? 'custom' : 'lmstudio' });
      const move = store.aiProvidersView(storage, config, ALICE);
      for (let i = 0; i < k; i++) await Promise.resolve();
      const view = await store.aiProvidersView(storage, config, ALICE);
      const mine = view.providers.filter(p => ['custom', 'lmstudio'].includes(String(p.id))) as { id: string; auth: { has_key?: boolean } }[];
      if (!mine.length || mine.some(p => !p.auth.has_key)) wrong.push(`${k}: ${JSON.stringify(mine.map(p => [p.id, p.auth]))}`);
      await move;
    }
    expect(wrong).toEqual([]);
  });

  it('an agent\'s older OpenRouter key is not sent there either', async () => {
    await olderAccount();
    await put('openrouter.apikey.agent.scout', { encrypted: sealed('sk-or-scout-1') });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-scout-1' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'openrouter', OPENROUTER);
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'custom', agent: 'scout' })).toBe('NO_API_KEY');
    expect(await call({ provider: 'openrouter', agent: 'scout' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-scout-1' });
  });
});

describe('a key stored before keys carried their hosts, and a provider record changed through the memory API', () => {
  const moveAlpha = async () => put('ai.providers.alpha', { ...await valueOf('ai.providers.alpha'), baseUrl: 'https://other.test/v1' });
  const older = (key: string) => ({ encrypted: sealed(key), set_at: '2026-12-01T00:00:00.000Z' });

  it('the owner\'s key is bound at its first use and does not follow', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await put('ai.apikey.provider.alpha', older('sk-alpha-old'));
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-old' });
    expect((await valueOf('ai.apikey.provider.alpha'))?.hosts).toEqual(['alpha.test']);
    await moveAlpha();
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
  });

  it('an agent\'s key too', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await put('ai.apikey.agent.scout.alpha', older('sk-scout-old'));
    expect(await call({ provider: 'alpha', agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-scout-old' });
    await moveAlpha();
    expect(await call({ provider: 'alpha', agent: 'scout' })).toBe('NO_API_KEY');
  });

  it('a decision provider\'s key too', async () => {
    const decider = (host: string) => ({ title: 'Mine', kind: 'hosted', url: `https://${host}/v1/systemone`, model: 'mine-1', auth: { type: 'key' }, api_key: 'sk-decide-first' });
    const p = await putOwnerProvider(storage, config, ALICE, 'mine', decider('alpha.test'));
    await put('decide.apikey.provider.mine', older('sk-decide-old'));
    expect(await readOwnerProviderKey(storage, config, ALICE, p)).toBe('sk-decide-old');
    expect((await valueOf('decide.apikey.provider.mine'))?.hosts).toEqual(['alpha.test']);
    expect(await readOwnerProviderKey(storage, config, ALICE, { ...p, url: 'https://other.test/v1/systemone' })).toBeNull();
  });

  it('use kept: an agent\'s older OpenRouter key goes on to both places it went, whichever it is used at first', async () => {
    await put('openrouter.settings', { ...MOVED, baseUrl: 'https://alpha.test/v1' });
    await store.putOwnerAiProvider(storage, config, ALICE, 'router', OPENROUTER);
    await put('openrouter.apikey.agent.scout', { encrypted: sealed('sk-or-scout-1') });
    expect(await call({ provider: 'router', agent: 'scout' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-scout-1' });
    expect(await call({ provider: 'custom', agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-or-scout-1' });
  });
});

describe('the start of the node binds the keys already stored (bindStoredAiKeysOnce)', () => {
  const older = (key: string) => ({ encrypted: sealed(key) });
  const BOB = `bob@${NODE}`;

  it('every kind, to the hosts its provider has at that moment, once; and none of them follows a later change', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await put('ai.apikey.provider.alpha', older('sk-alpha-old'));
    await put('ai.apikey.agent.scout.alpha', older('sk-scout-old'));
    await putOwnerProvider(storage, config, ALICE, 'mine', { title: 'Mine', kind: 'hosted', url: 'https://decide.test/v1/systemone', model: 'mine-1', auth: { type: 'key' }, api_key: 'sk-decide-first' });
    await put('decide.apikey.provider.mine', older('sk-decide-old'));
    await put('openrouter.apikey', older('sk-or-alice-1'));
    await put('openrouter.apikey.agent.scout', older('sk-or-scout-1'));
    await put('openrouter.settings', { ...MOVED, baseUrl: 'https://legacy.test/v1' }, BOB);
    await put('openrouter.apikey', older('sk-bob-1'), BOB);
    await put('openrouter.apikey.agent.painter', older('sk-or-painter-1'), BOB);

    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: true, bound: 7, unknown: 0 });
    const hosts = async (key: string, owner = ALICE) => (await valueOf(key, owner))?.hosts;
    expect(await hosts('ai.apikey.provider.alpha')).toEqual(['alpha.test']);
    expect(await hosts('ai.apikey.agent.scout.alpha')).toEqual(['alpha.test']);
    expect(await hosts('decide.apikey.provider.mine')).toEqual(['decide.test']);
    expect(await hosts('openrouter.apikey')).toEqual(['openrouter.ai']);
    expect(await hosts('openrouter.apikey.agent.scout')).toEqual(['openrouter.ai']);
    expect(await hosts('openrouter.apikey', BOB)).toEqual(['legacy.test']);
    expect(await hosts('openrouter.apikey.agent.painter', BOB)).toEqual(['legacy.test', 'openrouter.ai']);

    // A memory write before the first call: the key does not go to the new address.
    await put('ai.providers.alpha', { ...await valueOf('ai.providers.alpha'), baseUrl: 'https://other.test/v1' });
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
    expect(await call({ provider: 'alpha', agent: 'scout' })).toBe('NO_API_KEY');
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: false });
  });

  it('use kept: every key goes on paying with no act of the owner, an account never migrated too', async () => {
    await put('openrouter.settings', AT_OPENROUTER);
    await put('openrouter.apikey', older('sk-or-alice-1'));
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await put('ai.apikey.provider.alpha', older('sk-alpha-old'));
    await bindStoredAiKeysOnce(storage, config);
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-old' });
    expect(await call({ provider: 'openrouter' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-alice-1' });
  });

  it('use kept: a key with its hosts stays as it is, and one whose provider names no address is counted and given for none (D7)', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await put('ai.apikey.provider.alpha', { ...older('sk-alpha-old'), hosts: ['beta.test'] });
    await put('ai.apikey.provider.gone', older('sk-gone'));
    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: true, bound: 0, unknown: 1 });
    expect((await valueOf('ai.apikey.provider.alpha'))?.hosts).toEqual(['beta.test']);
    expect((await valueOf('ai.apikey.provider.gone'))?.hosts).toEqual([]);
  });

  /** A provider record whose address does not read, as a write through the memory API can leave it. */
  const noAddress = async (id: string) => put(`ai.providers.${id}`, { ...await valueOf(`ai.providers.${id}`), baseUrl: '' });

  it('use kept: an agent\'s own OpenRouter key pays at the node\'s provider when the owner\'s own is gone', async () => {
    config = { ...config, openrouterInstanceKey: 'sk-node-shared', chatFreeAllowanceUsd: 5 };
    await olderAccount();
    await store.providersForOwner(storage, config, ALICE);
    // The owner removes their own OpenRouter key, and the provider goes with it; the agent's key stays.
    await storage.deleteMemory(ALICE, 'openrouter.apikey');
    expect((await store.providersForOwner(storage, config, ALICE)).owner).toEqual([]);
    await put('ai.apikey.agent.scout.openrouter', { encrypted: sealed('sk-or-scout'), set_at: '2026-11-01T10:00:00.000Z' });

    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: true, unknown: 0 });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'openrouter.ai', key: 'sk-or-scout' });
  });

  it('a key whose provider has no address then is held when the provider gets one, and the owner allows it (D7)', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await noAddress('alpha');
    await put('ai.apikey.provider.alpha', older('sk-alpha-old'));
    await put('ai.apikey.agent.scout.alpha', older('sk-scout-old'));
    await put('decide.apikey.provider.mine', older('sk-decide-old'));
    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: true, bound: 0, unknown: 3 });

    // RED ON THE OLD CODE: the first use bound the key to the address the provider has by now and sent it.
    await put('ai.providers.alpha', { ...await valueOf('ai.providers.alpha'), baseUrl: 'https://other.test/v1' });
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
    expect(await call({ provider: 'alpha', agent: 'scout' })).toBe('NO_API_KEY');
    expect(await heldOf('alpha')).toMatchObject({ given_for: [], sends_to: ['other.test'], own: true, agents: ['scout'] });
    const refusal = await completeForOwner(storage, config, ALICE, { prompt: 'Say ok.', caller: 'owner', provider: 'alpha' } as never).then(() => '', (e: Error) => e.message);
    expect(refusal).toContain('Nothing says for which address the saved key of Alpha was given');
    expect(refusal).not.toContain('changed');

    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'alpha', ['other.test'])).toBe(true);
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'other.test', key: 'sk-alpha-old' });
    expect(await call({ provider: 'alpha', agent: 'scout' })).toEqual({ host: 'other.test', key: 'sk-scout-old' });

    // A decision provider made after the start, under the id an old key was left at.
    const decider = await putOwnerProvider(storage, config, ALICE, 'mine', { title: 'Mine', kind: 'hosted', url: 'https://decide.test/v1/systemone', model: 'mine-1', auth: { type: 'key' } });
    expect(await readOwnerProviderKey(storage, config, ALICE, decider)).toBeNull();
    expect(await confirmOwnerProviderKeyHosts(storage, ALICE, 'mine', ['decide.test'])).toBe(true);
    expect(await readOwnerProviderKey(storage, config, ALICE, decider)).toBe('sk-decide-old');
  });

  it('the older key of settings with no address too (D7)', async () => {
    await put('openrouter.settings', { provider: 'custom', model: 'stub/model', daily_budget_usd: 5 });
    await put('openrouter.apikey', older('sk-older-1'));
    expect(await bindStoredAiKeysOnce(storage, config)).toMatchObject({ ran: true, bound: 0, unknown: 1 });
    await put('openrouter.settings', MOVED);
    expect(await call({ provider: 'custom' })).toBe('NO_API_KEY');
    expect(await heldOf('custom')).toMatchObject({ given_for: [], sends_to: ['other.test'], own: true });
    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'custom', ['other.test'])).toBe(true);
    expect(await call({ provider: 'custom' })).toEqual({ host: 'other.test', key: 'sk-older-1' });
  });

  it('use kept: the key first and the address after it, both saved on the page, needs no extra step (D7)', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await noAddress('alpha');
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-alpha-new');
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'alpha', 'sk-scout-new');
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('beta.test'));
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'beta.test', key: 'sk-alpha-new' });
    expect(await call({ provider: 'alpha', agent: 'scout' })).toEqual({ host: 'beta.test', key: 'sk-scout-new' });
    // That was its first address. The next one waits for the owner, as every change does.
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('gamma.test'));
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
  });

  it('an address written through the memory API does not bind a key that waits for one (D7)', async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await noAddress('alpha');
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-alpha-new');
    await put('ai.providers.alpha', { ...await valueOf('ai.providers.alpha'), baseUrl: 'https://other.test/v1' });
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
    // A save of the settings that keeps that address does not either: the owner allows it by name.
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('other.test'));
    expect(await call({ provider: 'alpha' })).toBe('NO_API_KEY');
    expect(await heldOf('alpha')).toMatchObject({ given_for: [], sends_to: ['other.test'] });
  });
});

describe('an agent\'s own key for a provider of the node, when the operator changes its address', () => {
  const house = (host: string, auth: Record<string, unknown>) => ({
    ...config, aiProviders: JSON.stringify([{ ...at(host), id: 'house', title: 'House', auth }]),
  }) as AimeatConfig;
  const byEnv = { type: 'env', env: HOUSE_ENV };

  it('it is held, the agent\'s settings and the provider say so, and the owner can allow it', async () => {
    process.env[HOUSE_ENV] = 'sk-operator-key';
    config = house('one.test', byEnv);
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'house', 'sk-scout-own-key');
    expect(await call({ provider: 'house', agent: 'scout' })).toEqual({ host: 'one.test', key: 'sk-scout-own-key' });
    expect((await store.agentProviderKeys(storage, ALICE, 'scout', config)).house.held).toBeUndefined();

    config = house('two.test', byEnv);
    // The call goes on, on the operator's key, as for an agent with no key of its own.
    expect(await call({ provider: 'house', agent: 'scout' })).toEqual({ host: 'two.test', key: 'sk-operator-key' });
    expect((await store.agentProviderKeys(storage, ALICE, 'scout', config)).house).toMatchObject({ held: true });
    expect(await heldOf('house')).toMatchObject({ given_for: ['one.test'], sends_to: ['two.test'], own: false, agents: ['scout'] });

    await expect(store.confirmProviderKeyHosts(storage, ALICE, 'house', ['one.test'], {}, config)).rejects.toMatchObject({ code: 'KEY_HOSTS_CHANGED' });
    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'house', ['two.test'], {}, config)).toBe(true);
    expect(await call({ provider: 'house', agent: 'scout' })).toEqual({ host: 'two.test', key: 'sk-scout-own-key' });
    expect(await heldOf('house')).toBeUndefined();
  });

  it('use kept: with no key of an agent, a node provider says nothing about held keys', async () => {
    process.env[HOUSE_ENV] = 'sk-operator-key';
    config = house('one.test', byEnv);
    expect(await heldOf('house')).toBeUndefined();
    await expect(store.confirmProviderKeyHosts(storage, ALICE, 'nothere', ['one.test'], {}, config)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
