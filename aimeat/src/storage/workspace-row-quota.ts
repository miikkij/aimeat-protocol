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
 *
 *   THE VERSION OF A ROW IS ITS updatedAt, and it is compared in the same step. A row is replaced
 *   whole, so two people who changed different fields of one row lost one of the changes. A write may
 *   name the updatedAt it was made on, or null for a row that must not be there yet, and a row that
 *   holds another one refuses the whole call. For that the updatedAt of a row must never repeat, so a
 *   replacement in the same millisecond, or from a clock that is behind, takes the next one.
 * @structure WorkspaceRowLimits · WorkspaceRowQuotaAnswer · ExpectedRows · WorkspaceRowReplacementPlan ·
 *   rowQuotaRefusal · rowVersionRefusal · rowsOnTheirNextInstant
 * @usage const refused = rowQuotaRefusal(wsUsage, orgUsage, rows, limits); if (refused) return refused;
 * @version-history
 *   v1.1.0 — 2026-12-25 — ExpectedRows, rowVersionRefusal and rowsOnTheirNextInstant: a write that names
 *     the version of the row it was made on.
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

/**
 * Written, with the updatedAt each row got; or what refused: a ceiling with the usage read, or the rows
 * that hold another version than the write names. Nothing is written on a refusal.
 */
export type WorkspaceRowQuotaAnswer =
  | { ok: true; updatedAt?: ReadonlyMap<string, string> }
  | { ok: false; scope: 'workspace' | 'organism'; usage: WorkspaceRowUsage }
  | { ok: false; scope: 'version'; rowIds: string[] };

/** The updatedAt each named row must hold for the write to go in; null when it must not be there yet. */
export type ExpectedRows = ReadonlyMap<string, string | null>;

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
): Extract<WorkspaceRowQuotaAnswer, { scope: 'workspace' | 'organism' }> | null {
  if (wsUsage.rows + rows.length > limits.maxRowsPerWorkspace) return { ok: false, scope: 'workspace', usage: wsUsage };
  const adding = rows.reduce((n, r) => n + r.bytes, 0);
  if (orgUsage.bytes + adding > limits.quotaBytes) return { ok: false, scope: 'organism', usage: orgUsage };
  return null;
}

/** One row's place in a map: two spaces of one import may hold the same rowId. */
export const rowPlace = (r: Pick<WorkspaceRowRecord, 'namespace' | 'rowId'>): string => `${r.namespace}\u0000${r.rowId}`;

/** The refusal for the rows whose stored updatedAt (`stored`, by rowPlace) is not the expected one, or null. */
export function rowVersionRefusal(
  rows: readonly WorkspaceRowRecord[], stored: ReadonlyMap<string, string>, expected: ExpectedRows | undefined,
): Extract<WorkspaceRowQuotaAnswer, { scope: 'version' }> | null {
  const rowIds = !expected ? [] : rows
    .filter((r) => expected.has(r.rowId) && (stored.get(rowPlace(r)) ?? null) !== expected.get(r.rowId)).map((r) => r.rowId);
  return rowIds.length ? { ok: false, scope: 'version', rowIds } : null;
}

/** The rows as they are written: each with an updatedAt later than the one it replaces. */
export function rowsOnTheirNextInstant(rows: readonly WorkspaceRowRecord[], stored: ReadonlyMap<string, string>): WorkspaceRowRecord[] {
  return rows.map((r) => {
    const old = stored.get(rowPlace(r));
    return old && old >= r.updatedAt ? { ...r, updatedAt: new Date(Date.parse(old) + 1).toISOString() } : r;
  });
}

/** The answer of a write, which tells each row's version so that its writer can go on from it. */
export function writtenRows(rows: readonly WorkspaceRowRecord[]): WorkspaceRowQuotaAnswer {
  return { ok: true, updatedAt: new Map(rows.map((r) => [r.rowId, r.updatedAt])) };
}
