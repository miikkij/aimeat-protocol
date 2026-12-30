/**
 * @file src/storage/providers/postgres-kysely/methods/package-distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PackageDistributionRepository on PostgreSQL (AIMEAT groups on a package repository;
 *   migration 0143). Mirrors the SQLite methods of the same file name. JSON is TEXT, read and written
 *   whole, so both backends store the same bytes.
 * @structure packageDistributionMethods · toGroup · toMember · toPackage · listLimit · holdGroup · removeGroup
 * @usage Object.assign(PostgresKyselyStorage.prototype, packageDistributionMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-25 — deleteDistributionGroupIfEmpty; a package or a member is not added to a group that is
 *     gone, and a delete takes what was added beside it (security review portion 60, F-e980852a78).
 *   v1.0.0 — 2026-12-04 — Initial
 */
import { jsonText } from '../json-text.js';
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { logger } from '../../../../utils/logger.js';
import type {
  DistributionGroupRow, DistributionMemberRow, DistributionPackageRow, DistributionOwnerKind, PackageServedRow,
} from '../../../types/package-distribution.js';

/** Only `db` and `transaction` are used here (no import of ../index.js: an import cycle). */
type Db = { db: Kysely<DB>; transaction<T>(fn: () => Promise<T>): Promise<T> };
type Row = Record<string, unknown>;

function toGroup(r: Row): DistributionGroupRow {
  return {
    id: r.id as string, name: r.name as string, ownerKind: r.ownerKind as DistributionOwnerKind, ownerRef: r.ownerRef as string,
    singleNode: (r.singleNode as string | null) ?? null, createdAt: r.createdAt as string, updatedAt: r.updatedAt as string,
    createdBy: r.createdBy as string,
  };
}

function toMember(r: Row): DistributionMemberRow {
  return {
    groupId: r.groupId as string, nodeId: r.nodeId as string, nodeKey: (r.nodeKey as string | null) ?? null,
    nodeUrl: (r.nodeUrl as string | null) ?? null, addedAt: r.addedAt as string, addedBy: r.addedBy as string,
  };
}

function parseTerms(v: unknown): Record<string, unknown> | null {
  if (typeof v !== 'string' || !v) return null;
  try {
    const o = JSON.parse(v) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, unknown> : null;
  } catch (err) {
    // A malformed column reads as no terms (the terms are a record of the sale, nothing is decided on
    // them), and the fault is logged.
    logger.warn('package-distribution: the terms column did not parse', { error: String(err) });
    return null;
  }
}

function toPackage(r: Row): DistributionPackageRow {
  return {
    groupId: r.groupId as string, packageGroupId: r.packageGroupId as string, updatesUntil: (r.updatesUntil as string | null) ?? null,
    channel: r.channel === 'beta' ? 'beta' : 'stable', terms: parseTerms(r.terms), since: r.since as string, updatedAt: r.updatedAt as string,
  };
}

function listLimit(limit: unknown): number {
  const n = Math.floor(Number(limit ?? 500));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 500;
}

/** Whether the group is there, held until the open transaction ends, so no delete of it goes by meanwhile. */
async function holdGroup(db: Kysely<DB>, groupId: string): Promise<boolean> {
  return !!(await db.selectFrom('PackageDistributionGroup').select('id').where('id', '=', groupId).forKeyShare().executeTakeFirst());
}

/** The group first: its delete waits for whoever holds it, and the next two statements see what they added. */
async function removeGroup(db: Kysely<DB>, id: string): Promise<boolean> {
  const res = await db.deleteFrom('PackageDistributionGroup').where('id', '=', id).executeTakeFirst();
  await db.deleteFrom('PackageDistributionMember').where('groupId', '=', id).execute();
  await db.deleteFrom('PackageDistributionPackage').where('groupId', '=', id).execute();
  return Number(res.numDeletedRows) > 0;
}

export const packageDistributionMethods = {
  async insertDistributionGroup(this: Db, row: DistributionGroupRow): Promise<void> {
    await this.db.insertInto('PackageDistributionGroup').values({
      id: row.id, name: row.name, ownerKind: row.ownerKind, ownerRef: row.ownerRef, singleNode: row.singleNode,
      createdAt: row.createdAt, updatedAt: row.updatedAt, createdBy: row.createdBy,
    }).execute();
  },

  async getDistributionGroup(this: Db, id: string): Promise<DistributionGroupRow | null> {
    const r = await this.db.selectFrom('PackageDistributionGroup').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toGroup(r as unknown as Row) : null;
  },

  async findSingleNodeGroup(this: Db, ownerKind: DistributionOwnerKind, ownerRef: string, nodeId: string): Promise<DistributionGroupRow | null> {
    const r = await this.db.selectFrom('PackageDistributionGroup').selectAll()
      .where('ownerKind', '=', ownerKind).where('ownerRef', '=', ownerRef).where('singleNode', '=', nodeId)
      .orderBy('createdAt', 'asc').orderBy('id', 'asc').limit(1).executeTakeFirst();
    return r ? toGroup(r as unknown as Row) : null;
  },

  async listDistributionGroups(this: Db, opts?: { ownerKind?: DistributionOwnerKind; ownerRef?: string; limit?: number; offset?: number }): Promise<DistributionGroupRow[]> {
    let q = this.db.selectFrom('PackageDistributionGroup').selectAll();
    if (opts?.ownerKind) q = q.where('ownerKind', '=', opts.ownerKind);
    if (opts?.ownerRef !== undefined) q = q.where('ownerRef', '=', opts.ownerRef);
    const rows = await q.orderBy('name', 'asc').orderBy('id', 'asc')
      .limit(listLimit(opts?.limit)).offset(Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0)).execute();
    return rows.map(r => toGroup(r as unknown as Row));
  },

  async getDistributionGroups(this: Db, ids: string[]): Promise<DistributionGroupRow[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = await this.db.selectFrom('PackageDistributionGroup').selectAll().where('id', 'in', unique).execute();
    return rows.map(r => toGroup(r as unknown as Row));
  },

  async updateDistributionGroup(this: Db, id: string, patch: { name?: string; singleNode?: string | null; updatedAt: string }): Promise<boolean> {
    const res = await this.db.updateTable('PackageDistributionGroup').set({
      updatedAt: patch.updatedAt,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.singleNode !== undefined ? { singleNode: patch.singleNode } : {}),
    }).where('id', '=', id).executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  },

  async deleteDistributionGroup(this: Db, id: string): Promise<boolean> {
    return this.transaction(() => removeGroup(this.db, id));
  },

  async deleteDistributionGroupIfEmpty(this: Db, id: string, of: 'packages' | 'members'): Promise<boolean> {
    return this.transaction(async () => {
      // The group is locked before the question, so a package or a member being added (holdGroup) is
      // waited for and seen, and one that comes after finds no group.
      const group = await this.db.selectFrom('PackageDistributionGroup').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!group) return false;
      const left = of === 'packages'
        ? await this.db.selectFrom('PackageDistributionPackage').select('groupId').where('groupId', '=', id).limit(1).executeTakeFirst()
        : await this.db.selectFrom('PackageDistributionMember').select('groupId').where('groupId', '=', id).limit(1).executeTakeFirst();
      return left ? false : removeGroup(this.db, id);
    });
  },

  async putDistributionMember(this: Db, row: DistributionMemberRow): Promise<boolean> {
    return this.transaction(async () => {
      if (!(await holdGroup(this.db, row.groupId))) return false;
      await this.db.insertInto('PackageDistributionMember').values({
        groupId: row.groupId, nodeId: row.nodeId, nodeKey: row.nodeKey, nodeUrl: row.nodeUrl, addedAt: row.addedAt, addedBy: row.addedBy,
      }).onConflict(oc => oc.columns(['groupId', 'nodeId']).doUpdateSet({ nodeKey: row.nodeKey, nodeUrl: row.nodeUrl })).execute();
      return true;
    });
  },

  async deleteDistributionMember(this: Db, groupId: string, nodeId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('PackageDistributionMember').where('groupId', '=', groupId).where('nodeId', '=', nodeId).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  },

  async listDistributionMembers(this: Db, groupId: string): Promise<DistributionMemberRow[]> {
    const rows = await this.db.selectFrom('PackageDistributionMember').selectAll().where('groupId', '=', groupId).orderBy('nodeId', 'asc').execute();
    return rows.map(r => toMember(r as unknown as Row));
  },

  async listDistributionMembershipsOfNode(this: Db, nodeId: string): Promise<DistributionMemberRow[]> {
    const rows = await this.db.selectFrom('PackageDistributionMember').selectAll().where('nodeId', '=', nodeId).orderBy('groupId', 'asc').execute();
    return rows.map(r => toMember(r as unknown as Row));
  },

  async setDistributionMemberKeys(this: Db, nodeId: string, fromKey: string | null, toKey: string, groupIds?: string[]): Promise<number> {
    if (groupIds && !groupIds.length) return 0;
    let q = this.db.updateTable('PackageDistributionMember').set({ nodeKey: toKey }).where('nodeId', '=', nodeId);
    q = fromKey === null ? q.where('nodeKey', 'is', null) : q.where('nodeKey', '=', fromKey);
    if (groupIds) q = q.where('groupId', 'in', [...new Set(groupIds)]);
    const res = await q.executeTakeFirst();
    return Number(res.numUpdatedRows);
  },

  async putDistributionPackage(this: Db, row: DistributionPackageRow): Promise<boolean> {
    const terms = row.terms ? jsonText(row.terms) : null;
    return this.transaction(async () => {
      if (!(await holdGroup(this.db, row.groupId))) return false;
      await this.db.insertInto('PackageDistributionPackage').values({
        groupId: row.groupId, packageGroupId: row.packageGroupId, updatesUntil: row.updatesUntil, channel: row.channel,
        terms, since: row.since, updatedAt: row.updatedAt,
      }).onConflict(oc => oc.columns(['groupId', 'packageGroupId']).doUpdateSet({
        updatesUntil: row.updatesUntil, channel: row.channel, terms, updatedAt: row.updatedAt,
      })).execute();
      return true;
    });
  },

  async deleteDistributionPackage(this: Db, groupId: string, packageGroupId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('PackageDistributionPackage').where('groupId', '=', groupId).where('packageGroupId', '=', packageGroupId).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  },

  async listDistributionPackages(this: Db, groupIds: string[]): Promise<DistributionPackageRow[]> {
    const unique = [...new Set(groupIds)];
    if (!unique.length) return [];
    const rows = await this.db.selectFrom('PackageDistributionPackage').selectAll().where('groupId', 'in', unique)
      .orderBy('groupId', 'asc').orderBy('packageGroupId', 'asc').execute();
    return rows.map(r => toPackage(r as unknown as Row));
  },

  async listDistributionPackagesOfPackage(this: Db, packageGroupId: string, opts?: { limit?: number; offset?: number }): Promise<DistributionPackageRow[]> {
    const rows = await this.db.selectFrom('PackageDistributionPackage').selectAll().where('packageGroupId', '=', packageGroupId)
      .orderBy('groupId', 'asc').limit(listLimit(opts?.limit)).offset(Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0)).execute();
    return rows.map(r => toPackage(r as unknown as Row));
  },

  async recordPackageServed(this: Db, row: PackageServedRow): Promise<void> {
    await this.db.insertInto('PackageServed').values({
      nodeId: row.nodeId, packageGroupId: row.packageGroupId, version: row.version, servedAt: row.servedAt,
    }).onConflict(oc => oc.columns(['nodeId', 'packageGroupId']).doUpdateSet({ version: row.version, servedAt: row.servedAt })).execute();
  },

  async listPackageServed(this: Db, nodeIds: string[]): Promise<PackageServedRow[]> {
    const unique = [...new Set(nodeIds)];
    if (!unique.length) return [];
    const rows = await this.db.selectFrom('PackageServed').selectAll().where('nodeId', 'in', unique)
      .orderBy('nodeId', 'asc').orderBy('packageGroupId', 'asc').execute();
    return rows.map(r => ({ nodeId: r.nodeId, packageGroupId: r.packageGroupId, version: r.version, servedAt: r.servedAt }));
  },
};
