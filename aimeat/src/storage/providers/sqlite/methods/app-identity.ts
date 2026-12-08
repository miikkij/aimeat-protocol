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
    filename: r.filename as string, createdAt: r.createdAt as string,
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

  async listAppIdentitiesOfOwner(this: Db, ownerGhii: string): Promise<AppIdentityRow[]> {
    const rows = this.db.prepare('SELECT * FROM app_identity WHERE ownerGhii = ? ORDER BY filename').all(ownerGhii) as Row[];
    return rows.map(toIdentity);
  },

  async deleteAppIdentity(this: Db, appId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM app_identity WHERE appId = ?').run(appId).changes > 0;
  },

  async deleteAppIdentitiesByOwner(this: Db, ownerGhii: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_identity WHERE ownerGhii = ?').run(ownerGhii).changes;
  },
};
