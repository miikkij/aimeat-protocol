/**
 * @file test/unit/storage-conformance-distribution.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT groups on a package repository (types/package-distribution.ts), on both
 *   providers: a group, its members and packages written and read back in one order, the one-member
 *   group found by owner and node, a key moved, a distribution replaced, the version served recorded,
 *   and a group deleted with its rows. Each case runs on every configured provider and, where both
 *   run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-distribution.test.ts
 * @version-history
 *   2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-distribution-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-distribution] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

/** Run `fn` on every provider and return the results keyed by provider name. */
async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

/** Where both providers ran, they must agree. */
function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

const AT = '2026-12-04T10:00:00.000Z';

describe('AIMEAT groups on both providers', () => {
  it('writes a group with its members and packages, reads them back in order, and deletes them together', async () => {
    const r = await onEach(async (s, p) => {
      const gid = `dg-${p}-a`;
      const strip = (v: string) => v.split(p).join('');
      await s.insertDistributionGroup({ id: gid, name: 'Pilots', ownerKind: 'account', ownerRef: `alice${p}`, singleNode: null, createdAt: AT, updatedAt: AT, createdBy: `alice${p}` });
      await s.insertDistributionGroup({ id: `dg-${p}-b`, name: 'Alpha', ownerKind: 'account', ownerRef: `alice${p}`, singleNode: null, createdAt: AT, updatedAt: AT, createdBy: `alice${p}` });
      await s.insertDistributionGroup({ id: `dg-${p}-s`, name: `node-2-${p}`, ownerKind: 'seller', ownerRef: `shop${p}`, singleNode: `node-2-${p}`, createdAt: AT, updatedAt: AT, createdBy: `shop${p}` });
      for (const n of ['node-2', 'node-1']) await s.putDistributionMember({ groupId: gid, nodeId: `${n}-${p}`, nodeKey: `key-${n}`, nodeUrl: null, addedAt: AT, addedBy: `alice${p}` });
      await s.putDistributionMember({ groupId: `dg-${p}-s`, nodeId: `node-2-${p}`, nodeKey: null, nodeUrl: 'https://n2.example', addedAt: AT, addedBy: `shop${p}` });
      await s.putDistributionPackage({ groupId: gid, packageGroupId: `kit::${p}`, updatesUntil: null, channel: 'stable', terms: null, since: AT, updatedAt: AT });
      await s.putDistributionPackage({ groupId: `dg-${p}-s`, packageGroupId: `kit::${p}`, updatesUntil: '2027-01-01T00:00:00.000Z', channel: 'beta', terms: { offerTermsId: 't1', acceptedAt: AT }, since: AT, updatedAt: AT });
      // A second put replaces the first, keeping `since`.
      await s.putDistributionPackage({ groupId: gid, packageGroupId: `kit::${p}`, updatesUntil: '2028-01-01T00:00:00.000Z', channel: 'stable', terms: null, since: '2099-01-01T00:00:00.000Z', updatedAt: AT });
      const mine = (await s.listDistributionGroups({ ownerKind: 'account', ownerRef: `alice${p}` })).map(g => g.name);
      const single = await s.findSingleNodeGroup('seller', `shop${p}`, `node-2-${p}`);
      const members = (await s.listDistributionMembers(gid)).map(m => `${strip(m.nodeId)}|${m.nodeKey}`);
      const ofNode = (await s.listDistributionMembershipsOfNode(`node-2-${p}`)).map(m => `${strip(m.groupId)}|${m.nodeKey}|${m.nodeUrl}`);
      const dists = (await s.listDistributionPackages([gid, `dg-${p}-s`])).map(d => `${strip(d.groupId)}|${d.updatesUntil}|${d.channel}|${d.since}|${JSON.stringify(d.terms)}`);
      const ofPackage = (await s.listDistributionPackagesOfPackage(`kit::${p}`, { limit: 1 })).map(d => strip(d.groupId));
      const byId = (await s.getDistributionGroups([gid, `dg-${p}-s`, 'none'])).map(g => strip(g.id)).sort();
      const renamed = await s.updateDistributionGroup(gid, { name: 'Pilots 2', singleNode: null, updatedAt: AT });
      const deleted = await s.deleteDistributionGroup(gid);
      const after = { group: await s.getDistributionGroup(gid), members: await s.listDistributionMembers(gid), dists: await s.listDistributionPackages([gid]) };
      return { mine, single: single ? strip(single.id) : null, members, ofNode, dists, ofPackage, byId, renamed, deleted, after, missing: await s.deleteDistributionGroup(gid) };
    });
    const v = same(r);
    expect(v.mine).toEqual(['Alpha', 'Pilots']);
    expect(v.single).toBe('dg--s');
    expect(v.members).toEqual(['node-1-|key-node-1', 'node-2-|key-node-2']);
    expect(v.ofNode).toEqual(['dg--a|key-node-2|null', 'dg--s|null|https://n2.example']);
    expect(v.dists).toEqual([
      `dg--a|2028-01-01T00:00:00.000Z|stable|${AT}|null`,
      `dg--s|2027-01-01T00:00:00.000Z|beta|${AT}|{"offerTermsId":"t1","acceptedAt":"${AT}"}`,
    ]);
    expect(v.ofPackage).toEqual(['dg--a']);
    expect(v.byId).toEqual(['dg--a', 'dg--s']);
    expect(v).toMatchObject({ renamed: true, deleted: true, missing: false, after: { group: null, members: [], dists: [] } });
  });

  it('moves member keys only from the key named, and records the version served once per node and package', async () => {
    const r = await onEach(async (s, p) => {
      for (const g of ['k1', 'k2']) {
        await s.insertDistributionGroup({ id: `dg-${p}-${g}`, name: g, ownerKind: 'account', ownerRef: `bob${p}`, singleNode: null, createdAt: AT, updatedAt: AT, createdBy: `bob${p}` });
      }
      await s.putDistributionMember({ groupId: `dg-${p}-k1`, nodeId: `n-${p}`, nodeKey: 'old', nodeUrl: null, addedAt: AT, addedBy: 'bob' });
      await s.putDistributionMember({ groupId: `dg-${p}-k2`, nodeId: `n-${p}`, nodeKey: 'other', nodeUrl: null, addedAt: AT, addedBy: 'bob' });
      const moved = await s.setDistributionMemberKeys(`n-${p}`, 'old', 'new');
      const none = await s.setDistributionMemberKeys(`n-${p}`, 'old', 'newer', [`dg-${p}-k2`]);
      const keys = (await s.listDistributionMembershipsOfNode(`n-${p}`)).map(m => m.nodeKey);
      await s.recordPackageServed({ nodeId: `n-${p}`, packageGroupId: 'kit::x', version: 'v1', servedAt: AT });
      await s.recordPackageServed({ nodeId: `n-${p}`, packageGroupId: 'kit::x', version: 'v2', servedAt: '2026-12-05T00:00:00.000Z' });
      const served = (await s.listPackageServed([`n-${p}`, 'nobody'])).map(x => `${x.packageGroupId}|${x.version}|${x.servedAt}`);
      return { moved, none, keys, served, empty: await s.listPackageServed([]) };
    });
    expect(same(r)).toEqual({ moved: 1, none: 0, keys: ['new', 'other'], served: ['kit::x|v2|2026-12-05T00:00:00.000Z'], empty: [] });
  });
});
