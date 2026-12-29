/**
 * @file src/storage/providers/sqlite/methods/app-space-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppSpaceStatsRepository on SQLite (memory, storage_files, app_rows, app_identity;
 *   schema-app-space-reads.ts). Mirrors the PostgreSQL methods of the same file name.
 * @structure appSpaceStatsMethods · toIdentity
 * @usage Object.assign(SqliteStorage.prototype, appSpaceStatsMethods) in ../index.ts
 * @version-history
 *   v1.3.0 — 2026-12-29 — sumBinnedAppSpaces, listBinnedAppSpaces (security review portion 92, N-1).
 *   v1.2.0 — 2026-12-22 — lockAppSpaceWrites (security review portion 30, F-4dedf8a1b9).
 *   v1.1.0 — 2026-12-09 — appSpaceTotalsFor counts only the keys under `appspace.` and the files under
 *     `appspace/`, from the rows rather than the owner's memory totals, and names each kind's bytes
 *     (repos/app-space-sums.ts; app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type Database from 'better-sqlite3';
import type { AppIdentityRow } from '../../../types/app-identity.js';
import type { AppSpaceGroup, AppSpaceTotals, AppsOfOneCeiling, BinnedSpaceKey } from '../../../types/app-space-stats.js';
import { listBinnedSpaces, spaceContentByOwner, sumBinnedSpaces } from '../repos/app-space-sums.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Database.Database };
type Row = Record<string, unknown>;

function toIdentity(r: Row): AppIdentityRow {
  return {
    appId: r.appId as string, ownerGhii: r.ownerGhii as string, ownerName: r.ownerName as string,
    filename: r.filename as string, createdAt: r.createdAt as string, custody: (r.custody as string | null) ?? null,
    organismId: (r.organismId as string | null) ?? null, lastReadAt: (r.lastReadAt as string | null) ?? null,
    lastWriteAt: (r.lastWriteAt as string | null) ?? null, unusedAt: (r.unusedAt as string | null) ?? null,
  };
}

const toGroup = (r: Row): AppSpaceGroup => ({
  name: String(r.name ?? ''), count: Number(r.n ?? 0), bytes: Number(r.b ?? 0), changedAt: (r.c as string | null) ?? null,
});

const bound = (n: number, max: number) => Math.max(1, Math.min(Math.floor(n), max));

export const appSpaceStatsMethods = {
  async sumBinnedAppSpaces(this: Db, apps: AppsOfOneCeiling): Promise<number> {
    return sumBinnedSpaces(this.db, apps);
  },

  async listBinnedAppSpaces(this: Db, apps: AppsOfOneCeiling, opts: { limit: number; skip?: number }): Promise<BinnedSpaceKey[]> {
    return listBinnedSpaces(this.db, apps, bound(opts.limit, 5000), Math.max(0, Math.floor(opts.skip ?? 0)));
  },

  async appSpaceKeyGroups(this: Db, spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]> {
    const rows = this.db.prepare(`
      WITH k AS (SELECT substr(key, ? + 1) AS rest, byteSize, updatedAt FROM memory
                 WHERE ownerGaii = ? AND substr(key, 1, ?) = ? AND archived = 0 AND deletedAt IS NULL)
      SELECT CASE WHEN instr(rest, '.') > 0 THEN substr(rest, 1, instr(rest, '.') - 1) ELSE rest END AS name,
             COUNT(*) AS n, COALESCE(SUM(byteSize), 0) AS b, MAX(updatedAt) AS c
      FROM k GROUP BY name ORDER BY b DESC, name LIMIT 200`).all(prefix.length, spaceOwner, prefix.length, prefix) as Row[];
    return rows.map(toGroup);
  },

  async appSpaceFileGroups(this: Db, spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]> {
    const rows = this.db.prepare(`
      WITH f AS (SELECT substr(key, ? + 1) AS rest, size, createdAt FROM storage_files WHERE ownerGaii = ? AND substr(key, 1, ?) = ?)
      SELECT CASE WHEN instr(rest, '/') > 0 THEN substr(rest, 1, instr(rest, '/') - 1) ELSE '' END AS name,
             COUNT(*) AS n, COALESCE(SUM(size), 0) AS b, MAX(createdAt) AS c
      FROM f GROUP BY name ORDER BY b DESC, name LIMIT 200`).all(prefix.length, spaceOwner, prefix.length, prefix) as Row[];
    return rows.map(toGroup);
  },

  async appSpaceTotalsFor(this: Db, appIds: string[]): Promise<AppSpaceTotals[]> {
    const ids = [...new Set(appIds)].slice(0, 2000);
    if (!ids.length) return [];
    const marks = ids.map(() => '?').join(',');
    const owners = ids.flatMap(id => [`app:${id}`, `app:${id}~draft`]);
    const idOf = (o: string) => o.slice(4).replace(/~draft$/, '');
    const out = new Map<string, AppSpaceTotals>();
    const at = (id: string) => out.get(id)
      ?? (out.set(id, { appId: id, bytes: 0, keys: 0, files: 0, rows: 0, keyBytes: 0, fileBytes: 0, rowBytes: 0 }), out.get(id)!);
    // Only the space's own keys and files count (repos/app-space-sums.ts).
    const content = spaceContentByOwner(this.db, owners);
    for (const r of content.keys) {
      const t = at(idOf(r.o)); const b = Number(r.b ?? 0);
      t.keys += Number(r.k ?? 0); t.keyBytes += b; t.bytes += b;
    }
    for (const r of content.files) {
      const t = at(idOf(r.o)); const b = Number(r.b ?? 0);
      t.files += Number(r.n ?? 0); t.fileBytes += b; t.bytes += b;
    }
    for (const r of this.db.prepare(`SELECT appId AS a, COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM app_rows WHERE appId IN (${marks}) GROUP BY appId`).all(...ids) as Row[]) {
      const t = at(String(r.a)); const b = Number(r.b ?? 0);
      t.rows += Number(r.n ?? 0); t.rowBytes += b; t.bytes += b;
    }
    return [...out.values()].filter(t => t.bytes || t.keys || t.files || t.rows);
  },

  async listAppIdentitiesOfOwners(this: Db, ownerGhiis: string[], limit: number): Promise<AppIdentityRow[]> {
    const owners = [...new Set(ownerGhiis)];
    if (!owners.length) return [];
    const rows = this.db.prepare(`SELECT * FROM app_identity WHERE ownerGhii IN (${owners.map(() => '?').join(',')}) ORDER BY appId LIMIT ?`)
      .all(...owners, bound(limit, 5000)) as Row[];
    return rows.map(toIdentity);
  },

  async touchAppSpace(this: Db, appId: string, kind: 'read' | 'write', at: string): Promise<void> {
    if (kind === 'read') this.db.prepare('UPDATE app_identity SET lastReadAt = ?, unusedAt = NULL WHERE appId = ?').run(at, appId);
    else this.db.prepare('UPDATE app_identity SET lastWriteAt = ? WHERE appId = ?').run(at, appId);
  },

  async listAppSpacesUnreadSince(this: Db, before: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]> {
    const rows = this.db.prepare(`SELECT * FROM app_identity WHERE unusedAt IS NULL AND COALESCE(lastReadAt, createdAt) < ? AND appId > ? ORDER BY appId LIMIT ?`)
      .all(before, opts.after ?? '', bound(opts.limit, 200)) as Row[];
    return rows.map(toIdentity);
  },

  async markAppSpaceUnused(this: Db, appId: string, at: string): Promise<boolean> {
    return this.db.prepare('UPDATE app_identity SET unusedAt = ? WHERE appId = ?').run(at, appId).changes > 0;
  },

  async lockAppSpaceWrites(this: Db, _scope: string): Promise<void> {
    // No lock to take: a transaction here holds the one write lock of the database (BEGIN IMMEDIATE),
    // transactions run one at a time, and a write started outside one waits until it commits.
  },
};
