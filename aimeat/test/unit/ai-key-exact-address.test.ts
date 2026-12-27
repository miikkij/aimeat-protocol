/**
 * @file test/unit/ai-key-exact-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored AI key is released only for the exact address the request goes to
 *   (services/ai/key-binding.ts openStoredKey; security review portion 31):
 *   - the call uses the provider it was planned with, so another record that names the same id, an
 *     address that is not text, or a provider moved while the call is under way gets no key;
 *   - an owner's provider with the same id as one of the node's keeps its own key, through the step at
 *     the start of the node, the view and the confirmation;
 *   - the same for a decision provider, for an extension replaced under a call, and for the decision
 *     model's key;
 *   - no other source file decrypts a stored AI key, so a new reader cannot leave the address out.
 *   The calls are real ones through the gate; only the outbound transport is replaced by a recorder.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-key-exact-address.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The owner's key with no provider of theirs is held until the owner allows an
 *     address, where the start of the node left it unbound
 *     (decision-security-review-portion-31-six-follow-up-changes-approved, D7).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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
import { isKeyNowHeld } from '../../src/services/ai/key-binding.js';
import * as decide from '../../src/services/decide/providers.js';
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
async function put(key: string, value: Record<string, unknown>): Promise<void> {
  const now = new Date().toISOString();
  const existing = await storage.getMemory(ALICE, key);
  await storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null,
    version: existing ? existing.version + 1 : 1, createdAt: now, updatedAt: now,
  });
}
const valueOf = async (key: string) => (await storage.getMemory(ALICE, key))?.value as Record<string, unknown>;
/** A key record as it was stored before keys carried their hosts. */
const older = (key: string) => ({ encrypted: encrypt(key, getEncryptionKey(config)!), set_at: '2026-12-01T00:00:00.000Z' });

type Sent = { host: string; key: string } | string;
/** One text call; answers what the provider was sent, or the code of the refusal. */
async function call(opts: { provider?: string; agent?: string } = {}, on: Storage = storage): Promise<Sent> {
  sent.length = 0;
  try {
    await completeForOwner(on, config, ALICE, { prompt: 'Say ok.', caller: opts.agent ? 'agent' : 'owner', ...opts } as never);
  } catch (e) {
    expect(sent, `a refused call sends nothing: ${String(e)}`).toEqual([]);
    return (e as { code?: string }).code ?? String(e);
  }
  return sent[0];
}

const TEXT = { capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } }, auth: { type: 'key' } };
const at = (host: string) => ({ title: 'Alpha', type: 'openai-compatible', baseUrl: `https://${host}/v1`, ...TEXT });
/** The storage, with `before` run once when a call is about to read `key`. */
function reading(key: string, before: () => Promise<void>): Storage {
  let done = false;
  return new Proxy(storage, { get(t, k) {
    const v = (t as unknown as Record<string | symbol, unknown>)[k];
    if (typeof v !== 'function') return v;
    return async (...x: unknown[]) => {
      if (k === 'getMemory' && x[1] === key && !done) { done = true; await before(); }
      return (v as (...y: unknown[]) => unknown).apply(t, x);
    };
  } });
}

describe('the owner\'s key goes to the address of the provider the call was planned with', () => {
  beforeEach(async () => {
    await store.putOwnerAiProvider(storage, config, ALICE, 'alpha', at('alpha.test'));
    await store.setOwnerProviderKey(storage, config, ALICE, 'alpha', 'sk-alpha-1');
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-1' });
  });

  it('a second record that names the same id is no provider, with the real one there and without it', async () => {
    await put('ai.providers.zz', { ...await valueOf('ai.providers.alpha'), baseUrl: 'https://other.test/v1' });
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'alpha.test', key: 'sk-alpha-1' });
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-alpha-1' });
    const view = await store.aiProvidersView(storage, config, ALICE);
    expect(view.providers.filter(p => p.id === 'alpha').map(p => p.base_url)).toEqual(['https://alpha.test/v1']);

    await storage.deleteMemory(ALICE, 'ai.providers.alpha');
    for (const out of [await call({ provider: 'alpha' }), await call()]) expect(typeof out).toBe('string');
    // The key is still set, as own-key-coverage.test.ts holds for a key whose provider is gone; the calls above did not send it.
    expect([...await store.ownerKeyIds(storage, ALICE)]).toEqual(['alpha']);
    await expect(store.confirmProviderKeyHosts(storage, ALICE, 'alpha', ['other.test'])).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an address that is not text is no address', async () => {
    for (const baseUrl of [['https://other.test/v1'], { toString: 'https://other.test/v1' }]) {
      await put('ai.providers.alpha', { ...await valueOf('ai.providers.alpha'), baseUrl });
      for (const out of [await call({ provider: 'alpha' }), await call()]) expect(typeof out).toBe('string');
    }
  });

  it('a provider moved while the call is under way: the new key does not go to the old address', async () => {
    const real = storage;
    const out = await call({ provider: 'alpha' }, reading('ai.apikey.provider.alpha', async () => {
      await store.putOwnerAiProvider(real, config, ALICE, 'alpha', at('beta.test'));
      await store.setOwnerProviderKey(real, config, ALICE, 'alpha', 'sk-beta-1');
    }));
    expect(out).toBe('NO_API_KEY');
    // The next call goes to the new address with the new key.
    expect(await call({ provider: 'alpha' })).toEqual({ host: 'beta.test', key: 'sk-beta-1' });
  });

  it('two first uses of an older key side by side: only the address it is bound to gets it', async () => {
    await put('ai.apikey.provider.alpha', older('sk-alpha-1'));
    // The first call has read the key without its hosts; the provider moves and a second call binds it.
    const first = await store.readOwnerProviderKey(new Proxy(storage, { get(t, k) {
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      if (typeof v !== 'function') return v;
      return async (...x: unknown[]) => {
        const out = await (v as (...y: unknown[]) => unknown).apply(t, x);
        if (k === 'getMemory' && x[1] === 'ai.apikey.provider.alpha' && !(out as { value: { hosts?: unknown } }).value.hosts) {
          await store.readOwnerProviderKey(storage, config, ALICE, { ...at('beta.test'), id: 'alpha' } as never);
        }
        return out;
      };
    } }), config, ALICE, { ...at('alpha.test'), id: 'alpha' } as never);
    expect((await valueOf('ai.apikey.provider.alpha')).hosts).toEqual(['beta.test']);
    expect(first).toBeNull();
  });
});

describe('an owner\'s provider with the same id as one of the node\'s', () => {
  const house = (host: string) => ({
    ...config, aiProviders: JSON.stringify([{ ...at(host), id: 'house', title: 'House', auth: { type: 'env', env: HOUSE_ENV } }]),
  }) as AimeatConfig;
  type Row = { source: string; auth: { key_held?: { sends_to: string[]; own: boolean; agents: string[] } } };
  const rows = async () => (await store.aiProvidersView(storage, config, ALICE)).providers.filter(p => p.id === 'house') as unknown as Row[];
  beforeEach(async () => {
    process.env[HOUSE_ENV] = 'sk-operator-key';
    await store.putOwnerAiProvider(storage, config, ALICE, 'house', at('alpha.test'));
    // A provider that has answered once is among those the node picks from; then the key goes again.
    await store.setOwnerProviderKey(storage, config, ALICE, 'house', 'sk-first-call');
    expect(await call({ provider: 'house' })).toEqual({ host: 'alpha.test', key: 'sk-first-call' });
    await store.deleteOwnerProviderKey(storage, ALICE, 'house');
  });

  it('use kept: its keys, the owner\'s and an agent\'s, go on paying after the step at the start', async () => {
    await put('ai.apikey.provider.house', older('sk-alice-house'));
    await put('ai.apikey.agent.scout.house', older('sk-scout-house'));
    config = house('node-house.test');
    await bindStoredAiKeysOnce(storage, config);
    expect((await valueOf('ai.apikey.provider.house')).hosts).toEqual(['alpha.test']);
    expect((await valueOf('ai.apikey.agent.scout.house')).hosts).toEqual(['alpha.test']);
    expect(await call()).toEqual({ host: 'alpha.test', key: 'sk-alice-house' });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-scout-house' });
  });

  it('the owner\'s key with no provider of theirs is given for no address, not for the node\'s (D7)', async () => {
    await put('ai.apikey.provider.house', older('sk-alice-house'));
    await storage.deleteMemory(ALICE, 'ai.providers.house');
    config = house('node-house.test');
    expect(await bindStoredAiKeysOnce(storage, config)).toEqual({ ran: true, bound: 0, unknown: 1 });
    expect((await valueOf('ai.apikey.provider.house')).hosts).toEqual([]);
  });

  it('a held key is shown on the owner\'s row alone and allowed for the address that row names', async () => {
    await store.setOwnerProviderKey(storage, config, ALICE, 'house', 'sk-alice-house');
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'house', 'sk-scout-house');
    await put('ai.providers.house', { ...await valueOf('ai.providers.house'), baseUrl: 'https://beta.test/v1' });
    config = house('node-house.test');
    const held = Object.fromEntries((await rows()).map(r => [r.source, r.auth.key_held]));
    expect(held.owner).toMatchObject({ sends_to: ['beta.test'], own: true, agents: ['scout'] });
    expect(held.node).toBeUndefined();
    expect(await store.agentProviderKeys(storage, ALICE, 'scout', config)).toMatchObject({ house: { held: true } });

    expect(await store.confirmProviderKeyHosts(storage, ALICE, 'house', ['beta.test'], {}, config)).toBe(true);
    expect((await rows()).map(r => r.auth.key_held)).toEqual([undefined, undefined]);
    expect(await call()).toEqual({ host: 'beta.test', key: 'sk-alice-house' });
    expect(await call({ agent: 'scout' })).toEqual({ host: 'beta.test', key: 'sk-scout-house' });
  });

  it('a new key of an agent is given for the owner\'s provider', async () => {
    config = house('node-house.test');
    await store.setAgentProviderKey(storage, config, ALICE, 'scout', 'house', 'sk-scout-house');
    expect(await call({ agent: 'scout' })).toEqual({ host: 'alpha.test', key: 'sk-scout-house' });
  });
});

describe('a decision provider', () => {
  const input = (host: string) => ({ title: 'Mine', kind: 'hosted', url: `https://${host}/v1/systemone`, model: 'jev-1', auth: { type: 'key' } });
  const stored = 'decide.providers.mine';
  beforeEach(async () => {
    await decide.putOwnerProvider(storage, config, ALICE, 'mine', { ...input('alpha.test'), api_key: 'sk-decide-1' });
  });

  it('a record under another key that names its id is no provider', async () => {
    await put('decide.providers.zz', { ...await valueOf(stored), url: 'https://other.test/v1/systemone' });
    const mine = (await decide.listProviders(storage, config, ALICE)).filter(p => p.source === 'owner');
    expect(mine.map(p => p.url)).toEqual(['https://alpha.test/v1/systemone']);
    expect(await decide.getProvider(storage, config, ALICE, 'zz')).toBeNull();
    await expect(decide.setOwnerProviderKey(storage, config, ALICE, 'zz', 'sk-decide-2')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an address that is not text is no address', async () => {
    await put(stored, { ...await valueOf(stored), url: ['https://other.test/v1/systemone'] });
    expect(await decide.getProvider(storage, config, ALICE, 'mine')).toBeNull();
  });

  it('the step at the start binds its key to the owner\'s address when the node has the id too', async () => {
    await put('decide.apikey.provider.mine', older('sk-decide-1'));
    process.env[HOUSE_ENV] = 'sk-operator-key';
    config = { ...config, decideProviders: JSON.stringify([{ ...input('node-mine.test'), id: 'mine', auth: { type: 'env', env: HOUSE_ENV } }]) };
    await bindStoredAiKeysOnce(storage, config);
    expect((await valueOf('decide.apikey.provider.mine')).hosts).toEqual(['alpha.test']);
  });
});

describe('an extension provider replaced while its call is under way', () => {
  it('the planned key, which the owner has replaced since, does not go to the hosts of the new manifest', async () => {
    await put('ai.apikey.provider.mine', { ...older('sk-new-key'), hosts: ['beta.test'] });
    expect(await isKeyNowHeld(storage, config, ALICE, 'mine', 'sk-old-key', ['beta.test'])).toBe(true);
    // Use kept: the key the call was planned with is the stored one, for these hosts.
    expect(await isKeyNowHeld(storage, config, ALICE, 'mine', 'sk-new-key', ['beta.test'])).toBe(false);
  });
});

describe('the source', () => {
  const src = join(import.meta.dirname, '../../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'));
  const withoutComments = (f: string) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const slashed = (f: string) => relative('.', f).split(sep).join('/');
  /** Every file that opens something sealed with the node's key and is no AI key. A new line needs that answer. */
  const OPENS_OTHER_SECRETS = [
    'commerce/psp-secrets.ts', 'services/company/company-einvoice-account.ts', 'services/company/company-smtp.ts',
    'services/connections/credential.ts', 'services/encryption.ts', 'services/extension/internal/fetch-bound-scrub.ts',
    'services/extension-record/secrets.ts', 'services/mcp-client/credential.ts', 'services/secret/vault.ts',
    'services/secret-shares/pickup.ts', 'services/sign-in/totp.ts', 'utils/app-protect.ts',
    // Seals every stored value again under the node's new key and sends none of them.
    'services/key-reencrypt/internal/reseal.ts',
  ];

  it('one file opens a stored AI key, and it has no form without the address', () => {
    const openers = files.filter(f => /\bdecrypt\(/.test(withoutComments(f))).map(slashed)
      .filter(f => !OPENS_OTHER_SECRETS.includes(f));
    expect(openers).toEqual(['services/ai/key-binding.ts']);
    // The two functions that answer a decrypted key ask where the request goes, and none is optional.
    const text = withoutComments('services/ai/key-binding.ts');
    for (const name of ['openStoredKey', 'openDecisionModelKey']) {
      const signature = new RegExp(`export async function ${name}\\(([\\s\\S]*?)\\): Promise`).exec(text)?.[1] ?? '';
      expect(signature, name).toMatch(/\bsendTo: /);
    }
  });
});
