/**
 * @file src/storage/types/execution-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One run of a schedule in the scheduler's run history (ExecutionLogEntry). The schedule
 *   itself is ScheduledJobRecord in ./organisms-federation.ts.
 * @structure ExecutionLogEntry
 * @usage import type { ExecutionLogEntry } from '../storage/interface.js';
 * @version-history
 *   v1.0.0 — 2026-12-29 — Moved unchanged out of types/organisms-federation.ts (max-file-lines), with
 *     `ownerScope` added (migration 0211; security review portion 92, I-3).
 */

export interface ExecutionLogEntry {
  id: string;
  jobId: string;
  jobName: string;
  /**
   * The account the run was for, as the schedule named it (`ownerScope`, or who made the schedule). The
   * account's erasure finds the row by it when the schedule itself was deleted earlier. Absent on a core job
   * and on a row older than 2026-12-29 whose schedule was gone by then.
   */
  ownerScope?: string;
  /** Mirrors ScheduledJobRecord['type'] — a run log that cannot name a kind cannot explain it. */
  type: 'extension' | 'core' | 'ai' | 'agent_task' | 'workflow' | 'eco-capability' | 'connections-publish' | 'refinery' | 'dataproduct' | 'function';
  extensionName?: string;
  actionId?: string;
  trigger: 'cron' | 'manual' | 'activate';
  result: 'success' | 'error' | 'skipped';
  errorMessage?: string;
  durationMs: number;
  memoryReads: string[];   // memory keys read during execution
  memoryWrites: string[];  // memory keys written during execution
  taskId?: string;         // agent_task fires: the spawned AgentTaskRecord id
  createdAt: string;
}
