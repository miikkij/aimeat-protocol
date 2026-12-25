/**
 * @file src/storage/providers/postgres-kysely/methods/erased-app-remains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres methods for what removed ecosystem apps left in accounts erased before
 *   2026-12-25: the identities that are left, and settling one account's. Every rule is the account
 *   deletion's own (identity-erasure.ts, work-ledger-erasure.ts, account-records-erasure.ts); the
 *   contract is in repositories/erased-app-remains.repository.ts. The SQLite twin is
 *   sqlite/methods/erased-app-remains.ts.
 * @structure erasedAppRemainsMethods { listRemovedAppIdentities · eraseRemovedAppsOfErasedAccount }
 * @usage Object.assign(PostgresKyselyStorage.prototype, erasedAppRemainsMethods);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { REMOVED_APP_COLUMNS, isAppIdentityOf } from '../../../removed-app-columns.js';
import { erasedPartyPseudonym, leavingAppsParty } from '../../../erased-party.js';
import type { ErasedAppRemains } from '../../../repositories/erased-app-remains.repository.js';
import { deleteEcosystemAppsDb } from './identity-erasure.js';
import { settleLeavingPartyWorkDb, pseudonymiseLedgerPartyDb } from './work-ledger-erasure.js';
import { eraseRecordsOfIdentitiesDb, stopUsageRunsDb } from './account-records-erasure.js';
import { lockBoardsOfDb } from './board-threads.js';

/** What these methods use of the provider (held-names.ts says why it is named here). */
interface ProviderHandle {
  readonly db: Kysely<DB>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** Somebody took the name while its leftovers were being settled: the transaction is undone. */
class NameTaken extends Error {}

async function nameHeld(db: Kysely<DB>, owner: string, nodeId: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM "Owner" WHERE "name" = ${owner}
    UNION ALL SELECT 1 FROM "Ghii" WHERE "ownerName" = ${owner} OR "ghii" = ${`${owner}@${nodeId}`} LIMIT 1`.execute(db);
  return rows.length > 0;
}

/** Those of `ids` that have an app record. */
async function connectedOf(db: Kysely<DB>, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.selectFrom('EcosystemApp').select('geai').where('geai', 'in', ids).execute();
  return new Set(rows.map(r => r.geai));
}

export const erasedAppRemainsMethods = {
  async listRemovedAppIdentities(this: ProviderHandle, nodeId: string, owner?: string): Promise<string[]> {
    const found = new Set<string>();
    const end = owner === undefined ? `@${nodeId}` : `#${owner}@${nodeId}`;
    for (const { pg, column } of REMOVED_APP_COLUMNS) {
      const c = sql.ref(column);
      // The tables and columns come from the fixed list, never from a caller.
      const { rows } = await sql<{ id: string }>`SELECT DISTINCT ${c} AS id FROM ${sql.table(pg)}
        WHERE ${c} LIKE 'eco:%' AND right(${c}, ${end.length}::int) = ${end}`.execute(this.db);
      for (const r of rows) found.add(r.id);
    }
    const all = [...found].sort();
    const out: string[] = [];
    for (let i = 0; i < all.length; i += 500) {
      const part = all.slice(i, i + 500);
      const connected = await connectedOf(this.db, part);
      out.push(...part.filter(id => !connected.has(id)));
    }
    return out;
  },

  async eraseRemovedAppsOfErasedAccount(
    this: ProviderHandle, input: { owner: string; nodeId: string; identities: string[] },
  ): Promise<ErasedAppRemains> {
    const { owner, nodeId } = input;
    const named = [...new Set(input.identities)].filter(id => isAppIdentityOf(id, owner, nodeId));
    try {
      return await this.transaction(async (): Promise<ErasedAppRemains> => {
        const db = this.db;
        const connected = await connectedOf(db, named);
        const removed = named.filter(id => !connected.has(id));
        if (removed.length === 0 || await nameHeld(db, owner, nodeId)) return { settled: false, apps: 0 };
        await lockBoardsOfDb(db, removed);
        const pseudonym = erasedPartyPseudonym();
        const ids = removed.map((identity, i) => ({ identity, replacement: i ? `${pseudonym}.${i}` : pseudonym }));
        const party = leavingAppsParty(removed, pseudonym);
        await settleLeavingPartyWorkDb(db, party, { onlyToAccountsThen: true });
        for (const { identity, replacement } of ids) {
          await db.updateTable('ClassificationAudit').set({ reader: replacement }).where('reader', '=', identity).execute();
        }
        await deleteEcosystemAppsDb(db, owner, [], { everyRecipe: true, removed });
        await pseudonymiseLedgerPartyDb(db, party);
        await stopUsageRunsDb(db);
        await eraseRecordsOfIdentitiesDb(db, ids);
        // An account registered meanwhile may own a row a statement above took: its commit came before
        // that statement, so it is seen here, and everything is undone.
        if (await nameHeld(db, owner, nodeId)) throw new NameTaken();
        return { settled: true, apps: removed.length };
      });
    } catch (err) {
      if (err instanceof NameTaken) return { settled: false, apps: 0 };
      throw err;
    }
  },
};
