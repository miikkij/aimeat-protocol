/**
 * @file src/storage/providers/sqlite/methods/held-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description HeldAccountNameRepository on SQLite: the records of what the move to the full identity
 *   and the start steps for what deleted accounts installed and were issued left for the operator,
 *   the start steps themselves, and the operator's decision on one name, each in one transaction. The
 *   SQL is in repos/held-names.ts, which the boot half of the move shares.
 * @structure heldNameMethods — getHeldNamesRecord · saveHeldNamesRecord · settleInstallsOfDeletedAccounts ·
 *   settleCredentialsOfDeletedAccounts · settleNamesLeftInOthers · settleNamesOlderThanHolder ·
 *   countLeftRows · eraseRowsOlderThanHolder · resolveHeldAccountName
 * @usage Object.assign(SqliteStorage.prototype, heldNameMethods) in providers/sqlite/index.ts
 * @version-history
 *   v1.4.0 — 2026-12-26 — countLeftRows and eraseRowsOlderThanHolder; the SQL is in repos/rows-left.ts.
 *   v1.3.0 — 2026-12-25 — settleNamesLeftInOthers and settleNamesOlderThanHolder; the SQL is in
 *     repos/names-left-in-others.ts (security review portion 59).
 *   v1.2.0 — 2026-09-26 — settleCredentialsOfDeletedAccounts; a decision takes `credentials`.
 *   v1.1.0 — 2026-09-26 — settleInstallsOfDeletedAccounts; the record methods take the key; a decision
 *     takes `nodeId`, `rows` and `installs`, and deletes an app's identity data through the provider's
 *     own cascade.
 *   v1.0.0 — 2026-09-26 — Initial.
 */
import type Database from 'better-sqlite3';
import type { HeldNamesRecord, HeldNameOutcome, HeldNameResolution } from '../../../types/held-names.js';
import {
  readHeldNamesRecord, writeHeldNamesRecord, resolveHeldNameIn, settleInstallsIn, settleCredentialsIn,
} from '../repos/held-names.js';
import type { LeftNamesInput, LeftNamesPage } from '../../../names-left.js';
import { settleNamesLeftIn, settleNamesOlderThanHolderIn } from '../repos/names-left-in-others.js';
import type { LeftRowsInput, LeftRowsPage } from '../../../rows-left.js';
import { countLeftRowsIn, eraseRowsOlderThanHolderIn } from '../repos/rows-left.js';

/**
 * What these methods use of the provider: its connection and its per-identity cascade. Named here
 * rather than importing the provider class, which imports this file (an import cycle, check:deps).
 */
interface ProviderHandle {
  readonly db: Database.Database;
  cascadeDeleteAgentData(gaii: string): void;
}

export const heldNameMethods = {
  async getHeldNamesRecord(this: ProviderHandle, key?: string): Promise<HeldNamesRecord | null> {
    return readHeldNamesRecord(this.db, key);
  },

  async saveHeldNamesRecord(this: ProviderHandle, record: HeldNamesRecord, key?: string): Promise<void> {
    writeHeldNamesRecord(this.db, record, key);
  },

  async settleInstallsOfDeletedAccounts(this: ProviderHandle, input: { nodeId: string }): Promise<HeldNamesRecord | null> {
    return this.db.transaction(() => settleInstallsIn(this.db, input, id => this.cascadeDeleteAgentData(id)))();
  },

  async settleCredentialsOfDeletedAccounts(this: ProviderHandle): Promise<HeldNamesRecord | null> {
    return this.db.transaction(() => settleCredentialsIn(this.db))();
  },

  async settleNamesLeftInOthers(this: ProviderHandle, input: LeftNamesInput): Promise<LeftNamesPage> {
    return this.db.transaction(() => settleNamesLeftIn(this.db, input))();
  },

  async settleNamesOlderThanHolder(this: ProviderHandle, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
    return this.db.transaction(() => settleNamesOlderThanHolderIn(this.db, input))();
  },

  async countLeftRows(this: ProviderHandle, input: LeftRowsInput): Promise<LeftRowsPage> {
    return countLeftRowsIn(this.db, input);
  },

  async eraseRowsOlderThanHolder(this: ProviderHandle, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
    return this.db.transaction(() => eraseRowsOlderThanHolderIn(this.db, input))();
  },

  async resolveHeldAccountName(this: ProviderHandle, input: {
    name: string; resolution: HeldNameResolution; holderGhii: string | null; namingBefore: string;
    nodeId?: string; rows?: boolean; installs?: boolean; credentials?: boolean;
  }): Promise<HeldNameOutcome> {
    return this.db.transaction(() => resolveHeldNameIn(this.db, input, id => this.cascadeDeleteAgentData(id)))();
  },
};
