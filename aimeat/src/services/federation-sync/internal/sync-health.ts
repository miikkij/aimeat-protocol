/**
 * @file src/services/federation-sync/internal/sync-health.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Monitors federation sync infrastructure health (queue depth, average duration,
 *   failure rate, active syncs, throttle state) and computes per-peer priority scores for sync
 *   ordering. Per RFC v1.6 §32.6.3 (throttling) and §32.6.4 (peer priority).
 *
 * @structure
 *   - SyncHealthMetrics / PeerPriority: exported metric + priority-score shapes
 *   - Module-level counters: rolling sync durations, active count, the attempts of the last hour, each peer's last ones
 *   - recordSyncAttempt() / isPeerHeldBack(): which peer the drain leaves alone for now
 *   - (below) functions recording sync attempts and computing throttle + peer-priority scores
 *
 * @version-history
 *   v1.2.0 — 2026-12-23 — A peer whose last attempts failed is held back alone, for ten minutes at a time, and no
 *     longer comes first in the sync (security review portion 46).
 *   v1.1.0 — 2026-12-23 — The failure rate is of the last hour, not of the life of the process. `throttled` means
 *     one peer at a time (sync-scheduler.ts); isSyncThrottled() is gone, because it answered the state of the last
 *     scheduled round (security review portion 39, F-c433bb8d51).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { getPeerSyncState } from '../catalogue-sync.js';
import { logger } from '../../../utils/logger.js';

export interface SyncHealthMetrics {
  queueDepth: number;
  avgSyncDurationMs: number;
  failureRate: number;         // 0.0–1.0
  activeSyncs: number;
  throttled: boolean;
  throttleReason: string | null;
  lastCheckedAt: string;
}

export interface PeerPriority {
  peerId: string;
  nodeId: string;
  score: number;              // higher = higher priority
  factors: {
    statusWeight: number;     // active=1.0, degraded=0.5
    failureWeight: number;    // 1.0 - (failures / 10)
    lastSyncAge: number;      // hours since last successful sync
    recencyWeight: number;    // older = higher priority
  };
}

/** Track sync durations for average calculation. */
const syncDurations: number[] = [];
const MAX_DURATION_SAMPLES = 100;

/** Track current active sync count. */
let activeSyncCount = 0;

/**
 * The sends of the last hour, for the failure rate. The rate was taken over the life of the process: once it was
 * over the limit the sends stopped, so nothing could lower it again.
 */
const recentAttempts: Array<{ at: number; success: boolean }> = [];
const FAILURE_WINDOW_MS = 3_600_000;
const MAX_ATTEMPT_SAMPLES = 1000;
/** The last outcomes per peer (true: the peer took it), and when the last one was. */
// process-local: a second process asks a failing peer five times itself before it holds it back; the queue is in storage.
const peerOutcomes = new Map<string, { recent: boolean[]; lastAt: number }>();
const OUTCOMES_PER_PEER = 10;
/** A peer is held back after this many attempts when more than half of them failed, the last one too. */
const HOLD_AFTER_ATTEMPTS = 5;
/** A held peer is asked again after this long, the same time a failed queue row waits (REPLICATION_RETRY_AFTER_MS). */
const HOLD_MS = 10 * 60_000;

/** Whether throttling is currently active. */
let isThrottled = false;
let throttleReason: string | null = null;

/** Record a sync duration sample. */
export function recordSyncDuration(durationMs: number): void {
  syncDurations.push(durationMs);
  if (syncDurations.length > MAX_DURATION_SAMPLES) {
    syncDurations.shift();
  }
}

/**
 * Record whether peer `peerId` took what was sent to it. A record this node itself keeps back (gone, private, no
 * consent, classified) is no send and is not recorded.
 */
export function recordSyncAttempt(peerId: string, success: boolean): void {
  recentAttempts.push({ at: Date.now(), success });
  if (recentAttempts.length > MAX_ATTEMPT_SAMPLES) recentAttempts.shift();
  const held = peerOutcomes.get(peerId) ?? { recent: [], lastAt: 0 };
  held.recent.push(success);
  if (held.recent.length > OUTCOMES_PER_PEER) held.recent.shift();
  held.lastAt = Date.now();
  peerOutcomes.set(peerId, held);
}

/** The share of the last hour's sends that failed, 0 when there was none. */
function recentFailureRate(): number {
  const from = Date.now() - FAILURE_WINDOW_MS;
  while (recentAttempts.length > 0 && recentAttempts[0]!.at < from) recentAttempts.shift();
  return recentAttempts.length > 0 ? recentAttempts.filter(a => !a.success).length / recentAttempts.length : 0;
}

/**
 * Whether the drain leaves peer `peerId` alone now: most of its last attempts failed, the last one too,
 * and it was asked less than ten minutes ago. Its rows wait; the other peers are not touched by it. One
 * send that arrives ends it.
 */
export function isPeerHeldBack(peerId: string, now = Date.now()): boolean {
  const o = peerOutcomes.get(peerId);
  if (!o || o.recent.length < HOLD_AFTER_ATTEMPTS || o.recent[o.recent.length - 1]) return false;
  return o.recent.filter(ok => !ok).length * 2 > o.recent.length && now - o.lastAt < HOLD_MS;
}

/** Increment/decrement active sync count. */
export function incrementActiveSyncs(): void { activeSyncCount++; }
export function decrementActiveSyncs(): void { activeSyncCount = Math.max(0, activeSyncCount - 1); }

/**
 * Get current sync health metrics.
 */
export async function getSyncHealthMetrics(storage: Storage): Promise<SyncHealthMetrics> {
  const queueDepth = await storage.replicationQueueSize();

  const avgDuration = syncDurations.length > 0
    ? syncDurations.reduce((a, b) => a + b, 0) / syncDurations.length
    : 0;

  const failureRate = recentFailureRate();

  // Throttling rules per §32.6.3
  const shouldThrottle = queueDepth > 1000 || failureRate > 0.5 || activeSyncCount > 10;

  if (shouldThrottle && !isThrottled) {
    isThrottled = true;
    throttleReason = queueDepth > 1000
      ? `Queue depth ${queueDepth} exceeds 1000`
      : failureRate > 0.5
        ? `Failure rate ${(failureRate * 100).toFixed(1)}% exceeds 50%`
        : `Active syncs ${activeSyncCount} exceeds 10`;
    logger.warn('Sync throttling activated', { reason: throttleReason });
  } else if (!shouldThrottle && isThrottled) {
    isThrottled = false;
    throttleReason = null;
    logger.info('Sync throttling deactivated — conditions cleared');
  }

  return {
    queueDepth,
    avgSyncDurationMs: Math.round(avgDuration),
    failureRate: Math.round(failureRate * 1000) / 1000,
    activeSyncs: activeSyncCount,
    throttled: isThrottled,
    throttleReason,
    lastCheckedAt: new Date().toISOString(),
  };
}

/**
 * Compute peer priority scores for sync ordering.
 * Higher score = higher priority (should sync first).
 *
 * Factors (per §32.6.4):
 * - Peer status (active > degraded)
 * - Consecutive failure count (fewer failures = higher priority)
 * - Time since last successful sync (longer = higher priority), weighed by the failures: a peer that
 *   never synced because it fails every time does not come before one that works
 * A peer held back (isPeerHeldBack) comes after every other one.
 */
export function computePeerPriorities(
  peers: Map<string, PeerInfo>,
): PeerPriority[] {
  const priorities: PeerPriority[] = [];
  const now = Date.now();

  for (const [peerId, peer] of peers) {
    if (peer.status !== 'active' && peer.status !== 'degraded') continue;

    const syncState = getPeerSyncState(peerId);

    // Status weight: active peers get full priority, degraded peers get half
    const statusWeight = peer.status === 'active' ? 1.0 : 0.5;

    // Failure weight: decreases with consecutive failures (0 failures = 1.0, 10+ = 0.0)
    const failureWeight = Math.max(0, 1.0 - (syncState.consecutiveFailures / 10));

    // Last sync age in hours (older = higher recency weight)
    const lastSyncAge = syncState.lastSyncAt
      ? (now - new Date(syncState.lastSyncAt).getTime()) / 3_600_000
      : 999; // Never synced = very high priority

    // Recency weight: normalized 0-1 where older = higher (cap at 168h / 1 week)
    const recencyWeight = Math.min(lastSyncAge / 168, 1.0);

    // Composite score
    const score = (statusWeight * 0.3) + (failureWeight * 0.3) + (recencyWeight * failureWeight * 0.4);

    priorities.push({
      peerId,
      nodeId: peer.nodeId,
      score,
      factors: {
        statusWeight,
        failureWeight,
        lastSyncAge: Math.round(lastSyncAge * 10) / 10,
        recencyWeight: Math.round(recencyWeight * 1000) / 1000,
      },
    });
  }

  // Sort by score descending (highest priority first), the held-back peers last
  const held = new Set(priorities.filter(p => isPeerHeldBack(p.peerId, now)).map(p => p.peerId));
  priorities.sort((a, b) => Number(held.has(a.peerId)) - Number(held.has(b.peerId)) || b.score - a.score);

  return priorities;
}
