/**
 * @file src/services/ai-jobs/internal/account-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which AI jobs an account's erasure lets go, and the part of that on the node's index of
 *   live jobs. Moved out of service.ts (dropAccountJobs), which passed the 800-line limit
 *   (code-files.md).
 *
 *   The name is free from the erasure's commit, so a job started after the erasure's line belongs to the
 *   next holder of the name (services/owner/internal/erasure-sweeps.ts lineAfterCommit) and stays.
 * @structure startedAfter(line) · dropIndexedJobs(storage, nodeId, account, here, later)
 * @usage const dropped = await dropIndexedJobs(this.storage, nodeId, account, here, startedAfter(queuedUpTo));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial, moved from service.ts; a job started after the line stays (security
 *     review, item 51.4b).
 */
import type { Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { emitAiJobCancel } from '../../event-bus.js';
import { readActiveIndex, readJob, removeFromActiveIndex } from './store.js';
import type { AiJobRecord } from '../types.js';

/** Whether a job was started after `line`. Without a line no job counts as later. */
export function startedAfter(line: string | undefined): (job: AiJobRecord | null) => boolean {
    const at = line === undefined ? Infinity : Date.parse(line);
    return job => !!job && Date.parse(job.queued_at) > at;
}

/**
 * Take the live jobs of `account` and of its agents off the node's index, and tell the node's other
 * processes about each one this process does not run (`here` holds the ones it ran). Answers how many
 * jobs were let go in all, the ones of this process included.
 */
export async function dropIndexedJobs(
    storage: Storage, nodeId: string, account: string, here: readonly string[], later: (job: AiJobRecord | null) => boolean,
): Promise<number> {
    const dropped = new Set(here);
    for (const ref of await readActiveIndex(storage, nodeId)) {
        if (ownerGhiiOf(ref.ownerGhii) !== account) continue;
        // The erased account's stored jobs are gone; one that is there and was started later is not its job.
        if (!here.includes(ref.jobId) && later(await readJob(storage, ref.ownerGhii, ref.jobId))) continue;
        await removeFromActiveIndex(storage, nodeId, ref.jobId);
        if (!here.includes(ref.jobId)) emitAiJobCancel({ nodeId, jobId: ref.jobId });
        dropped.add(ref.jobId);
    }
    return dropped.size;
}
