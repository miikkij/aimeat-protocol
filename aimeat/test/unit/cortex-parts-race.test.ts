/**
 * @file test/unit/cortex-parts-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An edit a person makes while an activation or a change of visibility is under way stays
 *   (services/cortex/parts.ts storeSeed, moveCortexParts). The edit lands between the read and the write,
 *   so a write that does not ask for the version it read overwrites it, and the test fails.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-parts-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import { moveCortexParts, storeSeed } from '../../src/services/cortex/parts.js';
import type { CortexExtensionRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const N = 'race-node-001';
const FULL = `alice@${N}`;
const KEY = 'racecx.seed';
const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';

describe('an edit made in the middle of a cortex write', () => {
  let db: SqliteStorage;
  let config: AimeatConfig;
  beforeEach(async () => {
    db = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    await db.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: T0 } as never);
  });
  afterEach(() => { db.close(); });

  const row = (over: Partial<MemoryRecord>): MemoryRecord => ({
    key: KEY, ownerGaii: FULL, value: { from: 'seed' }, visibility: 'owner', tags: ['cortex', 'seed-data', 'racecx'], ttlHours: null, version: 1, createdAt: T0, updatedAt: T0, ...over,
  });
  /** The storage, where the first read of the record is followed at once by a person's edit of it. */
  const withEdit = (edited: MemoryRecord): Storage => {
    let done = false;
    return new Proxy(db as unknown as Storage, {
      get(target, prop) {
        const value = (target as never)[prop] as unknown;
        if (prop !== 'getMemory') return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        return async (owner: string, key: string) => {
          const read = await target.getMemory(owner, key);
          if (!done && read && key === KEY) { done = true; await target.setMemory(edited); }
          return read;
        };
      },
    });
  };
  const cortex = { name: 'racecx', installedBy: 'alice', status: 'active', visibility: 'public', partsFollowVisibility: true, components: [{ type: 'seed-data', entries: [{ key: KEY, value: { from: 'seed' } }] }],
    activationArtifacts: { promptKeys: [], ontologyKeys: [], seedDataKeys: [KEY], actionIds: [], boardIds: [], schemaKeys: [], libKeys: [] } } as unknown as CortexExtensionRecord;

  it('a private seed the person edits during a redeploy is kept', async () => {
    await db.setMemory(row({}));
    const storage = withEdit(row({ value: { from: 'alice' }, version: 2, updatedAt: T1 }));
    expect(await storeSeed(storage, 'racecx', { key: KEY, value: { from: 'the new seed' } }, { owner: FULL, level: 'owner' }, T1)).toBe(false);
    expect((await db.getMemory(FULL, KEY))?.value).toEqual({ from: 'alice' });
  });

  it('a private seed nobody edits gets the new value', async () => {
    await db.setMemory(row({}));
    expect(await storeSeed(db as unknown as Storage, 'racecx', { key: KEY, value: { from: 'the new seed' } }, { owner: FULL, level: 'owner' }, T1)).toBe(true);
    expect((await db.getMemory(FULL, KEY))?.value).toEqual({ from: 'the new seed' });
  });

  it('a public seed edited while the cortex goes private closes with the edit', async () => {
    await db.setMemory(row({ visibility: 'public' }));
    const storage = withEdit(row({ value: { from: 'alice' }, visibility: 'public', version: 2, updatedAt: T1 }));
    await moveCortexParts({ storage, config }, cortex, 'private');
    const now = await db.getMemory(FULL, KEY);
    expect(now?.value).toEqual({ from: 'alice' });
    expect(now?.visibility).toBe('owner');
  });

  it('a seed at the bare name moves to the identity with the edit, and leaves the old address', async () => {
    await db.setMemory(row({ ownerGaii: 'alice', visibility: 'public' }));
    const storage = withEdit(row({ ownerGaii: 'alice', value: { from: 'alice' }, visibility: 'public', version: 2, updatedAt: T1 }));
    await moveCortexParts({ storage, config }, cortex, 'private');
    expect(await db.getMemory('alice', KEY)).toBeNull();
    const now = await db.getMemory(FULL, KEY);
    expect(now?.value).toEqual({ from: 'alice' });
    expect(now?.visibility).toBe('owner');
  });
});
