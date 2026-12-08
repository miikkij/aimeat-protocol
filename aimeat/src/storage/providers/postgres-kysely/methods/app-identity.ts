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
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppIdentityInput, AppIdentityRow } from '../../../types/app-identity.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB> };
type Row = Record<string, unknown>;

function toIdentity(r: Row): AppIdentityRow {
  return {
    appId: r.appId as string, ownerGhii: r.ownerGhii as string, ownerName: r.ownerName as string,
    filename: r.filename as string, createdAt: r.createdAt as string,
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

  async listAppIdentitiesOfOwner(this: Db, ownerGhii: string): Promise<AppIdentityRow[]> {
    const rows = await this.db.selectFrom('AppIdentity').selectAll().where('ownerGhii', '=', ownerGhii).orderBy('filename').execute();
    return rows.map(r => toIdentity(r as unknown as Row));
  },

  async deleteAppIdentity(this: Db, appId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('AppIdentity').where('appId', '=', appId).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0) > 0;
  },

  async deleteAppIdentitiesByOwner(this: Db, ownerGhii: string): Promise<number> {
    const res = await this.db.deleteFrom('AppIdentity').where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  },
};
