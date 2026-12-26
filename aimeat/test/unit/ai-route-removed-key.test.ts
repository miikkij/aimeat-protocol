/**
 * @file test/unit/ai-route-removed-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner who removes only the key of their own AI provider goes back to the node's key
 *   (services/ai/internal/route-plan.ts). The provider record stays when its key is removed, and until
 *   2026-12-23 it still counted as the owner's list, so the node's provider was never tried: every
 *   agent run and the chat ended in NO_API_KEY on a node with a key of its own.
 *
 *   What stays as it was is tested beside it: a stored key pays for its owner, an agent's own key
 *   keeps its provider, a call that names the provider is told the key is missing, and a provider on
 *   this machine is never replaced by one outside it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-route-removed-key.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-24 — Follows deleteOwnerProviderKey, which takes no configuration.
 *   v1.1.0 — 2026-12-23 — The node's key never goes to the address of the provider that has no key.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, GHIIRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { prepareAiCall } from '../../src/services/ai/completion.js';
import { setRouting } from '../../src/services/ai/routing.js';
import {
  putOwnerAiProvider, setOwnerProviderKey, deleteOwnerProviderKey, setAgentProviderKey,
} from '../../src/services/ai/provider-store.js';

const NODE = 'node-removed-key';
const MODEL = 'anthropic/claude-opus-4.1';
let base: AimeatConfig;

beforeAll(() => {
  base = {
    ...loadConfig().config, nodeId: NODE, securityProfile: 'local', encryptionKey: 'ab'.repeat(32),
    openrouterInstanceKey: 'sk-node-never-sent', chatFreeAllowanceUsd: 1000,
    modelDefaultChat: MODEL, modelDefaultExecution: MODEL,
  } as AimeatConfig;
});

let n = 0;
async function owner(config: AimeatConfig = base): Promise<{ storage: Storage; gaii: string }> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const name = `alice${n++}`;
  const gaii = `${name}@${NODE}`;
  const now = new Date().toISOString();
  await storage.createGHII({ username: name, nodeId: NODE, ghii: gaii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false } as GHIIRecord);
  await loadCatalog(storage, config);
  return { storage, gaii };
}

/** The owner's own OpenRouter provider, in the pool for text, with a key. */
async function withOwnKey(storage: Storage, gaii: string): Promise<void> {
  await putOwnerAiProvider(storage, base, gaii, 'openrouter', {
    title: 'OpenRouter', type: 'openrouter', auth: { type: 'key' },
    capabilities: { text: { enabled: true, pool: true, model: MODEL } },
  });
  await setOwnerProviderKey(storage, base, gaii, 'openrouter', 'sk-own-key-of-alice');
  // The provider answered its test, as far as the route is concerned: no call leaves this test.
  await setRouting(storage, gaii, { rules: { onlyTested: false } }, new Set<string>(), { kind: 'owner' });
}

const chat = { caller: 'chat' as const, appId: 'llm-proxy' };

describe('an owner removes only the key of their own provider', () => {
  it('pays with the owner\'s key while it is stored', async () => {
    const { storage, gaii } = await owner();
    await withOwnKey(storage, gaii);
    expect((await prepareAiCall(storage, base, gaii, chat)).keyScope).toBe('own');
  });

  it('pays with the node\'s key once the key is removed, for the owner and for an agent', async () => {
    const { storage, gaii } = await owner();
    await withOwnKey(storage, gaii);
    expect(await deleteOwnerProviderKey(storage, gaii, 'openrouter')).toBe(true);
    expect((await prepareAiCall(storage, base, gaii, chat)).keyScope).toBe('node');
    expect((await prepareAiCall(storage, base, gaii, { ...chat, agent: 'concierge' })).keyScope).toBe('node');
  });

  it('pays with the node\'s key for a call that names its model too', async () => {
    const { storage, gaii } = await owner();
    await withOwnKey(storage, gaii);
    await deleteOwnerProviderKey(storage, gaii, 'openrouter');
    const plan = await prepareAiCall(storage, base, gaii, { ...chat, model: MODEL });
    expect(plan.keyScope).toBe('node');
    expect(plan.model).toBe(MODEL);
  });

  it('pays with the owner\'s key again as soon as one is stored', async () => {
    const { storage, gaii } = await owner();
    await withOwnKey(storage, gaii);
    await deleteOwnerProviderKey(storage, gaii, 'openrouter');
    await setOwnerProviderKey(storage, base, gaii, 'openrouter', 'sk-second-key-of-alice');
    expect((await prepareAiCall(storage, base, gaii, chat)).keyScope).toBe('own');
  });

  it('keeps an agent\'s own key for that provider', async () => {
    const { storage, gaii } = await owner();
    await withOwnKey(storage, gaii);
    await setAgentProviderKey(storage, base, gaii, 'concierge', 'openrouter', 'sk-key-of-concierge');
    await deleteOwnerProviderKey(storage, gaii, 'openrouter');
    expect((await prepareAiCall(storage, base, gaii, { ...chat, agent: 'concierge' })).keyScope).toBe('agent');
    expect((await prepareAiCall(storage, base, gaii, { ...chat, agent: 'other' })).keyScope).toBe('node');
  });

  it('says the key is missing when the node has no key either', async () => {
    const bare = { ...base, openrouterInstanceKey: '' } as AimeatConfig;
    const { storage, gaii } = await owner(bare);
    await withOwnKey(storage, gaii);
    await deleteOwnerProviderKey(storage, gaii, 'openrouter');
    await expect(prepareAiCall(storage, bare, gaii, chat)).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });

  it('gives the node\'s own reason when the node may not pay either', async () => {
    const spent = { ...base, chatFreeAllowanceUsd: 0, aiFreeModelLastResort: false } as AimeatConfig;
    const { storage, gaii } = await owner(spent);
    const none = await prepareAiCall(storage, spent, gaii, chat).catch((e: { code?: string }) => e);
    await withOwnKey(storage, gaii);
    await deleteOwnerProviderKey(storage, gaii, 'openrouter');
    const keyless = await prepareAiCall(storage, spent, gaii, chat).catch((e: { code?: string }) => e);
    expect((none as { code?: string }).code).toBe('QUOTA_EXHAUSTED');
    expect((keyless as { code?: string }).code).toBe('QUOTA_EXHAUSTED');
  });

  it('says the key is missing to a call that names the provider', async () => {
    const { storage, gaii } = await owner();
    await putOwnerAiProvider(storage, base, gaii, 'claude', {
      title: 'Claude', type: 'anthropic', auth: { type: 'key' },
      capabilities: { text: { enabled: true, pool: true, model: 'claude-opus-4-1' } },
    });
    await expect(prepareAiCall(storage, base, gaii, { ...chat, provider: 'claude' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });

  it('never sends the node\'s key to the address of the provider that has no key', async () => {
    const { storage, gaii } = await owner();
    const nodeAddress = (await prepareAiCall(storage, base, gaii, chat)).baseUrl;
    await putOwnerAiProvider(storage, base, gaii, 'saved', {
      title: 'Saved address', type: 'openai-compatible', baseUrl: 'https://saved.invalid/api/v1', auth: { type: 'key' },
      capabilities: { text: { enabled: true, pool: true, model: MODEL } },
    });
    const plan = await prepareAiCall(storage, base, gaii, chat);
    expect(plan.keyScope).toBe('node');
    expect(plan.baseUrl).toBe(nodeAddress);
    expect(plan.candidates.map(c => c.provider.id)).not.toContain('saved');
    expect(plan.candidates.filter(c => c.target.baseUrl.includes('saved.invalid'))).toEqual([]);
    await expect(prepareAiCall(storage, base, gaii, { ...chat, provider: 'saved' })).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });

  it('never replaces a provider on this machine by one outside it', async () => {
    const { storage, gaii } = await owner();
    await putOwnerAiProvider(storage, base, gaii, 'desk', {
      title: 'Desk', type: 'local', baseUrl: 'http://127.0.0.1:1234/v1', auth: { type: 'key' },
      capabilities: { text: { enabled: true, pool: true, model: 'local-model' } },
    });
    await expect(prepareAiCall(storage, base, gaii, chat)).rejects.toMatchObject({ code: 'NO_API_KEY' });
  });
});
