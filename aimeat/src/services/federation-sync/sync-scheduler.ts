/**
 * @file src/services/federation-sync/sync-scheduler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Coordinates federation catalogue/memory sync to peers based on the node's
 *   sync mode (bulk/instant/hybrid), debouncing change events into batched sync runs and
 *   applying peer prioritization and throttling from sync-health.
 *
 * @structure
 *   - notifyCatalogueChange(): debounces CSM/action changes into a batched peer sync (instant/hybrid)
 *   - batchTimer / batchedPeerIds: module-level debounce state for the batch window
 *   - scheduleMemoryDrain(): the debounced drain after a memory enqueue (instant/hybrid)
 *   - drainSyncQueue(): catalogue and memory jobs per peer, each marked by its result
 *
 * @version-history
 *   v1.5.0 — 2026-12-24 — A node whose sync interval is longer than a day renews the copies at its peers in a
 *     daily round of their own (federation/replica-life.ts; Jouni, 2026-12-24).
 *   v1.4.0 — 2026-12-23 — A peer that keeps failing is held back alone: a drain leaves its rows waiting and sends the
 *     others theirs (security review portion 46).
 *   v1.3.0 — 2026-12-23 — A peer's `resync_required` is followed by a sync of the whole catalogue
 *     (security review portion 48).
 *   v1.3.0 — 2026-12-23 — Throttling slows the sync to one peer at a time and stops nothing; the round prunes before
 *     it reads the depth; a drain empties every peer's queue, one drain and one scheduled round at a time; a batch
 *     window ends syncBatchDelayMs after its first change (security review portion 39, F-09d8727460,
 *     F-c433bb8d51, F-092894b5e9).
 *   v1.2.0 — 2026-10-16 — The drain sends memory_replicate entries (sendQueuedMemoryEntries) and marks
 *     each by its result; it had marked them 'sent' with no request to a peer. A memory enqueue now
 *     triggers a debounced drain in instant and hybrid mode. The trust_advisory branch is gone:
 *     nothing enqueues that type (QA audit F3-01, S6-06).
 *   v1.1.0 — 2026-09-08 — The debounced flush waits for its enqueues before it drains.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { syncCatalogueToPeer, enqueueCatalogueSync, resetPeerSyncState, type CatalogueSyncResult } from './catalogue-sync.js';
import { replicateMemoryToAllPeers, sendQueuedMemoryEntries, onMemoryReplicationEnqueued } from '../memory/replication.js';
import {
  computePeerPriorities,
  getSyncHealthMetrics,
  isPeerHeldBack,
  incrementActiveSyncs,
  decrementActiveSyncs,
  recordSyncDuration,
  recordSyncAttempt,
} from './internal/sync-health.js';
import { logger } from '../../utils/logger.js';
import { eachAtMost } from '../../utils/each-at-most.js';
import { RENEWAL_ROUND_MS } from '../federation/replica-life.js';

/**
 * One catalogue sync of this scheduler. A peer that answers `resync_required` gets the whole catalogue
 * at the next one, which is how it learns that an action was withdrawn. Until 2026-12-23 no scheduled
 * sync read the word (only syncCatalogueToAllPeers did, which nothing calls).
 */
async function syncPeer(peer: PeerInfo, config: AimeatConfig, storage: Storage): Promise<CatalogueSyncResult> {
  const result = await syncCatalogueToPeer(peer, config, storage);
  if (result.resync_required) resetPeerSyncState(peer.nodeId);
  return result;
}

/** Batch window: accumulate events for 5s before flushing. */
let batchTimer: ReturnType<typeof setTimeout> | null = null;
let batchedPeerIds = new Set<string>();

/**
 * Notify the scheduler that a CSM or action change occurred.
 * In instant/hybrid modes, this triggers batched sync.
 */
export function notifyCatalogueChange(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo>,
): void {
  if (config.syncMode === 'bulk') return; // Bulk mode: only scheduled syncs

  // Collect all active peer IDs for batch sync
  const activePeerIds = [...peers.values()]
    .filter(p => p.status === 'active')
    .map(p => p.nodeId);

  for (const id of activePeerIds) {
    batchedPeerIds.add(id);
  }

  // One batch window: it runs syncBatchDelayMs from its first change. A change inside it joins it and does not
  // move its end, so steady changes cannot hold the batch back.
  if (batchTimer) return;
  batchTimer = setTimeout(() => {
    const peerIds = [...batchedPeerIds];
    batchedPeerIds = new Set();
    batchTimer = null;

    if (peerIds.length === 0) return;

    // Enqueue every sync, THEN drain: until 2026-09-08 the drain was started without waiting for
    // the enqueues, so it could reach the queue before the rows it was meant to carry were in it,
    // and the job sat pending until the next drain (e2e-federation-settlements-sync).
    (async () => {
      for (const peerId of peerIds) {
        await enqueueCatalogueSync(peerId, config, storage).catch(err => {
          logger.warn(`Failed to enqueue catalogue sync for peer ${peerId}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      await drainSyncQueue(config, storage, peers);
    })().catch(err => {
      logger.error('Failed to drain sync queue after catalogue change', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, config.syncBatchDelayMs);
}

/** Debounce timers for the drain that follows a memory enqueue, per storage instance. */
const memoryDrainTimers = new Map<Storage, ReturnType<typeof setTimeout>>();

/**
 * Drain the queue once the batch window after a memory enqueue has passed: in instant and hybrid
 * mode a change leaves at once, not at the next scheduled round. Registered with the memory
 * replication service by startSyncScheduler. The window runs from the first enqueue: until 2026-12-23 each
 * enqueue started it again, so one account's steady writes held back everybody's.
 */
function scheduleMemoryDrain(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  if (config.syncMode === 'bulk' || memoryDrainTimers.has(storage)) return;
  memoryDrainTimers.set(storage, setTimeout(() => {
    memoryDrainTimers.delete(storage);
    drainSyncQueue(config, storage, peers).catch(err => {
      logger.error('Failed to drain sync queue after a memory change', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, config.syncBatchDelayMs));
}

/**
 * How many peers to sync at the same time. Throttling (sync-health.ts) slows the sync to one peer at a time and
 * never stops it: until 2026-12-23 it skipped the drain and the round, which are what empties the queue and renews
 * the failure rate, so a throttled node stayed throttled.
 */
async function peersAtOnce(config: AimeatConfig, storage: Storage): Promise<number> {
  const { throttled, throttleReason } = await getSyncHealthMetrics(storage);
  if (throttled) logger.warn('Sync throttled: one peer at a time', { reason: throttleReason });
  return throttled ? 1 : Math.max(1, config.maxConcurrentSyncs);
}

/** The drain that runs per storage instance, and the one asked for while it ran. */
// process-local: two processes that drain the same queue send one version twice, which the peer takes as one
const drains = new Map<Storage, { running: Promise<void>; next?: Promise<void> }>();

/**
 * Drain the replication queue: dequeue entries and execute syncs, every peer in its priority order, until each
 * peer's queue is empty or the peer stops taking them. A peer that keeps failing is left alone for a while
 * (sync-health.ts isPeerHeldBack) and its rows wait. One drain runs at a time; a call made while one runs gets
 * the drain after it, which sees what was queued before the call.
 */
export function drainSyncQueue(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo>,
): Promise<void> {
  const now = drains.get(storage);
  if (now) {
    const again = (): Promise<void> => drainSyncQueue(config, storage, peers);
    now.next ??= now.running.then(again, again);
    return now.next;
  }
  const running = drainAll(config, storage, peers).finally(() => { drains.delete(storage); });
  drains.set(storage, { running });
  return running;
}

/** One batch per peer in turn, so a peer with a long queue does not hold the others. */
async function drainAll(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Promise<void> {
  const atOnce = await peersAtOnce(config, storage);
  let waiting = computePeerPriorities(peers).map(p => p.peerId).filter(id => !isPeerHeldBack(id));
  while (waiting.length > 0) {
    const more = new Set<string>();
    await eachAtMost(waiting, atOnce, async (peerId) => {
      if (await drainPeer(peerId, config, storage, peers)) more.add(peerId);
    });
    waiting = waiting.filter(id => more.has(id));
  }
}

/** The jobs one batch takes for a peer. */
const DRAIN_BATCH = 10;

/** Send one batch of a peer's jobs. True when more may wait and the peer takes them. */
async function drainPeer(peerId: string, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Promise<boolean> {
    const peer = peers.get(peerId);
    if (!peer) return false;

    // Dequeue entries for this peer
    const entries = await storage.dequeueReplication(peerId, DRAIN_BATCH);
    if (entries.length === 0) return false;

    let takes = true;
    incrementActiveSyncs();
    const startTime = Date.now();

    try {
      // Process catalogue_sync entries
      const catalogueEntries = entries.filter(e => e.type === 'catalogue_sync');
      if (catalogueEntries.length > 0) {
        const result = await syncPeer(peer, config, storage);
        recordSyncAttempt(peer.nodeId, result.success);

        if (result.success) {
          await storage.markReplicationSent(catalogueEntries.map(e => e.id));
        } else {
          await storage.markReplicationFailed(catalogueEntries.map(e => e.id));
          takes = false;
        }
      }

      // Process memory_replicate entries: one single-record send per entry, each marked by its own
      // result. Until 2026-10-16 this branch marked every entry 'sent' and sent nothing.
      const memoryEntries = entries.filter(e => e.type === 'memory_replicate');
      if (memoryEntries.length > 0) {
        const { sent, failed, undelivered, unreachable } = await sendQueuedMemoryEntries(peer, memoryEntries, config, storage);
        // A record its own owner made private or deleted since is kept back here and says nothing about the sync.
        if (sent.length > 0 || undelivered > 0) recordSyncAttempt(peer.nodeId, undelivered === 0);
        if (unreachable || (undelivered > 0 && sent.length === 0)) takes = false;
        await storage.markReplicationSent(sent);
        await storage.markReplicationFailed(failed);
      }

      recordSyncDuration(Date.now() - startTime);
    } catch (err) {
      takes = false;
      recordSyncAttempt(peer.nodeId, false);
      const entryIds = entries.map(e => e.id);
      await storage.markReplicationFailed(entryIds).catch(err => { logger.warn('drainSyncQueue: continuing after a suppressed failure', { error: String(err) }); });
      logger.warn(`Sync queue drain failed for peer ${peer.nodeId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      decrementActiveSyncs();
    }
    return takes && entries.length === DRAIN_BATCH;
}

/**
 * Start the sync scheduler. Runs scheduled sync cycles based on syncIntervalHours.
 * Returns a cleanup function to stop the scheduler.
 */
export function startSyncScheduler(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo>,
): { stop: () => void } {
  const BASE_INTERVAL_MS = config.syncIntervalHours * 3_600_000;

  logger.info('Sync scheduler started', {
    mode: config.syncMode,
    intervalHours: config.syncIntervalHours,
    maxConcurrentSyncs: config.maxConcurrentSyncs,
  });

  // One round at a time: with slow peers a round can outlast the interval, and a second one beside it would send
  // every record the first has not reached yet once more.
  let roundRuns = false;
  let renewalRuns: Promise<void> | null = null;
  const startRound = (): void => {
    if (roundRuns) { logger.warn('Scheduled sync: the last round still runs; the next one waits for its next time'); return; }
    roundRuns = true;
    const round = (): Promise<void> => runScheduledSync(config, storage, peers);
    // A round due while a renewal runs starts after it, and is not left for its next time.
    void (renewalRuns ? renewalRuns.then(round) : round()).finally(() => { roundRuns = false; });
  };

  // The copies this node's records have at its peers run out 168 hours after they arrived. The scheduled
  // round renews them, and with an interval longer than a day it comes too late for that, so the renewals
  // have a round of their own (services/federation/replica-life.ts).
  // process-local: a second process renews the same records once more, and the peer keeps one copy of each
  const renewalTimer = BASE_INTERVAL_MS > RENEWAL_ROUND_MS ? setInterval(() => {
    if (roundRuns || renewalRuns) return;
    renewalRuns = peersAtOnce(config, storage)
      .then(async atOnce => { await replicateMemoryToAllPeers(config, storage, peers, atOnce, { renewals: true }); })
      .catch(err => { logger.warn('Memory renewal round failed', { error: err instanceof Error ? err.message : String(err) }); })
      .finally(() => { renewalRuns = null; });
  }, RENEWAL_ROUND_MS) : null;

  // Initial sync after 60 seconds (allow server startup to complete)
  const initialTimer = setTimeout(startRound, 60_000);

  // Recurring sync with jitter (±25%)
  function scheduleNext(): void {
    const jitter = BASE_INTERVAL_MS * 0.25 * (Math.random() * 2 - 1);
    const nextMs = Math.max(60_000, BASE_INTERVAL_MS + jitter);

    recurringTimer = setTimeout(() => {
      startRound();
      scheduleNext();
    }, nextMs);
  }

  let recurringTimer: ReturnType<typeof setTimeout>;
  scheduleNext();

  const unregisterMemoryDrain = onMemoryReplicationEnqueued(storage, () => scheduleMemoryDrain(config, storage, peers));

  return {
    stop() {
      clearTimeout(initialTimer);
      clearTimeout(recurringTimer);
      if (renewalTimer) clearInterval(renewalTimer);
      // Emptied too: a pending window is what keeps notifyCatalogueChange from opening another.
      if (batchTimer) { clearTimeout(batchTimer); batchTimer = null; }
      unregisterMemoryDrain();
      const memoryTimer = memoryDrainTimers.get(storage);
      if (memoryTimer) { clearTimeout(memoryTimer); memoryDrainTimers.delete(storage); }
      logger.info('Sync scheduler stopped');
    },
  };
}

/**
 * Run a scheduled sync cycle.
 * Prunes old queue entries, syncs the catalogue to all peers, replicates memory and drains the queue.
 */
async function runScheduledSync(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo>,
): Promise<void> {
  try {
    // 1. Prune old queue entries, before the depth is read: jobs for a peer that is gone leave only this way.
    const pruneCutoff = new Date(Date.now() - config.replicationQueueTtlHours * 3_600_000);
    const pruned = await storage.pruneReplicationQueue(pruneCutoff);
    if (pruned > 0) {
      logger.info(`Pruned ${pruned} old replication queue entries`);
    }

    const concurrency = await peersAtOnce(config, storage);
    logger.info('Starting scheduled sync cycle', { mode: config.syncMode, peersAtOnce: concurrency });

    // 2. Sync catalogue to peers by priority
    const priorities = computePeerPriorities(peers);

    for (let i = 0; i < priorities.length; i += concurrency) {
      const batch = priorities.slice(i, i + concurrency);
      await Promise.allSettled(
        batch.map(async (priority) => {
          const peer = peers.get(priority.peerId);
          if (!peer) return;

          incrementActiveSyncs();
          const start = Date.now();
          try {
            const result = await syncPeer(peer, config, storage);
            recordSyncAttempt(peer.nodeId, result.success);
            recordSyncDuration(Date.now() - start);
          } catch (err) {
            logger.warn('sync-scheduler: suppressed failure, continuing', { error: String(err) });
            recordSyncAttempt(peer.nodeId, false);
          } finally {
            decrementActiveSyncs();
          }
        }),
      );
    }

    // 3. Run memory replication cycle, the retraction of withdrawn records included
    await replicateMemoryToAllPeers(config, storage, peers, concurrency).catch(err => {
      logger.warn('Memory replication cycle failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });

    // 4. Drain any queued items
    await drainSyncQueue(config, storage, peers);

    logger.info('Scheduled sync cycle completed');
  } catch (err) {
    logger.error('Scheduled sync cycle failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
