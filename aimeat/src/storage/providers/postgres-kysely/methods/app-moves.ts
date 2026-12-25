/**
 * @file src/storage/providers/postgres-kysely/methods/app-moves.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppMoveRepository on PostgreSQL ("App", "AppDraft", "AppDownload", "AppIdentity",
 *   "AppParty", "AppPartyData", "AppDomain", "AppFormerName"; migration 0157). Mirrors the SQLite
 *   methods of the same file name. The ownership move runs in one transaction, joining the caller's
 *   when one is open.
 * @structure appMoveMethods · toIdentity · toFormer
 * @usage Object.assign(PostgresKyselyStorage.prototype, appMoveMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — moveAppOwnership takes the write lock of both names and refuses a name the new owner has
 *     (AppNameTakenError; security review portion 60, F-f324b0eba6).
 *   2026-12-22 — moveAppDomains raises each row's version, so a write or removal decided on the row before
 *     the move does not land on the new owner's.
 *   2026-12-17 — moveAppOwnership takes the app's write lock first (../helpers.ts lockAppWrites), so a
 *     version a publish stores meanwhile moves too instead of staying under the former owner
 *     (F-34f87f51fd).
 *   v1.1.0 — 2026-12-08 — Custody 'organism'; listAppsInCustody reads one kind; a row reads its organism.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppIdentityRow } from '../../../types/app-identity.js';
import { AppNameTakenError, type AppFormerName } from '../../../types/app-moves.js';
import { lockAppWrites } from '../helpers.js';

/** Only `db` and `transaction` are used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB>; transaction<T>(fn: () => Promise<T>): Promise<T> };
type Row = Record<string, unknown>;

const n = (r: { numUpdatedRows?: bigint | number } | undefined): number => Number(r?.numUpdatedRows ?? 0);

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
      // The app's write lock first: a publish in flight commits its new version before the move
      // reads the rows, and that version moves with the others (F-34f87f51fd). The new owner's lock of
      // the same name too, always in the same order, so two moves never wait for each other and nothing is
      // published or drafted under that name between the check and the move (F-f324b0eba6).
      for (const owner of [...new Set([from.ownerGhii, to.ownerGhii])].sort()) await lockAppWrites(this.db, owner, from.filename);
      if (to.ownerGhii !== from.ownerGhii) {
        const theirs = await this.db.selectFrom('App').select('filename').where('ownerGaii', '=', to.ownerGhii).where('filename', '=', from.filename)
          .union(this.db.selectFrom('AppDraft').select('filename').where('ownerGaii', '=', to.ownerGhii).where('filename', '=', from.filename))
          .union(this.db.selectFrom('AppIdentity').select('filename').where('ownerGhii', '=', to.ownerGhii).where('filename', '=', from.filename))
          .executeTakeFirst();
        if (theirs) throw new AppNameTakenError(to.ownerGhii, from.filename);
        // The name is free, so a count under it is left from an app that is gone.
        await this.db.deleteFrom('AppDownload').where('ownerGaii', '=', to.ownerGhii).where('filename', '=', from.filename).execute();
      }
      const versions = n(await this.db.updateTable('App').set({ ownerGaii: to.ownerGhii, ownerName: to.ownerName })
        .where('ownerGaii', '=', from.ownerGhii).where('filename', '=', from.filename).executeTakeFirst());
      const drafts = n(await this.db.updateTable('AppDraft').set({ ownerGaii: to.ownerGhii, ownerName: to.ownerName })
        .where('ownerGaii', '=', from.ownerGhii).where('filename', '=', from.filename).executeTakeFirst());
      const downloads = n(await this.db.updateTable('AppDownload').set({ ownerGaii: to.ownerGhii })
        .where('ownerGaii', '=', from.ownerGhii).where('filename', '=', from.filename).executeTakeFirst());
      const identity = n(await this.db.updateTable('AppIdentity').set({ ownerGhii: to.ownerGhii, ownerName: to.ownerName })
        .where('ownerGhii', '=', from.ownerGhii).where('filename', '=', from.filename).executeTakeFirst()) > 0;
      return { versions, drafts, downloads, identity };
    });
  },

  async moveAppParties(this: Db, fromApp: string, toApp: string, toOwnerGhii: string): Promise<{ parties: number; data: number }> {
    return this.transaction(async () => {
      const parties = n(await this.db.updateTable('AppParty').set({ appId: toApp, ownerGhii: toOwnerGhii }).where('appId', '=', fromApp).executeTakeFirst());
      const data = n(await this.db.updateTable('AppPartyData').set({ appId: toApp, ownerGhii: toOwnerGhii }).where('appId', '=', fromApp).executeTakeFirst());
      return { parties, data };
    });
  },

  async moveAppDomains(this: Db, fromApp: string, toApp: string, toOwnerGhii: string): Promise<number> {
    return n(await this.db.updateTable('AppDomain').set(eb => ({ appId: toApp, ownerGhii: toOwnerGhii, version: eb('version', '+', 1) })).where('appId', '=', fromApp).executeTakeFirst());
  },

  async setAppCustody(this: Db, appId: string, custody: 'operator' | 'organism' | null): Promise<boolean> {
    return n(await this.db.updateTable('AppIdentity').set({ custody }).where('appId', '=', appId).executeTakeFirst()) > 0;
  },

  async listAppsInCustody(this: Db, opts: { limit: number; after?: string; custody?: 'operator' | 'organism' }): Promise<AppIdentityRow[]> {
    let q = opts.custody
      ? this.db.selectFrom('AppIdentity').selectAll().where('custody', '=', opts.custody)
      : this.db.selectFrom('AppIdentity').selectAll().where('custody', 'is not', null);
    if (opts.after) q = q.where('appId', '>', opts.after);
    const rows = await q.orderBy('appId').limit(Math.max(1, Math.min(Math.floor(opts.limit), 200))).execute();
    return rows.map(r => toIdentity(r as unknown as Row));
  },

  async addAppFormerName(this: Db, row: AppFormerName): Promise<void> {
    await this.db.insertInto('AppFormerName').values(row).onConflict(oc => oc.columns(['appId', 'movedAt']).doNothing()).execute();
  },

  async listAppFormerNames(this: Db, appId: string): Promise<AppFormerName[]> {
    // An app moves a handful of times at most; the bound only keeps the read a bounded one.
    const rows = await this.db.selectFrom('AppFormerName').selectAll().where('appId', '=', appId).orderBy('movedAt').limit(100).execute();
    return rows.map(r => toFormer(r as unknown as Row));
  },

  async deleteAppFormerNamesOf(this: Db, ownerGhii: string): Promise<number> {
    const res = await this.db.deleteFrom('AppFormerName').where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  },
};
