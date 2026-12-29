/**
 * @file test/unit/extension-deleted-keys-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much of an extension's deleted keys the node keeps in the namespace `ext:<name>`
 *   (services/extension/internal/ctx.ts ctx.memory.delete): at most the namespace's own limits again, the
 *   oldest go first, the newest stays, and a delete is never refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-deleted-keys-bound.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, N-1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const OWNER = 'ext:shop';
let storage: SqliteStorage;
const memoryOf = (limits: Partial<AimeatConfig>, extMemoryOwner = OWNER) => buildExtensionCtx({
  capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
  config: { ...loadConfig().config, ...limits }, storage: storage as never, extMemoryOwner,
  caller: { gaii: 'alice@aimeat-local-001-dev', owner: 'alice', roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
}).memory;
const kept = async (owner = OWNER) => (await storage.listBinnedMemory(owner, { limit: 1000 })).map(r => r.key);

beforeEach(() => { storage = new SqliteStorage(':memory:'); });
afterEach(() => { storage.close(); });

describe('the deleted keys of an extension', () => {
  it('ATTACK: writing and deleting in turn keeps no more keys than the namespace may hold', async () => {
    const memory = memoryOf({ memoryMaxKeysPerAgent: 3 });
    for (let i = 0; i < 9; i++) {
      await memory.set(`k${i}`, i);
      expect(await memory.delete(`k${i}`)).toBe(true);
    }
    expect(await kept()).toEqual(['k6', 'k7', 'k8']);
  });

  it('ATTACK: nor more megabytes, when the operator set a limit of them', async () => {
    const memory = memoryOf({ extensionNamespaceMaxMb: 1 });
    for (let i = 0; i < 5; i++) {
      await memory.set(`k${i}`, 'x'.repeat(400 * 1024));
      await memory.delete(`k${i}`);
    }
    expect(await kept()).toEqual(['k3', 'k4']);
  });

  it('USE: within the limits every deleted key is kept, what is live stays, and another extension is not touched', async () => {
    const memory = memoryOf({ memoryMaxKeysPerAgent: 3 });
    const other = memoryOf({ memoryMaxKeysPerAgent: 3 }, 'ext:other');
    await other.set('theirs', 1);
    await other.delete('theirs');
    await memory.set('live', 1);
    for (const key of ['a', 'b', 'c', 'd']) { await memory.set(key, 1); await memory.delete(key); }
    expect(await memory.get('live')).toBe(1);
    expect(await kept()).toEqual(['b', 'c', 'd']);
    expect(await kept('ext:other')).toEqual(['theirs']);
    expect(await memory.delete('missing')).toBe(false);
    expect(await kept()).toHaveLength(3);
  });
});
