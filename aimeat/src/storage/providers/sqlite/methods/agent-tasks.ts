/**
 * @file src/storage/providers/sqlite/methods/agent-tasks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/agent-tasks.ts (agentTaskMethods), so
 *   a fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure agentTaskMethods
 * @usage Object.assign(SqliteStorage.prototype, agentTaskMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — getAgentTasksByIds (repos/agent-task.ts).
 *   2026-12-16 — updateAgentTaskIf and countTaskEventsByAgent (repos/agent-task.ts).
 *   2026-12-16 — listAgentTasks passes excludeStatus (repos/agent-task.ts).
 *   2026-12-13 — completeAgentTaskIfQueued (repos/agent-task.ts).
 *   2026-12-12 — endAgentTaskUnlessEnded (repos/agent-task.ts).
 *   2026-10-31 — countTasksByOwner returns OwnerTaskCounts (done24h and done30d added).
 *   v1.0.0 — 2026-10-05 — 12 methods (createAgentTask, getAgentTask, findLiveTaskByDedupeKey, …) moved here
 *     from capability-agents.ts so the file mirrors postgres-kysely/methods/agent-tasks.ts (secaudit 2026-10,
 *     M8).
 */
import type { AgentTaskRecord, AgentTaskEventRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import type { OwnerTaskCounts } from '../../../repositories/agent-task.repository.js';
import * as agentTaskRepo from '../repos/agent-task.js';

export const agentTaskMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Agent Tasks ──
  // ══════════════════════════════════════════════════════════

  async createAgentTask(this: SqliteStorage, record: AgentTaskRecord): Promise<AgentTaskRecord> {
    return agentTaskRepo.createAgentTask(this.db, record);
  },

  async getAgentTask(this: SqliteStorage, id: string): Promise<AgentTaskRecord | null> {
    return agentTaskRepo.getAgentTask(this.db, id);
  },

  async getAgentTasksByIds(this: SqliteStorage, ids: string[]): Promise<AgentTaskRecord[]> {
    return agentTaskRepo.getAgentTasksByIds(this.db, ids);
  },

  async findLiveTaskByDedupeKey(this: SqliteStorage, agentGaii: string, dedupeKey: string): Promise<AgentTaskRecord | null> {
    return agentTaskRepo.findLiveTaskByDedupeKey(this.db, agentGaii, dedupeKey);
  },

  async listAgentTasks(this: SqliteStorage, agentGaii: string, opts?: { status?: string; excludeStatus?: string; page?: number; perPage?: number }):Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    return agentTaskRepo.listAgentTasks(this.db, agentGaii, opts);
  },

  async listAgentTasksByOwner(this: SqliteStorage, ownerGaii: string, opts?: { status?: string; agentGaii?: string; page?: number; perPage?: number }): Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    return agentTaskRepo.listAgentTasksByOwner(this.db, ownerGaii, opts);
  },

  async updateAgentTask(this: SqliteStorage, id: string, updates: Partial<AgentTaskRecord>): Promise<AgentTaskRecord | null> {
    return agentTaskRepo.updateAgentTask(this.db, id, updates);
  },

  async updateAgentTaskIf(this: SqliteStorage, id: string, when: { status: readonly string[]; updatedAt?: string }, updates: Partial<AgentTaskRecord>): Promise<AgentTaskRecord | null> {
    return agentTaskRepo.updateAgentTaskIf(this.db, id, when, updates);
  },

  async endAgentTaskUnlessEnded(this: SqliteStorage, id: string, status: 'failed' | 'declined', updatedAt: string): Promise<boolean> {
    return agentTaskRepo.endAgentTaskUnlessEnded(this.db, id, status, updatedAt);
  },

  async completeAgentTaskIfQueued(this: SqliteStorage, id: string, at: string): Promise<boolean> {
    return agentTaskRepo.completeAgentTaskIfQueued(this.db, id, at);
  },

  async deleteAgentTask(this: SqliteStorage, id: string): Promise<boolean> {
    return agentTaskRepo.deleteAgentTask(this.db, id);
  },

  async appendTaskEvent(this: SqliteStorage, event: AgentTaskEventRecord): Promise<AgentTaskEventRecord> {
    return agentTaskRepo.appendTaskEvent(this.db, event);
  },

  async listTaskEvents(this: SqliteStorage, taskId: string, opts?: { page?: number; perPage?: number }): Promise<{ events: AgentTaskEventRecord[]; total: number }> {
    return agentTaskRepo.listTaskEvents(this.db, taskId, opts);
  },

  async countTaskEventsByAgent(this: SqliteStorage, agentGaii: string): Promise<number> {
    return agentTaskRepo.countTaskEventsByAgent(this.db, agentGaii);
  },

  async countTasksByAgent(this: SqliteStorage, agentGaii: string): Promise<{ queued: number; active: number; done: number; failed: number }> {
    return agentTaskRepo.countTasksByAgent(this.db, agentGaii);
  },

  async countTasksByOwner(this: SqliteStorage, ownerGaii: string): Promise<Record<string, OwnerTaskCounts>> {
    return agentTaskRepo.countTasksByOwner(this.db, ownerGaii);
  },

  async findStalledTasks(this: SqliteStorage, thresholdMinutes: number): Promise<AgentTaskRecord[]> {
    return agentTaskRepo.findStalledTasks(this.db, thresholdMinutes);
  },
};
