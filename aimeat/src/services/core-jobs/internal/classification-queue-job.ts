/**
 * @file src/services/core-jobs/internal/classification-queue-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hourly core job `core:classification-queue` (TARGET-082 V3, spec §7): works
 *   through the Content Classifier's queues (one per owner or organism under system@<node>, see
 *   classifier.ts) within the day's caps. Items wait there when a cap was reached, when a model call
 *   failed, when a scan queued a prefix, many keys or organism content (services/classification-run/
 *   scan.ts), or when the write hook had more writes than it holds in process.
 *
 *   OFF. With config.classificationMode 'off' the job returns before it reads anything.
 *
 *   WHAT IT LOADS. The item's current text, read by the node for the node's own classifier, which
 *   checks the label's useForAi itself before any model reads it:
 *   - memory in a personal scope: the record at (scope, key);
 *   - memory in an organism scope `organism:<id>`: the freshest record at the exact key, whichever
 *     member identity holds it (services/workspace/write.ts findWorkspaceRecord), and only when the
 *     key is under `organism.<id>.`; for a document address, the text of each of its current copies
 *     (the bare key, `.latest`, `.draft`), once each;
 *   - a stored file or a workspace row: not loaded yet. The loader answers null, and drainQueue
 *     drops such an item from the queue. File and row text comes with V5.
 *   A record that is gone also answers null and leaves the queue.
 *
 *   It also sets the write hook's classifier and its overflow queue at boot (installWriteClassifier),
 *   because both are the classifier's scheduled entry points and this file may import the
 *   classifier without a cycle.
 * @structure QUEUE_BATCH · installWriteClassifier() · queuedItemText() · queuedItemCopies() · runClassificationQueueJob()
 * @usage
 *   installWriteClassifier();
 *   scheduler.registerCoreHandler('classification-queue', () => runClassificationQueueJob(config, storage));
 * @version-history
 *   v1.3.0 — 2026-12-23 — Each current copy of a document is judged by itself (security review
 *     portion 51, F-1651f377f7).
 *   v1.2.0 — 2026-09-30 — A queued organism document is read from its current copies (bare,
 *     `.latest`, `.draft`), because its one label covers them all (TARGET-082, one label per document).
 *   v1.1.0 — 2026-09-29 — The write hook also gets enqueue, for the writes past its in-process limit.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V3. Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { classifyText, drainQueue, enqueue, type QueuedItem } from '../../classification-run/classifier.js';
import { scopeOrganism } from '../../classification/policy.js';
import { documentContentKeys } from '../../classification/labels.js';
import { contentText, setWriteClassifier } from '../../classification/classify-on-write.js';
import { findWorkspaceRecord } from '../../place/find-record.js';

/** How many queued items one run judges at most. */
export const QUEUE_BATCH = 200;

/**
 * Give the write hook (classify-on-write.ts) the classifier. At boot, from registerCoreHandlers:
 * the hook cannot import the classifier itself without closing an import cycle.
 */
export function installWriteClassifier(): void {
  setWriteClassifier(classifyText, enqueue);
}

/** The current text of a queued item in one string, or null when it cannot be loaded (gone, a file or a row). */
export async function queuedItemText(storage: Storage, item: QueuedItem): Promise<string | null> {
  const copies = await queuedItemCopies(storage, item);
  return copies ? contentText(copies.join('\n\n')) : null;
}

/**
 * The current copies of a queued item, one text each, or null when it cannot be loaded. The
 * classifier judges each by itself: joined, a long first copy left nothing of the others to read
 * (security review portion 51, F-1651f377f7).
 */
export async function queuedItemCopies(storage: Storage, item: QueuedItem): Promise<string[] | null> {
  if (item.kind !== 'memory') return null;
  const orgId = scopeOrganism(item.scope);
  if (orgId) {
    if (!item.key.startsWith(`organism.${orgId}.`)) return null;
    // A document's label covers all its copies (labels.ts documentKeyOf), so the classifier reads
    // the current ones: the bare key, `.latest` and `.draft`, each once when they hold the same text.
    const texts: string[] = [];
    for (const key of documentContentKeys(item.key)) {
      const rec = await findWorkspaceRecord(storage, key);
      const text = rec ? contentText(rec.value) : null;
      if (text && !texts.includes(text)) texts.push(text);
    }
    return texts.length ? texts : null;
  }
  const rec = await storage.getMemory(item.scope, item.key);
  const text = rec ? contentText(rec.value) : null;
  return text ? [text] : null;
}

/** One run of the queue job. Answers null when classification is off and nothing was read. */
export async function runClassificationQueueJob(
  config: AimeatConfig, storage: Storage,
): Promise<{ done: number; waiting: number } | null> {
  if (config.classificationMode === 'off') return null;
  const out = await drainQueue({ storage, config }, item => queuedItemCopies(storage, item), QUEUE_BATCH);
  if (out.done > 0 || out.waiting > 0) {
    logger.info(`Classification queue: ${out.done} judged, ${out.waiting} still waiting`);
  }
  return out;
}
