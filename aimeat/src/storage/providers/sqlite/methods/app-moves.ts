/**
 * @file src/storage/providers/sqlite/methods/app-moves.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppMoveRepository on SQLite (apps, app_drafts, app_downloads, app_identity,
 *   app_parties, app_party_data, app_domains, app_former_names; schema-app-moves.ts). Mirrors the
 *   PostgreSQL methods of the same file name. The ownership move runs in one transaction, joining the
 *   caller's when one is open.
 * @structure appMoveMethods · toIdentity · toFormer
 * @usage Object.assign(SqliteStorage.prototype, appMoveMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — moveAppOwnership refuses a name the new owner has (AppNameTakenError; security review
 *     portion 60, F-f324b0eba6).
 *   2026-12-22 — moveAppDomains raises each row's version, so a write or removal decided on the row before
 *     the move does not land on the new owner's.
 *   v1.1.0 — 2026-12-08 — Custody 'organism'; listAppsInCustody reads one kind; a row reads its organism.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type Database from 'better-sqlite3';
import type { AppIdentityRow } from '../../../types/app-identity.js';
import { AppNameTakenError, type AppFormerName } from '../../../types/app-moves.js';

/** Only `db` and `transaction` are used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Database.Database; transaction<T>(fn: () => Promise<T>): Promise<T> };
type Row = Record<string, unknown>;

function toIdentity(r: Row): AppIdentityRow {
  return {
    appId: r.appId as string, ownerGhii: r.ownerGhii as string, ownerName: r.ownerName as string,
    filename: r.filename as string, createdAt: r.createdAt as string, custody: (r.custody as string | null) ?? null,
    organismId: (r.organismId as string | null) ?? null, lastReadAt: (r.lastReadAt as string | null) ?? null,
    lastWriteAt: (r.lastWriteAt as string | null) ?? null, unusedAt: (r.unusedAt as string | null) ?? null,
  };
}

function toFormer(r: Row): AppFormerName {
  return {
    appId: r.appId as string, ownerGhii: r.ownerGhii as string, ownerName: r.ownerName as string,
    filename: r.filename as string, movedAt: r.movedAt as string,
  };
}

export const appMoveMethods = {
  async moveAppOwnership(
    this: Db, from: { ownerGhii: string; filename: string }, to: { ownerGhii: string; ownerName: string },
  ): Promise<{ versions: number; drafts: number; downloads: number; identity: boolean }> {
    return this.transaction(async () => {
      if (to.ownerGhii !== from.ownerGhii) {
        const theirs = this.db.prepare(`SELECT 1 FROM apps WHERE ownerGaii = ? AND filename = ?
          UNION SELECT 1 FROM app_drafts WHERE ownerGaii = ? AND filename = ?
          UNION SELECT 1 FROM app_identity WHERE ownerGhii = ? AND filename = ?`)
          .get(to.ownerGhii, from.filename, to.ownerGhii, from.filename, to.ownerGhii, from.filename);
        if (theirs) throw new AppNameTakenError(to.ownerGhii, from.filename);
        // The name is free, so a count under it is left from an app that is gone.
        this.db.prepare('DELETE FROM app_downloads WHERE ownerGaii = ? AND filename = ?').run(to.ownerGhii, from.filename);
      }
      const versions = this.db.prepare('UPDATE apps SET ownerGaii = ?, ownerName = ? WHERE ownerGaii = ? AND filename = ?')
        .run(to.ownerGhii, to.ownerName, from.ownerGhii, from.filename).changes;
      const drafts = this.db.prepare('UPDATE app_drafts SET ownerGaii = ?, ownerName = ? WHERE ownerGaii = ? AND filename = ?')
        .run(to.ownerGhii, to.ownerName, from.ownerGhii, from.filename).changes;
      const downloads = this.db.prepare('UPDATE app_downloads SET ownerGaii = ? WHERE ownerGaii = ? AND filename = ?')
        .run(to.ownerGhii, from.ownerGhii, from.filename).changes;
      const identity = this.db.prepare('UPDATE app_identity SET ownerGhii = ?, ownerName = ? WHERE ownerGhii = ? AND filename = ?')
        .run(to.ownerGhii, to.ownerName, from.ownerGhii, from.filename).changes > 0;
      return { versions, drafts, downloads, identity };
    });
  },

  async moveAppParties(this: Db, fromApp: string, toApp: string, toOwnerGhii: string): Promise<{ parties: number; data: number }> {
    return this.transaction(async () => {
      const parties = this.db.prepare('UPDATE app_parties SET appId = ?, ownerGhii = ? WHERE appId = ?').run(toApp, toOwnerGhii, fromApp).changes;
      const data = this.db.prepare('UPDATE app_party_data SET appId = ?, ownerGhii = ? WHERE appId = ?').run(toApp, toOwnerGhii, fromApp).changes;
      return { parties, data };
    });
  },

  async moveAppDomains(this: Db, fromApp: string, toApp: string, toOwnerGhii: string): Promise<number> {
    return this.db.prepare('UPDATE app_domains SET appId = ?, ownerGhii = ?, version = version + 1 WHERE appId = ?').run(toApp, toOwnerGhii, fromApp).changes;
  },

  async setAppCustody(this: Db, appId: string, custody: 'operator' | 'organism' | null): Promise<boolean> {
    return this.db.prepare('UPDATE app_identity SET custody = ? WHERE appId = ?').run(custody, appId).changes > 0;
  },

  async listAppsInCustody(this: Db, opts: { limit: number; after?: string; custody?: 'operator' | 'organism' }): Promise<AppIdentityRow[]> {
    const limit = Math.max(1, Math.min(Math.floor(opts.limit), 200));
    const rows = (opts.custody
      ? this.db.prepare('SELECT * FROM app_identity WHERE custody = ? AND appId > ? ORDER BY appId LIMIT ?').all(opts.custody, opts.after ?? '', limit)
      : this.db.prepare('SELECT * FROM app_identity WHERE custody IS NOT NULL AND appId > ? ORDER BY appId LIMIT ?').all(opts.after ?? '', limit)) as Row[];
    return rows.map(toIdentity);
  },

  async addAppFormerName(this: Db, row: AppFormerName): Promise<void> {
    this.db.prepare('INSERT OR IGNORE INTO app_former_names (appId, ownerGhii, ownerName, filename, movedAt) VALUES (?, ?, ?, ?, ?)')
      .run(row.appId, row.ownerGhii, row.ownerName, row.filename, row.movedAt);
  },

  async listAppFormerNames(this: Db, appId: string): Promise<AppFormerName[]> {
    // An app moves a handful of times at most; the bound only keeps the read a bounded one.
    const rows = this.db.prepare('SELECT * FROM app_former_names WHERE appId = ? ORDER BY movedAt LIMIT 100').all(appId) as Row[];
    return rows.map(toFormer);
  },

  async deleteAppFormerNamesOf(this: Db, ownerGhii: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_former_names WHERE ownerGhii = ?').run(ownerGhii).changes;
  },
};
