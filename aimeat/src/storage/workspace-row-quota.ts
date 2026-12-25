/**
 * @file src/storage/workspace-row-quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row quota decision both backends make inside the transaction of an append
 *   (WorkspaceRowRepository.appendWorkspaceRowsWithinQuota), shared so the two cannot count it
 *   differently.
 *
 *   WHY IT IS DECIDED IN STORAGE. The service counted the workspace's rows and the organism's bytes,
 *   and wrote the rows in later statements. Parallel append batches each read the same usage, each
 *   passed, and together pushed the workspace past quota.ws_rows_max_per_workspace and the organism
 *   past quota.ws_rows_quota_mb (F-167076e0a1). The count and the write are now one step: SQLite runs
 *   them in one synchronous transaction, PostgreSQL in one transaction after an advisory lock on the
 *   organism, so the next append of the same organism reads the usage this one left.
 *
 *   THE COUNT IS THE SERVICE'S OLD ONE, unchanged: every row of the call counts as one more row and
 *   its bytes as more bytes, a replacement included, so no caller sees a different answer than before.
 * @structure WorkspaceRowLimits · WorkspaceRowQuotaAnswer · WorkspaceRowReplacementPlan · rowQuotaRefusal
 * @usage const refused = rowQuotaRefusal(wsUsage, orgUsage, rows, limits); if (refused) return refused;
 * @version-history
 *   2026-12-25 — WorkspaceRowReplacementPlan: what an append does to the rows it replaces is planned from
 *     the rows read in the transaction of the write (F-63d646ffbc, F-9b6bed5acf).
 *   v1.0.0 — 2026-12-13 — Initial (F-167076e0a1).
 */
import type { WorkspaceRowRecord, WorkspaceRowRevision, WorkspaceRowUsage } from './types/workspace-rows.js';

/** The two ceilings an append meets: the workspace's row count and the organism's bytes. */
export interface WorkspaceRowLimits {
  maxRowsPerWorkspace: number;
  quotaBytes: number;
}

/** Written, or which ceiling refused with the usage read; nothing is written on a refusal. */
export type WorkspaceRowQuotaAnswer =
  | { ok: true }
  | { ok: false; scope: 'workspace' | 'organism'; usage: WorkspaceRowUsage };

/**
 * Plans a write from the rows it replaces, as they are stored at the moment of the write: it settles
 * the rows of the call (their first author) and answers the revisions to keep. Storage calls it inside
 * the transaction, after the lock and after the quota has passed, and writes both. It is synchronous
 * and reads nothing itself, because the SQLite transaction is synchronous.
 */
export type WorkspaceRowReplacementPlan = (stored: WorkspaceRowRecord[]) => WorkspaceRowRevision[];

/** The refusal for `rows` against the usage read in the same transaction, or null when they fit. */
export function rowQuotaRefusal(
  wsUsage: WorkspaceRowUsage, orgUsage: WorkspaceRowUsage, rows: readonly WorkspaceRowRecord[], limits: WorkspaceRowLimits,
): Extract<WorkspaceRowQuotaAnswer, { ok: false }> | null {
  if (wsUsage.rows + rows.length > limits.maxRowsPerWorkspace) return { ok: false, scope: 'workspace', usage: wsUsage };
  const adding = rows.reduce((n, r) => n + r.bytes, 0);
  if (orgUsage.bytes + adding > limits.quotaBytes) return { ok: false, scope: 'organism', usage: orgUsage };
  return null;
}
