/**
 * @file src/storage/providers/sqlite/methods/package-distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PackageDistributionRepository on SQLite (AIMEAT groups on a package repository;
 *   ../schema-package-distribution.ts). Mirrors ../../postgres-kysely/methods/package-distribution.ts.
 * @structure packageDistributionMethods · toGroup · toMember · toPackage · listLimit
 * @usage merged onto SqliteStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-25 — deleteDistributionGroupIfEmpty; a package or a member is not added to a group that is
 *     gone (security review portion 60, F-e980852a78).
 *   v1.0.1 — 2026-12-04 — inChunks takes its table and column as one closed type (ChunkTarget), and
 *     is listed in check-runtime-read-targets.ts, which refused it on main.
 *   v1.0.0 — 2026-12-04 — Initial
 */
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';
import type {
  DistributionGroupRow, DistributionMemberRow, DistributionPackageRow, DistributionOwnerKind, PackageServedRow,
} from '../../../types/package-distribution.js';

/** The one member these methods read off the provider (no import of ../index.js: an import cycle). */
type SqliteStorage = { db: Database.Database };
type Row = Record<string, unknown>;

/** Ids per IN list, under SQLite's default parameter limit. */
const CHUNK = 500;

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

/** The three reads inChunks serves: each table with the one column it is read by. */
type ChunkTarget =
  | { table: 'package_distribution_groups'; column: 'id' }
  | { table: 'package_distribution_packages'; column: 'groupId' }
  | { table: 'package_served'; column: 'nodeId' };

/** Rows of `table` whose `column` is one of `values`, one IN query per CHUNK. The table and column
 *  are a closed type (ChunkTarget), never input. */
function inChunks(db: Database.Database, { table, column }: ChunkTarget, values: string[]): Row[] {
  const unique = [...new Set(values)];
  const out: Row[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK);
    out.push(...db.prepare(`SELECT * FROM ${table} WHERE ${column} IN (${part.map(() => '?').join(', ')})`).all(...part) as Row[]);
  }
  return out;
}

export const packageDistributionMethods = {
  async insertDistributionGroup(this: SqliteStorage, row: DistributionGroupRow): Promise<void> {
    this.db.prepare(`INSERT INTO package_distribution_groups (id, name, ownerKind, ownerRef, singleNode, createdAt, updatedAt, createdBy)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, row.name, row.ownerKind, row.ownerRef, row.singleNode, row.createdAt, row.updatedAt, row.createdBy);
  },

  async getDistributionGroup(this: SqliteStorage, id: string): Promise<DistributionGroupRow | null> {
    const r = this.db.prepare('SELECT * FROM package_distribution_groups WHERE id = ?').get(id) as Row | undefined;
    return r ? toGroup(r) : null;
  },

  async findSingleNodeGroup(this: SqliteStorage, ownerKind: DistributionOwnerKind, ownerRef: string, nodeId: string): Promise<DistributionGroupRow | null> {
    const r = this.db.prepare('SELECT * FROM package_distribution_groups WHERE ownerKind = ? AND ownerRef = ? AND singleNode = ? ORDER BY createdAt ASC, id ASC LIMIT 1')
      .get(ownerKind, ownerRef, nodeId) as Row | undefined;
    return r ? toGroup(r) : null;
  },

  async listDistributionGroups(this: SqliteStorage, opts?: { ownerKind?: DistributionOwnerKind; ownerRef?: string; limit?: number; offset?: number }): Promise<DistributionGroupRow[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts?.ownerKind) { where.push('ownerKind = ?'); args.push(opts.ownerKind); }
    if (opts?.ownerRef !== undefined) { where.push('ownerRef = ?'); args.push(opts.ownerRef); }
    const offset = Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0);
    const rows = this.db.prepare(`SELECT * FROM package_distribution_groups ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY name ASC, id ASC LIMIT ? OFFSET ?`).all(...args, listLimit(opts?.limit), offset) as Row[];
    return rows.map(toGroup);
  },

  async getDistributionGroups(this: SqliteStorage, ids: string[]): Promise<DistributionGroupRow[]> {
    return inChunks(this.db, { table: 'package_distribution_groups', column: 'id' }, ids).map(toGroup);
  },

  async updateDistributionGroup(this: SqliteStorage, id: string, patch: { name?: string; singleNode?: string | null; updatedAt: string }): Promise<boolean> {
    const sets = ['updatedAt = ?'];
    const args: unknown[] = [patch.updatedAt];
    if (patch.name !== undefined) { sets.push('name = ?'); args.push(patch.name); }
    if (patch.singleNode !== undefined) { sets.push('singleNode = ?'); args.push(patch.singleNode); }
    const res = this.db.prepare(`UPDATE package_distribution_groups SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
    return res.changes > 0;
  },

  async deleteDistributionGroup(this: SqliteStorage, id: string): Promise<boolean> {
    const run = this.db.transaction((gid: string) => {
      this.db.prepare('DELETE FROM package_distribution_members WHERE groupId = ?').run(gid);
      this.db.prepare('DELETE FROM package_distribution_packages WHERE groupId = ?').run(gid);
      return this.db.prepare('DELETE FROM package_distribution_groups WHERE id = ?').run(gid).changes > 0;
    });
    return run(id);
  },

  async deleteDistributionGroupIfEmpty(this: SqliteStorage, id: string, of: 'packages' | 'members'): Promise<boolean> {
    const empty = of === 'packages'
      ? 'NOT EXISTS (SELECT 1 FROM package_distribution_packages WHERE groupId = @id)'
      : 'NOT EXISTS (SELECT 1 FROM package_distribution_members WHERE groupId = @id)';
    // The question is in the DELETE itself; the rows the group still has go after it.
    const run = this.db.transaction((): boolean => {
      if (!this.db.prepare(`DELETE FROM package_distribution_groups WHERE id = @id AND ${empty}`).run({ id }).changes) return false;
      this.db.prepare('DELETE FROM package_distribution_members WHERE groupId = ?').run(id);
      this.db.prepare('DELETE FROM package_distribution_packages WHERE groupId = ?').run(id);
      return true;
    });
    return run();
  },

  async putDistributionMember(this: SqliteStorage, row: DistributionMemberRow): Promise<boolean> {
    return this.db.prepare(`INSERT INTO package_distribution_members (groupId, nodeId, nodeKey, nodeUrl, addedAt, addedBy)
      SELECT @groupId, @nodeId, @nodeKey, @nodeUrl, @addedAt, @addedBy WHERE EXISTS (SELECT 1 FROM package_distribution_groups WHERE id = @groupId)
      ON CONFLICT (groupId, nodeId) DO UPDATE SET nodeKey = excluded.nodeKey, nodeUrl = excluded.nodeUrl`)
      .run({ groupId: row.groupId, nodeId: row.nodeId, nodeKey: row.nodeKey, nodeUrl: row.nodeUrl, addedAt: row.addedAt, addedBy: row.addedBy }).changes > 0;
  },

  async deleteDistributionMember(this: SqliteStorage, groupId: string, nodeId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM package_distribution_members WHERE groupId = ? AND nodeId = ?').run(groupId, nodeId).changes > 0;
  },

  async listDistributionMembers(this: SqliteStorage, groupId: string): Promise<DistributionMemberRow[]> {
    return (this.db.prepare('SELECT * FROM package_distribution_members WHERE groupId = ? ORDER BY nodeId ASC').all(groupId) as Row[]).map(toMember);
  },

  async listDistributionMembershipsOfNode(this: SqliteStorage, nodeId: string): Promise<DistributionMemberRow[]> {
    return (this.db.prepare('SELECT * FROM package_distribution_members WHERE nodeId = ? ORDER BY groupId ASC').all(nodeId) as Row[]).map(toMember);
  },

  async setDistributionMemberKeys(this: SqliteStorage, nodeId: string, fromKey: string | null, toKey: string, groupIds?: string[]): Promise<number> {
    const keyTest = fromKey === null ? 'nodeKey IS NULL' : 'nodeKey = ?';
    const keyArgs = fromKey === null ? [] : [fromKey];
    if (!groupIds) {
      return this.db.prepare(`UPDATE package_distribution_members SET nodeKey = ? WHERE nodeId = ? AND ${keyTest}`).run(toKey, nodeId, ...keyArgs).changes;
    }
    let changed = 0;
    const unique = [...new Set(groupIds)];
    for (let i = 0; i < unique.length; i += CHUNK) {
      const part = unique.slice(i, i + CHUNK);
      changed += this.db.prepare(`UPDATE package_distribution_members SET nodeKey = ? WHERE nodeId = ? AND ${keyTest} AND groupId IN (${part.map(() => '?').join(', ')})`)
        .run(toKey, nodeId, ...keyArgs, ...part).changes;
    }
    return changed;
  },

  async putDistributionPackage(this: SqliteStorage, row: DistributionPackageRow): Promise<boolean> {
    return this.db.prepare(`INSERT INTO package_distribution_packages (groupId, packageGroupId, updatesUntil, channel, terms, since, updatedAt)
      SELECT @groupId, @packageGroupId, @updatesUntil, @channel, @terms, @since, @updatedAt WHERE EXISTS (SELECT 1 FROM package_distribution_groups WHERE id = @groupId)
      ON CONFLICT (groupId, packageGroupId) DO UPDATE SET updatesUntil = excluded.updatesUntil, channel = excluded.channel, terms = excluded.terms, updatedAt = excluded.updatedAt`)
      .run({
        groupId: row.groupId, packageGroupId: row.packageGroupId, updatesUntil: row.updatesUntil, channel: row.channel,
        terms: row.terms ? JSON.stringify(row.terms) : null, since: row.since, updatedAt: row.updatedAt,
      }).changes > 0;
  },

  async deleteDistributionPackage(this: SqliteStorage, groupId: string, packageGroupId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM package_distribution_packages WHERE groupId = ? AND packageGroupId = ?').run(groupId, packageGroupId).changes > 0;
  },

  async listDistributionPackages(this: SqliteStorage, groupIds: string[]): Promise<DistributionPackageRow[]> {
    return inChunks(this.db, { table: 'package_distribution_packages', column: 'groupId' }, groupIds).map(toPackage)
      .sort((a, b) => a.groupId.localeCompare(b.groupId) || a.packageGroupId.localeCompare(b.packageGroupId));
  },

  async listDistributionPackagesOfPackage(this: SqliteStorage, packageGroupId: string, opts?: { limit?: number; offset?: number }): Promise<DistributionPackageRow[]> {
    const offset = Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0);
    return (this.db.prepare('SELECT * FROM package_distribution_packages WHERE packageGroupId = ? ORDER BY groupId ASC LIMIT ? OFFSET ?')
      .all(packageGroupId, listLimit(opts?.limit), offset) as Row[]).map(toPackage);
  },

  async recordPackageServed(this: SqliteStorage, row: PackageServedRow): Promise<void> {
    this.db.prepare(`INSERT INTO package_served (nodeId, packageGroupId, version, servedAt) VALUES (?, ?, ?, ?)
      ON CONFLICT (nodeId, packageGroupId) DO UPDATE SET version = excluded.version, servedAt = excluded.servedAt`)
      .run(row.nodeId, row.packageGroupId, row.version, row.servedAt);
  },

  async listPackageServed(this: SqliteStorage, nodeIds: string[]): Promise<PackageServedRow[]> {
    return inChunks(this.db, { table: 'package_served', column: 'nodeId' }, nodeIds).map(r => ({
      nodeId: r.nodeId as string, packageGroupId: r.packageGroupId as string, version: r.version as string, servedAt: r.servedAt as string,
    })).sort((a, b) => a.nodeId.localeCompare(b.nodeId) || a.packageGroupId.localeCompare(b.packageGroupId));
  },
};
