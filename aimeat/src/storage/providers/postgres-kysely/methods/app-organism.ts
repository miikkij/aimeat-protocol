/**
 * @file src/storage/providers/postgres-kysely/methods/app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppOrganismRepository on PostgreSQL ("AppIdentity"."organismId"; migration 0158).
 *   Mirrors the SQLite methods of the same file name.
 * @structure appOrganismMethods · toIdentity
 * @usage Object.assign(PostgresKyselyStorage.prototype, appOrganismMethods) in ../index.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppIdentityRow } from '../../../types/app-identity.js';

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

export const appOrganismMethods = {
  async setAppOrganism(this: Db, appId: string, organismId: string | null): Promise<boolean> {
    const r = await this.db.updateTable('AppIdentity').set({ organismId }).where('appId', '=', appId).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async listAppsOfOrganism(this: Db, organismId: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]> {
    let q = this.db.selectFrom('AppIdentity').selectAll().where('organismId', '=', organismId);
    if (opts.after) q = q.where('appId', '>', opts.after);
    const rows = await q.orderBy('appId').limit(Math.max(1, Math.min(Math.floor(opts.limit), 200))).execute();
    return rows.map(r => toIdentity(r as unknown as Row));
  },

  async sumAppSpaceUsageOfOrganism(this: Db, organismId: string): Promise<{ bytes: number; keys: number }> {
    // The space owners of the organism's apps, both sides (utils/app-id.ts appSpaceOwner), compared by
    // equality, as sumAppSpaceUsageOfOwner does.
    const r = await sql<{ mb: string; mk: string; fb: string; rb: string }>`
      WITH spaces AS (
        SELECT 'app:' || "appId" AS o FROM "AppIdentity" WHERE "organismId" = ${organismId}
        UNION ALL
        SELECT 'app:' || "appId" || '~draft' FROM "AppIdentity" WHERE "organismId" = ${organismId}
      )
      SELECT
        (SELECT coalesce(sum(t."bytes"), 0) FROM "MemoryTotals" t WHERE t."ownerGaii" IN (SELECT o FROM spaces)) AS mb,
        (SELECT coalesce(sum(t."keys"), 0) FROM "MemoryTotals" t WHERE t."ownerGaii" IN (SELECT o FROM spaces)) AS mk,
        (SELECT coalesce(sum(f."size"), 0) FROM "StorageFile" f WHERE f."ownerGaii" IN (SELECT o FROM spaces)) AS fb,
        (SELECT coalesce(sum(r."bytes"), 0) FROM "AppRow" r WHERE r."appId" IN (SELECT "appId" FROM "AppIdentity" WHERE "organismId" = ${organismId})) AS rb
    `.execute(this.db);
    const row = r.rows[0];
    return { bytes: Number(row?.mb ?? 0) + Number(row?.fb ?? 0) + Number(row?.rb ?? 0), keys: Number(row?.mk ?? 0) };
  },

  async getAppIdentityByName(this: Db, ownerName: string, filename: string): Promise<AppIdentityRow | null> {
    const r = await this.db.selectFrom('AppIdentity').selectAll()
      .where('ownerName', '=', ownerName).where('filename', '=', filename).limit(1).executeTakeFirst();
    return r ? toIdentity(r as unknown as Row) : null;
  },
};
