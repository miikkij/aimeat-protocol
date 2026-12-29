/**
 * @file src/storage/account-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The condition of a write that is made for an account and can land while the account is
 *   erased, or after it. A read before the write cannot settle it: the erasure can commit between the
 *   two, and a deleted name is released for reuse, so the row would belong to the next holder of the name.
 *
 *   The storage holds the owner row of each account, asks whether the accounts still stand, and stores
 *   the row, in one transaction. The erasure takes the same row before it changes anything
 *   (holdAccountForErasure, the start of its transaction). So the write is either stored before the
 *   erasure, which then finds it, or the question is asked after the erasure's commit and the answer is
 *   that the account is gone.
 *
 *   TWO FORMS OF ONE RULE. `withAccounts` holds the accounts around any storage work, and a writer in the
 *   services uses it through accountsNow (services/account/late-write.ts). An AccountHold is the
 *   parameter of a storage method that can also store a changed row; it is built on withAccounts.
 *
 *   A NEW TABLE that gives a right or stores a credential is written under the hold.
 * @structure AccountHold<T> · WriteWhileStanding · AccountHoldRepository: withAccounts, holdAccountForErasure
 * @usage await storage.createOutboundMessage(row, { accounts: ['alice'], settle: async r => r });
 *   The service side builds it: services/account/late-write.ts.
 * @version-history
 *   v1.2.0 — 2026-12-30 — WriteWhileStanding: the condition around the row of a stored file, after its bytes.
 *   v1.1.0 — 2026-12-25 — withAccounts and holdAccountForErasure (security review portion 58, C1 and C2).
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */

export interface AccountHold<T> {
  /** The account names (owner names, not identities) whose rows are held. */
  accounts: readonly string[];
  /** What to store now: the row, a changed row, or null for nothing. Runs in the write's own transaction. */
  settle: (row: T) => Promise<T | null>;
}

/**
 * The same condition as a function around the write itself, for a storage method that does other work
 * before its row (a file's bytes go to an object store first): only the row is written inside it. It runs
 * the write while the accounts stand and throws when one is gone, with nothing stored. The service side
 * makes it from accountsNow (services/account/late-write.ts).
 */
export type WriteWhileStanding = <T>(write: () => Promise<T>) => Promise<T>;

export interface AccountHoldRepository {
  /**
   * Run `work` in one transaction that holds these accounts (owner names) against their erasure, or in
   * the open transaction when there is one. `work` reads whether the accounts still stand, then writes.
   * Only storage work belongs in it: on SQLite the transaction stops every other write of the node.
   * A transaction of its own runs `work` again after a lost deadlock, so `work` changes nothing outside
   * the storage.
   */
  withAccounts<T>(accounts: readonly string[], work: () => Promise<T>): Promise<T>;
  /**
   * The erasure's side: wait for every write that holds the account, and make the next ones wait until
   * the open transaction ends. Called before the erasure reads or changes a row of the account.
   */
  holdAccountForErasure(name: string): Promise<void>;
}
