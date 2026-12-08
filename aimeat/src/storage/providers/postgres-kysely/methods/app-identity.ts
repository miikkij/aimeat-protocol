/**
 * @file src/storage/providers/postgres-kysely/methods/app-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppIdentityRepository on PostgreSQL (table "AppIdentity"; migration 0153). Mirrors the
 *   SQLite methods of the same file name.
 *
 *   ensureAppIdentity inserts with ON CONFLICT DO NOTHING on (ownerGhii, filename) and then reads the
 *   row, so of two concurrent first publishes the second reads the first one's id.
 * @structure appIdentityMethods · toIdentity
 * @usage Object.assign(PostgresKyselyStorage.prototype, appIdentityMethods) in ../index.ts
 * @version-history
 *   v1.4.0 — 2026-12-08 — A row reads its organism; sumAppSpaceUsageOfOwner leaves an organism's apps
 *     out (migration 0158).
 *   v1.3.0 — 2026-12-08 — A row reads its custody column (migration 0157).
 *   v1.2.0 — 2026-12-08 — sumAppSpaceUsageOfOwner counts the app rows' bytes too ("AppRow").
 *   v1.1.0 — 2026-12-08 — sumAppSpaceUsageOfOwner (one aggregate over the owner's app spaces) and
 *     listAppIdsOfOwner (paged, for the account erasure).
 *   v1.0.0 — 2026-12-08 — Initial
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppIdentityInput, AppIdentityRow } from '../../../types/app-identity.js';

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

export const appIdentityMethods = {
  async ensureAppIdentity(this: Db, input: AppIdentityInput): Promise<AppIdentityRow> {
    await this.db.insertInto('AppIdentity')
      .values({ appId: input.appId, ownerGhii: input.ownerGhii, ownerName: input.ownerName, filename: input.filename, createdAt: input.createdAt })
      .onConflict(oc => oc.columns(['ownerGhii', 'filename']).doNothing())
      .execute();
    const r = await this.db.selectFrom('AppIdentity').selectAll()
      .where('ownerGhii', '=', input.ownerGhii).where('filename', '=', input.filename).executeTakeFirstOrThrow();
    return toIdentity(r as unknown as Row);
  },

  async getAppIdentity(this: Db, appId: string): Promise<AppIdentityRow | null> {
    const r = await this.db.selectFrom('AppIdentity').selectAll().where('appId', '=', appId).executeTakeFirst();
    return r ? toIdentity(r as unknown as Row) : null;
  },

  async getAppIdentityByApp(this: Db, ownerGhii: string, filename: string): Promise<AppIdentityRow | null> {
    const r = await this.db.selectFrom('AppIdentity').selectAll()
      .where('ownerGhii', '=', ownerGhii).where('filename', '=', filename).executeTakeFirst();
    return r ? toIdentity(r as unknown as Row) : null;
  },

  async deleteAppIdentity(this: Db, appId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('AppIdentity').where('appId', '=', appId).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0) > 0;
  },

  async deleteAppIdentitiesByOwner(this: Db, ownerGhii: string): Promise<number> {
    const res = await this.db.deleteFrom('AppIdentity').where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  },

  async sumAppSpaceUsageOfOwner(this: Db, ownerGhii: string): Promise<{ bytes: number; keys: number }> {
    // The space owners of the owner's apps, both sides (utils/app-id.ts appSpaceOwner), compared by
    // equality: no LIKE, which would read the `_` of `app_` as any character. An app bound to an
    // organism counts against the organism's ceiling (methods/app-organism.ts), not here.
    const r = await sql<{ mb: string; mk: string; fb: string; rb: string }>`
      WITH spaces AS (
        SELECT 'app:' || "appId" AS o FROM "AppIdentity" WHERE "ownerGhii" = ${ownerGhii} AND "organismId" IS NULL
        UNION ALL
        SELECT 'app:' || "appId" || '~draft' FROM "AppIdentity" WHERE "ownerGhii" = ${ownerGhii} AND "organismId" IS NULL
      )
      SELECT
        (SELECT coalesce(sum(t."bytes"), 0) FROM "MemoryTotals" t WHERE t."ownerGaii" IN (SELECT o FROM spaces)) AS mb,
        (SELECT coalesce(sum(t."keys"), 0) FROM "MemoryTotals" t WHERE t."ownerGaii" IN (SELECT o FROM spaces)) AS mk,
        (SELECT coalesce(sum(f."size"), 0) FROM "StorageFile" f WHERE f."ownerGaii" IN (SELECT o FROM spaces)) AS fb,
        (SELECT coalesce(sum(r."bytes"), 0) FROM "AppRow" r WHERE r."appId" IN (SELECT "appId" FROM "AppIdentity" WHERE "ownerGhii" = ${ownerGhii} AND "organismId" IS NULL)) AS rb
    `.execute(this.db);
    const row = r.rows[0];
    return { bytes: Number(row?.mb ?? 0) + Number(row?.fb ?? 0) + Number(row?.rb ?? 0), keys: Number(row?.mk ?? 0) };
  },

  async listAppIdsOfOwner(this: Db, ownerGhii: string, opts: { limit: number; after?: string }): Promise<string[]> {
    let q = this.db.selectFrom('AppIdentity').select('appId').where('ownerGhii', '=', ownerGhii);
    if (opts.after) q = q.where('appId', '>', opts.after);
    const rows = await q.orderBy('appId').limit(Math.max(1, Math.min(Math.floor(opts.limit), 1000))).execute();
    return rows.map(r => r.appId);
  },
};
