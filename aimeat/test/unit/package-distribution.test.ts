/**
 * @file test/unit/package-distribution.test.ts
 * @description AIMEAT groups on a package repository (services/packages/distribution/): the grant one
 *   AIMEAT gets is computed from its groups, a removal ends the updates and keeps the key, the group's
 *   owner alone changes it, and the start step moves an older grant into a one-member group without
 *   changing what the node is served. On a real in-memory SQLite store.
 * @version-history
 *   2026-12-25 — Another account's group and private package answer as missing ones (404).
 *   v1.0.1 — 2026-12-25 — The setup makes the account of who creates a group; no assertion changed.
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord, DistributionGroupRow, DistributionMemberRow, DistributionPackageRow } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { PackageEntitlement } from '../../src/services/packages/sale/package-entitlements.js';
import { readEntitlements, grantEntitlement, revokeEntitlement, repositoryListing } from '../../src/services/packages/sale/package-entitlements.js';
import { readGrants, writeGrant } from '../../src/services/package-grants/package-grant-shards.js';
import { mergeDistributions, reconcileAllGrants } from '../../src/services/packages/distribution/distribution-grants.js';
import {
  createGroup, addMember, removeMember, distributePackage, stopPackage, deleteGroup, renameGroup, getGroup, listGroups,
} from '../../src/services/packages/distribution/distribution-groups.js';
import { migrateGrantsToGroups } from '../../src/services/packages/distribution/distribution-migration.js';
import { moveGrantKeys } from '../../src/services/packages/sale/package-grant-keys.js';

const G = 'kit::alice';
const N1 = 'aimeat-customer-001';
const N2 = 'aimeat-customer-002';
const K1 = 'k1'.repeat(22);
const K2 = 'k2'.repeat(22);
const ALICE = { owner: 'alice', isOperator: false };
const BOB = { owner: 'bob', isOperator: false };

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

/** A repository store: real tables and records, and one private version of G by alice. */
function repo(): Storage {
  const s = new SqliteStorage(':memory:');
  stores.push(s);
  (s as unknown as { listVersions: Storage['listVersions'] }).listVersions = (async (groupId: string) => {
    if (groupId !== G) return { versions: [], total: 0 };
    const v = { packageGroupId: G, version: '1.0.0', status: 'published', visibility: 'private', author: 'alice', createdAt: '2026-01-01T00:00:00.000Z', name: 'Kit', description: '', category: 'utility', components: [] };
    return { versions: [v as unknown as PackageRecord], total: 1 };
  }) as Storage['listVersions'];
  return s as unknown as Storage;
}

const peers = new Map<string, PeerInfo>([
  [N1, { nodeId: N1, url: 'https://n1.example', publicKey: K1, status: 'active' } as unknown as PeerInfo],
  [N2, { nodeId: N2, url: 'https://n2.example', publicKey: K2, status: 'active' } as unknown as PeerInfo],
]);
const deps = (storage: Storage) => ({ storage, peers, repository: true });

async function grantOf(s: Storage, node: string): Promise<PackageEntitlement | undefined> {
  return (await readGrants<PackageEntitlement>(s, G)).find(g => g.nodeId === node);
}

async function groupWith(s: Storage, nodes: string[], until: string | null = null): Promise<string> {
  await standingAccount(s, 'alice');
  const made = await createGroup(s, ALICE, { name: 'Pilots' });
  if (!made.ok) throw new Error(made.message);
  for (const n of nodes) {
    const added = await addMember(deps(s), ALICE, made.data.group.id, { node_id: n });
    if (!added.ok) throw new Error(added.message);
  }
  const d = await distributePackage(s, ALICE, made.data.group.id, { package_group_id: G, updates_until: until });
  if (!d.ok) throw new Error(d.message);
  return made.data.group.id;
}

const row = (o: { kind?: 'account' | 'seller'; ref?: string; until: string | null; channel?: 'stable' | 'beta'; key?: string | null; id: string }) => ({
  group: { id: o.id, name: o.id, ownerKind: o.kind ?? 'account', ownerRef: o.ref ?? 'alice', singleNode: null, createdAt: 'x', updatedAt: 'x', createdBy: 'alice' } as DistributionGroupRow,
  member: { groupId: o.id, nodeId: N1, nodeKey: o.key ?? null, nodeUrl: null, addedAt: 'x', addedBy: 'alice' } as DistributionMemberRow,
  dist: { groupId: o.id, packageGroupId: G, updatesUntil: o.until, channel: o.channel ?? 'stable', terms: null, since: '2026-01-01', updatedAt: 'x' } as DistributionPackageRow,
});

describe('the merge: one AIMEAT gets each package once', () => {
  it('takes the latest end of its groups, and null (updates continue) over any date', () => {
    expect(mergeDistributions([row({ id: 'a', until: '2027-01-01T00:00:00.000Z' }), row({ id: 'b', until: '2027-06-01T00:00:00.000Z' })])?.updatesUntil).toBe('2027-06-01T00:00:00.000Z');
    expect(mergeDistributions([row({ id: 'a', until: '2027-01-01T00:00:00.000Z' }), row({ id: 'b', until: null })])?.updatesUntil).toBeNull();
  });
  it('takes the channel of the group that gives the end, and names a seller\'s group as the seller', () => {
    const m = mergeDistributions([row({ id: 'a', until: '2027-01-01T00:00:00.000Z', channel: 'beta' }), row({ id: 'b', kind: 'seller', ref: 'shop-node', until: '2027-06-01T00:00:00.000Z' })]);
    expect(m).toMatchObject({ channel: 'stable', soldBy: 'shop-node' });
  });
  it('gives nothing without a group', () => {
    expect(mergeDistributions([])).toBeNull();
  });
});

describe('a group decides what its AIMEATs get', () => {
  it('adding an AIMEAT gives it the group\'s package at once, bound to its key', async () => {
    const s = repo();
    await groupWith(s, [N1]);
    expect(await grantOf(s, N1)).toMatchObject({ nodeId: N1, updatesUntil: null, nodeKey: K1, fromGroups: true });
  });

  it('removing an AIMEAT ends its updates now, keeps its key and leaves the others', async () => {
    const s = repo();
    const id = await groupWith(s, [N1, N2]);
    const before = Date.now();
    const out = await removeMember(s, ALICE, id, N1);
    expect(out.ok).toBe(true);
    const g1 = await grantOf(s, N1);
    expect(g1?.updatesUntil && Date.parse(g1.updatesUntil)).toBeGreaterThanOrEqual(before - 1000);
    expect(g1?.nodeKey).toBe(K1);
    expect((await grantOf(s, N2))?.updatesUntil).toBeNull();
  });

  it('an AIMEAT in two groups keeps the package while one still gives it, with the later end', async () => {
    const s = repo();
    const a = await groupWith(s, [N1], '2027-01-01T00:00:00.000Z');
    const b = await groupWith(s, [N1], '2028-01-01T00:00:00.000Z');
    expect((await grantOf(s, N1))?.updatesUntil).toBe('2028-01-01T00:00:00.000Z');
    expect((await stopPackage(s, ALICE, b, G)).ok).toBe(true);
    expect((await grantOf(s, N1))?.updatesUntil).toBe('2027-01-01T00:00:00.000Z');
    expect((await deleteGroup(s, ALICE, a)).ok).toBe(true);
    const ended = await grantOf(s, N1);
    expect(ended && Date.parse(ended.updatesUntil!) <= Date.now()).toBe(true);
  });

  it('another account cannot change the group or distribute a package that is not theirs', async () => {
    const s = repo();
    const id = await groupWith(s, [N1]);
    expect(await renameGroup(s, BOB, id, { name: 'Mine' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await addMember(deps(s), BOB, id, { node_id: N2 })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await removeMember(s, BOB, id, N1)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await getGroup(s, BOB, id)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    await standingAccount(s, 'bob');
    const bobs = await createGroup(s, BOB, { name: 'Bob' });
    if (!bobs.ok) throw new Error('create');
    expect(await distributePackage(s, BOB, bobs.data.group.id, { package_group_id: G })).toMatchObject({ ok: false, status: 404 });
    const listed = await listGroups(s, BOB);
    expect(listed.ok && listed.data.groups.map(g => g.id)).toEqual([bobs.data.group.id]);
  });

  it('an AIMEAT that is not a peer and names no key is refused, and nothing is written', async () => {
    const s = repo();
    await standingAccount(s, 'alice');
    const made = await createGroup(s, ALICE, { name: 'P' });
    if (!made.ok) throw new Error('create');
    expect(await addMember(deps(s), ALICE, made.data.group.id, { node_id: 'aimeat-stranger-009' })).toMatchObject({ ok: false, code: 'NODE_KEY_REQUIRED' });
    expect(await s.listDistributionMembers(made.data.group.id)).toEqual([]);
  });

  it('the signed listing names no group and no other AIMEAT, and says how the node holds it', async () => {
    const s = repo();
    await groupWith(s, [N1, N2]);
    const rows = await repositoryListing(s, N1, { includePublic: false, nodeKey: K1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ group_id: G, visibility: 'private', source: 'distributed', updates_until: null });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(N2);
    expect(text).not.toContain('Pilots');
    expect(text).not.toContain('dg-');
  });

  it('a key rotation moves the member key with the grant, so a later package binds to the new key', async () => {
    const s = repo();
    const id = await groupWith(s, [N1]);
    await moveGrantKeys(s, N1, K1, K2);
    expect((await grantOf(s, N1))?.nodeKey).toBe(K2);
    expect((await s.listDistributionMembers(id))[0].nodeKey).toBe(K2);
    await reconcileAllGrants(s);
    expect((await grantOf(s, N1))?.nodeKey).toBe(K2);
  });
});

describe('the older grant API writes one-member groups', () => {
  it('a grant makes the caller\'s one-member group, and a revoke removes it and the grant', async () => {
    const s = repo();
    const g = await grantEntitlement(s, ALICE, { groupId: G, nodeId: N1, updatesUntil: '2027-03-01T00:00:00.000Z' }, peers);
    expect(g.ok).toBe(true);
    const groups = await s.listDistributionGroups({ ownerKind: 'account', ownerRef: 'alice' });
    expect(groups).toHaveLength(1);
    expect(groups[0].singleNode).toBe(N1);
    expect((await revokeEntitlement(s, ALICE, G, N1)).ok).toBe(true);
    expect(await readEntitlements(s, G)).toEqual([]);
    expect(await s.listDistributionGroups({ ownerKind: 'account', ownerRef: 'alice' })).toEqual([]);
  });

  it('a revoke a group of several AIMEATs would undo is refused before anything is written', async () => {
    const s = repo();
    await groupWith(s, [N1, N2]);
    expect(await revokeEntitlement(s, ALICE, G, N1)).toMatchObject({ ok: false, code: 'IN_AIMEAT_GROUP' });
    expect((await grantOf(s, N1))?.updatesUntil).toBeNull();
  });

  it('a seller\'s sale is the seller\'s group, and the listing says the node bought it', async () => {
    const s = repo();
    const g = await grantEntitlement(s, ALICE, { groupId: G, nodeId: N1, updatesUntil: '2027-03-01T00:00:00.000Z' }, peers, { seller: 'shop-node' });
    expect(g.ok && g.entitlement.soldBy).toBe('shop-node');
    expect(await s.findSingleNodeGroup('seller', 'shop-node', N1)).not.toBeNull();
    const rows = await repositoryListing(s, N1, { includePublic: false, nodeKey: K1 });
    expect(rows[0].source).toBe('bought');
  });
});

describe('the start step moves an older grant into a group', () => {
  it('changes nothing the node is served, and runs again safely', async () => {
    const s = repo();
    const old: PackageEntitlement = {
      nodeId: N1, updatesUntil: '2027-05-01T00:00:00.000Z', channel: 'beta', note: 'order 7', soldBy: 'shop-node', nodeKey: K1,
      keyBoundAt: '2026-11-28T00:00:00.000Z', keyBoundVia: 'migration', grantedAt: '2026-10-01T00:00:00.000Z', grantedBy: 'alice', updatedAt: '2026-10-01T00:00:00.000Z',
    };
    await writeGrant<PackageEntitlement>(s, G, N1, old);
    const first = await migrateGrantsToGroups(s, { nodeId: 'repo-node' });
    expect(first).toMatchObject({ moved: 1, left: [] });
    const after = await grantOf(s, N1);
    expect(after).toMatchObject({ ...old, fromGroups: true });
    expect(await s.findSingleNodeGroup('seller', 'shop-node', N1)).not.toBeNull();
    expect((await migrateGrantsToGroups(s, { nodeId: 'repo-node' })).moved).toBe(0);
    await reconcileAllGrants(s);
    expect(await grantOf(s, N1)).toMatchObject({ ...old, fromGroups: true });
  });
});
