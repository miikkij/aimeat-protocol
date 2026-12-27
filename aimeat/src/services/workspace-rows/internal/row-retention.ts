/**
 * @file src/services/workspace-rows/internal/row-retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The retention sweep of a row space: rows past its declared age or count, the revisions
 *   that no longer have a use, and the content risk marks of rows that are gone. Moved out of
 *   row-service.ts unchanged (max-file-lines). It asks no access rule: its caller has passed every one.
 * @structure RetentionDeps · sweepRows · dropGoneRowRisk · sweepRevisions
 * @usage const pruned = await sweepRows(deps, organismId, wsId, space);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved out of row-service.ts.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { pruneRowRiskEntries } from '../../content-risk/risk-keys.js';
import { revisionKeepDays, REVISIONS_PER_ROW } from '../row-revisions.js';
import type { RowSpace } from '../../place/row-space.js';

export interface RetentionDeps {
  storage: Storage;
  config: AimeatConfig;
}

/**
 * Apply a space's declared retention. Never throws: a sweep that fails must not undo an append that
 * succeeded, the same contract the workspace version prune already keeps.
 */
export async function sweepRows(
  deps: RetentionDeps, organismId: string, wsId: string, space: RowSpace,
): Promise<number> {
  const { maxRows, maxDays } = space.retention;
  if (!maxRows && !maxDays) return 0;
  let pruned = 0;
  try {
    if (maxDays) {
      // createdAt, not occurredAt: the promise is about how long WE keep a row, so a five-year-old
      // message ingested today survives its first night.
      const before = new Date(Date.now() - maxDays * 86_400_000).toISOString();
      pruned += await deps.storage.deleteWorkspaceRowsBefore(organismId, wsId, space.namespace, before);
    }
    if (maxRows) {
      pruned += await deps.storage.trimWorkspaceRows(organismId, wsId, space.namespace, maxRows);
    }
  } catch (err) {
    logger.warn('workspace-rows: retention sweep failed, rows kept', {
      organismId, wsId, namespace: space.namespace, error: String(err),
    });
  }
  if (pruned) await dropGoneRowRisk(deps, organismId, wsId, space.namespace);
  return pruned;
}

/** The content risk marks of rows that are gone go with them (content-risk/risk-keys.ts). Never throws. */
export async function dropGoneRowRisk(deps: RetentionDeps, organismId: string, wsId: string, namespace: string): Promise<void> {
  await pruneRowRiskEntries(deps.storage, deps.config.nodeId, organismId, wsId, namespace,
    async (ids) => new Set((await deps.storage.getWorkspaceRowsByIds(organismId, wsId, namespace, ids)).map(r => r.rowId)))
    .catch((err: unknown) => logger.warn('workspace-rows: the risk marks of removed rows were not removed', { organismId, wsId, namespace, error: String(err) }));
}

/**
 * Age a space's row revisions: older than the space's retention window or 30 days, belonging to a
 * row that is gone, or past the newest 20 of a row. Never throws, for the reason sweepRows does not.
 */
export async function sweepRevisions(
  deps: RetentionDeps, organismId: string, wsId: string, space: RowSpace,
): Promise<void> {
  try {
    const before = new Date(Date.now() - revisionKeepDays(space.retention.maxDays) * 86_400_000).toISOString();
    await deps.storage.pruneWorkspaceRowRevisions(organismId, wsId, space.namespace, before, REVISIONS_PER_ROW);
  } catch (err) {
    logger.warn('workspace-rows: revision sweep failed, revisions kept', {
      organismId, wsId, namespace: space.namespace, error: String(err),
    });
  }
}
