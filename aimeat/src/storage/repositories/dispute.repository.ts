/**
 * @file src/storage/repositories/dispute.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface segment for disputes — the CRUD + audit-log contract each backend
 *   implements for work disputes (create/get/lookup-by-tracking-code, update, append audit entries, list).
 *
 * @structure
 *   - DisputeListRow, DisputeListPage: one row of the operator's list and what a page of it asks
 *   - DisputeRepository: interface with createDispute, getDispute, getDisputeByTrackingCode, lockDispute,
 *     updateDispute, transitionDisputeStatus, addDisputeAuditEntry, getDisputeAuditLog,
 *     listDisputesByProvider, listAllDisputes, listDisputesPage
 *
 * @version-history
 *   v1.2.0 — 2026-12-23 — lockDispute, the reading options of getDisputeAuditLog, and listDisputesPage
 *     (security review portion 43).
 *   v1.1.0 — 2026-10-25 — transitionDisputeStatus: the conditional status move a resolution claims the
 *     dispute with before a refund moves (secaudit2026oct22, dispute-resolution-without-cas).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { DisputeRecord, DisputeAuditEntry } from '../interface.js';

/** One dispute with what the operator's list shows of its work item and its log, from one query. */
export interface DisputeListRow {
  dispute: DisputeRecord;
  /** The work item's two parties and the toll delivery paid; null when the work item is gone. */
  work: { requesterGaii: string; providerGaii: string; toll: number } | null;
  /** When the 30-day timeout handed the dispute to the operator, or null. */
  timedOutAt: string | null;
  /** The newest escalation in the log, or null. */
  escalatedAt: string | null;
}

export interface DisputeListPage {
  /** Only disputes in one of these statuses; every status when omitted. */
  statuses?: readonly DisputeRecord['status'][];
  /** At most this many rows (1 to 500). */
  limit: number;
  /** Rows after this one, in the list's order: the last row of the page before. */
  after?: { createdAt: string; id: string };
}

export interface DisputeRepository {
  createDispute(dispute: DisputeRecord): Promise<DisputeRecord>;
  getDispute(id: string): Promise<DisputeRecord | null>;
  getDisputeByTrackingCode(tc: string): Promise<DisputeRecord | null>;
  /**
   * Read a dispute and keep its row locked until the open transaction ends, so the moves of one dispute
   * run one after the other: each reads the status and the log the move before it wrote. Call it inside
   * storage.transaction (SQLite's transaction already excludes every other writer).
   */
  lockDispute(id: string): Promise<DisputeRecord | null>;
  updateDispute(id: string, updates: Partial<DisputeRecord>): Promise<DisputeRecord | null>;
  /**
   * Move a dispute to `to` only while its status is one of `from`, in one conditional UPDATE, and
   * answer whether this call moved it. A resolution claims the dispute this way before any morsel
   * moves, so concurrent resolutions move the refund once. Inside storage.transaction the row stays
   * locked until commit.
   */
  transitionDisputeStatus(id: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean>;
  addDisputeAuditEntry(disputeId: string, entry: DisputeAuditEntry): Promise<DisputeAuditEntry>;
  /**
   * The log in the order it was written. With `events`, only those events; with `withoutData`, each
   * entry's `data` is empty (a replaced delivery can be large, and the writer of the next entry reads
   * only the numbers and the hashes).
   */
  getDisputeAuditLog(disputeId: string, opts?: { events?: readonly string[]; withoutData?: boolean }): Promise<DisputeAuditEntry[]>;
  listDisputesByProvider(gaii: string): Promise<DisputeRecord[]>;
  listAllDisputes(limit?: number): Promise<DisputeRecord[]>;
  /** One page of the disputes, the oldest first (createdAt, then id), chosen and joined by the database. */
  listDisputesPage(page: DisputeListPage): Promise<DisputeListRow[]>;
}
