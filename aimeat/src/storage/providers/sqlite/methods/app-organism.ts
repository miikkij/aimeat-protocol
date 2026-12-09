/**
 * @file src/storage/providers/sqlite/methods/app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppOrganismRepository on SQLite (app_identity.organismId; schema-app-organism.ts).
 *   Mirrors the PostgreSQL methods of the same file name.
 * @structure appOrganismMethods · toIdentity
 * @usage Object.assign(SqliteStorage.prototype, appOrganismMethods) in ../index.ts
 * @version-history
 *   v1.1.0 — 2026-12-09 — sumAppSpaceUsageOfOrganism counts only the keys under `appspace.` and the
 *     files under `appspace/` (repos/app-space-sums.ts; app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type Database from 'better-sqlite3';
import type { AppIdentityRow } from '../../../types/app-identity.js';
import { sumSpaces } from '../repos/app-space-sums.js';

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

export const appOrganismMethods = {
  async setAppOrganism(this: Db, appId: string, organismId: string | null): Promise<boolean> {
    return this.db.prepare('UPDATE app_identity SET organismId = ? WHERE appId = ?').run(organismId, appId).changes > 0;
  },

  async listAppsOfOrganism(this: Db, organismId: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]> {
    const rows = this.db.prepare('SELECT * FROM app_identity WHERE organismId = ? AND appId > ? ORDER BY appId LIMIT ?')
      .all(organismId, opts.after ?? '', Math.max(1, Math.min(Math.floor(opts.limit), 200))) as Row[];
    return rows.map(toIdentity);
  },

  async sumAppSpaceUsageOfOrganism(this: Db, organismId: string): Promise<{ bytes: number; keys: number }> {
    // The space owners of the organism's apps, both sides (utils/app-id.ts appSpaceOwner), compared by
    // equality, as sumAppSpaceUsageOfOwner does; only their own keys and files (repos/app-space-sums.ts).
    return sumSpaces(this.db, 'organismId = ?', organismId);
  },

  async getAppIdentityByName(this: Db, ownerName: string, filename: string): Promise<AppIdentityRow | null> {
    const r = this.db.prepare('SELECT * FROM app_identity WHERE ownerName = ? AND filename = ? LIMIT 1').get(ownerName, filename) as Row | undefined;
    return r ? toIdentity(r) : null;
  },
};
