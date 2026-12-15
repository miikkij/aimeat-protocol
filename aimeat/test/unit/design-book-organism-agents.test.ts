/**
 * @file test/unit/design-book-organism-agents.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's style kits follow the organism's agent list (agentAccess 'listed',
 *   services/organism/agent-access.ts), on real SQLite storage through the Design Book services every
 *   REST route (routes/designbook.ts, at /v1/designbook, outside the /v1/organisms/:id guard) and MCP
 *   tool (mcp/designbook.ts, which names the organism `organism`) calls.
 *   - an agent the organism does not admit does not choose the organism's default kit, build with it,
 *     read or list a kit for the organism, propose one, or see the organism among the defaults it runs;
 *   - the owner in person and a listed agent keep every one of those uses.
 *   Each attack test failed on the code before the fix; each use test passes before and after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/design-book-organism-agents.test.ts
 * @version-history
 *   2026-12-15 — Initial (security review M15, F-eb86ccc3b2).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { DesignBookService } from '../../src/services/design-book/service.js';
import { DesignBookKits } from '../../src/services/design-book/kit-defaults.js';

const NODE = 'kit-agents-node';
const RUN = randomUUID().slice(0, 6);
const config = { nodeId: NODE, baseUrl: 'http://localhost:40999', aiProvenance: false } as unknown as AimeatConfig;
const ALICE = `alice${RUN}`;
const BOB = `bob${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;
const BOB_GHII = `${BOB}@${NODE}`;
const ORG = `org-${RUN}`;
const LISTED = `listed#${ALICE}@${NODE}`;
const UNLISTED = `other#${ALICE}@${NODE}`;
const TEAM_KIT = `kit-team-${RUN}`;

let storage: SqliteStorage;
let book: DesignBookService;
let kits: DesignBookKits;

const kitFor = (id: string) => ({ id, kind: 'kit', title: 'The team style', summary: 'The team colours for every new app.', body: { reach: 'organism', organism: ORG, look: 'editorial' } });
const provenance = (principal: string) => ({ principal });

async function account(name: string): Promise<void> {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
}

/** The error a call throws, or null when it answered. */
async function thrown(fn: () => Promise<unknown>): Promise<{ code?: string; status?: number; message: string } | null> {
  try { await fn(); return null; } catch (err) { return err as { code?: string; status?: number; message: string }; }
}

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  book = new DesignBookService(storage as unknown as Storage, config);
  kits = new DesignBookKits(storage as unknown as Storage, config);
  await account(ALICE);
  await account(BOB);
  const at = new Date().toISOString();
  // alice made the organism and admits only the agents she listed; bob is a plain member.
  await storage.createOrganism({
    id: ORG, name: 'Kit Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE_GHII, createdBy: ALICE_GHII,
    owners: [ALICE_GHII], admins: [ALICE_GHII], members: [ALICE_GHII], agentGaiis: [LISTED], agentAccess: 'listed', boardId: 'b1',
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  await storage.createMembership({ id: `m-${ALICE}`, organismId: ORG, ghii: ALICE, role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
  await storage.createMembership({ id: `m-${BOB}`, organismId: ORG, ghii: BOB, role: 'member', status: 'active', joinedAt: at } as OrganismMembershipRecord);
  // bob, in person, gives the organism a kit, and alice, in person, makes it the organism's default.
  await book.propose(BOB_GHII, kitFor(TEAM_KIT), provenance(BOB_GHII));
  await kits.setDefault(ALICE_GHII, false, { organism: ORG, kit: TEAM_KIT });
}, 60_000);

afterAll(() => { storage.close(); });

describe('an agent the organism does not admit', () => {
  it('ATTACK: does not clear the organism\'s default kit, and the default stays', async () => {
    const err = await thrown(() => kits.setDefault(UNLISTED, false, { organism: ORG, kit: null }));
    expect(err?.code).toBe('AGENT_NOT_ADMITTED');
    expect(err?.status).toBe(403);
    const now = await kits.inForce(ALICE_GHII, ORG);
    expect(now.source).toBe('organism');
    expect(now.kit?.id).toBe(TEAM_KIT);
  });

  it('ATTACK: does not build with the organism\'s kit', async () => {
    const err = await thrown(() => kits.inForce(UNLISTED, ORG));
    expect(err?.code).toBe('AGENT_NOT_ADMITTED');
    expect(err?.status).toBe(403);
  });

  it('ATTACK: reads and lists no kit made for the organism', async () => {
    const err = await thrown(() => book.get(TEAM_KIT, UNLISTED));
    expect(err?.status).toBe(404);
    const rows = await book.list({ kind: 'kit', limit: 200 }, { reader: UNLISTED });
    expect(rows.some(r => r.id === TEAM_KIT)).toBe(false);
  });

  it('ATTACK: proposes no kit for the organism, and nothing is stored', async () => {
    const id = `kit-unlisted-${RUN}`;
    const err = await thrown(() => book.propose(UNLISTED, kitFor(id), provenance(UNLISTED)));
    expect(err?.code).toBe('AGENT_NOT_ADMITTED');
    expect(await thrown(() => book.get(id, ALICE_GHII))).toMatchObject({ status: 404 });
  });

  it('ATTACK: does not see the organism among the defaults its owner runs', async () => {
    const view = await kits.defaults(UNLISTED, false);
    expect(view.organisms.some(o => o.id === ORG)).toBe(false);
  });
});

describe('the owner in person and a listed agent keep their uses', () => {
  it('USE: a listed agent and alice build with the organism\'s kit, and read and list it', async () => {
    for (const who of [LISTED, ALICE_GHII]) {
      const inForce = await kits.inForce(who, ORG);
      expect(inForce.source).toBe('organism');
      expect(inForce.kit?.id).toBe(TEAM_KIT);
      expect((await book.get(TEAM_KIT, who)).part.id).toBe(TEAM_KIT);
      expect((await book.list({ kind: 'kit', limit: 200 }, { reader: who })).some(r => r.id === TEAM_KIT)).toBe(true);
    }
  });

  it('USE: a listed agent chooses the organism\'s default and proposes a kit for it; alice reads both back', async () => {
    const id = `kit-listed-${RUN}`;
    await book.propose(LISTED, kitFor(id), provenance(LISTED));
    expect((await book.get(id, ALICE_GHII)).part.id).toBe(id);
    await kits.setDefault(LISTED, false, { organism: ORG, kit: id });
    expect((await kits.inForce(ALICE_GHII, ORG)).kit?.id).toBe(id);
    await kits.setDefault(ALICE_GHII, false, { organism: ORG, kit: TEAM_KIT });
    expect((await kits.inForce(ALICE_GHII, ORG)).kit?.id).toBe(TEAM_KIT);
  });

  it('USE: a listed agent and alice see the organism among the defaults they run', async () => {
    for (const who of [LISTED, ALICE_GHII]) {
      const view = await kits.defaults(who, false);
      expect(view.organisms.find(o => o.id === ORG)?.default?.kit).toBe(TEAM_KIT);
    }
  });
});
