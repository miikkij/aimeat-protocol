/**
 * @file src/storage/providers/sqlite/methods/erased-app-remains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for what removed ecosystem apps left in accounts erased before
 *   2026-12-25: the identities that are left, and settling one account's. Every rule is the account
 *   deletion's own (repos/eco-app-erasure.ts, work-erasure.ts, ledger-erasure.ts,
 *   account-records-erasure.ts); the contract is in repositories/erased-app-remains.repository.ts. The
 *   Postgres twin is postgres-kysely/methods/erased-app-remains.ts.
 * @structure erasedAppRemainsMethods { listRemovedAppIdentities · eraseRemovedAppsOfErasedAccount }
 * @usage Object.assign(SqliteStorage.prototype, erasedAppRemainsMethods);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type Database from 'better-sqlite3';
import { REMOVED_APP_COLUMNS, isAppIdentityOf } from '../../../removed-app-columns.js';
import { erasedPartyPseudonym, leavingAppsParty } from '../../../erased-party.js';
import type { ErasedAppRemains } from '../../../repositories/erased-app-remains.repository.js';
import { deleteEcosystemApps } from '../repos/eco-app-erasure.js';
import { settleLeavingPartyWork } from '../repos/work-erasure.js';
import { pseudonymiseLedgerParty } from '../repos/ledger-erasure.js';
import { eraseRecordsOfIdentities, stopUsageRuns } from '../repos/account-records-erasure.js';
import { payerWhenWritten } from '../repos/held-names.js';

/** What these methods use of the provider (held-names.ts says why it is named here). */
interface ProviderHandle {
  readonly db: Database.Database;
  cascadeDeleteAgentData(gaii: string): void;
}

export const erasedAppRemainsMethods = {
  async listRemovedAppIdentities(this: ProviderHandle, nodeId: string, owner?: string): Promise<string[]> {
    const found = new Set<string>();
    const end = owner === undefined ? `@${nodeId}` : `#${owner}@${nodeId}`;
    for (const { sqlite, column, sqliteColumn } of REMOVED_APP_COLUMNS) {
      const c = sqliteColumn ?? column;
      // 'eco;' is the first text after every one that starts with 'eco:', so a key index is read.
      const rows = this.db.prepare(`SELECT DISTINCT ${c} AS id FROM ${sqlite} WHERE ${c} >= 'eco:' AND ${c} < 'eco;' AND substr(${c}, ?) = ?`)
        .all(-end.length, end) as { id: string }[];
      for (const r of rows) found.add(r.id);
      // One connection serves the whole process: requests get their turn between two columns.
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }
    const record = this.db.prepare('SELECT 1 FROM ecosystem_apps WHERE geai = ?');
    return [...found].filter(id => !record.get(id)).sort();
  },

  async eraseRemovedAppsOfErasedAccount(
    this: ProviderHandle, input: { owner: string; nodeId: string; identities: string[] },
  ): Promise<ErasedAppRemains> {
    const { owner, nodeId } = input;
    return this.db.transaction((): ErasedAppRemains => {
      const held = this.db.prepare('SELECT 1 FROM owners WHERE name = ? UNION ALL SELECT 1 FROM ghiis WHERE ownerName = ? OR ghii = ?')
        .get(owner, owner, `${owner}@${nodeId}`);
      const record = this.db.prepare('SELECT 1 FROM ecosystem_apps WHERE geai = ?');
      const removed = [...new Set(input.identities)].filter(id => isAppIdentityOf(id, owner, nodeId) && !record.get(id));
      if (held || removed.length === 0) return { settled: false, apps: 0 };
      const pseudonym = erasedPartyPseudonym();
      const ids = removed.map((identity, i) => ({ identity, replacement: i ? `${pseudonym}.${i}` : pseudonym }));
      const party = leavingAppsParty(removed, pseudonym);
      settleLeavingPartyWork(this.db, party, (id, writtenAt) => payerWhenWritten(this.db, id, writtenAt));
      const reader = this.db.prepare('UPDATE classification_audit SET reader = ? WHERE reader = ?');
      for (const { identity, replacement } of ids) reader.run(replacement, identity);
      deleteEcosystemApps(this.db, owner, [], id => this.cascadeDeleteAgentData(id), { everyRecipe: true, removed });
      pseudonymiseLedgerParty(this.db, party);
      stopUsageRuns(this.db);
      eraseRecordsOfIdentities(this.db, ids);
      return { settled: true, apps: removed.length };
    })();
  },
};
