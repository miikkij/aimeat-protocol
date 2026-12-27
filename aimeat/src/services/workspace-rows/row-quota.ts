/**
 * @file src/services/workspace-rows/row-quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two row quotas a write meets: the workspace's row count
 *   (quota.ws_rows_max_per_workspace) and the organism's bytes (quota.ws_rows_quota_mb), each
 *   measured against what the call would add. Moved out of row-service.ts (max-file-lines) with
 *   enforceQuota unchanged, which row-service.ts re-exports.
 *
 *   THE CHECK THAT DECIDES IS IN THE WRITE. enforceQuota reads the usage and answers before anything
 *   is written, which a workspace import uses to refuse a bundle that does not fit. An append and a
 *   restore write through writeWithinQuota, where storage counts and writes in one step
 *   (Storage.appendWorkspaceRowsWithinQuota): parallel batches counted the same usage, each passed,
 *   and together pushed past both quotas (F-167076e0a1). The refusal is the same QUOTA_EXCEEDED, with
 *   the same sentence, as before.
 * @structure enforceQuota · writeWithinQuota
 * @usage await writeWithinQuota(deps, rows, revisions);
 * @version-history
 *   v1.1.0 — 2026-12-25 — writeWithinQuota takes the versions a write names and answers those the rows got;
 *     rowsChanged is the one refusal for a row that holds another version.
 *   2026-12-25 — writeWithinQuota passes a planning function through to storage, which calls it with the
 *     rows read in the step of the write (F-63d646ffbc, F-9b6bed5acf).
 *   v1.0.0 — 2026-12-13 — Initial: enforceQuota moved from row-service.ts; writeWithinQuota (F-167076e0a1).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExpectedRows } from '../../storage/workspace-row-quota.js';
import type { Storage, WorkspaceRowRecord, WorkspaceRowRevision, WorkspaceRowUsage } from '../../storage/interface.js';
import type { WorkspaceRowReplacementPlan } from '../../storage/workspace-row-quota.js';
import { WorkspaceRowError } from '../place/row-space.js';

interface QuotaDeps { storage: Storage; config: AimeatConfig }

/** The refusal of a write made on an earlier version of its rows. */
export function rowsChanged(rowIds: string[]): WorkspaceRowError {
  const named = rowIds.slice(0, 5).map(id => `"${id}"`).join(', ') + (rowIds.length > 5 ? ` and ${rowIds.length - 5} more` : '');
  return new WorkspaceRowError('VERSION_CONFLICT', 409,
    `${named} changed, appeared or was removed after you read it, so nothing was written. Read the row again, make the change on what it holds now, and send its updatedAt as expected_updated_at (null for a row that must not be there yet).`,
    { rows: rowIds });
}

/** The refusal of one quota, with the usage it was measured against. */
function quotaRefusal(config: AimeatConfig, scope: 'workspace' | 'organism', usage: WorkspaceRowUsage): WorkspaceRowError {
  if (scope === 'workspace') {
    return new WorkspaceRowError('QUOTA_EXCEEDED', 413,
      `This workspace holds ${usage.rows} rows and the limit is ${config.wsRowsMaxPerWorkspace}. Give the space a retention window (maxRows or maxDays in the manifest) so it prunes itself, or ask the operator to raise quota.ws_rows_max_per_workspace.`);
  }
  return new WorkspaceRowError('QUOTA_EXCEEDED', 413,
    `This organism's row spaces hold ${usage.bytes} bytes and the quota is ${config.wsRowsQuotaMb * 1024 * 1024}. Give the growing space a retention window, or ask the operator to raise quota.ws_rows_quota_mb.`);
}

/**
 * The row count for this workspace and the byte quota for this organism, measured against what this
 * call would add.
 *
 * Both are counted BEFORE the insert. Counting after and rolling back would be the same number and a
 * worse failure: a caller whose write is undone learns nothing about which row was the one too many.
 */
export async function enforceQuota(
  deps: QuotaDeps, organismId: string, wsId: string, rows: WorkspaceRowRecord[],
): Promise<void> {
  const { storage, config } = deps;
  const adding = rows.reduce((n, r) => n + r.bytes, 0);

  const wsUsage = await storage.workspaceRowUsage({ organismId, wsId });
  if (wsUsage.rows + rows.length > config.wsRowsMaxPerWorkspace) throw quotaRefusal(config, 'workspace', wsUsage);

  const orgUsage = await storage.workspaceRowUsage({ organismId });
  const quotaBytes = config.wsRowsQuotaMb * 1024 * 1024;
  if (orgUsage.bytes + adding > quotaBytes) throw quotaRefusal(config, 'organism', orgUsage);
}

/**
 * Write `rows` (all of one organism and workspace) and the `revisions` they keep, only when the rows
 * fit under both quotas, counted in the same step as the write. Throws QUOTA_EXCEEDED, having
 * written nothing, when they do not, and VERSION_CONFLICT when a row does not hold the version
 * `expected` names. A write that may replace stored rows passes a planning function, called with those
 * rows as read in that same step, when the quotas and the versions have passed. Answers the revisions
 * that were written, and the updatedAt each row got, by rowId.
 */
export async function writeWithinQuota(
  deps: QuotaDeps, rows: WorkspaceRowRecord[], revisions: WorkspaceRowRevision[] | WorkspaceRowReplacementPlan, expected?: ExpectedRows,
): Promise<{ revisions: WorkspaceRowRevision[]; updatedAt: ReadonlyMap<string, string> }> {
  const { storage, config } = deps;
  let kept = Array.isArray(revisions) ? revisions : [];
  const plan = Array.isArray(revisions) ? revisions : (stored: WorkspaceRowRecord[]) => (kept = revisions(stored));
  const answer = await storage.appendWorkspaceRowsWithinQuota(rows, plan, {
    maxRowsPerWorkspace: config.wsRowsMaxPerWorkspace, quotaBytes: config.wsRowsQuotaMb * 1024 * 1024,
  }, expected);
  if (answer.ok) return { revisions: kept, updatedAt: answer.updatedAt ?? new Map() };
  if (answer.scope === 'version') throw rowsChanged(answer.rowIds);
  throw quotaRefusal(config, answer.scope, answer.usage);
}
