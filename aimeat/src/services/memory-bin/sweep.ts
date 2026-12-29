/**
 * @file services/memory-bin/sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hand that makes "delete" mean delete.
 *
 *   THE NODE HAD NO DELETE AT ALL UNTIL 2026-09-03, on purpose: a value could be emptied but never
 *   removed, so nothing could be lost by accident. The cost was real — an agent could write memory
 *   through a tool and never clean up after itself, and `memory:delete` was a permission an owner
 *   could grant that reached no tool anywhere. The delete that replaced that principle keeps its
 *   spirit by being undoable for `memoryDeleteGraceDays`, and this is what closes the window.
 *
 *   WITHOUT THIS FILE THE FEATURE IS A LIE. A bin nothing empties is not a delete, it is a rename:
 *   the record stays on disk for ever, the storage bill grows and the word on the button promises
 *   something the system never does. That is the shape this project has been fixing all week — a
 *   permission enforced on no door, a flag no reader reads, a version number describing code it did
 *   not contain — so the sweeper ships in the same commit as the button, not after it.
 *
 *   IT IS THE ONLY CALLER OF purgeDeletedMemory, and that is the only call in the memory path that
 *   destroys anything. Everything else either hides a row or puts it back.
 * @structure sweepMemoryBin(storage, config)
 * @usage started by server-bootstrap/service-init.ts on a timer
 * @version-history
 *   2026-12-29 — A document the sweep ends for good takes the follows of it.
 *   2026-12-23 — A purged record takes the content risk marks that stayed with it in the bin
 *     (services/content/risk-bin.ts; security review portion 41).
 *   2026-12-16 — A workspace document the sweep ends for good (no copy left live or in the bin) takes
 *     its comment thread (services/place/document-purge.ts); the thread stayed for ever
 *     (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   2026-10-16 — The cutoff is computed inside the try, so a grace that is not a number logs a warning
 *     and removes nothing instead of throwing from the timer (QA audit F05a-02).
 *   v1.0.0 — 2026-09-03 — Initial, with the delete it exists to complete.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { binnedRowsBefore, settleRiskOfPurged } from '../content/risk-bin.js';
import { binnedDocumentsBefore, dropThreadsOfPurgedDocuments } from '../place/document-purge.js';
import { dropFollowsOfPurgedDocuments } from '../workspace-follow/store.js';

/**
 * Remove everything that has been in the bin longer than the grace window.
 *
 * A grace of 0 means the operator chose an immediate, final delete. The route already writes the
 * tombstone, so the sweep still has to run — it is what turns that tombstone into a removal — and
 * the cutoff is simply now.
 *
 * Never throws: it runs on a timer with nobody watching, and a failed sweep must leave the node
 * alone rather than take a boot path down with it. The count is logged whenever it is not zero,
 * because "how much did the bin actually release" is the one number an operator asks for.
 */
export async function sweepMemoryBin(storage: Storage, config: AimeatConfig): Promise<number> {
  const graceMs = Math.max(0, config.memoryDeleteGraceDays) * 86_400_000;
  try {
    // Inside the try: a grace that is not a number (AIMEAT_MEMORY_DELETE_GRACE_DAYS=abc) makes
    // toISOString throw, and this runs on a timer with nobody watching.
    const cutoff = new Date(Date.now() - graceMs).toISOString();
    // The workspace documents among the rows about to go, read first: the purge answers a count.
    const docs = config.nodeId ? await binnedDocumentsBefore(storage, cutoff) : [];
    const rows = config.nodeId ? await binnedRowsBefore(storage, cutoff).catch((err: unknown) => {
      logger.warn('memory bin: the records about to go were not listed; their risk marks go with the daily run', { error: String(err) });
      return [];
    }) : [];
    const removed = await storage.purgeDeletedMemory(cutoff);
    if (rows.length) {
      // What was decided on a record's risk marks goes with the record (services/content/risk-bin.ts).
      await settleRiskOfPurged({ storage, config }, rows).catch((err: unknown) =>
        logger.warn('memory bin: the risk marks of purged records stay until the daily run', { error: String(err) }));
    }
    if (docs.length) {
      // A document no copy of which is left takes its comment thread (services/place/document-purge.ts).
      const comments = await dropThreadsOfPurgedDocuments(storage, config, docs).catch((err: unknown) => {
        logger.warn('memory bin: the comment threads of purged documents stay', { error: String(err) });
        return 0;
      });
      if (comments > 0) logger.info('memory bin: comment threads of purged documents removed', { event: 'memory.bin.threads', comments });
      // And nobody follows it any more (services/workspace-follow/store.ts).
      await dropFollowsOfPurgedDocuments({ storage, config }, docs).catch((err: unknown) =>
        logger.warn('memory bin: the follows of purged documents stay', { error: String(err) }));
    }
    if (removed > 0) {
      logger.info('memory bin: records past the grace window removed for good', {
        event: 'memory.bin.swept', removed, cutoff, graceDays: config.memoryDeleteGraceDays,
      });
    }
    return removed;
  } catch (err) {
    logger.warn('memory bin sweep failed', { error: String(err) });
    return 0;
  }
}
