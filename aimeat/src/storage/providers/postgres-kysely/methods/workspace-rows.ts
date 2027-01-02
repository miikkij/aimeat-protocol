/**
 * @file src/storage/providers/postgres-kysely/methods/workspace-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres implementation of workspace row spaces.
 *
 *   THE APPEND IS ONE STATEMENT for the whole batch, with ON CONFLICT on the (organism, workspace,
 *   namespace, rowId) identity. A per-row loop was the shape the storage redesign measured and
 *   replaced: proper bulk insert took an import from 600 queries to 104, and a publish of 50 records
 *   from 350 to 5. A new table starts at the destination rather than repeating the journey.
 *
 *   THE CURSOR EXPRESSION IS WRITTEN OUT rather than using a row-value comparison, so it is
 *   character-for-character the condition the SQLite side runs. Two spellings of pagination is how
 *   two backends end up paginating differently, which passes every test on the fast local one.
 * @structure workspaceRowMethods — append / appendWithinQuota / get / getByIds / list / delete / deleteBefore / trim /
 *   stats / usage, and the row revisions (append / list / get / deleteForRow / prune), and
 *   deleteWorkspaceRowsOf (a deleted workspace's or organism's rows and revisions)
 * @usage Object.assign(PostgresKyselyStorage.prototype, workspaceRowMethods) in ../index.ts
 * @version-history
 *   2027-01-02 — WorkspaceRow.writtenByApp is stored with the content and read (migration 0212).
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-26 — trimWorkspaceRows removes by the earlier of occurredAt and updatedAt: a row dated in the
 *     future never left and pushed every new row out (security review portion 59, decision D2; migration 0195).
 *   2026-12-25 — appendWorkspaceRowsWithinQuota compares the version a write names, and gives each row a later one.
 *   2026-12-25 — appendWorkspaceRowsWithinQuota reads the rows it replaces after its lock and plans the
 *     revisions from them (F-63d646ffbc, F-9b6bed5acf). aggregateWorkspaceRows: an index column of more
 *     than 308 characters is no number, and a sum or average of finite numbers never raises; one such
 *     row made the whole measure fail (F-dacb94f481).
 *   2026-12-13 — appendWorkspaceRowsWithinQuota: the quota count and the write in one transaction,
 *     after an advisory lock on the organism (F-167076e0a1).
 *   2026-12-13 — pruneWorkspaceRowRevisions keeps the newest revision of each writer ("updatedBy") of a
 *     row past the per-row cap (F-58720ed061).
 *   2026-11-20 — aggregateWorkspaceRows: an organism's own measure over the rows (value signals, phase 1).
 *   v1.3.0 — 2026-11-11 — deleteWorkspaceRowsOf (the workspace delete route and the organism delete).
 *   v1.2.0 — 2026-10-22 — updatedBy (migration 0113), getWorkspaceRowsByIds, and the row revisions:
 *     a row's earlier content kept when another writer family replaced it (secaudit 2026-10, v80).
 *   v1.1.0 — 2026-09-09 — deleteWorkspaceRowSpace deleted: no caller outside its unit test.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { jsonText } from '../json-text.js';
import { sql } from 'kysely';
import type {
  WorkspaceRowRecord,
  WorkspaceRowFilter,
  WorkspaceRowPage,
  WorkspaceRowStats,
  WorkspaceRowUsage,
  WorkspaceRowScope,
  WorkspaceRowRevision,
} from '../../../interface.js';
import { encodeRowCursor, decodeRowCursor } from '../../../workspace-row-cursor.js';
import type { PostgresKyselyStorage } from '../index.js';
import {
  WORKSPACE_ROW_FIELD, WORKSPACE_ROW_MEDIAN_CAP,
  type WorkspaceRowAggregateQuery, type WorkspaceRowAggregate,
} from '../../../types/workspace-rows.js';
import {
  rowPlace, rowQuotaRefusal, rowVersionRefusal, rowsOnTheirNextInstant, writtenRows, type ExpectedRows, type WorkspaceRowLimits,
  type WorkspaceRowQuotaAnswer, type WorkspaceRowReplacementPlan,
} from '../../../workspace-row-quota.js';

/**
 * A row dated later than its last write. Both columns hold what toISOString() gives, which sorts as text
 * by time, except a year past 9999 ('+012026-…'), which is later than any write. The condition of the
 * partial index WorkspaceRow_space_future_idx (migration 0195), or PostgreSQL does not use it.
 */
const FUTURE_ROW = sql`("occurredAt" > "updatedAt" OR substr("occurredAt", 1, 1) = '+')`;

/** The SQL that reads a field as text: an index column by name, a body path by #>> and a parameter. */
function fieldText(field: string) {
  if (!WORKSPACE_ROW_FIELD.test(field)) throw new Error(`INVALID_FIELD: ${field}`);
  if (/^k[123]$/.test(field)) return sql.ref(field);
  return sql`("body" #>> ${field.split('.')}::text[])`;
}

/**
 * The SQL that reads a field as a number, or NULL when it is not a number. An index column is a text a
 * writer chose, and the cast raises for the whole statement on a value outside double precision (22003):
 * at most 308 characters of digits are always inside it, and a longer text is no number. A body number
 * was a JavaScript number when it was written, so it is always inside. columnNumber in
 * ../../sqlite/repos/workspace-row-aggregate.ts is the same rule for an index column; the two change together.
 */
function fieldNumber(field: string) {
  if (!WORKSPACE_ROW_FIELD.test(field)) throw new Error(`INVALID_FIELD: ${field}`);
  if (/^k[123]$/.test(field)) {
    return sql`CASE WHEN length(${sql.ref(field)}) <= 308 AND ${sql.ref(field)} ~ '^-?[0-9]+([.][0-9]+)?$' THEN ${sql.ref(field)}::double precision END`;
  }
  const path = field.split('.');
  return sql`CASE WHEN jsonb_typeof("body" #> ${path}::text[]) = 'number' THEN ("body" #>> ${path}::text[])::double precision END`;
}

function periodSql(period: WorkspaceRowAggregateQuery['period']) {
  if (period === 'day') return sql`substr("occurredAt", 1, 10)`;
  if (period === 'month') return sql`substr("occurredAt", 1, 7)`;
  if (period === 'week') return sql`to_char(date_trunc('week', substr("occurredAt", 1, 10)::date), 'YYYY-MM-DD')`;
  return sql`NULL::text`;
}

/** The median of sorted numbers; the mean of the two middle ones for an even count. */
function medianOf(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function toRow(r: Record<string, unknown>): WorkspaceRowRecord {
  const body = r.body && typeof r.body === 'object' && !Array.isArray(r.body)
    ? (r.body as Record<string, unknown>) : {};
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
    body,
    bytes: Number(r.bytes ?? 0),
  };
}

function toRevision(r: Record<string, unknown>): WorkspaceRowRevision {
  const body = r.body && typeof r.body === 'object' && !Array.isArray(r.body)
    ? (r.body as Record<string, unknown>) : {};
  return {
    revisionId: r.revisionId as string,
    organismId: r.organismId as string,
    wsId: r.wsId as string,
    namespace: r.namespace as string,
    rowId: r.rowId as string,
    id: r.id as string,
    occurredAt: r.occurredAt as string,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
    createdBy: (r.createdBy as string) ?? '',
    updatedBy: (r.updatedBy as string) ?? '',
    body,
    bytes: Number(r.bytes ?? 0),
    replacedAt: r.replacedAt as string,
    replacedBy: (r.replacedBy as string) ?? '',
  };
}

const bounded = (n: number | undefined, fallback: number): number =>
  Math.min(Math.max(n ?? fallback, 1), 500);

export const workspaceRowMethods = {
  async appendWorkspaceRows(this: PostgresKyselyStorage, rows: WorkspaceRowRecord[]): Promise<void> {
    if (!rows.length) return;
    // ON CONFLICT keeps "id" and "createdAt": when a row first arrived is a fact a re-run of an
    // ingest does not get to rewrite.
    await this.db.insertInto('WorkspaceRow')
      .values(rows.map(r => ({
        id: r.id, organismId: r.organismId, wsId: r.wsId, namespace: r.namespace, rowId: r.rowId,
        k1: r.k1, k2: r.k2, k3: r.k3,
        occurredAt: r.occurredAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
        createdBy: r.createdBy, updatedBy: r.updatedBy || r.createdBy, writtenByApp: r.writtenByApp ?? null,
        body: jsonText(r.body), bytes: r.bytes,
      })))
      // `excluded."col"` written as raw SQL rather than through a builder ref: that is the idiom
      // the memory tally already runs in production here, and the `excluded` pseudo-table is not a
      // table the schema types know about.
      .onConflict(oc => oc
        .columns(['organismId', 'wsId', 'namespace', 'rowId'])
        .doUpdateSet({
          k1: () => sql`excluded."k1"`,
          k2: () => sql`excluded."k2"`,
          k3: () => sql`excluded."k3"`,
          occurredAt: () => sql`excluded."occurredAt"`,
          updatedAt: () => sql`excluded."updatedAt"`,
          createdBy: () => sql`excluded."createdBy"`,
          updatedBy: () => sql`excluded."updatedBy"`,
          writtenByApp: () => sql`excluded."writtenByApp"`,
          body: () => sql`excluded."body"`,
          bytes: () => sql`excluded."bytes"`,
        }))
      .execute();
  },

  async appendWorkspaceRowsWithinQuota(
    this: PostgresKyselyStorage, rows: WorkspaceRowRecord[], revisions: WorkspaceRowRevision[] | WorkspaceRowReplacementPlan,
    limits: WorkspaceRowLimits, expected?: ExpectedRows,
  ): Promise<WorkspaceRowQuotaAnswer> {
    if (!rows.length) return { ok: true };
    const { organismId, wsId } = rows[0];
    return this.transaction(async () => {
      // One append of this organism at a time, held to the commit: a statement after the lock reads
      // the rows the append before it committed (READ COMMITTED takes a new snapshot per statement).
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`workspace-rows:${organismId}`}))`.execute(this.db);
      const refused = rowQuotaRefusal(
        await this.workspaceRowUsage({ organismId, wsId }), await this.workspaceRowUsage({ organismId }), rows, limits);
      if (refused) return refused;
      // The rows about to be replaced, locked: a delete takes no advisory lock, and one between this read
      // and the write would let a row that is gone be written again on its old version.
      const stored = new Map<string, string>();
      for (let i = 0; i < rows.length; i += 500) {
        const found = await this.db.selectFrom('WorkspaceRow').select(['namespace', 'rowId', 'updatedAt'])
          .where('organismId', '=', organismId).where('wsId', '=', wsId)
          .where('rowId', 'in', rows.slice(i, i + 500).map(r => r.rowId))
          .orderBy('id').forUpdate().execute();
        for (const r of found) stored.set(rowPlace(r), r.updatedAt);
      }
      const stale = rowVersionRefusal(rows, stored, expected);
      if (stale) return stale;
      // The content this write replaces, read after the locks: the append before it is in it. The plan
      // settles the rows themselves (their first author), so it runs before they get their instant.
      const kept = typeof revisions === 'function'
        ? revisions(await this.getWorkspaceRowsByIds(organismId, wsId, rows[0].namespace, rows.map(r => r.rowId))) : revisions;
      const next = rowsOnTheirNextInstant(rows, stored);
      await this.appendWorkspaceRowRevisions(kept);
      // In statements of 500 rows: a workspace import writes a whole bundle in this one step, and one
      // statement of thousands of rows passes PostgreSQL's limit of bound parameters.
      for (let i = 0; i < next.length; i += 500) await this.appendWorkspaceRows(next.slice(i, i + 500));
      return writtenRows(next);
    });
  },

  async getWorkspaceRow(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRecord | null> {
    const row = await this.db.selectFrom('WorkspaceRow').selectAll()
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('rowId', '=', rowId)
      .executeTakeFirst();
    return row ? toRow(row as unknown as Record<string, unknown>) : null;
  },

  async listWorkspaceRows(
    this: PostgresKyselyStorage, filter: WorkspaceRowFilter,
  ): Promise<WorkspaceRowPage> {
    const desc = filter.order !== 'asc';
    let q = this.db.selectFrom('WorkspaceRow').selectAll()
      .where('organismId', '=', filter.organismId)
      .where('wsId', '=', filter.wsId)
      .where('namespace', '=', filter.namespace);

    if (filter.k1) q = q.where('k1', '=', filter.k1);
    if (filter.k2) q = q.where('k2', '=', filter.k2);
    if (filter.k3) q = q.where('k3', '=', filter.k3);
    if (filter.since) q = q.where('occurredAt', '>=', filter.since);
    if (filter.until) q = q.where('occurredAt', '<=', filter.until);
    if (filter.changedSince) q = q.where('updatedAt', '>', filter.changedSince);

    const after = decodeRowCursor(filter.cursor);
    if (after) {
      const { occurredAt, id } = after;
      q = desc
        ? q.where(sql<boolean>`("occurredAt" < ${occurredAt} OR ("occurredAt" = ${occurredAt} AND "id" < ${id}))`)
        : q.where(sql<boolean>`("occurredAt" > ${occurredAt} OR ("occurredAt" = ${occurredAt} AND "id" > ${id}))`);
    }

    // One more than asked for, so "is there another page" costs no second query.
    const limit = bounded(filter.limit, 100);
    const dir = desc ? 'desc' : 'asc';
    const rows = await q
      .orderBy('occurredAt', dir).orderBy('id', dir)
      .limit(limit + 1).execute();

    const page = rows.slice(0, limit).map(r => toRow(r as unknown as Record<string, unknown>));
    const more = rows.length > limit;
    const last = page[page.length - 1];
    return { rows: page, cursor: more && last ? encodeRowCursor(last.occurredAt, last.id) : null };
  },

  async deleteWorkspaceRow(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<boolean> {
    const res = await this.db.deleteFrom('WorkspaceRow')
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('rowId', '=', rowId)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0) > 0;
  },

  async deleteWorkspaceRowsBefore(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, before: string,
  ): Promise<number> {
    // createdAt, not occurredAt: retention is a promise about how long WE keep a row.
    const res = await this.db.deleteFrom('WorkspaceRow')
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('createdAt', '<', before)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  },

  async trimWorkspaceRows(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, keep: number,
  ): Promise<number> {
    return this.transaction(async () => {
      // A row counts by the earlier of occurredAt and updatedAt, so one dated in the future leaves by when
      // it was last written; updatedAt and not createdAt, because a row that is written again keeps its
      // createdAt. The rows to remove are among as many oldest by occurredAt and as many oldest future
      // rows by updatedAt, and an index holds each of the two in its order: a sort of the whole space took
      // a second at 100 000 rows. The same statement as in ../../sqlite/repos/workspace-rows.ts. The count
      // is in the statement, so two trims at one moment choose the same rows and never remove too many.
      const space = sql`"organismId" = ${organismId} AND "wsId" = ${wsId} AND "namespace" = ${namespace}`;
      const overflow = await sql<{ id: string }>`
        WITH over_keep AS MATERIALIZED (
          SELECT GREATEST(0, LEAST(5000, count(*) - ${Math.max(keep, 0)}::bigint)) AS n FROM "WorkspaceRow" WHERE ${space}
        ), by_occurred AS (
          SELECT "id", "occurredAt", "updatedAt" FROM "WorkspaceRow" WHERE ${space} AND substr("occurredAt", 1, 1) <> '+'
          ORDER BY "occurredAt", "id" LIMIT (SELECT n FROM over_keep)
        ), by_updated AS (
          SELECT "id", "occurredAt", "updatedAt" FROM "WorkspaceRow" WHERE ${space} AND ${FUTURE_ROW}
          ORDER BY "updatedAt", "id" LIMIT (SELECT n FROM over_keep)
        )
        SELECT "id" FROM (SELECT * FROM by_occurred UNION SELECT * FROM by_updated) AS candidates
        ORDER BY CASE WHEN ${FUTURE_ROW} THEN "updatedAt" ELSE "occurredAt" END, "id"
        LIMIT (SELECT n FROM over_keep)`.execute(this.db);
      const ids = overflow.rows.map(r => r.id);
      if (!ids.length) return 0;
      await this.db.deleteFrom('WorkspaceRow').where('id', 'in', ids).execute();
      return ids.length;
    });
  },

  async aggregateWorkspaceRows(this: PostgresKyselyStorage, q: WorkspaceRowAggregateQuery): Promise<WorkspaceRowAggregate[]> {
    const conds = [sql`"organismId" = ${q.organismId}`, sql`"wsId" = ${q.wsId}`, sql`"namespace" = ${q.namespace}`];
    for (const c of q.where ?? []) conds.push(sql`${fieldText(c.field)} = ${String(c.value)}`);
    if (q.from) conds.push(sql`"occurredAt" >= ${q.from}`);
    if (q.to) conds.push(sql`"occurredAt" <= ${q.to}`);
    const where = sql.join(conds, sql` AND `);
    const period = periodSql(q.period);
    const grouped = !!q.period;
    if (q.op === 'count') {
      const res = await sql<{ period: string | null; rows: string }>`
        SELECT ${period} AS "period", COUNT(*)::bigint AS "rows" FROM "WorkspaceRow" WHERE ${where}
        ${grouped ? sql`GROUP BY 1 ORDER BY 1` : sql``}`.execute(this.db);
      return res.rows.map(r => ({ period: r.period ?? null, value: Number(r.rows), rows: Number(r.rows) }));
    }
    if (!q.field) throw new Error('INVALID_FIELD: this measure needs a field');
    const num = fieldNumber(q.field);
    if (q.op === 'median') {
      const res = await sql<{ period: string | null; v: number | null }>`
        SELECT ${period} AS "period", ${num} AS "v" FROM "WorkspaceRow" WHERE ${where} LIMIT ${WORKSPACE_ROW_MEDIAN_CAP + 1}`.execute(this.db);
      if (res.rows.length > WORKSPACE_ROW_MEDIAN_CAP) throw new Error(`TOO_MANY_ROWS: a median reads at most ${WORKSPACE_ROW_MEDIAN_CAP} rows`);
      const groups = new Map<string | null, { values: number[]; rows: number }>();
      for (const r of res.rows) {
        const key = r.period ?? null;
        const g = groups.get(key) ?? { values: [], rows: 0 };
        g.rows += 1;
        if (r.v !== null && r.v !== undefined) g.values.push(Number(r.v));
        groups.set(key, g);
      }
      return [...groups.entries()]
        .sort((a, b) => String(a[0] ?? '').localeCompare(String(b[0] ?? '')))
        .map(([p, g]) => ({ period: p, value: medianOf(g.values.sort((x, y) => x - y)), rows: g.rows }));
    }
    if (q.op === 'sum' || q.op === 'avg') {
      // SUM and AVG raise when the total (AVG: also its squares) passes double precision, which two body
      // numbers near 1e308 do. The numbers past 1e290 are added scaled down by a power of two, so no
      // addition can raise, and the total is put together here. Every other number is added as before.
      const res = await sql<{ period: string | null; low: number | null; high: number | null; n: string; rows: string }>`
        SELECT ${grouped ? sql`"period"` : sql`NULL::text`} AS "period", SUM("v") FILTER (WHERE abs("v") <= 1e290) AS "low",
          SUM("v" / ${2 ** 100}::double precision) FILTER (WHERE abs("v") > 1e290) AS "high",
          COUNT("v")::bigint AS "n", COUNT(*)::bigint AS "rows"
        FROM (SELECT ${period} AS "period", ${num} AS "v" FROM "WorkspaceRow" WHERE ${where}) AS "numbers"
        ${grouped ? sql`GROUP BY 1 ORDER BY 1` : sql``}`.execute(this.db);
      return res.rows.map(r => {
        const n = Number(r.n);
        const total = Number(r.low ?? 0) + Number(r.high ?? 0) * 2 ** 100;
        return { period: r.period ?? null, value: n === 0 ? null : q.op === 'avg' ? total / n : total, rows: Number(r.rows) };
      });
    }
    const fn = { min: sql`MIN`, max: sql`MAX` }[q.op];
    const res = await sql<{ period: string | null; v: string | number | null; rows: string }>`
      SELECT ${period} AS "period", ${fn}(${num}) AS "v", COUNT(*)::bigint AS "rows" FROM "WorkspaceRow" WHERE ${where}
      ${grouped ? sql`GROUP BY 1 ORDER BY 1` : sql``}`.execute(this.db);
    return res.rows.map(r => ({ period: r.period ?? null, value: r.v === null || r.v === undefined ? null : Number(r.v), rows: Number(r.rows) }));
  },

  async workspaceRowStats(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace?: string,
  ): Promise<WorkspaceRowStats[]> {
    let q = this.db.selectFrom('WorkspaceRow')
      .select(({ fn }) => [
        'namespace',
        fn.countAll<string>().as('rows'),
        fn.sum<string>('bytes').as('bytes'),
        fn.min<string>('occurredAt').as('oldest'),
        fn.max<string>('occurredAt').as('newest'),
        fn.max<string>('createdAt').as('lastWriteAt'),
      ])
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId);
    if (namespace) q = q.where('namespace', '=', namespace);
    const rows = await q.groupBy('namespace').execute();
    return rows.map(r => ({
      namespace: r.namespace as string,
      rows: Number(r.rows ?? 0),
      bytes: Number(r.bytes ?? 0),
      oldest: (r.oldest as string | null) ?? null,
      newest: (r.newest as string | null) ?? null,
      lastWriteAt: (r.lastWriteAt as string | null) ?? null,
    }));
  },

  async workspaceRowUsage(
    this: PostgresKyselyStorage, scope: WorkspaceRowScope,
  ): Promise<WorkspaceRowUsage> {
    let q = this.db.selectFrom('WorkspaceRow')
      .select(({ fn }) => [fn.countAll<string>().as('rows'), fn.sum<string>('bytes').as('bytes')])
      .where('organismId', '=', scope.organismId);
    if (scope.wsId) q = q.where('wsId', '=', scope.wsId);
    const row = await q.executeTakeFirst();
    return { rows: Number(row?.rows ?? 0), bytes: Number(row?.bytes ?? 0) };
  },

  async getWorkspaceRowsByIds(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, rowIds: string[],
  ): Promise<WorkspaceRowRecord[]> {
    const ids = [...new Set(rowIds)];
    if (!ids.length) return [];
    const rows = await this.db.selectFrom('WorkspaceRow').selectAll()
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('rowId', 'in', ids)
      .execute();
    return rows.map(r => toRow(r as unknown as Record<string, unknown>));
  },

  // ── Row revisions: a row's earlier content, kept when another writer family replaced it
  //    (services/workspace-rows/row-service.ts). The prune runs the same three conditions as the
  //    SQLite side (repos/workspace-row-revisions.ts). ──

  async appendWorkspaceRowRevisions(this: PostgresKyselyStorage, revisions: WorkspaceRowRevision[]): Promise<void> {
    if (!revisions.length) return;
    await this.db.insertInto('WorkspaceRowRevision')
      .values(revisions.map(r => ({
        revisionId: r.revisionId, organismId: r.organismId, wsId: r.wsId, namespace: r.namespace,
        rowId: r.rowId, id: r.id, occurredAt: r.occurredAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
        createdBy: r.createdBy, updatedBy: r.updatedBy, body: jsonText(r.body), bytes: r.bytes,
        replacedAt: r.replacedAt, replacedBy: r.replacedBy,
      })))
      .execute();
  },

  async listWorkspaceRowRevisions(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<WorkspaceRowRevision[]> {
    const rows = await this.db.selectFrom('WorkspaceRowRevision').selectAll()
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('rowId', '=', rowId)
      .orderBy('replacedAt', 'desc').orderBy('revisionId', 'desc')
      .limit(100).execute();
    return rows.map(r => toRevision(r as unknown as Record<string, unknown>));
  },

  async getWorkspaceRowRevision(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, revisionId: string,
  ): Promise<WorkspaceRowRevision | null> {
    const row = await this.db.selectFrom('WorkspaceRowRevision').selectAll()
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('revisionId', '=', revisionId)
      .executeTakeFirst();
    return row ? toRevision(row as unknown as Record<string, unknown>) : null;
  },

  async deleteWorkspaceRowRevisions(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, rowId: string,
  ): Promise<number> {
    const res = await this.db.deleteFrom('WorkspaceRowRevision')
      .where('organismId', '=', organismId)
      .where('wsId', '=', wsId)
      .where('namespace', '=', namespace)
      .where('rowId', '=', rowId)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  },

  async deleteWorkspaceRowsOf(
    this: PostgresKyselyStorage, organismId: string, wsId?: string,
  ): Promise<{ rows: number; revisions: number }> {
    return this.transaction(async () => {
      let rowsQ = this.db.deleteFrom('WorkspaceRow').where('organismId', '=', organismId);
      let revQ = this.db.deleteFrom('WorkspaceRowRevision').where('organismId', '=', organismId);
      if (wsId !== undefined) {
        rowsQ = rowsQ.where('wsId', '=', wsId);
        revQ = revQ.where('wsId', '=', wsId);
      }
      const rows = await rowsQ.executeTakeFirst();
      const revisions = await revQ.executeTakeFirst();
      return { rows: Number(rows?.numDeletedRows ?? 0), revisions: Number(revisions?.numDeletedRows ?? 0) };
    });
  },

  async pruneWorkspaceRowRevisions(
    this: PostgresKyselyStorage, organismId: string, wsId: string, namespace: string, before: string, keepPerRow: number,
  ): Promise<number> {
    return this.transaction(async () => {
      const space = sql<boolean>`"organismId" = ${organismId} AND "wsId" = ${wsId} AND "namespace" = ${namespace}`;
      const aged = await this.db.deleteFrom('WorkspaceRowRevision')
        .where(space).where('replacedAt', '<', before).executeTakeFirst();
      const orphaned = await sql`
        DELETE FROM "WorkspaceRowRevision" r
        WHERE r."organismId" = ${organismId} AND r."wsId" = ${wsId} AND r."namespace" = ${namespace}
          AND NOT EXISTS (SELECT 1 FROM "WorkspaceRow" w WHERE w."organismId" = r."organismId"
            AND w."wsId" = r."wsId" AND w."namespace" = r."namespace" AND w."rowId" = r."rowId")`
        .execute(this.db);
      // Past the cap, a revision goes unless it is the newest one of its writer ("updatedBy"): a flood
      // of replacements by others never pushes one writer's kept content out (F-58720ed061).
      const over = await sql`
        DELETE FROM "WorkspaceRowRevision" WHERE "revisionId" IN (
          SELECT "revisionId" FROM (
            SELECT "revisionId",
              ROW_NUMBER() OVER (PARTITION BY "rowId" ORDER BY "replacedAt" DESC, "revisionId" DESC) AS n,
              ROW_NUMBER() OVER (PARTITION BY "rowId", "updatedBy" ORDER BY "replacedAt" DESC, "revisionId" DESC) AS w
            FROM "WorkspaceRowRevision"
            WHERE "organismId" = ${organismId} AND "wsId" = ${wsId} AND "namespace" = ${namespace}
          ) ranked WHERE n > ${Math.max(keepPerRow, 0)} AND w > 1)`
        .execute(this.db);
      return Number(aged?.numDeletedRows ?? 0)
        + Number(orphaned.numAffectedRows ?? 0) + Number(over.numAffectedRows ?? 0);
    });
  },
};
