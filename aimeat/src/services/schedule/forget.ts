/**
 * @file src/services/schedule/forget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a deleted schedule takes along: the record that holds its next run for the owner
 *   (instruction-hold.ts) and the owner's question about it.
 *
 *   WHY. The hold keeps the instruction the schedule had before an edit, and it is stored under the
 *   node's own namespace. A delete removed the schedule only, so the text stayed on the node with no
 *   schedule to belong to, the erasure of the account did not reach it, and the owner was still asked
 *   to allow an instruction for a schedule that no longer existed (security review portion 40, C7).
 *
 *   WHO CALLS IT. Every function that deletes a schedule of one of HELD_KINDS outside the erasure of the
 *   account: the owner's or an agent's delete (write.ts), the operator's (routes/admin/scheduler.ts) and
 *   the leftover schedules an older erasure left (services/incident/erasure-leftover-schedules.ts). The erasure
 *   itself drops the hold in its step `scheduled_jobs`, where a failure is reported; the person's
 *   requests go in its step `service_records`.
 * @structure
 *   - forgetSchedule(ctx, job) — after the schedule is deleted; never throws
 *   - removeOrphanInstructionHolds(storage, nodeId) — every start: the holds whose schedule is gone
 * @usage
 *   await storage.deleteScheduledJob(job.id);
 *   await forgetSchedule({ storage, config }, job);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, C7).
 */
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { settleRequestsForRemovedTarget, type PublishStoreCtx } from '../publish-requests/store.js';
import { HELD_KINDS, HOLD_PREFIX, clearInstructionHold, dropInstructionHold } from './instruction-hold.js';

/** Remove the hold of a deleted schedule and settle the owner's question about it as outdated. Never throws. */
export async function forgetSchedule(ctx: PublishStoreCtx, job: ScheduledJobRecord): Promise<void> {
  if (!HELD_KINDS.has(job.type)) return;
  await clearInstructionHold(ctx.storage, ctx.config.nodeId, job.id);
  if (!job.ownerScope) return;
  await settleRequestsForRemovedTarget(ctx, job.ownerScope, 'schedule-instruction', { schedule: job.id }, `the schedule "${job.displayName || job.name}"`);
}

/**
 * Remove the holds whose schedule no longer exists, which a delete or an account erasure before
 * 2026-12-23 left. A hold whose schedule exists is untouched, so this runs at every start. Answers how
 * many it removed.
 */
export async function removeOrphanInstructionHolds(storage: Storage, nodeId: string): Promise<number> {
  let removed = 0;
  for (const rec of await storage.listMemory(`system@${nodeId}`, { prefix: HOLD_PREFIX })) {
    const id = rec.key.slice(HOLD_PREFIX.length);
    if (await storage.getScheduledJob(id)) continue;
    await dropInstructionHold(storage, nodeId, id);
    removed++;
  }
  if (removed) logger.info(`Removed ${removed} held schedule instruction(s) whose schedule no longer exists`);
  return removed;
}
