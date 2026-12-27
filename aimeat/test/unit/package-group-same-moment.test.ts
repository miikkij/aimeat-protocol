/**
 * @file test/unit/package-group-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A one-member AIMEAT group is deleted because nothing is left in it, while a sale or an
 *   owner adds a package or a member (security review portion 60, F-e980852a78), and a removed AIMEAT is
 *   not put back into a group by a key rebind (coherence C4). The buyer keeps what they bought, an add to
 *   a group that is gone is refused, and an empty group is deleted as before. On SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-group-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, settledOrWaiting, type TestStorage } from './erasure-test-kit.js';
import type { DistributionGroupRow, PackageRecord, Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { grantEntitlement, readEntitlements, revokeEntitlement, type PackageEntitlement } from '../../src/services/packages/sale/package-entitlements.js';
import { writeGrant } from '../../src/services/package-grants/package-grant-shards.js';
import { rebindNodeGrants } from '../../src/services/packages/sale/package-grant-keys.js';
import { applyGrant } from '../../src/services/packages/distribution/distribution-grants.js';
import { addMember, distributePackage, removeMember } from '../../src/services/packages/distribution/distribution-groups.js';
import { migrateGrantsToGroups } from '../../src/services/packages/distribution/distribution-migration.js';

requirePostgresWhenAsked('package-group-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const AT = '2026-12-25T10:00:00.000Z';
const UNTIL = '2027-12-25T10:00:00.000Z';
const OPERATOR = { owner: 'op', isOperator: true };

/** Two private packages of one author, a customer AIMEAT that is a peer, and a seller. Names of its own per test. */
function setting(s: TestStorage) {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`, node = `aimeat-customer-${tag}`, shop = `shop-${tag}`;
  const [A, B] = [`kit::${alice}`, `notes::${alice}`];
  (s as unknown as { listVersions: Storage['listVersions'] }).listVersions = (async (groupId: string) => {
    const v = { packageGroupId: groupId, version: '1.0.0', status: 'published', visibility: 'private', author: groupId.split('::')[1], createdAt: '2026-01-01T00:00:00.000Z', name: groupId, description: '', category: 'utility', components: [] };
    return { versions: [v as unknown as PackageRecord], total: 1 };
  }) as Storage['listVersions'];
  const peers = new Map([[node, { nodeId: node, url: 'https://customer.example', publicKey: 'k1'.repeat(22), status: 'active' } as unknown as PeerInfo]]);
  const caller = { owner: alice, isOperator: false };
  const sell = (groupId: string) => grantEntitlement(s, caller, { groupId, nodeId: node, updatesUntil: UNTIL }, peers, { seller: shop });
  const endOf = async (groupId: string) => (await readEntitlements(s, groupId)).find(e => e.nodeId === node)?.updatesUntil;
  /** The grant as the reconcile at start and in the daily job writes it. */
  const reconciled = async (groupId: string) => { await applyGrant(s, groupId, node, { mode: 'end', actor: 'reconcile' }); return endOf(groupId); };
  const group = (over: Partial<DistributionGroupRow> = {}): DistributionGroupRow => ({
    id: `dg-${randomUUID()}`, name: node, ownerKind: 'account', ownerRef: alice, singleNode: node, createdAt: AT, updatedAt: AT, createdBy: alice, ...over,
  });
  const member = (groupId: string, nodeId = node) => ({ groupId, nodeId, nodeKey: 'k1'.repeat(22), nodeUrl: null, addedAt: AT, addedBy: alice });
  const dist = (groupId: string, packageGroupId: string) => ({ groupId, packageGroupId, updatesUntil: UNTIL, channel: 'stable' as const, terms: null, since: AT, updatedAt: AT });
  return { alice, node, shop, A, B, peers, caller, sell, endOf, reconciled, group, member, dist };
}

/** Hold the delete of a group, whichever of the two storage methods the service calls. */
function holdGroupDelete(s: TestStorage) {
  const held = [holdFirst(s, 'deleteDistributionGroup'), holdFirst(s, 'deleteDistributionGroupIfEmpty')];
  return { began: Promise.race(held.map(h => h.began)), release: () => held.forEach(h => h.release()), restore: () => held.forEach(h => h.restore()) };
}

function holdOpen(s: TestStorage, step: () => Promise<unknown>): { began: Promise<void>; release: () => void; done: Promise<void> } {
  let started!: () => void;
  let release!: () => void;
  const began = new Promise<void>(r => { started = r; });
  const released = new Promise<void>(r => { release = r; });
  const done = s.transaction(async () => { await step(); started(); await released; });
  return { began, release, done };
}

describe.each(names)('a one-member group at the same moment: %s', which => {
  it('a package sold while the seller ends the last other one keeps its updates', async () => {
    const s = storageOf(which);
    const x = setting(s);
    expect((await x.sell(x.A)).ok).toBe(true);
    const held = holdGroupDelete(s);
    const revoking = revokeEntitlement(s, x.caller, x.A, x.node, x.shop);
    await held.began;
    expect((await x.sell(x.B)).ok).toBe(true);
    held.release();
    expect((await revoking).ok).toBe(true);
    held.restore();
    expect(await x.endOf(x.A)).toBeUndefined();
    expect(await x.reconciled(x.B)).toBe(UNTIL);
  }, 30_000);

  it('a sale that found the group just before it was deleted makes one again', async () => {
    const s = storageOf(which);
    const x = setting(s);
    expect((await x.sell(x.A)).ok).toBe(true);
    const held = holdFirst(s, 'putDistributionPackage'); // the sale has its group and has not written yet
    const selling = x.sell(x.B);
    await held.began;
    expect((await revokeEntitlement(s, x.caller, x.A, x.node, x.shop)).ok).toBe(true);
    held.release();
    expect(await selling).toMatchObject({ ok: true, entitlement: { updatesUntil: UNTIL, soldBy: x.shop } });
    held.restore();
    expect(await x.reconciled(x.B)).toBe(UNTIL);
    expect((await s.listDistributionGroups({ ownerKind: 'seller', ownerRef: x.shop })).length).toBe(1);
  }, 30_000);

  it('a sale whose member was removed beside it is written, not failed', async () => {
    const s = storageOf(which);
    const x = setting(s);
    expect((await x.sell(x.A)).ok).toBe(true);
    const g = (await s.findSingleNodeGroup('seller', x.shop, x.node))!;
    const held = holdFirst(s, 'putDistributionPackage', 'after'); // written, and the grant not computed yet
    const selling = x.sell(x.B);
    await held.began;
    expect((await removeMember(s, OPERATOR, g.id, x.node)).ok).toBe(true);
    held.release();
    expect((await selling).ok).toBe(true);
    held.restore();
    expect(await x.reconciled(x.B)).toBe(UNTIL);
  }, 30_000);

  it('an AIMEAT added while the group\'s only one is removed keeps the group', async () => {
    const s = storageOf(which);
    const x = setting(s);
    const g = x.group();
    await s.insertDistributionGroup(g);
    await s.putDistributionMember(x.member(g.id));
    await s.putDistributionPackage(x.dist(g.id, x.A));
    const other = `aimeat-other-${x.node.slice(-8)}`;
    x.peers.set(other, { nodeId: other, url: 'https://other.example', publicKey: 'k2'.repeat(22), status: 'active' } as unknown as PeerInfo);
    const held = holdGroupDelete(s);
    const removing = removeMember(s, x.caller, g.id, x.node);
    await held.began;
    expect((await addMember({ storage: s, peers: x.peers }, x.caller, g.id, { node_id: other })).ok).toBe(true);
    held.release();
    expect((await removing).ok).toBe(true);
    held.restore();
    expect((await s.listDistributionMembers(g.id)).map(m => m.nodeId)).toEqual([other]);
    expect((await s.getDistributionGroup(g.id))?.id).toBe(g.id);
  }, 30_000);

  it('the start step that takes a grant back leaves a group that got another package', async () => {
    // The step goes through every grant of the database, so it runs on this file's own SQLite only; the
    // storage tests below prove the delete on PostgreSQL.
    if (which !== 'sqlite') return;
    const s = storageOf(which);
    const x = setting(s);
    // A grant whose terms no group can give (a note of a seller the row does not name) is taken back.
    await writeGrant<PackageEntitlement>(s, x.A, x.node, { nodeId: x.node, updatesUntil: UNTIL, nodeKey: 'k1'.repeat(22), terms: { broken: true } as never, grantedAt: AT, grantedBy: x.alice, updatedAt: AT });
    const held = holdGroupDelete(s);
    const moving = migrateGrantsToGroups(s, { nodeId: 'repo-node' });
    await held.began;
    const g = (await s.findSingleNodeGroup('account', x.alice, x.node))!;
    await s.putDistributionPackage(x.dist(g.id, x.B));
    held.release();
    expect((await moving).left.map(l => l.groupId)).toContain(x.A);
    held.restore();
    expect((await s.listDistributionPackages([g.id])).map(d => d.packageGroupId)).toEqual([x.B]);
    expect((await s.getDistributionGroup(g.id))?.id).toBe(g.id);
  }, 60_000);

  it.each([['packages', 'a package'], ['members', 'a member']] as const)('storage: a group that is empty of %s is deleted, and one that gets %s beside the delete stays', async (of, _what) => {
    const s = storageOf(which);
    const x = setting(s);
    const add = (groupId: string) => (of === 'packages' ? s.putDistributionPackage(x.dist(groupId, x.A)) : s.putDistributionMember(x.member(groupId)));
    const [empty, filled, beside] = [x.group(), x.group(), x.group()];
    for (const g of [empty, filled, beside]) await s.insertDistributionGroup(g);
    expect(await s.deleteDistributionGroupIfEmpty(empty.id, of)).toBe(true);
    expect(await s.deleteDistributionGroupIfEmpty(empty.id, of)).toBe(false);
    expect(await add(filled.id)).toBe(true);
    expect(await s.deleteDistributionGroupIfEmpty(filled.id, of)).toBe(false);
    const adding = holdOpen(s, () => add(beside.id));
    await adding.began;
    const deleting = s.deleteDistributionGroupIfEmpty(beside.id, of);
    await settledOrWaiting(deleting);
    adding.release();
    await adding.done;
    expect(await deleting).toBe(false);
    expect(await s.getDistributionGroup(beside.id)).not.toBeNull();
  }, 30_000);

  it('storage: nothing is added to a group that is gone or goes at that moment, and the delete leaves no row', async () => {
    const s = storageOf(which);
    const x = setting(s);
    const [gone, going, leaving] = [x.group(), x.group(), x.group()];
    for (const g of [gone, going, leaving]) await s.insertDistributionGroup(g);
    await s.deleteDistributionGroup(gone.id);
    expect(await s.putDistributionPackage(x.dist(gone.id, x.A))).toBe(false);
    expect(await s.putDistributionMember(x.member(gone.id))).toBe(false);
    const deleting = holdOpen(s, () => s.deleteDistributionGroup(going.id));
    await deleting.began;
    const late = Promise.all([s.putDistributionPackage(x.dist(going.id, x.A)), s.putDistributionMember(x.member(going.id))]);
    await settledOrWaiting(late);
    deleting.release();
    await deleting.done;
    expect(await late).toEqual([false, false]);
    // The other order: the add is open when the whole group is deleted, and its row goes with the group.
    const adding = holdOpen(s, () => s.putDistributionPackage(x.dist(leaving.id, x.A)));
    await adding.began;
    const removing = s.deleteDistributionGroup(leaving.id);
    await settledOrWaiting(removing);
    adding.release();
    await adding.done;
    expect(await removing).toBe(true);
    const ids = [gone.id, going.id, leaving.id];
    expect(await s.listDistributionPackages(ids)).toEqual([]);
    for (const id of ids) expect(await s.listDistributionMembers(id)).toEqual([]);
  }, 30_000);

  it('a package distributed to a group that is deleted at that moment is refused as a group that is not there', async () => {
    const s = storageOf(which);
    const x = setting(s);
    const g = x.group({ singleNode: null });
    await s.insertDistributionGroup(g);
    const held = holdFirst(s, 'putDistributionPackage');
    const giving = distributePackage(s, x.caller, g.id, { package_group_id: x.A });
    await held.began;
    await s.deleteDistributionGroup(g.id);
    held.release();
    expect(await giving).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    held.restore();
    const g2 = x.group({ singleNode: null });
    await s.insertDistributionGroup(g2);
    const heldMember = holdFirst(s, 'putDistributionMember');
    const adding = addMember({ storage: s, peers: x.peers }, x.caller, g2.id, { node_id: x.node });
    await heldMember.began;
    await s.deleteDistributionGroup(g2.id);
    heldMember.release();
    expect(await adding).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    heldMember.restore();
    expect(await s.listDistributionMembershipsOfNode(x.node)).toEqual([]);
  }, 30_000);

  it('a key rebind leaves an AIMEAT that was removed meanwhile out of the group, and moves the key of the others', async () => {
    const s = storageOf(which);
    const x = setting(s);
    const { publicKey } = await generateKeyPair();
    const ids: string[] = [];
    for (const name of ['a', 'b']) {
      const g = x.group({ id: `dg-${name}-${randomUUID()}`, singleNode: null });
      ids.push(g.id);
      await s.insertDistributionGroup(g);
      await s.putDistributionMember(x.member(g.id));
      await s.putDistributionPackage(x.dist(g.id, x.A));
    }
    await applyGrant(s, x.A, x.node, { mode: 'end', actor: x.alice });
    const held = holdFirst(s, 'getDistributionGroup', 'after', a => a[0] === ids[0]);
    const rebinding = rebindNodeGrants({ storage: s, peers: x.peers, timeoutMs: 100, thisNodeId: 'aimeat-repo-001' }, x.caller, { nodeId: x.node, publicKey });
    await held.began;
    await s.deleteDistributionMember(ids[0], x.node);
    held.release();
    expect(await rebinding).toMatchObject({ ok: true, data: { rebound: [x.A] } });
    held.restore();
    expect((await s.listDistributionMembershipsOfNode(x.node)).map(m => [m.groupId, m.nodeKey])).toEqual([[ids[1], publicKey]]);
  }, 30_000);
});
