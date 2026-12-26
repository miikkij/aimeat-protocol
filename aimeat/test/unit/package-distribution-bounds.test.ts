/**
 * @file test/unit/package-distribution-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT groups on real storage (SQLite): the group and member limits hold against
 *   parallel requests, the seen record of distributed packages forgets what the repository stopped
 *   listing, and the start step does not wait for the reconcile of every grant (security review
 *   portion 28: F-2fa199a40a, F-fb749a098d, F-90d5892001). Each case was run on the code before the
 *   fix and failed at the step its comment names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-distribution-bounds.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the accounts; no assertion changed.
 *   2026-12-17 — Initial (security review portion 28).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { createGroup, addMember, MAX_GROUPS, MAX_MEMBERS } from '../../src/services/packages/distribution/distribution-groups.js';
import { noticeDistributions, SEEN_KEY, GONE_DAYS, type DistributedPackage } from '../../src/services/packages/distribution/internal/distribution-notices.js';
import { startDistribution } from '../../src/services/packages/distribution/distribution-migration.js';

const NODE = 'aimeat-bounds-001';
let storage: Storage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob', 'carol']) await standingAccount(storage, name);
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const now = () => new Date().toISOString();

describe('the group limits hold against parallel requests (F-2fa199a40a)', () => {
  it('two creates at one below MAX_GROUPS leave the account at the limit, and a create below it still works', async () => {
    for (let i = 0; i < MAX_GROUPS - 1; i++) {
      await storage.insertDistributionGroup({ id: `dg-alice-${i}`, name: `g${i}`, ownerKind: 'account', ownerRef: 'alice', singleNode: null, createdAt: now(), updatedAt: now(), createdBy: 'alice' });
    }
    const caller = { owner: 'alice', isOperator: false };
    const answers = await Promise.all([createGroup(storage, caller, { name: 'one' }), createGroup(storage, caller, { name: 'two' })]);
    const stored = await storage.listDistributionGroups({ ownerKind: 'account', ownerRef: 'alice', limit: MAX_GROUPS + 5 });
    // Before the fix both counted 999 and both wrote: 1001 groups.
    expect(stored.length).toBeLessThanOrEqual(MAX_GROUPS);
    // A refused create left nothing behind: every group that stands is one an answer reported or a seeded one.
    const made = answers.filter(a => a.ok).length;
    expect(stored.length).toBe(MAX_GROUPS - 1 + made);
    for (const a of answers) if (!a.ok) expect(a.code).toBe('TOO_MANY_GROUPS');

    // The use: below the limit a create works and reads back.
    const bob = await createGroup(storage, { owner: 'bob', isOperator: false }, { name: 'customers' });
    expect(bob.ok).toBe(true);
    const bobs = await storage.listDistributionGroups({ ownerKind: 'account', ownerRef: 'bob', limit: 5 });
    expect(bobs.map(g => g.name)).toEqual(['customers']);
  }, 60_000);

  it('two adds at one below MAX_MEMBERS leave the group at the limit, and an add below it still works', async () => {
    const made = await createGroup(storage, { owner: 'carol', isOperator: false }, { name: 'big' });
    if (!made.ok) throw new Error(made.message);
    const groupId = made.data.group.id as string;
    for (let i = 0; i < MAX_MEMBERS - 1; i++) {
      await storage.putDistributionMember({ groupId, nodeId: `aimeat-seed-${String(i).padStart(4, '0')}`, nodeKey: null, nodeUrl: null, addedAt: now(), addedBy: 'carol' });
    }
    const peers = new Map<string, PeerInfo>([
      ['aimeat-erin-001', { nodeId: 'aimeat-erin-001', publicKey: 'key-erin-1' } as PeerInfo],
      ['aimeat-erin-002', { nodeId: 'aimeat-erin-002', publicKey: 'key-erin-2' } as PeerInfo],
      ['aimeat-dave-001', { nodeId: 'aimeat-dave-001', publicKey: 'key-dave-1' } as PeerInfo],
    ]);
    const deps = { storage, peers, thisNodeId: NODE };
    const caller = { owner: 'carol', isOperator: false };
    const answers = await Promise.all([
      addMember(deps, caller, groupId, { node_id: 'aimeat-erin-001' }),
      addMember(deps, caller, groupId, { node_id: 'aimeat-erin-002' }),
    ]);
    const members = await storage.listDistributionMembers(groupId);
    // Before the fix both counted 4999 and both wrote: 5001 members.
    expect(members.length).toBeLessThanOrEqual(MAX_MEMBERS);
    for (const a of answers) if (!a.ok) expect(a.code).toBe('GROUP_FULL');
    const ids = new Set(members.map(m => m.nodeId));
    expect(answers.filter(a => a.ok).every(a => a.ok && ids.has(a.data.node_id))).toBe(true);

    // The use: a group below the limit takes a peer, under the peer's key.
    const small = await createGroup(storage, caller, { name: 'small' });
    if (!small.ok) throw new Error(small.message);
    const added = await addMember(deps, caller, small.data.group.id as string, { node_id: 'aimeat-dave-001' });
    expect(added.ok).toBe(true);
    const read = await storage.listDistributionMembers(small.data.group.id as string);
    expect(read.map(m => [m.nodeId, m.nodeKey])).toEqual([['aimeat-dave-001', 'key-dave-1']]);
  }, 120_000);
});

describe('the seen record forgets what the repository stopped listing (F-fb749a098d)', () => {
  const pkg = (id: string): DistributedPackage => ({ group_id: id, name: id, distribution: { source: 'distributed', updates_until: null } });
  const seen = async () => ((await storage.getMemory(`system@${NODE}`, SEEN_KEY))?.value as { packages: Record<string, { gone_since?: string }> }).packages;
  const deps = () => ({ storage, config: { nodeId: NODE } });

  it('marks a package that left the listing, forgets it later, and announces a returning one only after that', async () => {
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    await noticeDistributions(deps(), [pkg('kit-a::bob'), pkg('kit-b::bob')], t0);
    expect(Object.keys(await seen()).sort()).toEqual(['kit-a::bob', 'kit-b::bob']);

    // kit-b leaves the listing: marked, still remembered.
    await noticeDistributions(deps(), [pkg('kit-a::bob')], t0 + 86_400_000);
    const marked = await seen();
    // Before the fix kit-b stayed without a mark and was never removed.
    expect(marked['kit-b::bob']?.gone_since).toBeTruthy();
    expect(marked['kit-a::bob']?.gone_since).toBeUndefined();

    // Back within GONE_DAYS: not announced again, and the mark goes.
    const back = await noticeDistributions(deps(), [pkg('kit-a::bob'), pkg('kit-b::bob')], t0 + 2 * 86_400_000);
    expect(back).toBe(0);
    expect((await seen())['kit-b::bob']?.gone_since).toBeUndefined();

    // Gone for longer than GONE_DAYS: forgotten.
    await noticeDistributions(deps(), [pkg('kit-a::bob')], t0 + 3 * 86_400_000);
    await noticeDistributions(deps(), [pkg('kit-a::bob')], t0 + (GONE_DAYS + 5) * 86_400_000);
    expect(Object.keys(await seen())).toEqual(['kit-a::bob']);

    // The use: a new package in the listing is announced once.
    const fresh = await noticeDistributions(deps(), [pkg('kit-a::bob'), pkg('kit-c::bob')], t0 + (GONE_DAYS + 6) * 86_400_000);
    expect(fresh).toBe(1);
    expect(Object.keys(await seen()).sort()).toEqual(['kit-a::bob', 'kit-c::bob']);
  });
});

describe('the start step does not wait for the reconcile of every grant (F-90d5892001)', () => {
  it('answers while the reconcile still reads the groups, and the reconcile finishes after', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const real = storage.listDistributionGroups.bind(storage);
    const spy = vi.spyOn(storage, 'listDistributionGroups').mockImplementation(async (f) => { await gate; return real(f); });
    try {
      const started = startDistribution(storage, { nodeId: NODE });
      // Before the fix the start awaited the reconcile, which waits on the gate: this race timed out.
      const answer = await Promise.race([started, new Promise<'blocked'>(r => setTimeout(() => r('blocked'), 1500))]);
      expect(answer).not.toBe('blocked');
      release();
      await (answer as { reconciled: Promise<void> }).reconciled;
      expect(spy).toHaveBeenCalled();
    } finally {
      release();
      spy.mockRestore();
    }
  });
});
