/**
 * @file rows-calendar-share-entry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description sharedRowSpace (services/workspace/operations/rows-calendar.ts) opens a row space to the public
 *   calendar feed only for the share's own entry of that name, set to true. A space named after a key
 *   every object inherits (`constructor`, `toString`) was opened with no entry (F-2a3ddeb8d8).
 * @usage cd aimeat && pnpm exec vitest run test/unit/rows-calendar-share-entry.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (security audit 2026-12-13, portion 6): the refusal test was red before the fix.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { sharedRowSpace } from '../../src/services/workspace/operations/rows-calendar.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ResolvedShare } from '../../src/routes/organisms/share-types.js';

const NODE = 'test-node';
const ORG = 'b47c0e2a-1111-4222-8333-9444555566bb';
const WS = 'ws-cal';
const ROOT = `organism.${ORG}.w.${WS}`;
const config = { nodeId: NODE, baseUrl: 'http://node.test' } as AimeatConfig;
const now = () => new Date().toISOString();

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
}

async function world(): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  await storage.createOrganism({
    id: ORG, name: 'Cal', description: 'x', type: 'project', interests: [],
    creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`, owners: [`alice@${NODE}`], admins: [`alice@${NODE}`], members: [`alice@${NODE}`], agentGaiis: [],
    boardId: 'board-cal', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
  await storage.createMembership({ id: 'mem-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Cal', createdBy: 'alice' }] });
  await put(storage, `alice@${NODE}`, `${ROOT}.meta.manifest`, {
    manifestVersion: '1', id: WS, name: 'Cal', kind: 'workspace', status: 'active',
    objectTypes: [
      { name: 'constructor', namespace: 'shared.ctor', backing: 'rows' },
      { name: 'bookings', namespace: 'shared.bookings', backing: 'rows' },
    ],
  });
  return storage;
}

const share = (spaces: Record<string, boolean>): ResolvedShare =>
  ({ public: false, spaces, docs: {}, access: 'open', passwordHash: null, icsKeyHash: null, until: {} });

describe('sharedRowSpace and the share\'s own entry (F-2a3ddeb8d8)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  it('a row space named constructor stays closed when the share names no space', async () => {
    expect(await sharedRowSpace({ storage, config }, ORG, WS, 'constructor', share({}))).toBeNull();
    expect(await sharedRowSpace({ storage, config }, ORG, WS, 'toString', share({}))).toBeNull();
  });

  it('keeps the use: a row space the share names opens, and so does constructor when the share names it', async () => {
    expect(await sharedRowSpace({ storage, config }, ORG, WS, 'bookings', share({ bookings: true }))).toEqual({ name: 'bookings', namespace: 'shared.bookings', membersOnly: false });
    expect(await sharedRowSpace({ storage, config }, ORG, WS, 'constructor', share({ constructor: true }))).toEqual({ name: 'constructor', namespace: 'shared.ctor', membersOnly: false });
    expect(await sharedRowSpace({ storage, config }, ORG, WS, 'bookings', share({ bookings: false }))).toBeNull();
  });
});
