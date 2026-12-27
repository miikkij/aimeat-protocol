/**
 * @file src/storage/providers/postgres-kysely/methods/agent-msg-dispute-invite.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three small domains for the Postgres+Kysely backend: agent messages (AgentMessage —
 *   agent↔owner dashboard inbox/threads), work disputes (Dispute + append-only DisputeAudit ledger),
 *   and email/code organism invitations (Invitation). Translated 1:1 from the Prisma implementation
 *   (mongodb methods/messaging.ts, work.ts, sessions.ts); mappers fold nullable columns back into the
 *   record shapes and jsonb columns (metadata / ruling / audit data / invite workspaces) round-trip.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-25 — updateInvitationIf takes `unused` beside a status: acceptedBy IS NULL too (security review portion 61a, coherence C1).
 *   2026-12-23 — lockDispute (FOR UPDATE), listDisputesPage and the reading options of getDisputeAuditLog (security review portion 43).
 *   2026-12-23 — endInvitationsOf ends an invitation an accept holds too, and takes sentUpTo, which reads a
 *     renewed invitation's time from its renewal.
 *   2026-12-22 — updateInvitationIf, endInvitationsOf, releaseInvitationClaims and
 *     deleteUnusedRegistrationInvitations; an invitation's update writes invitedBy and meta too
 *     (security review portion 37).
 *   2026-12-21 — listInvitationsByHash: every invitation of one hash, oldest first, at most the limit.
 *   2026-12-24 — listMessages takes withPrompt (services/agent/option-prompts.ts).
 *   2026-12-16 — listMessages and listThreads take withoutPendingInbound: a stopped agent's own read
 *     leaves the messages that wait for it out (security review portion 19, coherence C5).
 *   v1.2.0 — 2026-10-25 — transitionDisputeStatus: one conditional UPDATE on the status, so a dispute
 *     is resolved once under concurrent calls (secaudit2026oct22).
 *   v1.1.1 — 2026-10-23 — getCodeInvitationByProvisionedOwner reads with LIMIT 1 (check:unbounded-lists).
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 9 step 0: `AgentMessage.aiProvenanceId` round-trips
 *     (migration 0020), so the owner's client can render the label from the message itself.
 *   v1.0.0 — 2026-07-15 — Phase 5: agent-message + dispute + invitation domains on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type { AgentMessageRecord, DisputeRecord, DisputeAuditEntry } from '../../../interface.js';
import type { DisputeListPage, DisputeListRow } from '../../../repositories/dispute.repository.js';
import type { InvitationCondition, InvitationRecord, InvitationWorkspaceGrant } from '../../../repositories/invitation.repository.js';
import type { AgentMessage, Dispute, DisputeAudit, Invitation } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOrNull = (t: Date | string | null | undefined): string | null => (t == null ? null : iso(t));
const isoOrUndef = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));

// ── Mappers ──────────────────────────────────────────────────

function toMessage(r: Selectable<AgentMessage>): AgentMessageRecord {
  const rec: AgentMessageRecord = {
    id: r.id, agentGaii: r.agentGaii, threadId: r.threadId,
    direction: r.direction as AgentMessageRecord['direction'], senderGaii: r.senderGaii,
    content: r.content, status: r.status as AgentMessageRecord['status'], createdAt: iso(r.createdAt),
  };
  if (r.linkedTaskId) rec.linkedTaskId = r.linkedTaskId;
  if (r.metadata) rec.metadata = r.metadata as unknown as AgentMessageRecord['metadata'];
  if (r.processedAt) rec.processedAt = isoOrUndef(r.processedAt);
  if (r.aiProvenanceId) rec.aiProvenanceId = r.aiProvenanceId;
  return rec;
}

function toDispute(r: Selectable<Dispute>): DisputeRecord {
  return {
    id: r.disputeId, trackingCode: r.trackingCode, status: r.status as DisputeRecord['status'],
    openedBy: r.openedBy, reason: r.reason, ruling: (r.ruling ?? undefined) as DisputeRecord['ruling'],
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}

function toInvitation(r: Selectable<Invitation>): InvitationRecord {
  return {
    id: r.id, tokenHash: r.tokenHash, organismId: r.organismId ?? null,
    orgRole: (r.orgRole ?? 'member') as InvitationRecord['orgRole'],
    type: (r.type ?? 'link') as InvitationRecord['type'],
    workspaces: (r.workspaces ?? []) as unknown as InvitationWorkspaceGrant[],
    email: r.email, emailHash: r.emailHash, invitedBy: r.invitedBy,
    provisionedOwner: r.provisionedOwner ?? null, message: r.message ?? null,
    status: r.status as InvitationRecord['status'],
    createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt),
    acceptedAt: isoOrNull(r.acceptedAt), acceptedBy: r.acceptedBy ?? null,
    returnUrl: r.returnUrl ?? null,
    meta: (r.meta ?? null) as Record<string, unknown> | null,
  };
}

// ── Agent Messages ───────────────────────────────────────────

export const agentMessageMethods = {
  async createMessage(this: PostgresKyselyStorage, record: AgentMessageRecord): Promise<AgentMessageRecord> {
    await this.db.insertInto('AgentMessage').values({
      id: record.id, agentGaii: record.agentGaii, threadId: record.threadId, direction: record.direction,
      senderGaii: record.senderGaii, content: record.content, status: record.status,
      linkedTaskId: record.linkedTaskId ?? null, metadata: jsonb(record.metadata ?? null),
      createdAt: new Date(record.createdAt), processedAt: record.processedAt ? new Date(record.processedAt) : null,
      aiProvenanceId: record.aiProvenanceId ?? null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },
  async getMessage(this: PostgresKyselyStorage, id: string): Promise<AgentMessageRecord | null> {
    const r = await this.db.selectFrom('AgentMessage').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toMessage(r) : null;
  },
  async listMessages(this: PostgresKyselyStorage, agentGaii: string, opts?: { direction?: 'inbound' | 'outbound'; threadId?: string; withoutPendingInbound?: boolean; withPrompt?: boolean; page?: number; perPage?: number }): Promise<{ messages: AgentMessageRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let q = this.db.selectFrom('AgentMessage').where('agentGaii', '=', agentGaii);
    if (opts?.direction) q = q.where('direction', '=', opts.direction);
    if (opts?.threadId) q = q.where('threadId', '=', opts.threadId);
    // The messages that still wait for the agent (inbound and pending), left out for its own read while stopped.
    if (opts?.withoutPendingInbound) q = q.where(eb => eb.or([eb('direction', '!=', 'inbound'), eb('status', '!=', 'pending')]));
    if (opts?.withPrompt) q = q.where(sql<boolean>`("metadata"->'prompt' IS NOT NULL OR "metadata"->'promptAnswer' IS NOT NULL)`);
    const rows = await q.selectAll().orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const countRow = await q.select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst();
    return { messages: rows.map(toMessage), total: Number(countRow?.n ?? 0) };
  },
  async listPendingMessages(this: PostgresKyselyStorage, agentGaii: string): Promise<AgentMessageRecord[]> {
    const rows = await this.db.selectFrom('AgentMessage').selectAll()
      .where('agentGaii', '=', agentGaii).where('status', '=', 'pending').where('direction', '=', 'inbound')
      .orderBy('createdAt', 'asc').execute();
    return rows.map(toMessage);
  },
  async updateMessageStatus(this: PostgresKyselyStorage, id: string, status: string, processedAt?: string): Promise<AgentMessageRecord | null> {
    const data: Record<string, unknown> = { status };
    if (processedAt) data.processedAt = new Date(processedAt);
    const rows = await this.db.updateTable('AgentMessage').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toMessage(rows[0]) : null;
  },
  async listThreads(this: PostgresKyselyStorage, agentGaii: string, opts?: { withoutPendingInbound?: boolean }): Promise<{ threadId: string; lastMessage: string; messageCount: number; updatedAt: string }[]> {
    // The same rows listMessages leaves out with withoutPendingInbound.
    let rows = this.db.selectFrom('AgentMessage').where('agentGaii', '=', agentGaii);
    if (opts?.withoutPendingInbound) rows = rows.where(eb => eb.or([eb('direction', '!=', 'inbound'), eb('status', '!=', 'pending')]));
    const groups = await rows
      .select('threadId')
      .select(eb => eb.fn.countAll<number>().as('cnt'))
      .select(eb => eb.fn.max('createdAt').as('updatedAt'))
      .groupBy('threadId').execute();
    const results: { threadId: string; lastMessage: string; messageCount: number; updatedAt: string }[] = [];
    for (const g of groups) {
      const last = await rows.select('content').where('threadId', '=', g.threadId)
        .orderBy('createdAt', 'desc').limit(1).executeTakeFirst();
      results.push({
        threadId: g.threadId, lastMessage: last?.content ?? '', messageCount: Number(g.cnt),
        updatedAt: g.updatedAt ? iso(g.updatedAt) : '',
      });
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  },
  async countMessagesByAgents(this: PostgresKyselyStorage, agentGaiis: string[]): Promise<Record<string, { total: number; lastMessageAt: string | null }>> {
    const out: Record<string, { total: number; lastMessageAt: string | null }> = {};
    if (agentGaiis.length === 0) return out;
    const grouped = await this.db.selectFrom('AgentMessage')
      .where('agentGaii', 'in', agentGaiis).where('direction', '!=', 'inbound')
      .select('agentGaii')
      .select(eb => eb.fn.countAll<number>().as('total'))
      .select(eb => eb.fn.max('createdAt').as('lastMessageAt'))
      .groupBy('agentGaii').execute();
    for (const row of grouped) {
      out[row.agentGaii] = { total: Number(row.total), lastMessageAt: row.lastMessageAt ? iso(row.lastMessageAt) : null };
    }
    return out;
  },
};

// ── Disputes (Dispute + append-only DisputeAudit) ────────────

export const disputeMethods = {
  async createDispute(this: PostgresKyselyStorage, dispute: DisputeRecord): Promise<DisputeRecord> {
    await this.db.insertInto('Dispute').values({
      disputeId: dispute.id, trackingCode: dispute.trackingCode, status: dispute.status,
      openedBy: dispute.openedBy, reason: dispute.reason, ruling: jsonb(dispute.ruling ?? null),
      createdAt: new Date(dispute.createdAt), updatedAt: new Date(dispute.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return dispute;
  },
  async getDispute(this: PostgresKyselyStorage, id: string): Promise<DisputeRecord | null> {
    const r = await this.db.selectFrom('Dispute').selectAll().where('disputeId', '=', id).executeTakeFirst();
    return r ? toDispute(r) : null;
  },
  async getDisputeByTrackingCode(this: PostgresKyselyStorage, tc: string): Promise<DisputeRecord | null> {
    const r = await this.db.selectFrom('Dispute').selectAll().where('trackingCode', '=', tc).executeTakeFirst();
    return r ? toDispute(r) : null;
  },
  async lockDispute(this: PostgresKyselyStorage, id: string): Promise<DisputeRecord | null> {
    const r = await this.db.selectFrom('Dispute').selectAll().where('disputeId', '=', id).forUpdate().executeTakeFirst();
    return r ? toDispute(r) : null;
  },
  async updateDispute(this: PostgresKyselyStorage, id: string, updates: Partial<DisputeRecord>): Promise<DisputeRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status) data.status = updates.status;
    if (updates.ruling) data.ruling = jsonb(updates.ruling);
    if (updates.updatedAt) data.updatedAt = new Date(updates.updatedAt);
    if (Object.keys(data).length === 0) return this.getDispute(id);
    const rows = await this.db.updateTable('Dispute').set(data as never).where('disputeId', '=', id).returningAll().execute();
    return rows[0] ? toDispute(rows[0]) : null;
  },
  async transitionDisputeStatus(this: PostgresKyselyStorage, id: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean> {
    if (from.length === 0) return false;
    const r = await this.db.updateTable('Dispute').set({ status: to, updatedAt: new Date(updatedAt) } as never)
      .where('disputeId', '=', id).where('status', 'in', [...from]).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async addDisputeAuditEntry(this: PostgresKyselyStorage, disputeId: string, entry: DisputeAuditEntry): Promise<DisputeAuditEntry> {
    await this.db.insertInto('DisputeAudit').values({
      disputeId, sequence: entry.sequence, event: entry.event, actor: entry.actor,
      timestamp: new Date(entry.timestamp), data: jsonb(entry.data), hash: entry.hash, previousHash: entry.previousHash,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return entry;
  },
  async getDisputeAuditLog(this: PostgresKyselyStorage, disputeId: string, opts: { events?: readonly string[]; withoutData?: boolean } = {}): Promise<DisputeAuditEntry[]> {
    if (opts.events && opts.events.length === 0) return [];
    let q = this.db.selectFrom('DisputeAudit').selectAll().where('disputeId', '=', disputeId);
    if (opts.withoutData) {
      q = this.db.selectFrom('DisputeAudit')
        .select(['id', 'disputeId', 'sequence', 'event', 'actor', 'timestamp', 'hash', 'previousHash', sql<Record<string, never>>`'{}'::jsonb`.as('data')])
        .where('disputeId', '=', disputeId) as unknown as typeof q;
    }
    if (opts.events) q = q.where('event', 'in', [...opts.events]);
    // A log written by two calls at once before 2026-12-23 can hold one number twice; the time and the
    // row's id then keep the reading in one order.
    const rows = await q.orderBy('sequence', 'asc').orderBy('timestamp', 'asc').orderBy('id', 'asc').execute();
    return rows.map((r: Selectable<DisputeAudit>) => ({
      sequence: r.sequence, event: r.event, actor: r.actor, timestamp: iso(r.timestamp),
      data: r.data as Record<string, unknown>, hash: r.hash, previousHash: r.previousHash,
    }));
  },
  async listDisputesByProvider(this: PostgresKyselyStorage, gaii: string): Promise<DisputeRecord[]> {
    const workItems = await this.db.selectFrom('Work').select('trackingCode').where('providerGaii', '=', gaii).execute();
    const tcs = workItems.map(w => w.trackingCode);
    if (tcs.length === 0) return [];
    const rows = await this.db.selectFrom('Dispute').selectAll().where('trackingCode', 'in', tcs).orderBy('createdAt').orderBy('id').execute();
    return rows.map(toDispute);
  },
  async listAllDisputes(this: PostgresKyselyStorage, limit = 10000): Promise<DisputeRecord[]> {
    const rows = await this.db.selectFrom('Dispute').selectAll().orderBy('createdAt', 'desc').limit(Math.min(limit, 10000)).execute();
    return rows.map(toDispute);
  },
  async listDisputesPage(this: PostgresKyselyStorage, page: DisputeListPage): Promise<DisputeListRow[]> {
    if (page.statuses && page.statuses.length === 0) return [];
    let q = this.db.selectFrom('Dispute as d').leftJoin('Work as w', 'w.trackingCode', 'd.trackingCode')
      .selectAll('d')
      .select(['w.requesterGaii as wRequester', 'w.providerGaii as wProvider', 'w.costBasePrice as wToll'])
      .select(eb => [
        eb.selectFrom('DisputeAudit as a').select(x => x.fn.min('a.timestamp').as('t'))
          .whereRef('a.disputeId', '=', 'd.disputeId').where('a.event', '=', 'timeout_waiting_operator').as('timedOutAt'),
        eb.selectFrom('DisputeAudit as a').select(x => x.fn.max('a.timestamp').as('t'))
          .whereRef('a.disputeId', '=', 'd.disputeId').where('a.event', '=', 'escalated').as('escalatedAt'),
      ]);
    if (page.statuses) q = q.where('d.status', 'in', [...page.statuses]);
    if (page.after) {
      const { createdAt, id } = page.after;
      q = q.where(eb => eb.or([
        eb('d.createdAt', '>', new Date(createdAt)),
        eb.and([eb('d.createdAt', '=', new Date(createdAt)), eb('d.disputeId', '>', id)]),
      ]));
    }
    const rows = await q.orderBy('d.createdAt', 'asc').orderBy('d.disputeId', 'asc')
      .limit(Math.max(1, Math.min(500, Math.floor(page.limit)))).execute();
    return rows.map(r => ({
      dispute: toDispute(r as unknown as Selectable<Dispute>),
      work: r.wRequester == null ? null : { requesterGaii: r.wRequester, providerGaii: r.wProvider ?? '', toll: Number(r.wToll ?? 0) },
      timedOutAt: isoOrNull(r.timedOutAt),
      escalatedAt: isoOrNull(r.escalatedAt),
    }));
  },
};

// ── Invitations (email / code) ───────────────────────────────

/** The columns of a partial invitation update, shared by the plain and the conditional write. */
function invitationColumns(updates: Partial<InvitationRecord>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (updates.status !== undefined) data.status = updates.status;
  if (updates.acceptedAt !== undefined) data.acceptedAt = updates.acceptedAt ? new Date(updates.acceptedAt) : null;
  if (updates.acceptedBy !== undefined) data.acceptedBy = updates.acceptedBy;
  if (updates.orgRole !== undefined) data.orgRole = updates.orgRole;
  if (updates.workspaces !== undefined) data.workspaces = jsonb(updates.workspaces ?? []);
  if (updates.invitedBy !== undefined) data.invitedBy = updates.invitedBy;
  if (updates.meta !== undefined) data.meta = jsonb(updates.meta);
  return data;
}

export const invitationMethods = {
  async createInvitation(this: PostgresKyselyStorage, rec: InvitationRecord): Promise<void> {
    await this.db.insertInto('Invitation').values({
      id: rec.id, tokenHash: rec.tokenHash, organismId: rec.organismId, orgRole: rec.orgRole,
      type: rec.type ?? 'link', workspaces: jsonb(rec.workspaces ?? []), email: rec.email,
      emailHash: rec.emailHash, invitedBy: rec.invitedBy, provisionedOwner: rec.provisionedOwner ?? null,
      message: rec.message ?? null, status: rec.status, createdAt: new Date(rec.createdAt),
      expiresAt: new Date(rec.expiresAt), acceptedAt: rec.acceptedAt ? new Date(rec.acceptedAt) : null,
      acceptedBy: rec.acceptedBy ?? null, returnUrl: rec.returnUrl ?? null,
      meta: jsonb(rec.meta ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
  },
  async getInvitationByHash(this: PostgresKyselyStorage, tokenHash: string): Promise<InvitationRecord | null> {
    const r = await this.db.selectFrom('Invitation').selectAll().where('tokenHash', '=', tokenHash).executeTakeFirst();
    return r ? toInvitation(r) : null;
  },
  async listInvitationsByHash(this: PostgresKyselyStorage, tokenHash: string, limit: number): Promise<InvitationRecord[]> {
    const rows = await this.db.selectFrom('Invitation').selectAll().where('tokenHash', '=', tokenHash)
      .orderBy('createdAt', 'asc').limit(Math.max(1, Math.min(100, Math.floor(limit)))).execute();
    return rows.map(toInvitation);
  },
  async getInvitation(this: PostgresKyselyStorage, id: string): Promise<InvitationRecord | null> {
    const r = await this.db.selectFrom('Invitation').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toInvitation(r) : null;
  },
  async listInvitationsByOrganism(this: PostgresKyselyStorage, organismId: string, opts?: { status?: InvitationRecord['status'] }): Promise<InvitationRecord[]> {
    let q = this.db.selectFrom('Invitation').selectAll().where('organismId', '=', organismId);
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('createdAt', 'desc').execute()).map(toInvitation);
  },
  async listInvitationsByEmailHash(this: PostgresKyselyStorage, emailHash: string, opts?: { status?: InvitationRecord['status']; type?: InvitationRecord['type'] }): Promise<InvitationRecord[]> {
    let q = this.db.selectFrom('Invitation').selectAll().where('emailHash', '=', emailHash);
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.type) q = q.where('type', '=', opts.type);
    return (await q.orderBy('createdAt', 'desc').execute()).map(toInvitation);
  },
  async countInvitationsByInviter(this: PostgresKyselyStorage, invitedBy: string, opts?: { organismId?: string | null; type?: InvitationRecord['type']; statuses?: InvitationRecord['status'][] }): Promise<number> {
    let q = this.db.selectFrom('Invitation').where('invitedBy', '=', invitedBy);
    if (opts?.organismId === null) q = q.where('organismId', 'is', null);
    if (opts?.organismId) q = q.where('organismId', '=', opts.organismId);
    if (opts?.type) q = q.where('type', '=', opts.type);
    if (opts?.statuses && opts.statuses.length) q = q.where('status', 'in', opts.statuses);
    const r = await q.select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst();
    return Number(r?.n ?? 0);
  },
  async getCodeInvitationByProvisionedOwner(this: PostgresKyselyStorage, owner: string): Promise<InvitationRecord | null> {
    const r = await this.db.selectFrom('Invitation').selectAll()
      .where('type', '=', 'code').where('provisionedOwner', '=', owner)
      .orderBy('createdAt', 'desc').limit(1).executeTakeFirst();
    return r ? toInvitation(r) : null;
  },
  async updateInvitation(this: PostgresKyselyStorage, id: string, updates: Partial<InvitationRecord>): Promise<InvitationRecord | null> {
    const data = invitationColumns(updates);
    if (Object.keys(data).length === 0) return this.getInvitation(id);
    const rows = await this.db.updateTable('Invitation').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toInvitation(rows[0]) : null;
  },
  async updateInvitationIf(this: PostgresKyselyStorage, id: string, when: InvitationCondition, updates: Partial<InvitationRecord>): Promise<InvitationRecord | null> {
    let q = this.db.updateTable('Invitation').set(invitationColumns(updates) as never).where('id', '=', id);
    if ('status' in when) {
      q = q.where('status', '=', when.status);
      if (when.unused) q = q.where('acceptedBy', 'is', null);
    } else {
      q = q.where('status', '=', 'accepted').where('type', '!=', 'code').where('acceptedBy', 'is', null);
      q = 'claimedAt' in when
        ? q.where('acceptedAt', '=', new Date(when.claimedAt))
        : q.where('acceptedAt', '<', new Date(when.claimedBefore));
    }
    const rows = await q.returningAll().execute();
    return rows[0] ? toInvitation(rows[0]) : null;
  },
  async endInvitationsOf(this: PostgresKyselyStorage, inviters: string[], sentUpTo?: string): Promise<number> {
    if (inviters.length === 0) return 0;
    // An admin's edit renews an invitation and makes the admin its sender (services/invitation/standing.ts).
    const upTo = sentUpTo ? new Date(sentUpTo) : new Date();
    const sentBefore = sentUpTo
      ? sql<boolean>`CASE WHEN "meta"->>'renewed_at' IS NULL THEN "createdAt" <= ${upTo} ELSE "meta"->>'renewed_at' <= ${upTo.toISOString()} END`
      : sql<boolean>`TRUE`;
    const cancelled = await this.db.updateTable('Invitation').set({ status: 'cancelled', acceptedAt: null })
      .where(eb => eb.or([eb('status', '=', 'pending'), eb.and([eb('status', '=', 'accepted'), eb('acceptedBy', 'is', null)])]))
      .where('type', '!=', 'code').where('organismId', 'is not', null)
      .where('invitedBy', 'in', inviters).where(sentBefore).executeTakeFirst();
    const deleted = await this.db.deleteFrom('Invitation')
      .where(eb => eb.or([eb('status', '!=', 'accepted'), eb('acceptedBy', 'is', null)]))
      .where('type', '!=', 'code').where('organismId', 'is', null)
      .where('invitedBy', 'in', inviters).where(sentBefore).executeTakeFirst();
    return Number(cancelled.numUpdatedRows ?? 0) + Number(deleted.numDeletedRows ?? 0);
  },
  async releaseInvitationClaims(this: PostgresKyselyStorage, claimedBeforeIso: string): Promise<number> {
    const r = await this.db.updateTable('Invitation').set({ status: 'pending', acceptedAt: null })
      .where('status', '=', 'accepted').where('type', '!=', 'code').where('acceptedBy', 'is', null)
      .where('acceptedAt', '<', new Date(claimedBeforeIso)).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },
  async deleteUnusedRegistrationInvitations(this: PostgresKyselyStorage, expiredBeforeIso: string): Promise<number> {
    const r = await this.db.deleteFrom('Invitation').where('type', '=', 'registration').where('status', '!=', 'accepted')
      .where('expiresAt', '<', new Date(expiredBeforeIso)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async cleanupExpiredInvitations(this: PostgresKyselyStorage, nowIso: string): Promise<number> {
    // Only magic-link invites auto-expire; code invites hold a real account and are reclaimed only
    // by an explicit cancel (which deletes the account). Mirrors the Prisma provider.
    const r = await this.db.updateTable('Invitation').set({ status: 'expired' })
      .where('status', '=', 'pending').where('type', '=', 'link').where('expiresAt', '<=', new Date(nowIso)).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },
};
