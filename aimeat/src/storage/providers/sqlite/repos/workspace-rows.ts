/**
 * @file src/storage/providers/sqlite/repos/workspace-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of workspace row spaces.
 *
 *   THE CURSOR IS KEYSET, NOT OFFSET, and it is written out as an explicit disjunction rather than
 *   as an SQL row-value comparison. Two reasons: the same expression is what the Postgres side runs,
 *   so the two backends cannot drift into different pagination; and OFFSET on a growing table
 *   silently skips rows when something is appended between two pages, which is exactly what an
 *   append-mostly space does all day.
 *
 *   A REPEATED rowId REPLACES. `createdAt` and the surrogate `id` survive the replacement, so a
 *   re-run of a scheduled ingest updates what it already wrote instead of duplicating it, and the
 *   row's history of when it first arrived is not rewritten by the re-run.
 * @structure append / get / getByIds / instants / list / delete / deleteBefore / trim / stats / usage
 * @version-history
 *   2027-01-02 — writtenByApp is stored with the content and read.
 *   2026-12-26 — trimWorkspaceRows removes by the earlier of occurredAt and updatedAt: a row dated in the
 *     future never left and pushed every new row out (security review portion 59, decision D2).
 *   v1.3.0 — 2026-12-25 — workspaceRowInstants: the updatedAt of the rows a write is about to replace.
 *   v1.2.0 — 2026-10-22 — updatedBy is written and read, and getWorkspaceRowsByIds answers what an
 *     append is about to replace (secaudit 2026-10, v80). The revisions are in
 *     ./workspace-row-revisions.ts.
 *   v1.1.0 — 2026-09-09 — deleteWorkspaceRowSpace deleted: no caller outside its unit test.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';
import type {
  WorkspaceRowRecord,
  WorkspaceRowFilter,
  WorkspaceRowPage,
  WorkspaceRowStats,
  WorkspaceRowUsage,
  WorkspaceRowScope,
} from '../../../interface.js';
import { rowPlace } from '../../../workspace-row-quota.js';
import { encodeRowCursor, decodeRowCursor } from '../../../workspace-row-cursor.js';

type Row = Record<string, unknown>;

/** SQLite stores JSON as TEXT. A malformed blob costs one row its body, never the whole read. */
function parseBody(v: unknown): Record<string, unknown> {
  if (typeof v !== 'string' || !v) return {};
  try {
    const p = JSON.parse(v) as unknown;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch (err) {
    logger.warn('workspace-rows: unparseable body column, returning empty', { error: String(err) });
    return {};
  }
}

function toRow(r: Row): WorkspaceRowRecord {
  return {
    id: r.id as string,
    organismId: r.organismId as string,
    wsId: r.wsId as string,
    namespace: r.namespace as string,
    rowId: r.rowId as string,
    k1: (r.k1 as string) ?? '',
    k2: (r.k2 as string) ?? '',
    k3: (r.k3 as string) ?? '',
    occurredAt: r.occurredAt as string,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
    createdBy: (r.createdBy as string) ?? '',
    updatedBy: (r.updatedBy as string | null) ?? '',
    ...(r.writtenByApp ? { writtenByApp: r.writtenByApp as string } : {}),
    body: parseBody(r.body),
    bytes: Number(r.bytes ?? 0),
  };
}

const bounded = (n: number | undefined, fallback: number): number =>
  Math.min(Math.max(n ?? fallback, 1), 500);

/** Every read of a space starts here, so the three-part address is never assembled twice. */
function spaceWhere(organismId: string, wsId: string, namespace: string): { sql: string; params: unknown[] } {
  return {
    sql: 'organismId = ? AND wsId = ? AND namespace = ?',
    params: [organismId, wsId, namespace],
  };
}

export function appendWorkspaceRows(db: Database.Database, rows: WorkspaceRowRecord[]): void {
  if (!rows.length) return;
  // ON CONFLICT keeps id and createdAt: the row's first arrival is a fact a re-run does not rewrite.
  // createdBy is written as the service settled it (row-service.ts appendRows keeps the first
  // author when another writer family replaces the row), and updatedBy names the last writer.
  const stmt = db.prepare(
    `INSERT INTO workspace_rows
       (id, organismId, wsId, namespace, rowId, k1, k2, k3,
        occurredAt, createdAt, updatedAt, createdBy, updatedBy, body, bytes, writtenByApp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(organismId, wsId, namespace, rowId) DO UPDATE SET
       k1 = excluded.k1, k2 = excluded.k2, k3 = excluded.k3,
       occurredAt = excluded.occurredAt, updatedAt = excluded.updatedAt,
       createdBy = excluded.createdBy, updatedBy = excluded.updatedBy,
       body = excluded.body, bytes = excluded.bytes, writtenByApp = excluded.writtenByApp`
  );
  const run = db.transaction((batch: WorkspaceRowRecord[]) => {
    for (const r of batch) {
      stmt.run(
        r.id, r.organismId, r.wsId, r.namespace, r.rowId, r.k1, r.k2, r.k3,
        r.occurredAt, r.createdAt, r.updatedAt, r.createdBy, r.updatedBy || r.createdBy,
        JSON.stringify(r.body), r.bytes, r.writtenByApp ?? null,
      );
    }
  });
  run(rows);
}

export function getWorkspaceRow(
  db: Database.Database, organismId: string, wsId: string, namespace: string, rowId: string,
): WorkspaceRowRecord | null {
  const w = spaceWhere(organismId, wsId, namespace);
  const row = db.prepare(`SELECT * FROM workspace_rows WHERE ${w.sql} AND rowId = ?`)
    .get(...w.params, rowId) as Row | undefined;
  return row ? toRow(row) : null;
}

export function getWorkspaceRowsByIds(
  db: Database.Database, organismId: string, wsId: string, namespace: string, rowIds: string[],
): WorkspaceRowRecord[] {
  const ids = [...new Set(rowIds)];
  if (!ids.length) return [];
  const w = spaceWhere(organismId, wsId, namespace);
  const out: WorkspaceRowRecord[] = [];
  // In slices, so a batch of 500 stays far under SQLite's bound-parameter ceiling.
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const rows = db.prepare(
      `SELECT * FROM workspace_rows WHERE ${w.sql} AND rowId IN (${slice.map(() => '?').join(',')})`,
    ).all(...w.params, ...slice) as Row[];
    out.push(...rows.map(toRow));
  }
  return out;
}

/** The updatedAt of those of `rows` that are stored already, by rowPlace. */
export function workspaceRowInstants(db: Database.Database, rows: readonly WorkspaceRowRecord[]): Map<string, string> {
  const stmt = db.prepare('SELECT updatedAt FROM workspace_rows WHERE organismId = ? AND wsId = ? AND namespace = ? AND rowId = ?');
  const out = new Map<string, string>();
  for (const r of rows) {
    const at = (stmt.get(r.organismId, r.wsId, r.namespace, r.rowId) as { updatedAt: string } | undefined)?.updatedAt;
    if (at) out.set(rowPlace(r), at);
  }
  return out;
}

export function listWorkspaceRows(db: Database.Database, filter: WorkspaceRowFilter): WorkspaceRowPage {
  const desc = filter.order !== 'asc';
  const w = spaceWhere(filter.organismId, filter.wsId, filter.namespace);
  const clauses = [w.sql];
  const params: unknown[] = [...w.params];

  if (filter.k1) { clauses.push('k1 = ?'); params.push(filter.k1); }
  if (filter.k2) { clauses.push('k2 = ?'); params.push(filter.k2); }
  if (filter.k3) { clauses.push('k3 = ?'); params.push(filter.k3); }
  if (filter.since) { clauses.push('occurredAt >= ?'); params.push(filter.since); }
  if (filter.until) { clauses.push('occurredAt <= ?'); params.push(filter.until); }
  if (filter.changedSince) { clauses.push('updatedAt > ?'); params.push(filter.changedSince); }

  const after = decodeRowCursor(filter.cursor);
  if (after) {
    // Written out rather than as a row-value comparison, so this expression and the Postgres one
    // are the same expression. `id` breaks the tie inside one instant.
    const cmp = desc ? '<' : '>';
    clauses.push(`(occurredAt ${cmp} ? OR (occurredAt = ? AND id ${cmp} ?))`);
    params.push(after.occurredAt, after.occurredAt, after.id);
  }

  // One more than asked for, so "is there another page" is answered without a second query.
  const limit = bounded(filter.limit, 100);
  const dir = desc ? 'DESC' : 'ASC';
  const rows = db.prepare(
    `SELECT * FROM workspace_rows WHERE ${clauses.join(' AND ')}
     ORDER BY occurredAt ${dir}, id ${dir} LIMIT ?`
  ).all(...params, limit + 1) as Row[];

  const page = rows.slice(0, limit).map(toRow);
  const more = rows.length > limit;
  const last = page[page.length - 1];
  return { rows: page, cursor: more && last ? encodeRowCursor(last.occurredAt, last.id) : null };
}

export function deleteWorkspaceRow(
  db: Database.Database, organismId: string, wsId: string, namespace: string, rowId: string,
): boolean {
  const w = spaceWhere(organismId, wsId, namespace);
  const res = db.prepare(`DELETE FROM workspace_rows WHERE ${w.sql} AND rowId = ?`)
    .run(...w.params, rowId);
  return res.changes > 0;
}

export function deleteWorkspaceRowsBefore(
  db: Database.Database, organismId: string, wsId: string, namespace: string, before: string,
): number {
  const w = spaceWhere(organismId, wsId, namespace);
  // createdAt, not occurredAt: retention is a promise about how long WE keep a row.
  const res = db.prepare(`DELETE FROM workspace_rows WHERE ${w.sql} AND createdAt < ?`)
    .run(...w.params, before);
  return res.changes;
}

/**
 * A row dated later than its last write. Both columns hold what toISOString() gives, which sorts as text
 * by time, except a year past 9999 ('+012026-…'), which is later than any write. The condition of the
 * partial index idx_wsrows_space_future (../schema-tables-4.ts), word for word, or SQLite does not use it.
 */
const FUTURE_ROW = "(occurredAt > updatedAt OR substr(occurredAt, 1, 1) = '+')";

export function trimWorkspaceRows(
  db: Database.Database, organismId: string, wsId: string, namespace: string, keep: number,
): number {
  const w = spaceWhere(organismId, wsId, namespace);
  const run = db.transaction(() => {
    const { held } = db.prepare(`SELECT count(*) AS held FROM workspace_rows WHERE ${w.sql}`).get(...w.params) as { held: number };
    const over = Math.min(held - Math.max(keep, 0), 5000);
    if (over <= 0) return 0;
    // A row counts by the earlier of occurredAt and updatedAt, so one dated in the future leaves by when
    // it was last written; updatedAt and not createdAt, because a row that is written again keeps its
    // createdAt. The `over` rows to remove are among the `over` oldest by occurredAt and the `over`
    // oldest future rows by updatedAt, and an index holds each of the two in its order: a sort of the
    // whole space took 390 ms at 100 000 rows. The same statement as in
    // ../../postgres-kysely/methods/workspace-rows.ts.
    const ids = (db.prepare(
      `WITH by_occurred AS (
         SELECT id, occurredAt, updatedAt FROM workspace_rows WHERE ${w.sql} AND substr(occurredAt, 1, 1) <> '+'
         ORDER BY occurredAt, id LIMIT ?
       ), by_updated AS (
         SELECT id, occurredAt, updatedAt FROM workspace_rows WHERE ${w.sql} AND ${FUTURE_ROW}
         ORDER BY updatedAt, id LIMIT ?
       )
       SELECT id FROM (SELECT * FROM by_occurred UNION SELECT * FROM by_updated)
       ORDER BY CASE WHEN ${FUTURE_ROW} THEN updatedAt ELSE occurredAt END, id
       LIMIT ?`
    ).all(...w.params, over, ...w.params, over, over) as Array<{ id: string }>).map(r => r.id);
    const holes = ids.map(() => '?').join(',');
    db.prepare(`DELETE FROM workspace_rows WHERE id IN (${holes})`).run(...ids);
    return ids.length;
  });
  return run();
}

export function workspaceRowStats(
  db: Database.Database, organismId: string, wsId: string, namespace?: string,
): WorkspaceRowStats[] {
  const clauses = ['organismId = ?', 'wsId = ?'];
  const params: unknown[] = [organismId, wsId];
  if (namespace) { clauses.push('namespace = ?'); params.push(namespace); }
  const rows = db.prepare(
    `SELECT namespace,
            count(*)          AS rows,
            coalesce(sum(bytes), 0) AS bytes,
            min(occurredAt)   AS oldest,
            max(occurredAt)   AS newest,
            max(createdAt)    AS lastWriteAt
     FROM workspace_rows WHERE ${clauses.join(' AND ')} GROUP BY namespace`
  ).all(...params) as Row[];
  return rows.map(r => ({
    namespace: r.namespace as string,
    rows: Number(r.rows ?? 0),
    bytes: Number(r.bytes ?? 0),
    oldest: (r.oldest as string) ?? null,
    newest: (r.newest as string) ?? null,
    lastWriteAt: (r.lastWriteAt as string) ?? null,
  }));
}

export function workspaceRowUsage(db: Database.Database, scope: WorkspaceRowScope): WorkspaceRowUsage {
  const clauses = ['organismId = ?'];
  const params: unknown[] = [scope.organismId];
  if (scope.wsId) { clauses.push('wsId = ?'); params.push(scope.wsId); }
  const row = db.prepare(
    `SELECT count(*) AS rows, coalesce(sum(bytes), 0) AS bytes
     FROM workspace_rows WHERE ${clauses.join(' AND ')}`
  ).get(...params) as Row | undefined;
  return { rows: Number(row?.rows ?? 0), bytes: Number(row?.bytes ?? 0) };
}
