/**
 * @file src/storage/repositories/workspace-row.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for workspace row spaces.
 *
 *   THE PRIMITIVES ARE WORKLOAD-SHAPED, not a generic `findMany`. That is the storage architecture's
 *   own rule (Application-DB-Service -> Repository -> Adapter): each method here is one thing a
 *   caller actually does, so a backend can index for it and neither backend can drift into being
 *   the fast one by accident.
 *
 *   RETENTION IS TWO METHODS, not one, because the two questions differ. `deleteWorkspaceRowsBefore`
 *   answers "nothing older than N days", which keys on `createdAt` — a retention promise is about
 *   how long we keep a row. `trimWorkspaceRows` answers "at most N rows", which keys on the order the
 *   reads use, except that a row dated in the future counts by its last write. A space may declare
 *   either, both, or neither.
 * @structure
 *   - appendWorkspaceRows(rows)               -- bulk insert, one statement
 *   - getWorkspaceRow(...)                    -- one row by its caller-visible id
 *   - listWorkspaceRows(filter)               -- one keyset-cursored page
 *   - deleteWorkspaceRow(...)                 -- one row
 *   - deleteWorkspaceRowsBefore(...)          -- retention by age
 *   - trimWorkspaceRows(...)                  -- retention by count
 *   - workspaceRowStats(...)                  -- count/bytes/span without reading rows
 *   - aggregateWorkspaceRows(query)           -- an organism's own measure over the rows
 *   - workspaceRowUsage(scope)                -- what the quota gate reads
 *   - getWorkspaceRowsByIds(...)              -- the rows an append is about to replace
 *   - *WorkspaceRowRevision(s)                -- earlier contents kept on a cross-writer replacement
 *   - deleteWorkspaceRowsOf(org, ws?)         -- a deleted workspace's or organism's rows and revisions
 * @usage import type { WorkspaceRowRepository } from './repositories/workspace-row.repository.js';
 * @version-history
 *   2026-12-26 — trimWorkspaceRows: a row dated in the future counts by its last write (security review
 *     portion 59, decision D2).
 *   2026-12-25 — appendWorkspaceRowsWithinQuota takes a planning function in place of a finished list of
 *     revisions, called with the rows as read in the write's own transaction (F-63d646ffbc, F-9b6bed5acf).
 *   2026-12-13 — appendWorkspaceRowsWithinQuota: the quota check and the write of an append as one
 *     step, so parallel batches cannot pass the quota together (F-167076e0a1).
 *   2026-12-13 — pruneWorkspaceRowRevisions keeps the newest revision of each writer of a row past the
 *     per-row cap, so replacements by others never push one writer's content out (F-58720ed061).
 *   v1.4.0 — 2026-11-20 — aggregateWorkspaceRows: an organism's own measure over the rows (value signals, phase 1).
 *   v1.3.0 — 2026-11-11 — deleteWorkspaceRowsOf: a workspace delete removes its rows and revisions,
 *     which no route could reach once the manifest was gone (incident 2026-10-23).
 *   v1.2.0 — 2026-10-22 — getWorkspaceRowsByIds and the revision methods: a replacement by another
 *     writer family keeps the old content (secaudit 2026-10, v80; developer ruling 2026-10-22).
 *   v1.1.0 — 2026-09-09 — deleteWorkspaceRowSpace deleted: no caller outside its own unit test.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import type {
  WorkspaceRowRecord,
  WorkspaceRowFilter,
  WorkspaceRowPage,
  WorkspaceRowStats,
  WorkspaceRowAggregateQuery,
  WorkspaceRowAggregate,
  WorkspaceRowUsage,
  WorkspaceRowScope,
  WorkspaceRowRevision,
} from '../interface.js';
import type { ExpectedRows, WorkspaceRowLimits, WorkspaceRowQuotaAnswer, WorkspaceRowReplacementPlan } from '../workspace-row-quota.js';

export interface WorkspaceRowRepository {
  /**
   * Insert many rows as one statement. A repeated `rowId` within the same space REPLACES the stored
   * row and refreshes `updatedAt`, keeping `createdAt` — so a re-run of an ingest that already
   * landed is idempotent rather than a duplicate, which is the behaviour every scheduled importer
   * needs and none of them would build for themselves.
   */
  appendWorkspaceRows(rows: WorkspaceRowRecord[]): Promise<void>;

  /**
   * The quota check and the write of one append as one step (F-167076e0a1): the workspace's row
   * count and the organism's bytes are read, and `revisions` and `rows` (all of one organism and
   * workspace) are written only when `rows` fits under both limits (storage/workspace-row-quota.ts).
   * Parallel appends to the same organism are serialised, so each reads what the one before left.
   * A refusal names the limit and the usage read, and writes nothing. `expected` names the updatedAt a
   * row must hold, compared in the same step; `rows` are then of one space. The answer tells the
   * updatedAt each row got, which is always later than the one it replaced.
   *
   * A writer that may replace stored rows passes a planning function as `revisions`, with `rows` all of
   * one namespace: it is called with the stored rows of the same rowIds, read in this same step, so a
   * write that landed just before is seen (F-63d646ffbc). A list is for rows that replace nothing.
   */
  appendWorkspaceRowsWithinQuota(
    rows: WorkspaceRowRecord[], revisions: WorkspaceRowRevision[] | WorkspaceRowReplacementPlan, limits: WorkspaceRowLimits,
    expected?: ExpectedRows,
  ): Promise<WorkspaceRowQuotaAnswer>;

  getWorkspaceRow(
    organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRecord | null>;

  /** One page, keyset-cursored on (occurredAt, id) so a page boundary cannot skip or repeat a row. */
  listWorkspaceRows(filter: WorkspaceRowFilter): Promise<WorkspaceRowPage>;

  /** True when a row was there to remove. */
  deleteWorkspaceRow(
    organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<boolean>;

  /** Retention by age: everything whose `createdAt` is strictly older than `before`. Returns the count. */
  deleteWorkspaceRowsBefore(
    organismId: string, wsId: string, namespace: string, before: string,
  ): Promise<number>;

  /**
   * Retention by count: the oldest rows past `keep`, at most 5000 in one call. Returns the count. A row
   * counts by the earlier of `occurredAt` and `updatedAt`, then by `id`: one dated in the future leaves
   * by when it was last written. The reads keep ordering by `occurredAt`.
   */
  trimWorkspaceRows(
    organismId: string, wsId: string, namespace: string, keep: number,
  ): Promise<number>;

  /**
   * Count, bytes and time span. Omit `namespace` for every row space in the workspace, which is what
   * the workspace index shows instead of rows.
   */
  workspaceRowStats(
    organismId: string, wsId: string, namespace?: string,
  ): Promise<WorkspaceRowStats[]>;

  /**
   * A count, sum, average, minimum, maximum or median over a row space's rows, filtered by field
   * values and a time span, optionally one answer per day, week or month (an organism's own measure,
   * services/value/row-measure.ts). A median past WORKSPACE_ROW_MEDIAN_CAP numbers throws.
   */
  aggregateWorkspaceRows(query: WorkspaceRowAggregateQuery): Promise<WorkspaceRowAggregate[]>;

  /** Rows and bytes for a scope. The quota gate's only read. */
  workspaceRowUsage(scope: WorkspaceRowScope): Promise<WorkspaceRowUsage>;

  /**
   * The stored rows among `rowIds`, in one statement: what an append is about to replace. A rowId
   * with no row is simply absent from the answer.
   */
  getWorkspaceRowsByIds(
    organismId: string, wsId: string, namespace: string, rowIds: string[],
  ): Promise<WorkspaceRowRecord[]>;

  /** Keep earlier contents of rows (row-service.ts appendRows, restoreRowRevision). */
  appendWorkspaceRowRevisions(revisions: WorkspaceRowRevision[]): Promise<void>;

  /** One row's kept revisions, newest replacement first, at most 100. */
  listWorkspaceRowRevisions(
    organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRevision[]>;

  getWorkspaceRowRevision(
    organismId: string, wsId: string, namespace: string, revisionId: string,
  ): Promise<WorkspaceRowRevision | null>;

  /** Remove one row's revisions, with the row. Returns the count. */
  deleteWorkspaceRowRevisions(
    organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<number>;

  /**
   * Age the revisions of one space: those replaced before `before`, those whose row is gone, and all
   * but the newest `keepPerRow` of each row, except that the newest revision of each writer
   * (`updatedBy`) of a row is kept past the cap (F-58720ed061). Returns the count.
   */
  pruneWorkspaceRowRevisions(
    organismId: string, wsId: string, namespace: string, before: string, keepPerRow: number,
  ): Promise<number>;

  /**
   * Every row and kept revision of one workspace, or of every workspace of the organism when `wsId`
   * is omitted, in one transaction. The workspace delete route calls it: once the manifest is gone no
   * route can reach a row, so a row left here is unreachable and still counts against the quota.
   * deleteOrganism removes the same rows inside its own transaction.
   */
  deleteWorkspaceRowsOf(organismId: string, wsId?: string): Promise<{ rows: number; revisions: number }>;
}
