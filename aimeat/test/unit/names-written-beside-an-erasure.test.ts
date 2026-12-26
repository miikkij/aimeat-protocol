/**
 * @file test/unit/names-written-beside-an-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A request that was in flight when an account was erased stores a mark, a contact link, a
 *   label or an approval with the account's name after the erasure's commit (security review portion 59).
 *   The pass after the commit (services/owner/internal/erasure-sweeps.ts) takes the name out of each one; what the next holder of the name writes stays. SQLite always,
 *   PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/names-written-beside-an-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, settledOrWaiting, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { ContentLabelRow } from '../../src/storage/types/content-labels.js';

requirePostgresWhenAsked('names-written-beside-an-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const pause = (): Promise<void> => new Promise(r => setTimeout(r, 20));

/** One row of each kind in bob's records or an organism's that names alice, written now. */
async function rowsNaming(s: TestStorage, p: People) {
  const at = now();
  const boardId = `board-${randomUUID()}`, postId = `post-${randomUUID()}`, messageId = randomUUID(), contact = `oc_${randomUUID()}`, approval = randomUUID(), decided = randomUUID();
  await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: at });
  await s.createPost({ id: postId, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: {}, createdAt: at });
  const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
  for (const by of [p.aliceGhii, p.bobGhii]) {
    await s.addReaction(boardId, postId, 'thanks', by);
    await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii: by, createdAt: at });
  }
  await s.createOutboundContact({
    id: contact, ownerGhii: p.bobGhii, name: 'Alice', email: `${contact}@example.org`, emailHash: contact, ghii: p.aliceGhii, tags: [], links: [], relation: null, notes: null,
    optedOut: false, optOutAt: null, optOutBy: null, optOutToken: randomUUID(), bounceCount: 0, suppressedAt: null, createdAt: at, updatedAt: at,
  });
  await s.putContentLabel({
    id: randomUUID(), ...target, ownerGaii: null, label: 'internal', source: 'human', locked: false, suggestion: null, justification: null, humanSaid: null,
    history: [{ at, by: p.star, source: 'ai', action: 'set', from: null, to: 'internal' }], setBy: p.aliceGhii, updatedAt: at,
  } as ContentLabelRow);
  const ask = { organismId: `org-${randomUUID()}`, action: 'egress', risk: 'high' as const, approverRole: 'owner' as const, createdAt: at, updatedAt: at };
  await s.createPendingApproval({ ...ask, id: approval, status: 'pending', actor: p.aliceGhii });
  await s.createPendingApproval({ ...ask, id: decided, status: 'approved', actor: p.bobGhii, decidedBy: p.aliceGhii, decidedAt: at });
  return async () => {
    const label = await s.getContentLabel(target);
    return {
      post: (await s.getPost(boardId, postId))?.reactions.thanks, marks: (await s.listMessageReactions([messageId])).map(m => m.reactorGhii).sort(),
      contact: (await s.getOutboundContact(contact))?.ghii ?? null, setBy: label!.setBy, history: label!.history[0].by,
      waits: (await s.getPendingApproval(approval))?.actor ?? null, decided: (await s.getPendingApproval(decided))?.decidedBy,
    };
  };
}
const named = (p: People) => ({
  post: [p.aliceGhii, p.bobGhii], marks: [p.aliceGhii, p.bobGhii].sort(), contact: p.aliceGhii, setBy: p.aliceGhii, history: p.star, waits: p.aliceGhii, decided: p.aliceGhii,
});

/** Erase alice, and hold the erasure at its first sweep: it is committed and the name is free. */
async function erasedUpToTheSweeps(s: TestStorage, p: People) {
  const held = holdFirst(s, 'deleteMemorySubtree', 'before', a => a[0] === p.aliceGhii && a[1] === 'signals.visibility.month' && !!a[2]);
  const erasing = eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
  await held.began;
  expect(await s.getOwner(p.alice), 'the erasure is committed').toBeNull();
  return async () => { held.release(); const r = await erasing; held.restore(); return r; };
}

describe.each(names)('a name written into other people\'s records after an erasure\'s commit (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('goes from the mark, the contact, the label and the approval', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const finish = await erasedUpToTheSweeps(s, p);
    const read = await rowsNaming(s, p);
    expect(await read()).toEqual(named(p));
    expect((await finish()).nameReservedFor).toBeUndefined();
    const after = await read();
    expect(JSON.stringify(after)).not.toContain(p.alice);
    expect(after).toMatchObject({ post: [p.bobGhii], marks: [p.bobGhii], contact: null, waits: null });
    expect(after.setBy).toMatch(/^erased:/);
    expect([after.history, after.decided], 'one pseudonym for one person').toEqual([after.setBy, after.setBy]);
  }, 60_000);

  it('goes from a record another person\'s agent archived or deleted, and stays where the next holder did it', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const root = `plan-${randomUUID()}`;
    const removed = async (n: string) => {
      const at = now();
      for (const key of [`${root}.kept${n}`, `${root}.binned${n}`]) {
        await s.setMemory({ key, ownerGaii: p.bobGhii, value: 1, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
      }
      await s.archiveMemoryByKey(`${root}.kept${n}`, { archivedRoot: `rec:${root}`, archivedBy: p.star, archivedAt: at, match: 'exact' });
      await s.deleteMemory(p.bobGhii, `${root}.binned${n}`, p.aliceGhii);
      return async () => [(await s.getMemory(p.bobGhii, `${root}.kept${n}`))?.archivedBy, (await s.listAllDeletedMemory({ prefix: `${root}.binned${n}`, limit: 5 })).items[0]?.deletedBy];
    };
    const finish = await erasedUpToTheSweeps(s, p);
    const late = await removed('1');
    await pause();
    const at = now();
    await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await pause();
    const own = await removed('2');
    await finish();
    expect(await own()).toEqual([p.star, p.aliceGhii]);
    const [archiver, deleter] = await late();
    expect(archiver).toMatch(/^erased:/);
    expect(deleter).toBe(archiver);
  }, 60_000);

  it('stays in what the next holder of the name wrote', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const finish = await erasedUpToTheSweeps(s, p);
    const late = await rowsNaming(s, p);
    await pause();
    const at = now();
    await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await pause();
    const own = await rowsNaming(s, p);
    await finish();
    expect(await own()).toEqual(named(p));
    // A mark on a post has no time, so the pass leaves it when somebody has the name.
    expect(await late()).toMatchObject({ post: [p.aliceGhii, p.bobGhii], marks: [p.bobGhii], contact: null, waits: null });
    expect((await late()).setBy).toMatch(/^erased:/);
  }, 60_000);

  it('a mark set while the erasure is still open goes too', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const boardId = `board-${randomUUID()}`, postId = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id: postId, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: {}, createdAt: now() });
    const open = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.alice);
    const erasing = eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await open.began;
    const marking = s.addReaction(boardId, postId, 'thanks', p.aliceGhii);
    await settledOrWaiting(marking);
    open.release();
    await Promise.all([erasing, marking]);
    open.restore();
    expect((await s.getPost(boardId, postId))?.reactions.thanks ?? []).toEqual([]);
  }, 60_000);

  // Every delete in a board locks the board before its posts (board-threads.ts), so an erasure that changes
  // posts without the board can end in a deadlock with it. SQLite has one writer.
  it.each([['the person', true], ['a namesake on another node', false]])('the board of a post that %s marked is locked until the erasure is committed: %s', async (_who, locked) => {
    if (which === 'sqlite') return;
    const s = storageOf(which);
    const p = await people(s);
    const boardId = `board-${randomUUID()}`, postId = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id: postId, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: {}, createdAt: now() });
    await s.addReaction(boardId, postId, 'thanks', locked ? p.star : `${p.alice}@another-node`);
    const open = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.alice);
    const erasing = eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await open.began;
    let got = false;
    const asking = s.holdBoard(boardId).then(() => { got = true; });
    await settledOrWaiting(asking);
    const waited = !got;
    open.release();
    await Promise.all([erasing, asking]);
    open.restore();
    expect(waited).toBe(locked);
  }, 60_000);
});
