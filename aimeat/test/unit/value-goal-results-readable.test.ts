/**
 * @file test/unit/value-goal-results-readable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The value report's goal numbers for a result that names a record its owner may not read
 *   (services/value/internal/goal-results.ts), on the real SQLite store.
 *   REFUSED: a record of a workspace the goal's owner may not read, and a private record of another
 *   person's agent, answer as a record that is gone, in the goal rows and in the time.
 *   KEPT: results in the owner's own memory, in a workspace the owner reads (also when a colleague's
 *   agent made the record), and what the owner's own agent made in an organism the owner has left.
 * @usage pnpm exec vitest run test/unit/value-goal-results-readable.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { GOAL_TAG, goalKey } from '../../src/services/goals/goals-types.js';
import { readValueReport } from '../../src/services/value/report.js';
import { readUsageSummary } from '../../src/services/value/usage-summary.js';

const NODE = 'node-test';
const AT = '2026-12-01T08:00:00.000Z';
const SPAN = { from: '2026-12-01', to: '2026-12-30' };
const ghii = (name: string) => `${name}@${NODE}`;
const agentOf = (name: string) => `claude#${ghii(name)}`;
const RECORD = 'organism.o1.w.staff.docs.plan';

let storage: Storage;
let config: AimeatConfig;

/** A record an AI made, opened by others and corrected once. */
const made = (producer: string, key: string, ownerGaii = '') => storage.upsertValueKeys([{
  ownerGaii, key, producer, producerLevel: null, producedAt: '2026-12-08T08:00:00.000Z',
  revisions: 0, corrections: 1, correctionBytes: 10, lastCorrectedAt: AT, readsByOthers: 4, lastReadAt: AT, lastBytes: 10,
}]);

const goal = (owner: string, results: Array<{ by: string; ref: string }>) => storage.setMemory({
  key: goalKey('goal-one'), ownerGaii: ghii(owner), visibility: 'private', tags: [GOAL_TAG], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  value: {
    type: GOAL_TAG, id: 'goal-one', title: 'One', status: 'active', works: [], spent: { usd: 0 }, updatedAt: AT,
    baseline: { minutes: 60, per: 'result', setAt: AT },
    material: results.map((r, i) => ({ id: `m${i}`, kind: 'result', title: 'result', at: AT, ...r })),
  },
} as unknown as MemoryRecord);

async function goalOf(owner: string) {
  const report = await readValueReport({ storage, config }, { kind: 'own', ownerGhii: ghii(owner) }, SPAN);
  const { results, as_is, corrected, used, gone, saving_minutes } = report.goals![0];
  const time = report.time_saved as { from_goal_baselines: number };
  return { results, as_is, corrected, used, gone, saving_minutes, time: time.from_goal_baselines };
}
const SEEN = { results: 1, as_is: 0, corrected: 1, used: 1, gone: 0, saving_minutes: 60, time: 60 };
const GONE = { results: 1, as_is: 0, corrected: 0, used: 0, gone: 1, saving_minutes: 0, time: 0 };

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  for (const name of ['alice', 'bob', 'mallory']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT } as never);
  }
  await storage.createOrganism({
    id: 'o1', name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice', 'bob'], agentGaiis: [], boardId: 'b', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.o1', createdAt: AT, updatedAt: AT,
  } as OrganismRecord);
  await storage.createMembership({ id: 'm-alice', organismId: 'o1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT } as never);
  await storage.createMembership({ id: 'm-bob', organismId: 'o1', ghii: 'bob', role: 'admin', status: 'active', joinedAt: AT } as never);
  await storage.setMemory({
    key: 'organism.o1.w.staff.meta.manifest', ownerGaii: ghii('alice'), value: { name: 'Staff', objectTypes: [] },
    visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  } as MemoryRecord);
});

describe('a result that names a record the goal\'s owner may not read', () => {
  it('REFUSED: a workspace record of an organism the owner does not belong to answers as one that is gone', async () => {
    await made(agentOf('alice'), RECORD);
    await goal('mallory', [{ by: agentOf('mallory'), ref: `${RECORD}.latest` }]);
    const there = await goalOf('mallory');
    await goal('mallory', [{ by: agentOf('mallory'), ref: 'organism.o1.w.staff.docs.missing.latest' }]);
    expect(there).toEqual(GONE);
    expect(await goalOf('mallory')).toEqual(there);
  });

  it('REFUSED: a record of the organism outside its workspaces, and a private record of another person\'s agent', async () => {
    await made(agentOf('alice'), 'organism.o1.shared.note');
    await goal('mallory', [{ by: agentOf('mallory'), ref: 'organism.o1.shared.note' }]);
    expect(await goalOf('mallory')).toEqual(GONE);
    await made(agentOf('alice'), 'diary.december', agentOf('alice'));
    await goal('mallory', [{ by: agentOf('alice'), ref: 'diary.december' }]);
    expect(await goalOf('mallory')).toEqual(GONE);
  });
});

describe('a result the goal\'s owner may read', () => {
  it('KEPT: a colleague\'s agent\'s record in a workspace the owner reads counts', async () => {
    await made(agentOf('alice'), RECORD);
    await goal('bob', [{ by: agentOf('bob'), ref: `${RECORD}.latest` }]);
    expect(await goalOf('bob')).toEqual(SEEN);
  });

  it('KEPT: a record in the agent\'s own memory counts', async () => {
    await made(agentOf('mallory'), 'reports.december', agentOf('mallory'));
    await goal('mallory', [{ by: agentOf('mallory'), ref: 'reports.december' }]);
    expect(await goalOf('mallory')).toEqual(SEEN);
  });

  it('KEPT: what the owner\'s own agent made still counts after the owner left the organism', async () => {
    await made(agentOf('bob'), RECORD);
    await goal('bob', [{ by: agentOf('bob'), ref: `${RECORD}.draft` }]);
    expect(await goalOf('bob')).toEqual(SEEN);
    await storage.updateMembership('m-bob', { status: 'left' } as never);
    expect((await storage.getMembership('o1', 'bob'))?.status).not.toBe('active');
    expect(await goalOf('bob')).toEqual(SEEN);
  });

  it('KEPT: the operator\'s node report counts a person\'s time as the person\'s own report does', async () => {
    // Five people, so the node's sum is shown; each goal names one record alice's agent made in the workspace.
    await made(agentOf('alice'), RECORD);
    const people = ['alice', 'bob', 'carol', 'dave', 'erin'];
    for (const name of people) {
      if (name !== 'alice' && name !== 'bob') await storage.createMembership({ id: `m-${name}`, organismId: 'o1', ghii: name, role: 'admin', status: 'active', joinedAt: AT } as never);
      await goal(name, [{ by: agentOf(name), ref: `${RECORD}.latest` }]);
    }
    await storage.upsertValueDaily(people.map(name => ({
      day: '2026-12-08', ownerGhii: ghii(name), producer: agentOf(name), orgId: 'o1', wsId: 'staff', family: 'reports.*', signal: 'produced' as const, count: 1, bytes: 0,
    })));
    const out = await readUsageSummary(storage, config, ghii('alice'), { report: 'value', ...SPAN });
    expect(out.ok && (out.data as { time_saved: { from_goal_baselines: number } }).time_saved.from_goal_baselines).toBe(300);
  });
});
