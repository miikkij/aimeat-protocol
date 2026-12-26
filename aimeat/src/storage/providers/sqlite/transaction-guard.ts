/**
 * @file src/storage/providers/sqlite/transaction-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which SQLite calls wait while another request's transaction is open. better-sqlite3 runs
 *   each statement synchronously, so the only way a write of another request lands inside somebody's
 *   transaction is at an `await` of that transaction, and there it goes with the transaction's
 *   rollback. So every asynchronous storage method waits until the open transaction has ended, and the
 *   reads named here do not.
 *
 *   THE RULE NAMES THE READS, NOT THE WRITES. It named the writes by the first word of the method until
 *   2026-12-25, and about 130 methods with another word (spend, take, claim, put, prune) wrote without
 *   waiting. A new method now waits until it is named here as a read, and a read that waits is slow
 *   for a moment, where a write that does not wait is lost.
 *
 *   A call made from INSIDE the transaction passes, or it would wait for the transaction that waits for
 *   it. A synchronous method (the deserialize* mappers, cascadeDeleteAgentData) is left as it is: it
 *   runs within the call of an asynchronous one, and its callers need the plain value.
 * @structure OTHER_READS · READS_THAT_CLEAR · passesOpenTransaction(name) · guardOpenTransaction(proto)
 * @usage guardOpenTransaction(SqliteStorage.prototype) after every method group is merged (index.ts)
 * @version-history
 *   v1.0.2 — 2026-12-26 — skillVersionBytes is a read (Jouni, 2026-12-26).
 *   v1.0.1 — 2026-12-26 — archivedMemoryBytes is a read (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-25 — Moved from index.ts and turned round (security review portion 58, coherence C6).
 */

/** The first words of a read. */
const READ_VERB = /^(get|list|count|find|has|is|search|sum|query|highest)(?=[A-Z])/;

/** A name that begins as a read and writes. */
const NOT_READS: ReadonlySet<string> = new Set(['countOutboundBounce']);

/** Reads whose names begin with another word. */
export const OTHER_READS: ReadonlySet<string> = new Set([
  'aggregateWorkspaceRows', 'aiDecisionStats', 'aiProvenanceActivity', 'aiProvenanceFacets', 'appFilenamesAmong',
  'appRowStats', 'appSpaceFileGroups', 'appSpaceKeyGroups', 'appSpaceTotalsFor', 'archivedMemoryBytes', 'binnedMemoryBytes',
  'boardAuthorStanding', 'boardPostCounts', 'chunkedUploadsHeldBy', 'consentFacets', 'conversationIdInUse',
  'fileProvenanceIds', 'fileTotalsOver', 'latestPublishMetrics', 'loadDailyHistory', 'loadStats', 'memoryTotalsOver',
  'operatorAccountState', 'organismNames', 'publiclyLinkedProvenanceIds', 'readEphemeralCounter',
  'readStorageFileRange', 'replicationQueueSize', 'replyCounts', 'skillVersionBytes', 'storageFileBlobRefsIn', 'storageFileHolders',
  'summarizeUsageRegions', 'workspaceProvenanceLinks', 'workspaceRowStats', 'workspaceRowUsage',
]);

/**
 * Reads that also remove, or mark, a row whose time has run out. They do not wait: a rollback only
 * brings the row back as it was, and the next read clears it again.
 */
export const READS_THAT_CLEAR: ReadonlySet<string> = new Set([
  'findMatchingConsents', 'getMemory', 'getMemoryByKeys', 'getMemoryByKeysAnyOwner', 'getMemoryForOwners', 'getPost',
  'listAllMemory', 'listAllMemoryMeta', 'listMemory', 'listMemoryForOwners', 'listMemoryMeta', 'listMemoryMetaForOwners',
]);

/** Does a call of this method go on while a transaction of another request is open? */
export function passesOpenTransaction(name: string): boolean {
  return (READ_VERB.test(name) && !NOT_READS.has(name)) || OTHER_READS.has(name);
}

/** What the guard asks of the storage (index.ts). */
interface TransactionState {
  readonly insideTransaction: boolean;
  readonly transactionPending: boolean;
  waitForNoTransaction(): Promise<unknown>;
}

/**
 * Make every asynchronous method on the prototype but the reads wait for the open transaction. With
 * none open, the method starts in the same step as the call, so nothing lands between the two.
 */
export function guardOpenTransaction(proto: Record<string, unknown>): void {
  for (const name of Object.keys(proto)) {
    const fn = proto[name];
    if (typeof fn !== 'function' || fn.constructor.name !== 'AsyncFunction' || passesOpenTransaction(name)) continue;
    const original = fn as (this: TransactionState, ...args: unknown[]) => Promise<unknown>;
    proto[name] = async function (this: TransactionState, ...args: unknown[]): Promise<unknown> {
      if (!this.insideTransaction && this.transactionPending) await this.waitForNoTransaction();
      return original.apply(this, args);
    };
  }
}
