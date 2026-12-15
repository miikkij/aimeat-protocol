/**
 * @file test/unit/secret-shares-organism-agents.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's secret vault follows the organism's agent list (agentAccess 'listed',
 *   services/organism/agent-access.ts), on real SQLite storage through the one service every REST route
 *   (routes/vault/secret-shares.ts), MCP tool (mcp/secret-shares.ts) and CLI command calls. The REST
 *   routes sit at /v1/secret-shares, outside the /v1/organisms/:id guard, and the MCP tools name the
 *   organism `organism`, which the MCP organism gate did not read: so the service decides.
 *   - an agent the organism does not admit makes no share in its vault, manages none of its shares
 *     through its owner's admin role, picks up none as a member, and its list leaves the organism out;
 *   - the owner in person and a listed agent keep every one of those uses.
 *   Each attack test failed on the code before the fix; each use test passes before and after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/secret-shares-organism-agents.test.ts
 * @version-history
 *   2026-12-15 — Initial (security review M15, F-eb86ccc3b2).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/services/notify.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notify: async () => ({ stored: true, pushed: false, held: false, muted: false }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { createShare, getShare, listShares, revokeShare } from '../../src/services/secret-shares/service.js';
import { pickupShare } from '../../src/services/secret-shares/pickup.js';

const SQLITE_PATH = `./test/.secret-shares-organism-agents-${process.pid}.db`;
const NODE = 'shares-agents-node';
const RUN = randomUUID().slice(0, 6);
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40999', encryptionKey: randomBytes(32).toString('hex'), secretShareCheck: false,
} as unknown as AimeatConfig;

const ALICE = `alice${RUN}`;
const BOB = `bob${RUN}`;
const ORG = `org-${RUN}`;
const LISTED = `listed#${ALICE}@${NODE}`;
const UNLISTED = `other#${ALICE}@${NODE}`;

let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };

async function account(name: string): Promise<void> {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
}

const person = (owner: string): CallerContext => callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, NODE, storage);
const agent = (gaii: string, owner: string): CallerContext =>
  callerFromAuth({ sub: gaii, owner, roles: ['agent'], scopes: ['secrets:share'] }, NODE, storage);

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  deps = { storage, config };
  await account(ALICE);
  await account(BOB);
  const at = new Date().toISOString();
  const aliceGhii = `${ALICE}@${NODE}`;
  // alice made the organism and admits only the agents she listed; bob is a plain member.
  await storage.createOrganism({
    id: ORG, name: 'Vault Org', description: 'x', type: 'project', interests: [], creatorGhii: aliceGhii, createdBy: aliceGhii,
    owners: [aliceGhii], admins: [aliceGhii], members: [aliceGhii], agentGaiis: [LISTED], agentAccess: 'listed', boardId: 'b1',
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  await storage.createMembership({ id: `m-${ALICE}`, organismId: ORG, ghii: ALICE, role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
  await storage.createMembership({ id: `m-${BOB}`, organismId: ORG, ghii: BOB, role: 'member', status: 'active', joinedAt: at } as OrganismMembershipRecord);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

/** bob, in person, stores a share in the organism's vault for its members and their agents. */
async function bobsOrganismShare(name: string): Promise<string> {
  const made = await createShare(deps, person(BOB), {
    name, content: `value-${name}`, organism: ORG, recipients: { organism: true, agents: true }, protection: 'sealed', retention: 'keep',
  });
  if (!made.ok) throw new Error(`createShare ${made.code} ${made.message}`);
  return made.data.share.id;
}

describe('an agent the organism does not admit', () => {
  it('ATTACK: makes no share in the organism\'s vault, and nothing is stored', async () => {
    const name = `UNLISTED_MADE_${RUN}`;
    const r = await createShare(deps, agent(UNLISTED, ALICE), {
      name, content: 'from-an-unlisted-agent', organism: ORG, recipients: { organism: true }, protection: 'sealed',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.status).toBe(403); expect(r.code).toBe('AGENT_NOT_ADMITTED'); expect(r.message).toMatch(/Agents section/); }
    // Read back as alice in person: no share of that name was made.
    const mine = await listShares(deps, person(ALICE));
    expect(mine.ok && mine.data.made.some(s => s.name === name)).toBe(false);
  });

  it('ATTACK: does not read or revoke a share in the vault through its owner\'s admin role', async () => {
    const id = await bobsOrganismShare(`BOB_ADMIN_${RUN}`);
    const read = await getShare(deps, agent(UNLISTED, ALICE), id);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.code).toBe('NOT_FOUND');
    const revoked = await revokeShare(deps, agent(UNLISTED, ALICE), id);
    expect(revoked.ok).toBe(false);
    // Read back as bob: the share is still ready.
    expect((await storage.getSecretShare(id))?.status).toBe('ready');
  });

  it('ATTACK: picks up nothing as a member, and the share was not spent', async () => {
    const id = await bobsOrganismShare(`BOB_PICKUP_${RUN}`);
    const r = await pickupShare(deps, agent(UNLISTED, ALICE), id, { to: 'vault', name: `UNLISTED_COPY_${RUN}` });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('NOT_FOUND');
    expect((await storage.getSecretShare(id))?.pickups).toBe(0);
    expect(await storage.getSecret(`${ALICE}@${NODE}`, `UNLISTED_COPY_${RUN}`)).toBeNull();
  });

  it('ATTACK: its list leaves the organism\'s shares out', async () => {
    const id = await bobsOrganismShare(`BOB_LIST_${RUN}`);
    const r = await listShares(deps, agent(UNLISTED, ALICE));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.organisms.some(s => s.id === id)).toBe(false);
      expect(r.data.for_me.some(s => s.id === id)).toBe(false);
    }
  });
});

describe('the owner in person and a listed agent keep their uses', () => {
  it('USE: a listed agent makes a share in the organism\'s vault, and alice reads it back', async () => {
    const name = `LISTED_MADE_${RUN}`;
    const r = await createShare(deps, agent(LISTED, ALICE), {
      name, content: 'from-a-listed-agent', organism: ORG, recipients: { organism: true }, protection: 'sealed',
    });
    expect(r.ok).toBe(true);
    const mine = await listShares(deps, person(ALICE));
    expect(mine.ok && mine.data.made.some(s => s.name === name)).toBe(true);
  });

  it('USE: alice in person and her listed agent manage bob\'s share through her admin role', async () => {
    const id = await bobsOrganismShare(`BOB_MANAGED_${RUN}`);
    const asAgent = await getShare(deps, agent(LISTED, ALICE), id);
    expect(asAgent.ok && asAgent.data.you.manage).toBe(true);
    const listed = await listShares(deps, agent(LISTED, ALICE));
    expect(listed.ok && listed.data.organisms.some(s => s.id === id)).toBe(true);
    const inPerson = await getShare(deps, person(ALICE), id);
    expect(inPerson.ok && inPerson.data.you.manage).toBe(true);
    const revoked = await revokeShare(deps, person(ALICE), id);
    expect(revoked.ok).toBe(true);
    expect((await storage.getSecretShare(id))?.status).toBe('revoked');
  });

  it('USE: a listed agent puts a share made for the organism\'s members into its owner\'s vault', async () => {
    const id = await bobsOrganismShare(`BOB_LISTED_PICKUP_${RUN}`);
    const r = await pickupShare(deps, agent(LISTED, ALICE), id, { to: 'vault', name: `LISTED_COPY_${RUN}` });
    expect(r.ok).toBe(true);
    expect((await storage.getSecretShare(id))?.pickups).toBe(1);
    expect(await storage.getSecret(`${ALICE}@${NODE}`, `LISTED_COPY_${RUN}`)).not.toBeNull();
  });
});
