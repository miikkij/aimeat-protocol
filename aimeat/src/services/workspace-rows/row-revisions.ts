/**
 * @file src/services/workspace-rows/row-revisions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an append does to a row it replaces, and how long the replaced content is kept.
 *
 *   THE HOLE THIS CLOSES (secaudit 2026-10, v80). An append with a caller-chosen rowId replaces the
 *   stored row, and a row space keeps no version history. Removing a row needs memory:purge on REST
 *   and MCP for exactly that reason, and an app or an extension never removes rows. A principal that
 *   held the append path and not that authority (an agent with organism:write and a contributor
 *   grant, a named app, a named extension) re-appended under another member's rowId and removed that
 *   member's content for good, with its own name in createdBy.
 *
 *   THE RULING (developer, 2026-10-22): no new refusal and no approval step. When a write replaces a
 *   row whose last writer is of another WRITER FAMILY, the node keeps the old content as a revision,
 *   the row keeps its original author in createdBy, and updatedBy names the new writer. The delete
 *   authority lists and restores a revision (row-service.ts listRowRevisions, restoreRowRevision).
 *   Within one family nothing changes: an ingest that re-sends its own rows, the refinery batch that
 *   re-files what it filed, an app that re-sends its own event, an agent that re-runs its own import.
 *
 *   A WRITER FAMILY is the owner GHII behind a principal: `alice@node`, `bot#alice@node` and
 *   `eco:app#alice@node` are one family, because an owner's agents and apps act for the owner
 *   (ruling 3), and an app grant writes as the owner GHII anyway. An extension writes as
 *   `ext:<name>`, and that name is its family: a name belongs to one installer at a time on a node.
 * @structure writerFamily · settleReplacements · planReplacements · planRestore · revisionKeepDays · REVISIONS_PER_ROW · RowRevisionView · publicRevision
 * @usage const kept = await settleReplacements(storage, caller.identity, records, now);
 * @version-history
 *   2026-12-25 — planReplacements is synchronous and takes the stored rows, which storage reads in the
 *     step of the write: planned from an earlier read, a write that landed in between was replaced with
 *     no revision and lost its first author (F-63d646ffbc, F-9b6bed5acf). settleReplacements reads them itself.
 *     planRestore: the same step for a restore (row-service.ts restoreRowRevision).
 *   2026-12-13 — planReplacements: settleReplacements without the write, for appendRows, which writes
 *     the revisions with the rows inside the quota step (F-167076e0a1). settleReplacements unchanged.
 *   2026-12-13 — REVISIONS_PER_ROW names the writer's newest revision the cap keeps (F-58720ed061).
 *   v1.2.0 — 2026-12-06 — RowRevisionView and publicRevision moved here from row-service.ts (max-file-lines), unchanged.
 *   v1.1.0 — 2026-12-05 — settleReplacements fills the caller's `replaced` set with every row id that existed before the write.
 *   v1.0.0 — 2026-10-22 — Initial (secaudit 2026-10, v80; developer ruling 2026-10-22).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, WorkspaceRowRecord, WorkspaceRowRevision } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/**
 * How many earlier contents one row keeps. The same number a versioned memory record keeps. Past it
 * the sweep also keeps the newest revision of each writer of the row (storage
 * pruneWorkspaceRowRevisions), so a writer that alternates two writer families cannot push another
 * member's kept content out by flooding the row (F-58720ed061).
 */
export const REVISIONS_PER_ROW = 20;

/** How long a revision is kept when the space declares no retention window of its own. */
export const REVISION_DEFAULT_DAYS = 30;

/** The days a revision is kept: the space's own retention window, or 30 days. */
export function revisionKeepDays(maxDays: number | null): number {
  return maxDays && maxDays > 0 ? maxDays : REVISION_DEFAULT_DAYS;
}

/**
 * The family a stored writer identity belongs to. See the file header. An identity that names no
 * node (an erasure's pseudonym, a bare name from an older row) is its own family, so a replacement
 * over it keeps a revision rather than guessing.
 */
export function writerFamily(identity: string): string {
  const id = (identity ?? '').trim();
  if (!id || id.startsWith('ext:') || !id.includes('@')) return id;
  return ownerGhiiOf(id);
}

/** The writer of a row's current content: updatedBy, or createdBy on a row written before it. */
export function lastWriterOf(row: Pick<WorkspaceRowRecord, 'createdBy' | 'updatedBy'>): string {
  return row.updatedBy || row.createdBy;
}

/** A revision of `old`, replaced now by `by`. */
export function revisionOf(old: WorkspaceRowRecord, by: string, at: string): WorkspaceRowRevision {
  return {
    revisionId: randomUUID(),
    organismId: old.organismId, wsId: old.wsId, namespace: old.namespace, rowId: old.rowId, id: old.id,
    occurredAt: old.occurredAt, createdAt: old.createdAt, updatedAt: old.updatedAt,
    createdBy: old.createdBy, updatedBy: lastWriterOf(old),
    body: old.body, bytes: old.bytes,
    replacedAt: at, replacedBy: by,
  };
}

/**
 * Settle the rows an append is about to write against the rows they replace, and keep a revision
 * of every replaced content whose last writer is of another family. Mutates `records`: each gets
 * `updatedBy` = the writer, and a replacement across families keeps the stored createdBy. Within a
 * family createdBy is the new writer, as it always was. Returns the rowIds whose content was kept.
 *
 * Called after every gate in appendRows has answered, so nothing is kept for a write that is then
 * refused.
 */
/** A row's kept earlier content, as a caller sees it. */
export interface RowRevisionView {
  revisionId: string;
  rowId: string;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  body: Record<string, unknown>;
  bytes: number;
  replacedAt: string;
  replacedBy: string;
}

/** What leaves the service for a revision. The surrogate id and the space address are ours. */
export function publicRevision(v: WorkspaceRowRevision): RowRevisionView {
  return {
    revisionId: v.revisionId, rowId: v.rowId, occurredAt: v.occurredAt, createdAt: v.createdAt,
    updatedAt: v.updatedAt, createdBy: v.createdBy, updatedBy: v.updatedBy, body: v.body, bytes: v.bytes,
    replacedAt: v.replacedAt, replacedBy: v.replacedBy,
  };
}

export async function settleReplacements(
  storage: Storage, writer: string, records: WorkspaceRowRecord[], at: string, replaced?: Set<string>,
): Promise<string[]> {
  if (!records.length) return [];
  const { organismId, wsId, namespace } = records[0];
  const existing = await storage.getWorkspaceRowsByIds(organismId, wsId, namespace, records.map(r => r.rowId));
  const revisions = planReplacements(existing, writer, records, at, replaced);
  await storage.appendWorkspaceRowRevisions(revisions);
  return revisions.map(v => v.rowId);
}

/**
 * settleReplacements without the read and the write: the revisions to keep of `existing`, the rows as
 * storage read them in the step that writes `records` and these revisions (row-quota.ts writeWithinQuota,
 * F-167076e0a1, F-63d646ffbc). Mutates `records` the same way.
 */
export function planReplacements(
  existing: WorkspaceRowRecord[], writer: string, records: WorkspaceRowRecord[], at: string, replaced?: Set<string>,
): WorkspaceRowRevision[] {
  for (const r of records) r.updatedBy = writer;
  // The caller's set takes every row id that was there before this write, whoever wrote it: the
  // rows event says which of its rows are new, so a row sent twice starts no second workflow run.
  if (replaced) for (const o of existing) replaced.add(o.rowId);
  if (!existing.length) return [];
  const family = writerFamily(writer);
  const byRowId = new Map(existing.map(o => [o.rowId, o]));
  const revisions: WorkspaceRowRevision[] = [];
  for (const r of records) {
    const old = byRowId.get(r.rowId);
    if (!old) continue;
    if (writerFamily(old.createdBy) !== family) r.createdBy = old.createdBy;
    if (writerFamily(lastWriterOf(old)) !== family) revisions.push(revisionOf(old, writer, at));
  }
  return revisions;
}

/**
 * The same for a restore: the content it replaces is kept whoever wrote it, and `record` takes the
 * stored row's first author. The stored row keeps its own id and createdAt in the write (ON CONFLICT).
 */
export function planRestore(
  current: WorkspaceRowRecord | undefined, writer: string, record: WorkspaceRowRecord, at: string,
): WorkspaceRowRevision[] {
  if (!current) return [];
  record.createdBy = current.createdBy;
  return [revisionOf(current, writer, at)];
}
