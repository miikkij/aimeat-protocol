/**
 * @file test/unit/organism-closed-owners.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism with several owners, while the account of one of them is closed, on a node with
 *   moderation.hide_closed_content on. It is kept from the public only when every owner's account is
 *   closed or a decision names the organism (Jouni, 2026-12-28). A closed owner's own name stays out.
 *   The list filter on both providers, and the readers that ask services/place/withheld.ts.
 *
 *   FAIL FIRST, 2026-12-28: the first test of each of the two groups failed on the code before the fix,
 *   which asked the first owner of the list only.
 * @usage pnpm exec vitest run test/unit/organism-closed-owners.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/organism-closed-owners.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-2 and C-3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { OrganismRecord } from '../../src/storage/interface.js';
import { knownOrganism } from '../../src/services/place/known-to.js';
import { organismForPublicRead } from '../../src/services/place/withheld.js';
import { organismShownTo, organismToJoin } from '../../src/services/organism-read/member.js';
import { listedOrganisms } from '../../src/services/organism-read/list.js';

requirePostgresWhenAsked('organism-closed-owners');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

/** Two owners, one member. The first owner is the one `creatorGhii` names and the one who made it. */
interface World { s: TestStorage; id: string; alice: string; bob: string; carol: string; type: string }
async function world(name: string, over: Partial<OrganismRecord> = {}): Promise<World> {
  const s = storageOf(name);
  const tail = randomUUID().slice(0, 8);
  const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(n => `${n}${tail}`) as [string, string, string];
  const at = now();
  for (const n of [alice, bob, carol]) await s.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  const id = randomUUID();
  const type = `kind-${tail}`;
  await s.createOrganism({
    id, name: 'Tide', description: 'x', type, interests: [], creatorGhii: alice, createdBy: alice, owners: [alice, bob], admins: [],
    members: [alice, bob, carol], agentGaiis: [], boardId: '', joinPolicy: 'open', maxMembers: 50, visibility: 'public', memberVisibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 3, appealsEnabled: true }, memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at, ...over,
  } as never);
  for (const [n, role] of [[alice, 'creator'], [bob, 'creator'], [carol, 'member']] as const) {
    await s.createMembership({ id: randomUUID(), organismId: id, ghii: n, role, status: 'active', joinedAt: at, ...(n === carol ? { invitedBy: alice } : {}) } as never);
  }
  return { s, id, alice, bob, carol, type };
}

beforeEach(() => setThisNodeId(NODE));
afterEach(() => { setWithheldState([], []); setThisNodeId(null); });

describe.each(names)('the list of organisms (%s)', name => {
  /** The two ways the list is read: a page the database cuts, and one cut from the filtered rows. */
  const listed = async (w: World): Promise<boolean[]> => [
    (await w.s.listOrganisms({ leaveOutWithheld: true, type: w.type })).some(o => o.id === w.id),
    (await w.s.listOrganisms({ leaveOutWithheld: true, type: w.type, member: w.carol })).some(o => o.id === w.id),
  ];

  it('keeps an organism while one of its owners is open, whichever of them is closed', async () => {
    const w = await world(name);
    setWithheldState([w.alice], []);
    expect(await listed(w), 'the first owner closed').toEqual([true, true]);
    setWithheldState([w.bob], []);
    expect(await listed(w), 'the second owner closed').toEqual([true, true]);
  });

  it('leaves it out when every owner is closed, and when a decision names it', async () => {
    const w = await world(name);
    setWithheldState([w.alice, w.bob], []);
    expect(await listed(w)).toEqual([false, false]);
    setWithheldState([], [{ targetType: 'organism', targetId: w.id }]);
    expect(await listed(w)).toEqual([false, false]);
    setWithheldState([], []);
    expect(await listed(w)).toEqual([true, true]);
  });

  it('leaves out an organism whose one owner is closed, also one stored under the full name', async () => {
    const one = await world(name, { owners: [] });
    setWithheldState([one.alice], []);
    expect(await listed(one)).toEqual([false, false]);
    const w = await world(name);
    await w.s.updateOrganism(w.id, { owners: [`${w.alice}@${NODE}`] });
    setWithheldState([w.alice], []);
    expect(await listed(w)).toEqual([false, false]);
  });
});

describe('the reads of one organism', () => {
  it('answer a visitor while one owner is open, without the closed owner\'s name', async () => {
    const w = await world('sqlite');
    setWithheldState([w.alice], []);
    expect(await organismForPublicRead(w.s, w.id), 'a public page of the workspace').not.toBeNull();
    expect(await knownOrganism(w.s, w.id, { principal: null } as never)).not.toBeNull();
    expect((await organismToJoin(w.s, w.id, { owner: 'dave' })).ok).toBe(true);
    const shown = await organismShownTo(w.s, w.id, { owner: undefined });
    expect(shown.ok).toBe(true);
    expect(JSON.stringify(shown)).not.toContain(w.alice);
    expect(shown.ok && shown.organism).toMatchObject({ creatorGhii: w.bob, owners: [w.bob], members: [w.bob, w.carol] });
    const browse = await listedOrganisms({ storage: w.s, config: { nodeId: NODE } }, undefined, { type: w.type });
    expect(browse.map(o => o.id)).toEqual([w.id]);
    expect(JSON.stringify(browse)).not.toContain(w.alice);
  });

  it('show its own members the whole roll as before', async () => {
    const w = await world('sqlite');
    setWithheldState([w.alice], []);
    const shown = await organismShownTo(w.s, w.id, { owner: w.carol });
    expect(shown.ok && shown.organism).toMatchObject({ creatorGhii: w.alice, createdBy: w.alice, owners: [w.alice, w.bob] });
    expect(shown.ok && shown.members.length).toBe(3);
  });

  it('answer a visitor as a missing organism when every owner is closed, and its members as before', async () => {
    const w = await world('sqlite');
    setWithheldState([w.alice, w.bob], []);
    expect(await organismForPublicRead(w.s, w.id)).toBeNull();
    expect((await organismShownTo(w.s, w.id, { owner: undefined })).ok).toBe(false);
    expect((await organismToJoin(w.s, w.id, { owner: 'dave' })).ok).toBe(false);
    expect(await organismForPublicRead(w.s, w.id, w.carol)).not.toBeNull();
  });

  it('answer a visitor as a missing organism when a decision names it, with every owner open', async () => {
    const w = await world('sqlite');
    setWithheldState([], [{ targetType: 'organism', targetId: w.id }]);
    expect(await organismForPublicRead(w.s, w.id)).toBeNull();
    expect((await organismShownTo(w.s, w.id, { owner: undefined })).ok).toBe(false);
  });
});
