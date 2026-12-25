/**
 * @file src/storage/account-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The condition of a write that is made for an account and can land while the account is
 *   erased, or after it. A read before the write cannot settle it: the erasure can commit between the
 *   two, and a deleted name is released for reuse, so the row would belong to the next holder of the name.
 *
 *   The storage method holds the owner row of each account, asks `settle` what to store now, and stores
 *   it, in one transaction. The erasure takes the same row before it deletes anything (deleteOwner). So
 *   the write is either stored before the erasure, which then finds it, or `settle` runs after the
 *   erasure's commit and sees that the account is gone.
 * @structure AccountHold<T>
 * @usage await storage.createOutboundMessage(row, { accounts: ['alice'], settle: async r => r });
 *   The service side builds it: services/account/late-write.ts.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */

export interface AccountHold<T> {
  /** The account names (owner names, not identities) whose rows are held. */
  accounts: readonly string[];
  /** What to store now: the row, a changed row, or null for nothing. Runs in the write's own transaction. */
  settle: (row: T) => Promise<T | null>;
}
