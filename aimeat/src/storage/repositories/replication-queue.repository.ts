/**
 * @file src/storage/repositories/replication-queue.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic storage contract for the per-peer federation replication queue —
 *   enqueue pending changes, dequeue a batch for a peer, mark sent/failed, prune aged entries, and
 *   report queue depth. Implemented per storage backend.
 *
 * @structure
 *   - ReplicationQueueRepository: enqueue/dequeueReplication, markReplicationSent/Failed
 *   - pruneReplicationQueue(maxAge) / replicationQueueSize(): maintenance and depth reporting
 *
 * @version-history
 *   2026-12-23 — dequeueReplication also hands out a failed row that is due again: a row that failed once
 *     was never tried again (security review portion 48).
 *   2026-10-16 — replicationQueueSize is the rows not yet sent (status pending) on both providers (decision 2026-10-16).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { ReplicationQueueEntry } from '../interface.js';

/**
 * A row that failed is handed out again this long after its last attempt, until it has been tried this
 * many times in all. A peer that restarts or is past its pace is back within that; a row that keeps
 * failing stays `failed` until the prune takes it.
 */
export const REPLICATION_RETRY_AFTER_MS = 10 * 60_000;
export const REPLICATION_MAX_ATTEMPTS = 5;

export interface ReplicationQueueRepository {
  enqueueReplication(entry: Omit<ReplicationQueueEntry, 'id' | 'attempts' | 'lastAttemptAt' | 'status'>): Promise<string>;
  /** The rows for `peerId` to send now, oldest first: the pending ones, then the failed ones that are
   *  due again (REPLICATION_RETRY_AFTER_MS, REPLICATION_MAX_ATTEMPTS). */
  dequeueReplication(peerId: string, limit: number): Promise<ReplicationQueueEntry[]>;
  markReplicationSent(ids: string[]): Promise<void>;
  markReplicationFailed(ids: string[]): Promise<void>;
  /** Deletes the rows older than `maxAge` and every sent row; answers how many went. */
  pruneReplicationQueue(maxAge: Date): Promise<number>;
  /** The queue depth: rows not yet sent (status pending). Sent and failed rows are not counted. */
  replicationQueueSize(): Promise<number>;
}
