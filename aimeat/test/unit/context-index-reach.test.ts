/**
 * @file test/unit/context-index-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The context index and the situation paragraph name to an agent exactly the records
 *   aimeat_memory_read lets that agent read (services/owner-scope/scope-read.ts ownerScopeViewAdmitting), on
 *   a real SQLite store (C7, security review 2026-12-13). Before, both lines hid `private` only: a
 *   `group` context was named to an agent that may not read it, and an agent holding
 *   memory:read-as-owner was never told of a private one it reads. Red on that code; the owner's view
 *   and an agent's view of an owner-visible context stay as they were.
 * @usage cd aimeat && pnpm exec vitest run test/unit/context-index-reach.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, C7).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { contextIndexLine, CONTEXT_TYPE } from '../../src/services/context/index-line.js';
import { situationIndexLine, SITUATION_NOW_KEY } from '../../src/services/situation/index-line.js';
import { readBuildInputs } from '../../src/services/mcp/build-inputs.js';

const N = 'n';
const ALICE = `alice@${N}`;
const AGENT = `claude#alice@${N}`;
const ORG = 'org-c7';
const config = { nodeId: N } as AimeatConfig;

function rec(key: string, value: unknown, visibility: MemoryRecord['visibility'], groupId?: string): MemoryRecord {
  const at = new Date().toISOString();
  return { key, ownerGaii: ALICE, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, ...(groupId ? { groupId } : {}) };
}
const context = (slug: string, visibility: MemoryRecord['visibility']) =>
  rec(`context.${slug}`, { type: CONTEXT_TYPE, name: slug, summary: `About ${slug}.`, lifecycle: { shapedAt: '2026-12-01' } }, visibility, visibility === 'group' ? 'g1' : undefined);

describe('who is told of a context or the situation picture (C7)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    const now = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    await storage.createOrganism({
      id: ORG, name: 'Family', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
      admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    for (const r of [context('trip', 'owner'), context('health', 'private'), context('club', 'group'), context('family', `organism:${ORG}` as MemoryRecord['visibility'])]) {
      await storage.setMemory(r);
    }
  });
  afterEach(() => storage.close());

  const agent = (readsAll: boolean) => ({ principal: AGENT, readsAll });

  it('a group context is not named to an agent that may not read it', async () => {
    const line = await contextIndexLine(storage, config, 'alice', agent(false));
    expect(line).toContain('context.trip');
    expect(line).not.toContain('context.club');
    expect(line).not.toContain('context.health');
  });

  it('an agent holding memory:read-as-owner is told of the private context it reads', async () => {
    const line = await contextIndexLine(storage, config, 'alice', agent(true));
    expect(line).toContain('context.health');
    expect(line).toContain('context.club');
  });

  it('use kept: an organism context its organism admits the agent to is named, and the owner sees every context', async () => {
    expect(await contextIndexLine(storage, config, 'alice', agent(false))).toContain('context.family');
    const toOwner = await contextIndexLine(storage, config, 'alice', false);
    for (const slug of ['trip', 'health', 'club', 'family']) expect(toOwner).toContain(`context.${slug}`);
  });

  it('the situation paragraph follows the same rule', async () => {
    await storage.setMemory(rec(SITUATION_NOW_KEY, { lines: [] }, 'group', 'g1'));
    expect(await situationIndexLine(storage, config, 'alice', agent(false))).toBeNull();
    expect(await situationIndexLine(storage, config, 'alice', agent(true))).toMatch(/situation\.now/);
    expect(await situationIndexLine(storage, config, 'alice', false)).toMatch(/situation\.now/);
  });

  it('the MCP build passes the agent and its read-as-owner word to both lines', async () => {
    const built = await readBuildInputs(storage, config, 'alice', false, Date.now(), { readsMemory: true, agentSession: true, identity: AGENT, readsAll: true });
    expect(built.contexts).toContain('context.health');
    const narrow = await readBuildInputs(storage, config, 'alice', false, Date.now(), { readsMemory: true, agentSession: true, identity: AGENT, readsAll: false });
    expect(narrow.contexts).not.toContain('context.club');
    expect(narrow.contexts).toContain('context.trip');
  });
});
