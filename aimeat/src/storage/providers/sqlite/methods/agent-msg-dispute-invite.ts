/**
 * @file src/storage/providers/sqlite/methods/agent-msg-dispute-invite.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/agent-msg-dispute-invite.ts
 *   (agentMessageMethods, disputeMethods, invitationMethods), so a fix in one provider finds its twin by file
 *   name. Bodies moved verbatim from the files named in the version history; bound to SqliteStorage via the
 *   prototype merge in ../index.ts.
 * @structure agentMessageMethods, disputeMethods, invitationMethods
 * @usage Object.assign(SqliteStorage.prototype, agentMessageMethods, disputeMethods, invitationMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — updateInvitationIf takes `unused` beside a status: acceptedBy IS NULL too (security review portion 61a, coherence C1).
 *   2026-12-25 — updateDispute reads the row it writes with no await between them (security review portion 58, coherence C6).
 *   2026-12-23 — lockDispute, listDisputesPage and the reading options of getDisputeAuditLog (security review portion 43).
 *   2026-12-23 — endInvitationsOf ends an invitation an accept holds too, and takes sentUpTo, which reads a
 *     renewed invitation's time from its renewal.
 *   2026-12-22 — updateInvitationIf, endInvitationsOf, releaseInvitationClaims and
 *     deleteUnusedRegistrationInvitations; an invitation's update writes invitedBy and meta too
 *     (security review portion 37).
 *   2026-12-21 — listInvitationsByHash: every invitation of one hash, oldest first, at most the limit.
 *   2026-12-24 — listMessages passes withPrompt.
 *   2026-12-16 — listMessages and listThreads pass withoutPendingInbound (repos/agent-message.ts).
 *   v1.1.0 — 2026-10-25 — transitionDisputeStatus: one conditional UPDATE on the status, so a dispute
 *     is resolved once under concurrent calls (secaudit2026oct22).
 *   v1.0.0 — 2026-10-05 — 9 methods (createDispute, getDispute, getDisputeByTrackingCode, …) moved here from
 *     work.ts; 10 methods (mapInvitationRow, createInvitation, getInvitationByHash, …) moved here from
 *     extensions-notify.ts; createMessage, getMessage, listMessages, listPendingMessages,
 *     updateMessageStatus, countMessagesByAgents, listThreads moved here from messaging.ts so the file
 *     mirrors postgres-kysely/methods/agent-msg-dispute-invite.ts (secaudit 2026-10, M8).
 */
import type { DisputeRecord, DisputeAuditEntry, AgentMessageRecord } from '../../../interface.js';
import type { DisputeListPage, DisputeListRow } from '../../../repositories/dispute.repository.js';
import type { InvitationCondition, InvitationRecord } from '../../../repositories/invitation.repository.js';
import type { SqliteStorage } from '../index.js';
import * as agentMessageRepo from '../repos/agent-message.js';

export const agentMessageMethods = {
  // ── Agent Messages ──
  // ══════════════════════════════════════════════════════════

  async createMessage(this: SqliteStorage, record: AgentMessageRecord): Promise<AgentMessageRecord> {
    return agentMessageRepo.createMessage(this.db, record);
  },

  async getMessage(this: SqliteStorage, id: string): Promise<AgentMessageRecord | null> {
    return agentMessageRepo.getMessage(this.db, id);
  },

  async listMessages(this: SqliteStorage, agentGaii: string, opts?: { direction?: 'inbound' | 'outbound'; threadId?: string; withoutPendingInbound?: boolean; withPrompt?: boolean; page?: number; perPage?: number }):Promise<{ messages: AgentMessageRecord[]; total: number }> {
    return agentMessageRepo.listMessages(this.db, agentGaii, opts);
  },

  async listPendingMessages(this: SqliteStorage, agentGaii: string): Promise<AgentMessageRecord[]> {
    return agentMessageRepo.listPendingMessages(this.db, agentGaii);
  },

  async updateMessageStatus(this: SqliteStorage, id: string, status: string, processedAt?: string): Promise<AgentMessageRecord | null> {
    return agentMessageRepo.updateMessageStatus(this.db, id, status, processedAt);
  },

  async countMessagesByAgents(this: SqliteStorage, agentGaiis: string[]): Promise<Record<string, { total: number; lastMessageAt: string | null }>> {
    return agentMessageRepo.countMessagesByAgents(this.db, agentGaiis);
  },

  async listThreads(this: SqliteStorage, agentGaii: string, opts?: { withoutPendingInbound?: boolean }): Promise<{ threadId: string; lastMessage: string; messageCount: number; updatedAt: string }[]> {
    return agentMessageRepo.listThreads(this.db, agentGaii, opts);
  },
};

export const disputeMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Disputes ──
  // ══════════════════════════════════════════════════════════

  async createDispute(this: SqliteStorage, dispute: DisputeRecord): Promise<DisputeRecord> {
    this.db.prepare(
      `INSERT INTO disputes (id, trackingCode, status, openedBy, reason, ruling, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      dispute.id, dispute.trackingCode, dispute.status,
      dispute.openedBy, dispute.reason,
      dispute.ruling ? JSON.stringify(dispute.ruling) : null,
      dispute.createdAt, dispute.updatedAt,
    );
    return dispute;
  },

  async getDispute(this: SqliteStorage, id: string): Promise<DisputeRecord | null> {
    const row = this.db.prepare('SELECT * FROM disputes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeDispute(row) : null;
  },

  async getDisputeByTrackingCode(this: SqliteStorage, tc: string): Promise<DisputeRecord | null> {
    const row = this.db.prepare('SELECT * FROM disputes WHERE trackingCode = ?').get(tc) as Record<string, unknown> | undefined;
    return row ? this.deserializeDispute(row) : null;
  },

  async lockDispute(this: SqliteStorage, id: string): Promise<DisputeRecord | null> {
    // storage.transaction holds the one write lock of the database, so a read inside it is already alone.
    return this.getDispute(id);
  },

  async updateDispute(this: SqliteStorage, id: string, updates: Partial<DisputeRecord>): Promise<DisputeRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM disputes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const updated = { ...this.deserializeDispute(row), ...updates };
    this.db.prepare(
      `UPDATE disputes SET trackingCode = ?, status = ?, openedBy = ?, reason = ?, ruling = ?,
       createdAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      updated.trackingCode, updated.status, updated.openedBy, updated.reason,
      updated.ruling ? JSON.stringify(updated.ruling) : null,
      updated.createdAt, updated.updatedAt, id,
    );
    return updated;
  },

  async transitionDisputeStatus(this: SqliteStorage, id: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean> {
    if (from.length === 0) return false;
    const p = from.map(() => '?').join(',');
    const result = this.db.prepare(`UPDATE disputes SET status = ?, updatedAt = ? WHERE id = ? AND status IN (${p})`)
      .run(to, updatedAt, id, ...from);
    return result.changes > 0;
  },

  async addDisputeAuditEntry(this: SqliteStorage, disputeId: string, entry: DisputeAuditEntry): Promise<DisputeAuditEntry> {
    this.db.prepare(
      `INSERT INTO dispute_audit (disputeId, sequence, event, actor, timestamp, data, hash, previousHash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      disputeId, entry.sequence, entry.event, entry.actor,
      entry.timestamp, JSON.stringify(entry.data),
      entry.hash, entry.previousHash,
    );
    return entry;
  },

  async getDisputeAuditLog(this: SqliteStorage, disputeId: string, opts: { events?: readonly string[]; withoutData?: boolean } = {}): Promise<DisputeAuditEntry[]> {
    if (opts.events && opts.events.length === 0) return [];
    const events = opts.events ? ` AND event IN (${opts.events.map(() => '?').join(',')})` : '';
    const rows = this.db.prepare(
      `SELECT sequence, event, actor, timestamp, ${opts.withoutData ? `'{}' AS data` : 'data'}, hash, previousHash
       FROM dispute_audit WHERE disputeId = ?${events} ORDER BY sequence ASC`,
    ).all(disputeId, ...(opts.events ?? [])) as Record<string, unknown>[];
    return rows.map(r => ({
      sequence: r.sequence as number,
      event: r.event as string,
      actor: r.actor as string,
      timestamp: r.timestamp as string,
      data: JSON.parse(r.data as string),
      hash: r.hash as string,
      previousHash: r.previousHash as string,
    }));
  },

  async listDisputesByProvider(this: SqliteStorage, gaii: string): Promise<DisputeRecord[]> {
    // Need to join with work to find by provider
    const rows = this.db.prepare(
      `SELECT d.* FROM disputes d
       INNER JOIN work w ON d.trackingCode = w.trackingCode
       WHERE w.providerGaii = ?`
    ).all(gaii) as Record<string, unknown>[];
    return rows.map(r => this.deserializeDispute(r));
  },

  async listAllDisputes(this: SqliteStorage, limit = 10000): Promise<DisputeRecord[]> {
    const rows = this.db.prepare('SELECT * FROM disputes ORDER BY createdAt DESC LIMIT ?').all(Math.min(limit, 10000)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeDispute(r));
  },

  async listDisputesPage(this: SqliteStorage, page: DisputeListPage): Promise<DisputeListRow[]> {
    if (page.statuses && page.statuses.length === 0) return [];
    const where: string[] = [];
    const params: unknown[] = [];
    if (page.statuses) { where.push(`d.status IN (${page.statuses.map(() => '?').join(',')})`); params.push(...page.statuses); }
    if (page.after) { where.push('(d.createdAt, d.id) > (?, ?)'); params.push(page.after.createdAt, page.after.id); }
    const rows = this.db.prepare(
      `SELECT d.*, w.requesterGaii AS wRequester, w.providerGaii AS wProvider,
         COALESCE(json_extract(w.cost, '$.toll'), json_extract(w.cost, '$.basePrice'), 0) AS wToll,
         (SELECT MIN(a.timestamp) FROM dispute_audit a WHERE a.disputeId = d.id AND a.event = 'timeout_waiting_operator') AS timedOutAt,
         (SELECT MAX(a.timestamp) FROM dispute_audit a WHERE a.disputeId = d.id AND a.event = 'escalated') AS escalatedAt
       FROM disputes d LEFT JOIN work w ON w.trackingCode = d.trackingCode
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY d.createdAt ASC, d.id ASC LIMIT ?`,
    ).all(...params, Math.max(1, Math.min(500, Math.floor(page.limit)))) as Record<string, unknown>[];
    return rows.map(r => ({
      dispute: this.deserializeDispute(r),
      work: r.wRequester == null ? null : { requesterGaii: r.wRequester as string, providerGaii: r.wProvider as string, toll: Number(r.wToll ?? 0) },
      timedOutAt: (r.timedOutAt as string | null) ?? null,
      escalatedAt: (r.escalatedAt as string | null) ?? null,
    }));
  },

  deserializeDispute(this: SqliteStorage, row: Record<string, unknown>): DisputeRecord {
    const record: DisputeRecord = {
      id: row.id as string,
      trackingCode: row.trackingCode as string,
      status: row.status as DisputeRecord['status'],
      openedBy: row.openedBy as string,
      reason: row.reason as string,
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.ruling) record.ruling = JSON.parse(row.ruling as string);
    return record;
  },
};

/** The columns of a partial invitation update, shared by the plain and the conditional write. */
function invitationColumns(updates: Partial<InvitationRecord>): { fields: string[]; values: unknown[] } {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
  if (updates.acceptedAt !== undefined) { fields.push('acceptedAt = ?'); values.push(updates.acceptedAt); }
  if (updates.acceptedBy !== undefined) { fields.push('acceptedBy = ?'); values.push(updates.acceptedBy); }
  if (updates.orgRole !== undefined) { fields.push('orgRole = ?'); values.push(updates.orgRole); }
  if (updates.workspaces !== undefined) { fields.push('workspaces = ?'); values.push(JSON.stringify(updates.workspaces ?? [])); }
  if (updates.invitedBy !== undefined) { fields.push('invitedBy = ?'); values.push(updates.invitedBy); }
  if (updates.meta !== undefined) { fields.push('meta = ?'); values.push(updates.meta ? JSON.stringify(updates.meta) : null); }
  return { fields, values };
}

export const invitationMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Email invitations ──
  // ══════════════════════════════════════════════════════════

  mapInvitationRow(this: SqliteStorage, row: Record<string, unknown>): import('../../../../storage/repositories/invitation.repository.js').InvitationRecord {
    return {
      id: row.id as string,
      tokenHash: row.tokenHash as string,
      organismId: (row.organismId as string | null) ?? null,
      orgRole: (row.orgRole as 'member' | 'admin') ?? 'member',
      type: (row.type as 'link' | 'code' | 'registration') ?? 'link',
      workspaces: row.workspaces ? JSON.parse(row.workspaces as string) : [],
      email: row.email as string,
      emailHash: row.emailHash as string,
      invitedBy: row.invitedBy as string,
      provisionedOwner: (row.provisionedOwner as string | null) ?? null,
      message: (row.message as string | null) ?? null,
      status: row.status as 'pending' | 'accepted' | 'cancelled' | 'expired',
      createdAt: row.createdAt as string,
      expiresAt: row.expiresAt as string,
      acceptedAt: (row.acceptedAt as string | null) ?? null,
      acceptedBy: (row.acceptedBy as string | null) ?? null,
      returnUrl: (row.returnUrl as string | null) ?? null,
      meta: row.meta ? JSON.parse(row.meta as string) : null,
    };
  },

  async createInvitation(this: SqliteStorage, rec: import('../../../../storage/repositories/invitation.repository.js').InvitationRecord): Promise<void> {
    this.db.prepare(
      `INSERT INTO invitations
         (id, tokenHash, organismId, orgRole, type, workspaces, email, emailHash, invitedBy, provisionedOwner, message, status, createdAt, expiresAt, acceptedAt, acceptedBy, returnUrl, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      rec.id, rec.tokenHash, rec.organismId, rec.orgRole, rec.type ?? 'link', JSON.stringify(rec.workspaces ?? []),
      rec.email, rec.emailHash, rec.invitedBy, rec.provisionedOwner ?? null, rec.message ?? null, rec.status,
      rec.createdAt, rec.expiresAt, rec.acceptedAt ?? null, rec.acceptedBy ?? null, rec.returnUrl ?? null,
      rec.meta ? JSON.stringify(rec.meta) : null,
    );
  },

  async getInvitationByHash(this: SqliteStorage, tokenHash: string): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord | null> {
    const row = this.db.prepare('SELECT * FROM invitations WHERE tokenHash = ? LIMIT 1').get(tokenHash) as Record<string, unknown> | undefined;
    return row ? this.mapInvitationRow(row) : null;
  },

  async listInvitationsByHash(this: SqliteStorage, tokenHash: string, limit: number): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord[]> {
    const rows = this.db.prepare('SELECT * FROM invitations WHERE tokenHash = ? ORDER BY createdAt ASC LIMIT ?')
      .all(tokenHash, Math.max(1, Math.min(100, Math.floor(limit)))) as Record<string, unknown>[];
    return rows.map(row => this.mapInvitationRow(row));
  },

  async getInvitation(this: SqliteStorage, id: string): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord | null> {
    const row = this.db.prepare('SELECT * FROM invitations WHERE id = ? LIMIT 1').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapInvitationRow(row) : null;
  },

  async listInvitationsByOrganism(this: SqliteStorage, organismId: string, opts?: { status?: string }): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord[]> {
    const rows = opts?.status
      ? this.db.prepare('SELECT * FROM invitations WHERE organismId = ? AND status = ? ORDER BY createdAt DESC').all(organismId, opts.status) as Record<string, unknown>[]
      : this.db.prepare('SELECT * FROM invitations WHERE organismId = ? ORDER BY createdAt DESC').all(organismId) as Record<string, unknown>[];
    return rows.map((r) => this.mapInvitationRow(r));
  },

  async listInvitationsByEmailHash(this: SqliteStorage, emailHash: string, opts?: { status?: string; type?: string }): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord[]> {
    const where: string[] = ['emailHash = ?'];
    const values: unknown[] = [emailHash];
    if (opts?.status) { where.push('status = ?'); values.push(opts.status); }
    if (opts?.type) { where.push('type = ?'); values.push(opts.type); }
    const rows = this.db.prepare(
      `SELECT * FROM invitations WHERE ${where.join(' AND ')} ORDER BY createdAt DESC`
    ).all(...values) as Record<string, unknown>[];
    return rows.map((r) => this.mapInvitationRow(r));
  },

  async countInvitationsByInviter(this: SqliteStorage, invitedBy: string, opts?: { organismId?: string | null; type?: 'link' | 'code'; statuses?: string[] }): Promise<number> {
    const where: string[] = ['invitedBy = ?'];
    const values: unknown[] = [invitedBy];
    if (opts?.organismId === null) where.push('organismId IS NULL');
    if (opts?.organismId) { where.push('organismId = ?'); values.push(opts.organismId); }
    if (opts?.type) { where.push('type = ?'); values.push(opts.type); }
    if (opts?.statuses && opts.statuses.length) {
      where.push(`status IN (${opts.statuses.map(() => '?').join(', ')})`);
      values.push(...opts.statuses);
    }
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM invitations WHERE ${where.join(' AND ')}`).get(...values) as { n: number };
    return row.n;
  },

  async getCodeInvitationByProvisionedOwner(this: SqliteStorage, owner: string): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord | null> {
    const row = this.db.prepare(
      "SELECT * FROM invitations WHERE type = 'code' AND provisionedOwner = ? ORDER BY createdAt DESC LIMIT 1"
    ).get(owner) as Record<string, unknown> | undefined;
    return row ? this.mapInvitationRow(row) : null;
  },

  async updateInvitation(this: SqliteStorage, id: string, updates: Partial<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord>): Promise<import('../../../../storage/repositories/invitation.repository.js').InvitationRecord | null> {
    const { fields, values } = invitationColumns(updates);
    if (fields.length) {
      values.push(id);
      this.db.prepare(`UPDATE invitations SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    }
    return this.getInvitation(id);
  },

  async updateInvitationIf(this: SqliteStorage, id: string, when: InvitationCondition, updates: Partial<InvitationRecord>): Promise<InvitationRecord | null> {
    const { fields, values } = invitationColumns(updates);
    const claim = "status = 'accepted' AND type != 'code' AND acceptedBy IS NULL";
    const [condition, value] = 'status' in when ? [when.unused ? 'status = ? AND acceptedBy IS NULL' : 'status = ?', when.status]
      : 'claimedAt' in when ? [`${claim} AND acceptedAt = ?`, when.claimedAt]
        : [`${claim} AND acceptedAt < ?`, when.claimedBefore];
    const row = this.db.prepare(`UPDATE invitations SET ${fields.join(', ')} WHERE id = ? AND ${condition} RETURNING *`)
      .get(...values, id, value) as Record<string, unknown> | undefined;
    return row ? this.mapInvitationRow(row) : null;
  },

  async endInvitationsOf(this: SqliteStorage, inviters: string[], sentUpTo?: string): Promise<number> {
    if (inviters.length === 0) return 0;
    const sent = `type != 'code' AND invitedBy IN (${inviters.map(() => '?').join(', ')})${sentUpTo ? " AND julianday(COALESCE(json_extract(meta, '$.renewed_at'), createdAt)) <= julianday(?)" : ''}`;
    const params = sentUpTo ? [...inviters, sentUpTo] : inviters;
    const cancelled = this.db.prepare(
      `UPDATE invitations SET status = 'cancelled', acceptedAt = NULL WHERE (status = 'pending' OR (status = 'accepted' AND acceptedBy IS NULL)) AND organismId IS NOT NULL AND ${sent}`
    ).run(...params).changes;
    const deleted = this.db.prepare(
      `DELETE FROM invitations WHERE (status != 'accepted' OR acceptedBy IS NULL) AND organismId IS NULL AND ${sent}`
    ).run(...params).changes;
    return cancelled + deleted;
  },

  async releaseInvitationClaims(this: SqliteStorage, claimedBeforeIso: string): Promise<number> {
    return this.db.prepare(
      "UPDATE invitations SET status = 'pending', acceptedAt = NULL WHERE status = 'accepted' AND type != 'code' AND acceptedBy IS NULL AND acceptedAt < ?"
    ).run(claimedBeforeIso).changes;
  },

  async deleteUnusedRegistrationInvitations(this: SqliteStorage, expiredBeforeIso: string): Promise<number> {
    return this.db.prepare("DELETE FROM invitations WHERE type = 'registration' AND status != 'accepted' AND expiresAt < ?")
      .run(expiredBeforeIso).changes;
  },

  async cleanupExpiredInvitations(this: SqliteStorage, nowIso: string): Promise<number> {
    // Only magic-link invites auto-expire. Code invites provisioned a real account, so they are
    // reclaimed by an explicit cancel (which deletes the account) — never blindly swept to 'expired'.
    const result = this.db.prepare(
      `UPDATE invitations SET status = 'expired' WHERE status = 'pending' AND type = 'link' AND expiresAt <= ?`
    ).run(nowIso);
    return result.changes;
  },
};
