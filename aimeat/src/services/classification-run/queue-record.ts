/**
 * @file src/services/classification-run/queue-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the Content Classifier's queues are stored: one record per person or organism
 *   under system@<node> (`classification.queue.of.<owner>`) and the index that lists the queues with
 *   items. classifier.ts fills and drains them; the account erasure removes a person's queue here,
 *   because the record's key and the keys in it name the erased person, and a deleted account name is
 *   released for reuse. Its own file so the erasure does not load the classifier and its model path.
 * @structure INDEX_KEY · queueKey(owner) · QueueIndex · parseIndex(v) · forgetQueueOf(storage, nodeId, owner)
 * @usage await forgetQueueOf(storage, nodeId, 'alice@node');   // services/owner/erasure.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — The key names and the index parser moved unchanged from classifier.ts;
 *     forgetQueueOf() is new (security review portion 31).
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED, updateSystem } from '../classification/system-record.js';

export const INDEX_KEY = 'classification.queue.index';
export const queueKey = (owner: string) => `classification.queue.of.${owner}`;

export type QueueIndex = { queues: Array<{ id: string; n: number }>; next: string | null };
export const parseIndex = (v: unknown): QueueIndex => {
  const x = v as Partial<QueueIndex> | undefined;
  const queues = Array.isArray(x?.queues)
    ? x.queues.filter(q => q && typeof q.id === 'string').map(q => ({ id: q.id, n: typeof q.n === 'number' ? q.n : 0 }))
    : [];
  return { queues, next: typeof x?.next === 'string' ? x.next : null };
};

/** Delete the queue of an erased person and take them off the index. True when there was a queue. */
export async function forgetQueueOf(storage: Storage, nodeId: string, owner: string): Promise<boolean> {
  const removed = await storage.deleteMemory(`system@${nodeId}`, queueKey(owner));
  await updateSystem(storage, nodeId, INDEX_KEY, parseIndex, idx => {
    if (idx.next !== owner && !idx.queues.some(q => q.id === owner)) return UNCHANGED;
    return { queues: idx.queues.filter(q => q.id !== owner), next: idx.next === owner ? null : idx.next };
  });
  return removed;
}
