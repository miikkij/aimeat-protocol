/**
 * @file src/storage/providers/sqlite/methods/agent-misc.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/agent-misc.ts (agentDirectiveMethods,
 *   agentActivityMethods, agentWebhookMethods, sharingGroupMethods), so a fix in one provider finds its twin
 *   by file name. Bodies moved verbatim from the files named in the version history; bound to SqliteStorage
 *   via the prototype merge in ../index.ts.
 * @structure agentDirectiveMethods, agentActivityMethods, agentWebhookMethods, sharingGroupMethods
 * @usage Object.assign(SqliteStorage.prototype, agentDirectiveMethods, agentActivityMethods, agentWebhookMethods, sharingGroupMethods) in ../index.ts
 * @version-history
 *   2026-12-26 — appendDeliveryLog can ask for the agent the delivery was for (security review portion 73,
 *     F-138024cf3e).
 *   2026-12-25 — changeSharingGroupMembers (security review portion 58, coherence C3).
 *   2026-12-16 — patchAgentDirectives (security review portion 20, F-19ece15f24).
 *   v1.0.0 — 2026-10-05 — 20 methods (getAgentDirectives, upsertAgentDirectives, deleteAgentDirectives, …)
 *     moved here from capability-agents.ts; appendDeliveryLog, listDeliveryLog, pruneDeliveryLog moved here
 *     from messaging.ts so the file mirrors postgres-kysely/methods/agent-misc.ts (secaudit 2026-10, M8).
 */
import type {
  AgentDirectivesRecord, OwnerAgentDefaults, SharingGroupMember, SharingGroupRecord, GroupShareRecord, AgentActivityRecord,
  WebhookDeliveryLog,
} from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import type { AgentDirectivesSections } from '../../../repositories/agent-directives.repository.js';
import * as sharingGroupRepo from '../repos/sharing-group.js';
import * as agentDirectivesRepo from '../repos/agent-directives.js';
import * as agentActivityRepo from '../repos/agent-activity.js';

export const agentDirectiveMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Agent Directives ──
  // ══════════════════════════════════════════════════════════

  async getAgentDirectives(this: SqliteStorage, agentGaii: string): Promise<AgentDirectivesRecord | null> {
    return agentDirectivesRepo.getAgentDirectives(this.db, agentGaii);
  },

  async upsertAgentDirectives(this: SqliteStorage, record: AgentDirectivesRecord): Promise<AgentDirectivesRecord> {
    return agentDirectivesRepo.upsertAgentDirectives(this.db, record);
  },

  async patchAgentDirectives(this: SqliteStorage, agentGaii: string, sections: AgentDirectivesSections, updatedAt: string): Promise<AgentDirectivesRecord> {
    return agentDirectivesRepo.patchAgentDirectives(this.db, agentGaii, sections, updatedAt);
  },

  async deleteAgentDirectives(this: SqliteStorage, agentGaii: string): Promise<boolean> {
    return agentDirectivesRepo.deleteAgentDirectives(this.db, agentGaii);
  },

  async getOwnerAgentDefaults(this: SqliteStorage, ownerGaii: string): Promise<OwnerAgentDefaults | null> {
    return agentDirectivesRepo.getOwnerAgentDefaults(this.db, ownerGaii);
  },

  async upsertOwnerAgentDefaults(this: SqliteStorage, record: OwnerAgentDefaults): Promise<OwnerAgentDefaults> {
    return agentDirectivesRepo.upsertOwnerAgentDefaults(this.db, record);
  },
};

export const agentActivityMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Agent Activity ──
  // ══════════════════════════════════════════════════════════

  async recordActivity(this: SqliteStorage, record: AgentActivityRecord): Promise<void> {
    return agentActivityRepo.recordActivity(this.db, record);
  },

  async getActivityHistory(this: SqliteStorage, agentGaii: string, opts?: { days?: number; granularity?: 'daily' | 'hourly' }): Promise<AgentActivityRecord[]> {
    return agentActivityRepo.getActivityHistory(this.db, agentGaii, opts);
  },
};

export const agentWebhookMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Webhook Delivery Log ──
  // ══════════════════════════════════════════════════════════

  async appendDeliveryLog(this: SqliteStorage, log: WebhookDeliveryLog, agentMadeAt?: string): Promise<void> {
    // One connection and no await between the two statements, so no removal comes between them.
    if (agentMadeAt !== undefined
      && !this.db.prepare('SELECT 1 FROM agents WHERE gaii = ? AND createdAt = ?').get(log.agentGaii, agentMadeAt)) return;
    this.db.prepare(
      `INSERT INTO webhook_delivery_log
       (id, agentGaii, event, payload, status, httpStatus, errorMessage, attemptCount, latencyMs, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      log.id,
      log.agentGaii,
      log.event,
      JSON.stringify(log.payload),
      log.status,
      log.httpStatus ?? null,
      log.errorMessage ?? null,
      log.attemptCount,
      log.latencyMs,
      log.createdAt,
    );
  },

  async listDeliveryLog(this: SqliteStorage, agentGaii: string, limit?: number): Promise<WebhookDeliveryLog[]> {
    const rows = this.db.prepare(
      `SELECT * FROM webhook_delivery_log WHERE agentGaii = ? ORDER BY createdAt DESC LIMIT ?`
    ).all(agentGaii, limit ?? 50) as Record<string, unknown>[];

    return rows.map(row => ({
      id: row.id as string,
      agentGaii: row.agentGaii as string,
      event: row.event as string,
      payload: JSON.parse(row.payload as string),
      status: row.status as WebhookDeliveryLog['status'],
      httpStatus: row.httpStatus as number | undefined,
      errorMessage: row.errorMessage as string | undefined,
      attemptCount: row.attemptCount as number,
      latencyMs: row.latencyMs as number,
      createdAt: row.createdAt as string,
    }));
  },

  async pruneDeliveryLog(this: SqliteStorage, agentGaii: string, keepCount: number): Promise<number> {
    const result = this.db.prepare(
      `DELETE FROM webhook_delivery_log
       WHERE agentGaii = ? AND id NOT IN (
         SELECT id FROM webhook_delivery_log WHERE agentGaii = ? ORDER BY createdAt DESC LIMIT ?
       )`
    ).run(agentGaii, agentGaii, keepCount);
    return result.changes;
  },
};

export const sharingGroupMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Sharing Groups ──
  // ══════════════════════════════════════════════════════════

  async createSharingGroup(this: SqliteStorage, record: SharingGroupRecord): Promise<SharingGroupRecord> {
    return sharingGroupRepo.createSharingGroup(this.db, record);
  },

  async getSharingGroup(this: SqliteStorage, id: string): Promise<SharingGroupRecord | null> {
    return sharingGroupRepo.getSharingGroup(this.db, id);
  },

  async listSharingGroups(this: SqliteStorage, ownerGaii: string): Promise<SharingGroupRecord[]> {
    return sharingGroupRepo.listSharingGroups(this.db, ownerGaii);
  },

  async listSharingGroupsByMember(this: SqliteStorage, identifier: string): Promise<SharingGroupRecord[]> {
    return sharingGroupRepo.listSharingGroupsByMember(this.db, identifier);
  },

  async updateSharingGroup(this: SqliteStorage, id: string, updates: Partial<SharingGroupRecord>): Promise<SharingGroupRecord | null> {
    return sharingGroupRepo.updateSharingGroup(this.db, id, updates);
  },

  /** @see SharingGroupRepository.changeSharingGroupMembers */
  async changeSharingGroupMembers(this: SqliteStorage, id: string, change: (members: SharingGroupMember[]) => SharingGroupMember[] | null): Promise<SharingGroupRecord | null> {
    // The read and the write run with no await between them, so no other change of this list lands in between.
    const group = sharingGroupRepo.getSharingGroup(this.db, id);
    const next = group ? change(group.members) : null;
    return next ? sharingGroupRepo.updateSharingGroup(this.db, id, { members: next, updatedAt: new Date().toISOString() }) : null;
  },

  async deleteSharingGroup(this: SqliteStorage, id: string): Promise<boolean> {
    return sharingGroupRepo.deleteSharingGroup(this.db, id);
  },

  async countEntriesReferencingGroup(this: SqliteStorage, groupId: string): Promise<number> {
    return sharingGroupRepo.countEntriesReferencingGroup(this.db, groupId);
  },

  // ── Key-space shares ──

  async createGroupShare(this: SqliteStorage, record: GroupShareRecord): Promise<GroupShareRecord> {
    return sharingGroupRepo.createGroupShare(this.db, record);
  },

  async getGroupShare(this: SqliteStorage, id: string): Promise<GroupShareRecord | null> {
    return sharingGroupRepo.getGroupShare(this.db, id);
  },

  async listGroupSharesByOwner(this: SqliteStorage, ownerGaii: string): Promise<GroupShareRecord[]> {
    return sharingGroupRepo.listGroupSharesByOwner(this.db, ownerGaii);
  },

  async listGroupSharesByGroups(this: SqliteStorage, groupIds: string[]): Promise<GroupShareRecord[]> {
    return sharingGroupRepo.listGroupSharesByGroups(this.db, groupIds);
  },

  async deleteGroupShare(this: SqliteStorage, id: string): Promise<boolean> {
    return sharingGroupRepo.deleteGroupShare(this.db, id);
  },

  async deleteGroupSharesByGroup(this: SqliteStorage, groupId: string): Promise<number> {
    return sharingGroupRepo.deleteGroupSharesByGroup(this.db, groupId);
  },
};
