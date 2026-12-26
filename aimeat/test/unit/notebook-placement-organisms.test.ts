/**
 * @file test/unit/notebook-placement-organisms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The placement context of the notebook AI (services/notebook/classify.ts) names an agent only
 *   the organisms that admit it, as every other list of organisms does (services/organism/agent-access.ts).
 *   The owner, an agent the organism lists and any agent of an organism that takes every member's agents
 *   get the context they got.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/notebook-placement-organisms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-6bc6564273). Red on the code before: the
 *     agent the organism does not admit got its name and description.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ContentReader } from '../../src/services/classification/reader.js';
import { buildPlacementContext } from '../../src/services/notebook/classify.js';

const NODE = 'placement-test-node';
const ALICE = `alice@${NODE}`;
const LISTED = `listed#alice@${NODE}`;
const OTHER = `other#alice@${NODE}`;
const config = { nodeId: NODE } as unknown as AimeatConfig;
let storage: SqliteStorage;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const at = '2026-12-05T10:00:00.000Z';
  for (const [id, agentAccess] of [['org-open', 'all'], ['org-listed', 'listed']] as const) {
    await storage.createOrganism({
      id, name: id, description: `About ${id}`, type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE,
      owners: [ALICE], admins: [ALICE], members: ['alice'], agentGaiis: [LISTED], agentAccess, boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10,
      visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
    } as OrganismRecord);
  }
});
afterAll(() => { storage.close(); });

it.each([
  ['the owner', ALICE, ['org-listed', 'org-open']],
  ['an agent the organism lists', LISTED, ['org-listed', 'org-open']],
  ['an agent it does not list', OTHER, ['org-open']],
])('names %s the organisms that admit it', async (_who, viewerGaii, expected) => {
  const context = await buildPlacementContext(storage as unknown as Storage, config, { ownerName: 'alice', viewerGaii, reader: {} as ContentReader });
  expect(context.map(o => o.id).sort()).toEqual(expected);
});
