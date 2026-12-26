/**
 * @file src/storage/repositories/erased-app-remains.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-layer interface for what removed ecosystem apps left in accounts that were
 *   erased before the erasure looked for removed apps (2026-12-25). The start step
 *   services/ecosystem/erased-account-apps-once.ts calls both methods.
 * @structure
 *   - listRemovedAppIdentities(nodeId) — the app identities named on this node that have no app record
 *   - eraseRemovedAppsOfErasedAccount(input) — settle them for one account name nobody holds
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */

/** What one account's leftovers came to. */
export interface ErasedAppRemains {
  /** False when an account holds the name now, or none of the identities could be settled: nothing changed. */
  settled: boolean;
  /** The app identities that were settled. */
  apps: number;
}

export interface ErasedAppRemainsRepository {
  /**
   * Every identity `eco:<app>#<owner>@<nodeId>` that holds something or is named in one of the columns of
   * storage/removed-app-columns.ts and has no ecosystem app record. One small read per column. It reads
   * the apps living accounts removed too: the caller decides by the account name. With `owner`, only
   * that account's (the account export, services/owner-export/internal/ecosystem-app-data.ts).
   */
  listRemovedAppIdentities(nodeId: string, owner?: string): Promise<string[]>;

  /**
   * Settle what these app identities of one erased account left, as the account deletion settles a
   * removed app: the rows they hold go, open work is settled, and the rows other people or the law keep
   * name them by one new pseudonym. In one transaction, which changes nothing when an account holds
   * `owner` at its start or at its end. An identity that is not `eco:<app>#<owner>@<nodeId>`, or that has
   * an app record, is left as it is.
   */
  eraseRemovedAppsOfErasedAccount(input: { owner: string; nodeId: string; identities: string[] }): Promise<ErasedAppRemains>;
}
