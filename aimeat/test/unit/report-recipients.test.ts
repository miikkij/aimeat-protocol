/**
 * @file test/unit/report-recipients.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sent report is stored for the people who have an account here when it is sent: never
 *   under the name of an account that is gone, and never under an address of another node.
 * @usage cd aimeat && pnpm exec vitest run test/unit/report-recipients.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { runReportSubscriptions, SUBSCRIPTION_PREFIX } from '../../src/services/reports/subscriptions.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-local-001-dev';
const at = '2026-10-01T00:00:00.000Z';
const config = { nodeId: NODE } as AimeatConfig;
let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createOrganism({
    id: 'choir', name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice', 'bob', 'carol'], agentGaiis: [], boardId: 'b', joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.choir', createdAt: at, updatedAt: at,
  } as OrganismRecord);
  // carol's account is gone and her row was left; dave is a person of another node.
  for (const ghii of ['alice', 'bob', 'carol', 'dave@other-node.example']) {
    await storage.createMembership({ id: `m-${ghii}`, organismId: 'choir', ghii, role: ghii === 'alice' ? 'creator' : 'member', status: 'active', joinedAt: at });
  }
  await storage.setMemory({
    key: `${SUBSCRIPTION_PREFIX}week`, ownerGaii: `alice@${NODE}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    value: { name: 'Our week', scope: 'organism', orgId: 'choir', recipients: 'members', cadence: 'weekly', contents: ['value'] },
  });
  await storage.upsertValueDaily([{ day: '2026-11-27', ownerGhii: `alice@${NODE}`, orgId: 'choir', wsId: '', producer: `claude#alice@${NODE}`, family: 'report.*', signal: 'produced', count: 2, bytes: 10 }]);
});

const reports = async (ghii: string): Promise<number> => (await storage.listMemory(ghii, { prefix: NOTIF_PREFIX })).length;

describe('the readers of a sent report', () => {
  it('are the members with an account here, each once', async () => {
    expect(await runReportSubscriptions(storage, config, new Date('2026-11-30T08:00:00.000Z'))).toBe(1);
    expect(await reports(`alice@${NODE}`)).toBe(1);
    expect(await reports(`bob@${NODE}`)).toBe(1);
  });

  it('are not the holder of a name whose account is gone, and not a person of another node', async () => {
    await runReportSubscriptions(storage, config, new Date('2026-11-30T08:00:00.000Z'));
    expect(await reports(`carol@${NODE}`)).toBe(0);
    expect(await reports('dave@other-node.example')).toBe(0);
  });
});
