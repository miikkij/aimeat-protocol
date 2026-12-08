/**
 * @file src/storage/providers/sqlite/methods/app-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppIdentityRepository on SQLite (table app_identity; schema-app-identity.ts). Mirrors
 *   the PostgreSQL methods of the same file name: INSERT OR IGNORE on (ownerGhii, filename), then the
 *   row that is there, so a second first publish reads the first one's id.
 * @structure appIdentityMethods · toIdentity
 * @usage Object.assign(SqliteStorage.prototype, appIdentityMethods) in ../index.ts
 * @version-history
 *   v1.4.0 — 2026-12-08 — A row reads its organism; sumAppSpaceUsageOfOwner leaves an organism's apps
 *     out (migration 0158).
 *   v1.3.0 — 2026-12-08 — A row reads its custody column (migration 0157).
 *   v1.2.0 — 2026-12-08 — sumAppSpaceUsageOfOwner counts the app rows' bytes too (app_rows).
 *   v1.1.0 — 2026-12-08 — sumAppSpaceUsageOfOwner (one aggregate over the owner's app spaces) and
 *     listAppIdsOfOwner (paged, for the account erasure).
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';
import type { AppIdentityInput, AppIdentityRow } from '../../../types/app-identity.js';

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

export const appIdentityMethods = {
  async ensureAppIdentity(this: Db, input: AppIdentityInput): Promise<AppIdentityRow> {
    this.db.prepare('INSERT OR IGNORE INTO app_identity (appId, ownerGhii, ownerName, filename, createdAt) VALUES (?, ?, ?, ?, ?)')
      .run(input.appId, input.ownerGhii, input.ownerName, input.filename, input.createdAt);
    const r = this.db.prepare('SELECT * FROM app_identity WHERE ownerGhii = ? AND filename = ?').get(input.ownerGhii, input.filename) as Row;
    return toIdentity(r);
  },

  async getAppIdentity(this: Db, appId: string): Promise<AppIdentityRow | null> {
    const r = this.db.prepare('SELECT * FROM app_identity WHERE appId = ?').get(appId) as Row | undefined;
    return r ? toIdentity(r) : null;
  },

  async getAppIdentityByApp(this: Db, ownerGhii: string, filename: string): Promise<AppIdentityRow | null> {
    const r = this.db.prepare('SELECT * FROM app_identity WHERE ownerGhii = ? AND filename = ?').get(ownerGhii, filename) as Row | undefined;
    return r ? toIdentity(r) : null;
  },

  async deleteAppIdentity(this: Db, appId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM app_identity WHERE appId = ?').run(appId).changes > 0;
  },

  async deleteAppIdentitiesByOwner(this: Db, ownerGhii: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_identity WHERE ownerGhii = ?').run(ownerGhii).changes;
  },

  async sumAppSpaceUsageOfOwner(this: Db, ownerGhii: string): Promise<{ bytes: number; keys: number }> {
    // The space owners of the owner's apps, both sides (utils/app-id.ts appSpaceOwner), compared by
    // equality: no LIKE, which would read the `_` of `app_` as any character. An app bound to an
    // organism counts against the organism's ceiling (methods/app-organism.ts), not here.
    const row = this.db.prepare(`
      WITH spaces AS (
        SELECT 'app:' || appId AS o FROM app_identity WHERE ownerGhii = ? AND organismId IS NULL
        UNION ALL
        SELECT 'app:' || appId || '~draft' FROM app_identity WHERE ownerGhii = ? AND organismId IS NULL
      )
      SELECT
        (SELECT COALESCE(SUM(bytes), 0) FROM memory_totals WHERE ownerGaii IN (SELECT o FROM spaces)) AS mb,
        (SELECT COALESCE(SUM(keys), 0) FROM memory_totals WHERE ownerGaii IN (SELECT o FROM spaces)) AS mk,
        (SELECT COALESCE(SUM(size), 0) FROM storage_files WHERE ownerGaii IN (SELECT o FROM spaces)) AS fb,
        (SELECT COALESCE(SUM(bytes), 0) FROM app_rows WHERE appId IN (SELECT appId FROM app_identity WHERE ownerGhii = ? AND organismId IS NULL)) AS rb
    `).get(ownerGhii, ownerGhii, ownerGhii) as { mb: number; mk: number; fb: number; rb: number } | undefined;
    return { bytes: (row?.mb ?? 0) + (row?.fb ?? 0) + (row?.rb ?? 0), keys: row?.mk ?? 0 };
  },

  async listAppIdsOfOwner(this: Db, ownerGhii: string, opts: { limit: number; after?: string }): Promise<string[]> {
    const rows = this.db.prepare('SELECT appId FROM app_identity WHERE ownerGhii = ? AND appId > ? ORDER BY appId LIMIT ?')
      .all(ownerGhii, opts.after ?? '', Math.max(1, Math.min(Math.floor(opts.limit), 1000))) as Array<{ appId: string }>;
    return rows.map(r => r.appId);
  },
};
