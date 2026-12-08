/**
 * @file src/storage/providers/postgres-kysely/methods/app-space-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppSpaceStatsRepository on PostgreSQL ("Memory", "StorageFile", "MemoryTotals",
 *   "AppRow", "AppIdentity"; migration 0159). Mirrors the SQLite methods of the same file name.
 * @structure appSpaceStatsMethods · toIdentity
 * @usage Object.assign(PostgresKyselyStorage.prototype, appSpaceStatsMethods) in ../index.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppIdentityRow } from '../../../types/app-identity.js';
import type { AppSpaceGroup, AppSpaceTotals } from '../../../types/app-space-stats.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB> };
type Row = Record<string, unknown>;

function toIdentity(r: Row): AppIdentityRow {
  return {
    appId: r.appId as string, ownerGhii: r.ownerGhii as string, ownerName: r.ownerName as string,
    filename: r.filename as string, createdAt: r.createdAt as string, custody: (r.custody as string | null) ?? null,
    organismId: (r.organismId as string | null) ?? null, lastReadAt: (r.lastReadAt as string | null) ?? null,
    lastWriteAt: (r.lastWriteAt as string | null) ?? null, unusedAt: (r.unusedAt as string | null) ?? null,
  };
}

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const toGroup = (r: Row): AppSpaceGroup => ({
  name: String(r.name ?? ''), count: Number(r.n ?? 0), bytes: Number(r.b ?? 0), changedAt: iso(r.c),
});

const bound = (n: number, max: number) => Math.max(1, Math.min(Math.floor(n), max));

export const appSpaceStatsMethods = {
  async appSpaceKeyGroups(this: Db, spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]> {
    const r = await sql<Row>`
      WITH k AS (SELECT substr("key", ${prefix.length + 1}) AS rest, "byteSize", "updatedAt" FROM "Memory"
                 WHERE "ownerGaii" = ${spaceOwner} AND left("key", ${prefix.length}) = ${prefix}
                   AND "archived" = false AND "deletedAt" IS NULL)
      SELECT split_part(rest, '.', 1) AS name, count(*) AS n, coalesce(sum("byteSize"), 0) AS b, max("updatedAt") AS c
      FROM k GROUP BY name ORDER BY b DESC, name LIMIT 200`.execute(this.db);
    return r.rows.map(toGroup);
  },

  async appSpaceFileGroups(this: Db, spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]> {
    const r = await sql<Row>`
      WITH f AS (SELECT substr("key", ${prefix.length + 1}) AS rest, "size", "createdAt" FROM "StorageFile"
                 WHERE "ownerGaii" = ${spaceOwner} AND left("key", ${prefix.length}) = ${prefix})
      SELECT CASE WHEN position('/' in rest) > 0 THEN split_part(rest, '/', 1) ELSE '' END AS name,
             count(*) AS n, coalesce(sum("size"), 0) AS b, max("createdAt") AS c
      FROM f GROUP BY name ORDER BY b DESC, name LIMIT 200`.execute(this.db);
    return r.rows.map(toGroup);
  },

  async appSpaceTotalsFor(this: Db, appIds: string[]): Promise<AppSpaceTotals[]> {
    const ids = [...new Set(appIds)].slice(0, 2000);
    if (!ids.length) return [];
    const owners = ids.flatMap(id => [`app:${id}`, `app:${id}~draft`]);
    const idOf = (o: string) => o.slice(4).replace(/~draft$/, '');
    const out = new Map<string, AppSpaceTotals>();
    const at = (id: string) => out.get(id) ?? (out.set(id, { appId: id, bytes: 0, keys: 0, files: 0, rows: 0 }), out.get(id)!);
    const mem = await this.db.selectFrom('MemoryTotals').select(['ownerGaii', 'keys', 'bytes']).where('ownerGaii', 'in', owners).execute();
    for (const r of mem) { const t = at(idOf(r.ownerGaii)); t.keys += Number(r.keys ?? 0); t.bytes += Number(r.bytes ?? 0); }
    const files = await sql<Row>`SELECT "ownerGaii" AS o, count(*) AS n, coalesce(sum("size"), 0) AS b FROM "StorageFile"
      WHERE "ownerGaii" = ANY(${owners}) GROUP BY "ownerGaii"`.execute(this.db);
    for (const r of files.rows) { const t = at(idOf(String(r.o))); t.files += Number(r.n ?? 0); t.bytes += Number(r.b ?? 0); }
    const rows = await sql<Row>`SELECT "appId" AS a, count(*) AS n, coalesce(sum("bytes"), 0) AS b FROM "AppRow"
      WHERE "appId" = ANY(${ids}) GROUP BY "appId"`.execute(this.db);
    for (const r of rows.rows) { const t = at(String(r.a)); t.rows += Number(r.n ?? 0); t.bytes += Number(r.b ?? 0); }
    return [...out.values()].filter(t => t.bytes || t.keys || t.files || t.rows);
  },

  async listAppIdentitiesOfOwners(this: Db, ownerGhiis: string[], limit: number): Promise<AppIdentityRow[]> {
    const owners = [...new Set(ownerGhiis)];
    if (!owners.length) return [];
    const rows = await this.db.selectFrom('AppIdentity').selectAll().where('ownerGhii', 'in', owners)
      .orderBy('appId').limit(bound(limit, 5000)).execute();
    return rows.map(r => toIdentity(r as unknown as Row));
  },

  async touchAppSpace(this: Db, appId: string, kind: 'read' | 'write', at: string): Promise<void> {
    if (kind === 'read') await this.db.updateTable('AppIdentity').set({ lastReadAt: at, unusedAt: null }).where('appId', '=', appId).execute();
    else await this.db.updateTable('AppIdentity').set({ lastWriteAt: at }).where('appId', '=', appId).execute();
  },

  async listAppSpacesUnreadSince(this: Db, before: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]> {
    let q = this.db.selectFrom('AppIdentity').selectAll().where('unusedAt', 'is', null)
      .where(sql<boolean>`coalesce("lastReadAt", "createdAt") < ${before}`);
    if (opts.after) q = q.where('appId', '>', opts.after);
    const rows = await q.orderBy('appId').limit(bound(opts.limit, 200)).execute();
    return rows.map(r => toIdentity(r as unknown as Row));
  },

  async markAppSpaceUnused(this: Db, appId: string, at: string): Promise<boolean> {
    const r = await this.db.updateTable('AppIdentity').set({ unusedAt: at }).where('appId', '=', appId).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
};
