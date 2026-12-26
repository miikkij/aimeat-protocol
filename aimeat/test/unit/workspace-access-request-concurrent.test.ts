/**
 * @file test/unit/workspace-access-request-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two requests for the same workspace access at the same moment: the deciders are told
 *   once while the request waits (services/workspace/operations/access-request.ts description; commit f702c5afe).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-access-request-concurrent.test.ts
 * @version-history
 *   2026-12-25 — The person who asks has an account, as on a node. No assertion changed.
 *   2026-12-15 — Initial (change-prover run on f702c5afe).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { requestWorkspaceAccess } from '../../src/services/workspace/operations/access-request.js';
import { standingAccount } from '../helpers/standing-account.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const BOB_AGENT = `claude#${BOB}`;
const ORG = 'o1';
const stamp = '2026-12-15T12:00:00.000Z';

describe('workspace access request, two at once', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await standingAccount(storage, 'bob');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.test' };
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
      admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: stamp, updatedAt: stamp,
    } as OrganismRecord);
    for (const [name, role] of [['alice', 'creator'], ['bob', 'member']] as const) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
    }
  });
  afterEach(() => { storage.close(); });

  const one = () => requestWorkspaceAccess({ storage: storage as unknown as Storage, config }, {
    orgId: ORG, ws: 'ws1', entry: { createdBy: 'alice', name: 'Board' },
    requester: 'bob', holderGaii: BOB_AGENT, principal: BOB_AGENT, message: 'let me in',
  });
  const noticesToAlice = async () => (await storage.listAllMemory({ prefix: 'notif.', limit: 50 })).items
    .filter(r => r.ownerGaii === ALICE && (r.value as { type?: string }).type === 'workspace_access_request');

  it('control: one after the other, the second is already_pending and the creator is told once', async () => {
    await one();
    const second = await one();
    expect(second.ok && second.answer.already_pending).toBe(true);
    expect((await noticesToAlice()).length).toBe(1);
  });

  it('two at the same moment: the creator is told once', async () => {
    const answers = await Promise.all([one(), one()]);
    expect((await noticesToAlice()).length, JSON.stringify(answers)).toBe(1);
  });
});
