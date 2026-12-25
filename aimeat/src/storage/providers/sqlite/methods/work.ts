/**
 * @file src/storage/providers/sqlite/methods/work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work methods, the twin of postgres-kysely/methods/work.ts. Extracted from sqlite/index.ts
 *   to satisfy max-file-lines; bodies verbatim, bound to SqliteStorage via prototype merge. The board
 *   history below now belongs to methods/boards.ts.
 * @version-history
 *   2026-12-25 — updateWork reads the row it writes with no await between them (security review portion 58, coherence C6).
 *   2026-12-24 — listWorkToForget, setWorkForgetAsk and forgetWorkParty (../repos/work-forget.ts; Jouni, 2026-12-24).
 *   2026-12-24 — Work round-trips deliveredAt, when the provider delivered (migration 0181).
 *   2026-12-23 — listUnsettledWorkNodes; appendWorkStep brings no name or words of an erased party back (security
 *     review portion 47).
 *   2026-12-15 — listUnsettledFederatedWork, markWorkSettled and reopenWorkSettlement (federation phase 5.4).
 *   2026-12-15 — Work round-trips federation (work between two servers, migration 0167); appendWorkStep
 *     adds one signed step in one UPDATE (federation phase 5.3).
 *   2026-12-14 — Work round-trips deliveryMetadata, what the provider adds about the delivery (migration 0165).
 *   v1.10.0 — 2026-10-25 — transitionWorkStatus: one conditional UPDATE on the status, so an escrow is
 *     settled or returned once under concurrent calls (secaudit2026oct22).
 *   v1.9.0 — 2026-10-11 — deserializeWork reads a stored `cost.basePrice` as `cost.toll`, the escrowed
 *     pacing amount (a morsel is pacing, not a price).
 *   v1.8.0 — 2026-10-08 — Work round-trips aiProvenanceId, the record of the delivered output
 *     (migration 0098, aiprov D8).
 *   v1.7.0 — 2026-10-05 — createAction, getAction, listActions, deleteAction, listActionsByProvider,
 *     countActionsForProviders, updateAction, deserializeAction moved to actions.ts; addTransaction,
 *     getTransactions, findTransactionByTrackingCode, listAllTransactions, deserializeTransaction moved to
 *     wallet.ts; 27 methods (createBoard, getBoard, listBoards, …) moved to boards.ts; createOtk, getOtk,
 *     consumeOtk, deserializeOtk moved to otk.ts; setNodeKey, getNodeKey moved to system.ts; 9 methods
 *     (createDispute, getDispute, getDisputeByTrackingCode, …) moved to agent-msg-dispute-invite.ts so the
 *     file mirrors postgres-kysely/methods/work.ts (secaudit 2026-10, M8).
 *   v1.6.0 — 2026-09-09 — deleteActionsByProvider and deleteTransactions deleted: no caller.
 *   v1.5.1 — 2026-09-08 — The twin the v1.1.0 note warns about is gone: ../repos/board.ts and ten
 *     other repos files nothing imported were deleted after the E2E coverage sweep executed none of
 *     them on either backend. The methods here were the live ones all along.
 *   v1.5.0 — 2026-08-30 — boards.rules round-trips; updateBoardRules, updatePostExpiry and
 *     boardAuthorStanding (posts, thanks, first post per author in one grouped query); listReplies
 *     and replyCounts, since listPosts leaves replies out and nothing listed them.
 *   v1.4.0 — 2026-08-30 — listPosts pages in SQL (expiry, cursor with an id tie-break, LIMIT) instead
 *     of loading the whole board and deleting expired rows as a side effect of a read; deleteBoard
 *     removes the board's subscriptions with its posts.
 *   v1.3.0 — 2026-08-17 — pruneExpiredBoardPosts: one cross-board TTL DELETE for the cleanup job
 *     (which used to page 10,000 posts per board through listPosts just for its side-effect delete).
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 9 step 0: board posts round-trip `aiProvenanceId`.
 *     NOTE FOR WHOEVER TOUCHES BOARDS NEXT: ../repos/board.ts is a second, complete implementation
 *     of this same board domain and NOTHING IMPORTS IT. The methods here are the live ones (they are
 *     what index.ts merges onto the prototype). This was found the expensive way — by editing the
 *     repo file, watching the test still fail, and only then discovering the twin.
 *   v1.2.0 — 2026-08-16 — The wallet ledger resolves the principal on both sides, the way
 *     creditBalance/debitBalance already did: a row written with an agent GAII is filed under the
 *     owner GHII (initiatorGaii keeps who acted), and a lookup by an agent GAII resolves too, so the
 *     federation replay guard still finds what it wrote. Before this, an agent earning on a work item
 *     moved the owner balance and left a row no wallet surface could see.
 *   v1.0.0 — 2026-07-13 — Extracted from providers/sqlite/index.ts (max-file-lines)
 */
import type { SignedWorkStep, WorkFederation, WorkForgetAsk, WorkForgetResult, WorkRecord, WorkToForget } from '../../../interface.js';
import { ERASED_PARTY_PREFIX, erasedPartyTraceIn } from '../../../erased-party.js';
import { forgetWorkParty, listWorkToForget, setWorkForgetAsk } from '../repos/work-forget.js';
import type { SqliteStorage } from '../index.js';

/**
 * The `cost` JSON column as a WorkRecord reads it. A row written by 3.26.x names the escrowed pacing
 * amount `basePrice`; it reads as `toll` (a morsel is pacing, not a price). No migration.
 */
function readStoredWorkCost(json: string): WorkRecord['cost'] {
  const raw = (JSON.parse(json) ?? {}) as Partial<WorkRecord['cost']> & { basePrice?: number };
  const { basePrice, ...rest } = raw;
  return { networkFee: 0, total: 0, inEscrow: 0, ...rest, toll: rest.toll ?? basePrice ?? 0 };
}

export const workMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Work ──
  // ══════════════════════════════════════════════════════════

  async createWork(this: SqliteStorage, work: WorkRecord): Promise<WorkRecord> {
    this.db.prepare(
      `INSERT INTO work (trackingCode, status, actionId, providerGaii, requesterGaii, input, output, cost, ttlExpiresAt, callbackUrl, rating, createdAt, updatedAt, aiProvenanceId, deliveryMetadata, federation, deliveredAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      work.trackingCode, work.status, work.actionId,
      work.providerGaii, work.requesterGaii,
      JSON.stringify(work.input), work.output ? JSON.stringify(work.output) : null,
      JSON.stringify(work.cost), work.ttlExpiresAt,
      work.callbackUrl ?? null,
      work.rating ? JSON.stringify(work.rating) : null,
      work.createdAt, work.updatedAt,
      work.aiProvenanceId ?? null,
      work.deliveryMetadata !== undefined ? JSON.stringify(work.deliveryMetadata) : null,
      work.federation ? JSON.stringify(work.federation) : null,
      work.deliveredAt ?? null,
    );
    return work;
  },

  async getWork(this: SqliteStorage, trackingCode: string): Promise<WorkRecord | null> {
    const row = this.db.prepare('SELECT * FROM work WHERE trackingCode = ?').get(trackingCode) as Record<string, unknown> | undefined;
    return row ? this.deserializeWork(row) : null;
  },

  async updateWork(this: SqliteStorage, trackingCode: string, updates: Partial<WorkRecord>): Promise<WorkRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM work WHERE trackingCode = ?').get(trackingCode) as Record<string, unknown> | undefined;
    if (!row) return null;
    const updated = { ...this.deserializeWork(row), ...updates };
    this.db.prepare(
      `UPDATE work SET status = ?, actionId = ?, providerGaii = ?, requesterGaii = ?,
       input = ?, output = ?, cost = ?, ttlExpiresAt = ?, callbackUrl = ?, rating = ?,
       createdAt = ?, updatedAt = ?, aiProvenanceId = ?, deliveryMetadata = ?, federation = COALESCE(?, federation), deliveredAt = ? WHERE trackingCode = ?`
    ).run(
      updated.status, updated.actionId, updated.providerGaii, updated.requesterGaii,
      JSON.stringify(updated.input), updated.output ? JSON.stringify(updated.output) : null,
      JSON.stringify(updated.cost), updated.ttlExpiresAt,
      updated.callbackUrl ?? null,
      updated.rating ? JSON.stringify(updated.rating) : null,
      updated.createdAt, updated.updatedAt,
      updated.aiProvenanceId ?? null,
      updated.deliveryMetadata !== undefined ? JSON.stringify(updated.deliveryMetadata) : null,
      // Only a federation the caller gives is written: the stored one keeps the steps appendWorkStep added meanwhile.
      updates.federation ? JSON.stringify(updates.federation) : null,
      updated.deliveredAt ?? null,
      trackingCode,
    );
    return updated;
  },

  async appendWorkStep(this: SqliteStorage, trackingCode: string, step: SignedWorkStep, route?: Pick<WorkFederation, 'via' | 'network' | 'agreement'>): Promise<boolean> {
    // One UPDATE that appends to the stored array, so two steps written at once both stay; the route
    // is set in the same write.
    const appended = `json_insert(federation, '$.steps[#]', json(?))`;
    // In the same write: no step that names an erased party of this server, or holds its words, comes onto the row.
    const trace = erasedPartyTraceIn(step.text);
    const own = `(CASE json_extract(federation, '$.side') WHEN 'provider' THEN providerGaii ELSE requesterGaii END)`;
    const kept = trace ? ` AND NOT (substr(${own}, 1, ${ERASED_PARTY_PREFIX.length}) = ?${trace === 'words' ? " AND json_extract(federation, '$.peerNode') <> ?" : ''})` : '';
    const keptArgs = trace ? [ERASED_PARTY_PREFIX, ...(trace === 'words' ? [step.node] : [])] : [];
    const result = route
      ? this.db.prepare(
        `UPDATE work SET federation = json_set(${appended}, '$.via', ?, '$.network', ?, '$.agreement', ?) WHERE trackingCode = ? AND federation IS NOT NULL${kept}`,
      ).run(JSON.stringify(step), route.via, route.network ?? null, route.agreement ?? null, trackingCode, ...keptArgs)
      : this.db.prepare(
        `UPDATE work SET federation = ${appended} WHERE trackingCode = ? AND federation IS NOT NULL${kept}`,
      ).run(JSON.stringify(step), trackingCode, ...keptArgs);
    return result.changes > 0;
  },

  async listUnsettledFederatedWork(this: SqliteStorage, statuses: readonly string[], peerNode?: string, limit = 5000): Promise<WorkRecord[]> {
    if (statuses.length === 0) return [];
    const p = statuses.map(() => '?').join(',');
    const rows = this.db.prepare(
      `SELECT * FROM work WHERE federation IS NOT NULL AND json_extract(federation, '$.settlement') IS NULL
         AND status IN (${p})${peerNode ? " AND json_extract(federation, '$.peerNode') = ?" : ''}
       ORDER BY createdAt ASC LIMIT ?`,
    ).all(...statuses, ...(peerNode ? [peerNode] : []), Math.max(1, Math.min(limit, 5000))) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  async listUnsettledWorkNodes(this: SqliteStorage, statuses: readonly string[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const rows = this.db.prepare(
      `SELECT DISTINCT json_extract(federation, '$.peerNode') AS node FROM work
       WHERE federation IS NOT NULL AND json_extract(federation, '$.settlement') IS NULL
         AND status IN (${statuses.map(() => '?').join(',')}) ORDER BY node`,
    ).all(...statuses) as Array<{ node: string | null }>;
    return rows.map(r => r.node).filter((n): n is string => !!n);
  },

  async markWorkSettled(this: SqliteStorage, trackingCode: string, settlementId: string): Promise<boolean> {
    const r = this.db.prepare(
      `UPDATE work SET federation = json_set(federation, '$.settlement', ?)
       WHERE trackingCode = ? AND federation IS NOT NULL AND json_extract(federation, '$.settlement') IS NULL`,
    ).run(settlementId, trackingCode);
    return r.changes > 0;
  },

  async reopenWorkSettlement(this: SqliteStorage, trackingCode: string): Promise<boolean> {
    const r = this.db.prepare(
      `UPDATE work SET federation = json_set(json_remove(federation, '$.settlement'), '$.settledBefore', json_extract(federation, '$.settlement'))
       WHERE trackingCode = ? AND federation IS NOT NULL AND json_extract(federation, '$.settlement') IS NOT NULL`,
    ).run(trackingCode);
    return r.changes > 0;
  },

  async listWorkToForget(this: SqliteStorage, opts: { dueAt?: string; limit?: number } = {}): Promise<WorkToForget[]> {
    return listWorkToForget(this.db, { dueAt: opts.dueAt, limit: Math.max(1, Math.min(opts.limit ?? 5000, 5000)) });
  },

  async setWorkForgetAsk(this: SqliteStorage, trackingCodes: readonly string[], ask: WorkForgetAsk): Promise<number> {
    return setWorkForgetAsk(this.db, trackingCodes, ask);
  },

  async forgetWorkParty(this: SqliteStorage, trackingCodes: readonly string[], peerNode: string, pseudonym: string): Promise<WorkForgetResult> {
    return this.db.transaction(() => forgetWorkParty(this.db, trackingCodes, peerNode, pseudonym))();
  },

  async transitionWorkStatus(this: SqliteStorage, trackingCode: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean> {
    if (from.length === 0) return false;
    const p = from.map(() => '?').join(',');
    const result = this.db.prepare(`UPDATE work SET status = ?, updatedAt = ? WHERE trackingCode = ? AND status IN (${p})`)
      .run(to, updatedAt, trackingCode, ...from);
    return result.changes > 0;
  },

  async listWorkByProvider(this: SqliteStorage, gaii: string): Promise<WorkRecord[]> {
    const rows = this.db.prepare('SELECT * FROM work WHERE providerGaii = ?').all(gaii) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  async listWorkByRequester(this: SqliteStorage, gaii: string): Promise<WorkRecord[]> {
    const rows = this.db.prepare('SELECT * FROM work WHERE requesterGaii = ?').all(gaii) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  async countPendingWorkByProviders(this: SqliteStorage, providerGaiis: string[], statuses: string[]): Promise<number> {
    if (providerGaiis.length === 0 || statuses.length === 0) return 0;
    const pP = providerGaiis.map(() => '?').join(',');
    const pS = statuses.map(() => '?').join(',');
    const row = this.db.prepare(`SELECT count(*) AS n FROM work WHERE providerGaii IN (${pP}) AND status IN (${pS})`)
      .get(...providerGaiis, ...statuses) as { n: number };
    return row.n;
  },

  async listWorkByProviders(this: SqliteStorage, gaiis: string[]): Promise<WorkRecord[]> {
    if (gaiis.length === 0) return [];
    const p = gaiis.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM work WHERE providerGaii IN (${p})`).all(...gaiis) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  async listWorkByRequesters(this: SqliteStorage, gaiis: string[]): Promise<WorkRecord[]> {
    if (gaiis.length === 0) return [];
    const p = gaiis.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM work WHERE requesterGaii IN (${p})`).all(...gaiis) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  async listAllWork(this: SqliteStorage, limit = 10000): Promise<WorkRecord[]> {
    const rows = this.db.prepare('SELECT * FROM work ORDER BY createdAt DESC LIMIT ?').all(Math.min(limit, 10000)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeWork(r));
  },

  deserializeWork(this: SqliteStorage, row: Record<string, unknown>): WorkRecord {
    const record: WorkRecord = {
      trackingCode: row.trackingCode as string,
      status: row.status as string,
      actionId: row.actionId as string,
      providerGaii: row.providerGaii as string,
      requesterGaii: row.requesterGaii as string,
      input: JSON.parse(row.input as string),
      cost: readStoredWorkCost(row.cost as string),
      ttlExpiresAt: row.ttlExpiresAt as string,
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.output) record.output = JSON.parse(row.output as string);
    if (row.callbackUrl) record.callbackUrl = row.callbackUrl as string;
    if (row.rating) record.rating = JSON.parse(row.rating as string);
    if (row.aiProvenanceId) record.aiProvenanceId = row.aiProvenanceId as string;
    if (row.deliveryMetadata != null) record.deliveryMetadata = JSON.parse(row.deliveryMetadata as string);
    if (row.federation != null) record.federation = JSON.parse(row.federation as string) as WorkFederation;
    if (row.deliveredAt) record.deliveredAt = row.deliveredAt as string;
    return record;
  },
};
