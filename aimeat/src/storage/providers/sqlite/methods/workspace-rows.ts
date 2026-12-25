/**
 * @file src/storage/providers/sqlite/methods/workspace-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite method group for workspace row spaces (WorkspaceRowRepository). Thin async
 *   wrappers over ../repos/workspace-rows.ts, which holds the SQL.
 * @structure workspaceRowMethods
 * @usage Object.assign(SqliteStorage.prototype, workspaceRowMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — appendWorkspaceRowsWithinQuota compares the version a write names, and gives each row a later one.
 *   2026-12-25 — appendWorkspaceRowsWithinQuota reads the rows it replaces in the transaction of the
 *     write and plans the revisions from them (F-63d646ffbc, F-9b6bed5acf).
 *   2026-12-13 — appendWorkspaceRowsWithinQuota: the quota count and the write in one transaction (F-167076e0a1).
 *   2026-11-20 — aggregateWorkspaceRows (repos/workspace-row-aggregate.ts): an organism's own measure.
 *   v1.3.0 — 2026-11-11 — deleteWorkspaceRowsOf (the workspace delete route and the organism delete).
 *   v1.2.0 — 2026-10-22 — getWorkspaceRowsByIds and the row revision methods (secaudit 2026-10, v80).
 *   v1.1.0 — 2026-09-09 — deleteWorkspaceRowSpace deleted: no caller outside its unit test.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import type { SqliteStorage } from '../index.js';
import type {
  WorkspaceRowRecord,
  WorkspaceRowFilter,
  WorkspaceRowPage,
  WorkspaceRowStats,
  WorkspaceRowUsage,
  WorkspaceRowScope,
  WorkspaceRowRevision,
} from '../../../interface.js';
import * as repo from '../repos/workspace-rows.js';
import * as revisionRepo from '../repos/workspace-row-revisions.js';
import { aggregateRows } from '../repos/workspace-row-aggregate.js';
import type { WorkspaceRowAggregateQuery, WorkspaceRowAggregate } from '../../../types/workspace-rows.js';
import {
  rowQuotaRefusal, rowVersionRefusal, rowsOnTheirNextInstant, writtenRows, type ExpectedRows, type WorkspaceRowLimits,
  type WorkspaceRowQuotaAnswer, type WorkspaceRowReplacementPlan,
} from '../../../workspace-row-quota.js';

export const workspaceRowMethods = {
  async aggregateWorkspaceRows(this: SqliteStorage, query: WorkspaceRowAggregateQuery): Promise<WorkspaceRowAggregate[]> {
    return aggregateRows(this.db, query);
  },
  async appendWorkspaceRows(this: SqliteStorage, rows: WorkspaceRowRecord[]): Promise<void> {
    return repo.appendWorkspaceRows(this.db, rows);
  },
  async appendWorkspaceRowsWithinQuota(
    this: SqliteStorage, rows: WorkspaceRowRecord[], revisions: WorkspaceRowRevision[] | WorkspaceRowReplacementPlan,
    limits: WorkspaceRowLimits, expected?: ExpectedRows,
  ): Promise<WorkspaceRowQuotaAnswer> {
    if (!rows.length) return { ok: true };
    const { organismId, wsId } = rows[0];
    // One synchronous transaction: nothing else runs on this connection between the count, the read of
    // the rows that are replaced, and the write.
    return this.db.transaction((): WorkspaceRowQuotaAnswer => {
      const refused = rowQuotaRefusal(
        repo.workspaceRowUsage(this.db, { organismId, wsId }), repo.workspaceRowUsage(this.db, { organismId }), rows, limits);
      if (refused) return refused;
      const stored = repo.workspaceRowInstants(this.db, rows);
      const stale = rowVersionRefusal(rows, stored, expected);
      if (stale) return stale;
      // The plan settles the rows themselves (their first author), so it runs before they get their instant.
      const kept = typeof revisions === 'function'
        ? revisions(repo.getWorkspaceRowsByIds(this.db, organismId, wsId, rows[0].namespace, rows.map(r => r.rowId))) : revisions;
      const next = rowsOnTheirNextInstant(rows, stored);
      revisionRepo.appendWorkspaceRowRevisions(this.db, kept);
      repo.appendWorkspaceRows(this.db, next);
      return writtenRows(next);
    })();
  },
  async getWorkspaceRow(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRecord | null> {
    return repo.getWorkspaceRow(this.db, organismId, wsId, namespace, rowId);
  },
  async listWorkspaceRows(this: SqliteStorage, filter: WorkspaceRowFilter): Promise<WorkspaceRowPage> {
    return repo.listWorkspaceRows(this.db, filter);
  },
  async deleteWorkspaceRow(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<boolean> {
    return repo.deleteWorkspaceRow(this.db, organismId, wsId, namespace, rowId);
  },
  async deleteWorkspaceRowsBefore(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, before: string,
  ): Promise<number> {
    return repo.deleteWorkspaceRowsBefore(this.db, organismId, wsId, namespace, before);
  },
  async trimWorkspaceRows(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, keep: number,
  ): Promise<number> {
    return repo.trimWorkspaceRows(this.db, organismId, wsId, namespace, keep);
  },
  async workspaceRowStats(
    this: SqliteStorage, organismId: string, wsId: string, namespace?: string,
  ): Promise<WorkspaceRowStats[]> {
    return repo.workspaceRowStats(this.db, organismId, wsId, namespace);
  },
  async workspaceRowUsage(this: SqliteStorage, scope: WorkspaceRowScope): Promise<WorkspaceRowUsage> {
    return repo.workspaceRowUsage(this.db, scope);
  },
  async getWorkspaceRowsByIds(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, rowIds: string[],
  ): Promise<WorkspaceRowRecord[]> {
    return repo.getWorkspaceRowsByIds(this.db, organismId, wsId, namespace, rowIds);
  },
  async appendWorkspaceRowRevisions(this: SqliteStorage, revisions: WorkspaceRowRevision[]): Promise<void> {
    return revisionRepo.appendWorkspaceRowRevisions(this.db, revisions);
  },
  async listWorkspaceRowRevisions(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRevision[]> {
    return revisionRepo.listWorkspaceRowRevisions(this.db, organismId, wsId, namespace, rowId);
  },
  async getWorkspaceRowRevision(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, revisionId: string,
  ): Promise<WorkspaceRowRevision | null> {
    return revisionRepo.getWorkspaceRowRevision(this.db, organismId, wsId, namespace, revisionId);
  },
  async deleteWorkspaceRowRevisions(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<number> {
    return revisionRepo.deleteWorkspaceRowRevisions(this.db, organismId, wsId, namespace, rowId);
  },
  async pruneWorkspaceRowRevisions(
    this: SqliteStorage, organismId: string, wsId: string, namespace: string, before: string, keepPerRow: number,
  ): Promise<number> {
    return revisionRepo.pruneWorkspaceRowRevisions(this.db, organismId, wsId, namespace, before, keepPerRow);
  },
  async deleteWorkspaceRowsOf(
    this: SqliteStorage, organismId: string, wsId?: string,
  ): Promise<{ rows: number; revisions: number }> {
    return revisionRepo.deleteWorkspaceRowsOf(this.db, organismId, wsId);
  },
};
