/**
 * @file test/unit/consent-organism-package-author.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package a member shared with an organism (POST /v1/knowledge/:id/contribute
 *   files an `organism.<id>` consent) is read through GET /v1/memory/:gaii/:key only while its author's
 *   account is an active member of that organism, the rule the organism list and the package audience
 *   apply since secaudit2026nov26 F5 (C5, security review 2026-12-13). Red before checkConsentForRead
 *   asked the grantor's membership. An organism consent on any other key keeps today's rule.
 * @usage cd aimeat && pnpm exec vitest run test/unit/consent-organism-package-author.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (security review 2026-12-13, C5).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { checkConsentForRead } from '../../src/services/consent/consent.js';

const N = 'n';
const ORG = 'org-c5';
const BOB = `bob@${N}`;
const BOB_AGENT = `claw#bob@${N}`;
const DAVE = `dave@${N}`;

describe('an organism consent on a knowledge package and its author\'s membership', () => {
  let storage: SqliteStorage;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    const now = new Date().toISOString();
    for (const name of ['bob', 'dave']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createAgent({ name: 'claw', owner: 'bob', gaii: BOB_AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now } as never);
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: DAVE, createdBy: DAVE, owners: [DAVE],
      admins: [DAVE], members: [DAVE, BOB], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    for (const [name, role] of [['dave', 'creator'], ['bob', 'member']]) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
    }
    for (const [holder, pattern] of [[BOB_AGENT, 'packages/p1/*'], [BOB, 'notes/*']]) {
      await storage.createConsent({
        id: randomUUID(), ownerGaii: holder, dataPattern: pattern, recipient: `organism.${ORG}`, purpose: 'probe',
        scope: 'local', expires: null, status: 'active', grantedAt: now, revokedAt: null,
      });
    }
  });
  afterEach(() => storage.close());

  const read = (owner: string, key: string) => checkConsentForRead(storage, key, owner, DAVE, 'owner');
  // Leaving deletes the membership row (services/organism/lifecycle.ts leaveOrganism); 'left' is no status a row can hold.
  const leave = () => storage.deleteMembership('m-bob');

  it('use kept: a member reads the contributed package while its author is a member', async () => {
    expect((await read(BOB_AGENT, 'packages/p1/manifest')).allowed).toBe(true);
  });

  it('after the author leaves, the member no longer reads the contributed package', async () => {
    await leave();
    expect((await read(BOB_AGENT, 'packages/p1/manifest')).allowed).toBe(false);
    expect((await read(BOB_AGENT, 'packages/p1/e1')).allowed).toBe(false);
  });

  it('use kept: an organism consent on a key outside packages/ keeps its rule after the grantor leaves', async () => {
    expect((await read(BOB, 'notes/a')).allowed).toBe(true);
    await leave();
    expect((await read(BOB, 'notes/a')).allowed).toBe(true);
  });
});
