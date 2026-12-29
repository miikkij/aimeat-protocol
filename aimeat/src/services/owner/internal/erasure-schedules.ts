/**
 * @file src/services/owner/internal/erasure-schedules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for the person's schedules: every job that acts in the account,
 *   with the held instruction the node keeps for it under its own namespace and its run log.
 * @structure eraseSchedulesOf(storage, nodeId, name, ghii)
 * @usage await step('scheduled_jobs', () => eraseSchedulesOf(storage, nodeId, name, ghii), …);   // erasure.ts
 * @version-history
 *   v1.2.0 — 2026-12-29 — So does the run log of a schedule deleted before the erasure (security review
 *     portion 92, I-3).
 *   v1.1.0 — 2026-12-25 — The run log of each schedule goes with it (security review portion 61a, coherence Q2).
 *   v1.0.0 — 2026-12-23 — Moved unchanged from erasure.ts, which passed the 800-line limit.
 */
import type { Storage } from '../../../storage/interface.js';
import { dropInstructionHold } from '../../schedule/instruction-hold.js';

/** Answers the line for the deletion log, or null when the account had no schedule and no run of one. */
export async function eraseSchedulesOf(storage: Storage, nodeId: string, name: string, ghii: string): Promise<string | null> {
  const jobs = await storage.listScheduledJobs({});
  // Every job that acts in this account, whoever made it: the account's agents and ecosystem apps
  // stamp their own identity as createdBy, and ownerScope names the account (secaudit2026oct22,
  // owner-erasure:agent-made-schedules-survive-and-rebind).
  const ownerJobs = jobs.filter(j => j.createdBy === ghii || j.createdBy === name
    || j.ownerScope === ghii || j.ownerScope === name);
  // The hold first: it keeps the text of the schedule's earlier instruction, and a failed step runs again on the schedules that are left.
  // The run log next: its rows name the schedule, the memory keys each run read and wrote and its error,
  // and only the operator could read them, until the prune (security review portion 61a, coherence Q2).
  for (const j of ownerJobs) {
    await dropInstructionHold(storage, nodeId, j.id);
    await storage.deleteExecutionLogsOfJob(j.id);
    await storage.deleteScheduledJob(j.id);
  }
  // Last the runs of schedules that were deleted before the erasure: the row names the account itself.
  const earlier = await storage.deleteExecutionLogsOfAccount([ghii, name]);
  if (ownerJobs.length) return `scheduled_jobs:${ownerJobs.length}`;
  return earlier ? `schedule_runs:${earlier}` : null;
}
