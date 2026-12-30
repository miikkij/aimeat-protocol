/**
 * @file agent-task.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for agent task CRUD, events, and stall detection
 * @version-history
 *   2026-12-30 — getAgentTasksByIds: many tasks in one query (security review portion 98, V3-3).
 *   2026-12-25 — updateAgentTask: only the named fields are written (security review portion 61a,
 *     F-a68f42a8de).
 *   2026-12-25 — every write moves a task's updatedAt on, so it names one version of the task.
 *   2026-12-16 — updateAgentTaskIf: a task's fields written only from the status (and version) its writer
 *     read, in one statement (security review portion 19, C3). countTaskEventsByAgent (F-32f1824195).
 *   2026-12-16 — listAgentTasks takes excludeStatus: a stopped agent's own list leaves its queued tasks
 *     out in the query and reads one page (security review portion 19, F-b7956142c5).
 *   2026-12-13 — completeAgentTaskIfQueued: done only while the task is queued, in one statement.
 *   2026-12-12 — endAgentTaskUnlessEnded: end a task only while it has not ended, in one statement.
 *   2026-10-31 — countTasksByOwner rows are OwnerTaskCounts and carry done24h and done30d, done tasks
 *     of the last 24 hours and the last 30 days, rolling (the overview's activity counts).
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import type { AgentTaskRecord, AgentTaskEventRecord } from '../interface.js';

/**
 * One agent's row in countTasksByOwner. `doneToday` = done tasks whose completedAt is on the current
 * UTC day; `doneWeek` = done in the last 7 days; `done24h` = done in the last 24 hours and `done30d` =
 * done in the last 30 days, both rolling from now rather than from a calendar boundary.
 * `lastTaskUpdateAt` = MAX(updatedAt) across the agent's tasks; `lastFailedAt` = MAX(updatedAt) of
 * failed tasks.
 */
export interface OwnerTaskCounts {
  queued: number; active: number; done: number; failed: number;
  doneToday: number; doneWeek: number; done24h: number; done30d: number;
  lastTaskUpdateAt: string | null; lastFailedAt: string | null;
}

/**
 * `updatedAt` is a task's version. Every method here that writes a task stores a later one than it had,
 * the given time or the stored time plus one millisecond, also when the write names no `updatedAt`.
 */
export interface AgentTaskRepository {
  createAgentTask(record: AgentTaskRecord): Promise<AgentTaskRecord>;
  getAgentTask(id: string): Promise<AgentTaskRecord | null>;
  /** The tasks of these ids that exist, each once and in no order, in one query. The caller limits the list. */
  getAgentTasksByIds(ids: string[]): Promise<AgentTaskRecord[]>;
  /**
   * The OPEN task (LIVE_TASK_STATUSES) carrying this commission fingerprint, or null. Backs the
   * one-live-commission guard on POST /v1/agents/:name/tasks: a reload or a second tab re-orders the
   * same job, and the owner gets the run they already have instead of paying for a second one.
   */
  findLiveTaskByDedupeKey(agentGaii: string, dedupeKey: string): Promise<AgentTaskRecord | null>;
  listAgentTasks(agentGaii: string, opts?: {
    status?: string;
    /** Leave out the tasks in this status, in the query, so the total and the page agree. */
    excludeStatus?: string;
    page?: number;
    perPage?: number;
  }): Promise<{ tasks: AgentTaskRecord[]; total: number }>;
  listAgentTasksByOwner(ownerGaii: string, opts?: {
    status?: string;
    agentGaii?: string;
    page?: number;
    perPage?: number;
  }): Promise<{ tasks: AgentTaskRecord[]; total: number }>;
  /**
   * Write the named fields of `updates` and move `updatedAt` on; a field not named stays as stored,
   * so a status another writer set meanwhile is kept. A field named with `undefined` is cleared.
   */
  updateAgentTask(id: string, updates: Partial<AgentTaskRecord>): Promise<AgentTaskRecord | null>;
  /**
   * Write the named fields only while the stored task is in one of `when.status` and, when
   * `when.updatedAt` is given, still at that version, in one statement. The task as stored after the
   * write, or null when the condition no longer held (another writer moved it first). Every writer
   * of a classic task's status goes through this (services/agent-tasks/move.ts).
   */
  updateAgentTaskIf(id: string, when: { status: readonly string[]; updatedAt?: string }, updates: Partial<AgentTaskRecord>): Promise<AgentTaskRecord | null>;
  /**
   * End a task the node no longer needs (a goal that ended, a stuck work), in one statement and only
   * while the task has not ended: an agent that completes it at the same moment keeps its result.
   * True when this call ended it.
   */
  endAgentTaskUnlessEnded(id: string, status: 'failed' | 'declined', updatedAt: string): Promise<boolean>;
  /**
   * Mark a task done only while it is still queued, in one statement (the capability test closing an
   * owner's request that never started). True when the row changed; false when a Start got there first.
   */
  completeAgentTaskIfQueued(id: string, at: string): Promise<boolean>;
  deleteAgentTask(id: string): Promise<boolean>;

  appendTaskEvent(event: AgentTaskEventRecord): Promise<AgentTaskEventRecord>;
  listTaskEvents(taskId: string, opts?: {
    page?: number;
    perPage?: number;
  }): Promise<{ events: AgentTaskEventRecord[]; total: number }>;

  countTasksByAgent(agentGaii: string): Promise<{ queued: number; active: number; done: number; failed: number }>;
  /** How many events the tasks of one agent hold, in one counted query (the statistics recompute). */
  countTaskEventsByAgent(agentGaii: string): Promise<number>;
  /**
   * Aggregate task counts for ALL of an owner's agents in one grouped query (for the bulk
   * `GET /v1/agents?include=stats` overview — avoids N per-agent round trips). Keyed by agentGaii.
   * The fields are described on OwnerTaskCounts; `doneWeek` is the Fleet page's "what your agents
   * did this week", `done24h` and `done30d` the overview's rolling activity counts.
   */
  countTasksByOwner(ownerGaii: string): Promise<Record<string, OwnerTaskCounts>>;
  findStalledTasks(thresholdMinutes: number): Promise<AgentTaskRecord[]>;
}
