/**
 * @file src/services/federation/replica-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a record another node replicates here must meet before it is stored, and the copy
 *   kept of the record it replaced. The route (routes/federation-sync/messaging.ts) verifies who sent
 *   it, whose namespace it may use and which version wins; this file holds the size, the pace and the
 *   number of records one node may keep here.
 *
 *   THE ANSWERS ARE ONES AN OLDER SENDER READS. A sender of any version counts an answer other than
 *   2xx as a record not sent and offers it again in its next round, so each limit is a refusal: 400 for
 *   a body no node writes, 413 QUOTA_EXCEEDED for a value or a new record past the limit, 429
 *   RATE_LIMITED with Retry-After for the pace. A record already here is always renewed.
 *
 *   ONE CONFLICT COPY PER RECORD. The record a newer one replaced is kept for seven days at a fixed key
 *   beside it. Until 2026-12-23 every replacement added a copy and a notice, so a record written each
 *   minute left ten thousand of each in a week.
 * @structure replicateBodyRefusal · takeReplicate · takeBroadcast · replicaRoomRefusal · noteReplicaStored ·
 *   replicaTime · keepConflictCopy
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { storedVisibilitySchema } from '../../utils/visibility-words.js';
import { rateBuckets, type RateTake } from '../rate-buckets.js';
import { NONCE_WINDOW_MS } from '../request/nonce.js';

/** The longest key a replica may have. A person's own write takes 256; what the node writes is longer. */
const KEY_MAX = 512;
const IDENTITY_MAX = 512;

export interface IntakeRefusal { status: number; code: string; message: string }

/** Why the replicate's body is not one this node stores, or null. Asked after the signature. */
export function replicateBodyRefusal(config: Pick<AimeatConfig, 'memoryMaxValueSizeKb'>, body: Record<string, unknown>): IntakeRefusal | null {
  const bad = (message: string): IntakeRefusal => ({ status: 400, code: 'INVALID_INPUT', message });
  const { gaii, key, value, visibility, version } = body;
  if (typeof gaii !== 'string' || gaii.length > IDENTITY_MAX) return bad('gaii is an identity as text.');
  if (typeof key !== 'string' || key.length > KEY_MAX) return bad(`key is text of at most ${KEY_MAX} characters.`);
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return bad('version is a whole number from 1.');
  if (visibility !== undefined && visibility !== null && !storedVisibilitySchema.safeParse(visibility).success) return bad('visibility is one of the words a memory record has.');
  const size = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (size > config.memoryMaxValueSizeKb * 1024) {
    return { status: 413, code: 'QUOTA_EXCEEDED', message: `The value is ${Math.ceil(size / 1024)} kB and one value holds at most ${config.memoryMaxValueSizeKb} kB on this node.` };
  }
  return null;
}

const replicates = rateBuckets(60_000);
const broadcasts = rateBuckets(3_600_000);

/** Counts one replicate from a node against federation.replicates_per_minute, or null with no limit set. */
export function takeReplicate(sourceNode: string, perMinute: number): RateTake | null {
  return perMinute > 0 ? replicates(`replicate:${sourceNode}`, perMinute) : null;
}

/** Counts one broadcast from a node against federation.broadcasts_per_hour, or null with no limit set. */
export function takeBroadcast(sourceNode: string, perHour: number): RateTake | null {
  return perHour > 0 ? broadcasts(`broadcast:${sourceNode}`, perHour) : null;
}

/** How long a counted total is used before the storage is asked again, and at the limit. */
const COUNT_FOR_MS = 60_000;
const COUNT_AT_LIMIT_FOR_MS = 5_000;

// process-local: a second process counts by itself for a minute, so a node may hold a few records more.
const heldByNode = new Map<string, { count: number; at: number }>();

/**
 * Whether `sourceNode` may keep one record MORE here. The count is taken from storage at most once a
 * minute and moved on by noteReplicaStored, so a round of a thousand records asks for it once.
 */
export async function replicaRoomRefusal(deps: { config: AimeatConfig; storage: Storage }, sourceNode: string): Promise<IntakeRefusal | null> {
  const { config, storage } = deps;
  const max = config.federationReplicasMaxPerPeer;
  if (max <= 0) return null;
  const at = `${config.nodeId} ${sourceNode}`;
  let held = heldByNode.get(at);
  const age = held ? Date.now() - held.at : Infinity;
  if (!held || age > COUNT_FOR_MS || (held.count >= max && age > COUNT_AT_LIMIT_FOR_MS)) {
    held = { count: (await storage.listAllMemoryMeta({ prefix: `replica:${sourceNode}:`, limit: 1 })).total, at: Date.now() };
    heldByNode.set(at, held);
  }
  if (held.count < max) return null;
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `This node keeps at most ${max} records of one server, and it holds that many of ${sourceNode}. A record it already holds is still renewed. Its operator changes the limit in federation.replicas_max_per_peer.`,
  };
}

/** A new record of `sourceNode` was stored, so the counted total moves on by one. */
export function noteReplicaStored(config: Pick<AimeatConfig, 'nodeId'>, sourceNode: string): void {
  const held = heldByNode.get(`${config.nodeId} ${sourceNode}`);
  if (held) held.count++;
}

/**
 * The time a replica is stored under: the record's own, as the sender signed it. The retention sweep
 * (cache-cleanup.ts) ages a replica by it, so one that is further ahead of this node's clock than the
 * signed-message window (secaudit2026oct26), or that is no time at all, becomes the time it arrived.
 */
export function replicaTime(timestamp: unknown, now: Date = new Date()): string {
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return Number.isNaN(at) || at > now.getTime() + NONCE_WINDOW_MS ? now.toISOString() : timestamp as string;
}

/**
 * Keep the record a newer replica replaced, private, for seven days, and tell its holder once. The copy
 * stays under the replica prefix: `<key>._conflict_…` put a value the peer chose under any key family of
 * the namespace, where a prefix scan (tracked-response., appmember.) read it as this node's own record
 * (QA audit S6-02).
 */
export async function keepConflictCopy(
  deps: { config: AimeatConfig; storage: Storage }, sourceNode: string, key: string, replaced: MemoryRecord,
): Promise<void> {
  const { config, storage } = deps;
  const conflictKey = `${replaced.key}._conflict_latest`;
  const now = new Date();
  const copy: MemoryRecord = {
    ...replaced,
    key: conflictKey,
    visibility: 'private',
    tags: [...replaced.tags, `conflict:${sourceNode}`],
    ttlHours: 168, // 7 days
    // The time to live counts from here, so a copy written again lives seven days from then.
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  // A copy held from before is replaced, and its holder was told when it was made.
  if (!await storage.createMemoryIfAbsent(copy)) {
    await storage.setMemory(copy);
    return;
  }
  noteReplicaStored(config, sourceNode);
  await storage.createMailboxItem({
    id: `conflict-${randomBytes(8).toString('hex')}`,
    personalNodeId: '',
    type: 'federation_sync',
    fromGaii: `system@${config.nodeId}`,
    toGaii: replaced.ownerGaii,
    payload: JSON.stringify({ type: 'conflict_resolved', key, winner: 'incoming', loser_key: conflictKey }),
    sizeBytes: 0,
    retentionDays: 7,
    expiresAt: new Date(now.getTime() + 7 * 24 * 3600_000).toISOString(),
    createdAt: now.toISOString(),
  });
}
