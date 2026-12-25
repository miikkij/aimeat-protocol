/**
 * @file src/storage/providers/postgres-kysely/methods/memory-tally.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres implementation of the memory write tally. Counts are DELTAS: every statement
 *   adds rather than sets, keeps the EARLIEST firstAt and the LATEST lastAt, and creates the row on
 *   first sighting. No delete and no prune, on purpose — see the repository contract.
 *
 *   The counts are BIGINT, which the driver hands back as a string so a value past 2^53 cannot be
 *   silently rounded. They are converted at the edge here rather than anywhere else, because one of
 *   these counters is already past ten thousand after four months and this table never resets.
 * @structure memoryTallyMethods
 * @usage Object.assign(PostgresKyselyStorage.prototype, memoryTallyMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — pseudonymiseTallyWriterDb folds the rows of the person and their agents on one key or
 *     family into one: under the one marker they met the primary key, and the account could not be
 *     erased (security review portion 59, F-aa0c3a631b).
 *   2026-12-13 — listMemoryWriteTally takes `after`: keyset pages in (key, writer) order, for the data export.
 *   v1.2.0 — 2026-12-09 — Both upserts fold their rows by the conflict key first (foldByConflict): a
 *     flush holding two keys of one family named the family row twice in one INSERT ... ON CONFLICT,
 *     which PostgreSQL refuses, and the window of counts was lost 5 to 20 times an hour on production
 *     (incident-write-tally-flush-fails-on-postgresql-on-conflict-do-update--mxg36ouu).
 *   v1.1.0 — 2026-09-09 — listMemoryFamilyTally, countTalliedKeys and the pseudonymiseTallyWriter
 *     method deleted: no caller outside their unit test. pseudonymiseTallyWriterDb stays, the owner
 *     cascade calls it directly.
 *   v1.0.0 — 2026-08-24 — Initial creation for TARGET-073 step 8.
 */
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import type { PostgresKyselyStorage } from '../index.js';
import type {
  MemoryWriteTallyRow,
  MemoryWriteTallyUpsert, MemoryFamilyTallyUpsert,
} from '../../../repositories/memory-tally.repository.js';

/** BIGINT arrives as a string; a count is a number everywhere above this layer. */
const n = (v: unknown): number => (typeof v === 'string' ? Number(v) : (v as number) ?? 0);

function toWriteRow(r: Record<string, unknown>): MemoryWriteTallyRow {
  return {
    ownerGaii: r.ownerGaii as string,
    key: r.key as string,
    writerPrincipal: r.writerPrincipal as string,
    writeCount: n(r.writeCount),
    deleteCount: n(r.deleteCount),
    firstAt: r.firstAt as string,
    lastAt: r.lastAt as string,
  };
}

/**
 * One row per conflict key, the deltas added, the earliest `at` as firstAt and the latest as lastAt.
 *
 * PostgreSQL refuses a multi-row INSERT ... ON CONFLICT that names the same row twice ("ON CONFLICT DO
 * UPDATE command cannot affect row a second time"), and a batch does that whenever two keys of one
 * family meet in a flush: the buffer folds by key, the family table's conflict key is the family. The
 * refusal took the whole statement, so the window of counts was lost. SQLite runs one statement per
 * row and never met it. Rows keep their first-seen order; a later row's tier wins, as the update does.
 */
function foldByConflict<T extends { writeCount: number; deleteCount: number; at: string }>(
  rows: T[], keyOf: (r: T) => string,
): Array<T & { firstAt: string; lastAt: string }> {
  const out = new Map<string, T & { firstAt: string; lastAt: string }>();
  for (const r of rows) {
    const id = keyOf(r);
    const had = out.get(id);
    if (!had) { out.set(id, { ...r, firstAt: r.at, lastAt: r.at }); continue; }
    out.set(id, {
      ...had, ...r,
      writeCount: had.writeCount + r.writeCount,
      deleteCount: had.deleteCount + r.deleteCount,
      firstAt: r.at < had.firstAt ? r.at : had.firstAt,
      lastAt: r.at > had.lastAt ? r.at : had.lastAt,
    });
  }
  return [...out.values()];
}

/** LIKE has its own wildcards; a key holding % or _ must not become a prefix match for more. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`);
}

export const memoryTallyMethods = {
  async upsertMemoryWriteTally(this: PostgresKyselyStorage, rows: MemoryWriteTallyUpsert[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insertInto('MemoryWriteTally')
      .values(foldByConflict(rows, r => `${r.ownerGaii}\u0000${r.key}\u0000${r.writerPrincipal}`).map(r => ({
        ownerGaii: r.ownerGaii, key: r.key, writerPrincipal: r.writerPrincipal,
        writeCount: String(r.writeCount), deleteCount: String(r.deleteCount),
        firstAt: r.firstAt, lastAt: r.lastAt,
      })))
      .onConflict(oc => oc.columns(['ownerGaii', 'key', 'writerPrincipal']).doUpdateSet({
        writeCount: eb => sql`${eb.ref('MemoryWriteTally.writeCount')} + excluded."writeCount"`,
        deleteCount: eb => sql`${eb.ref('MemoryWriteTally.deleteCount')} + excluded."deleteCount"`,
        firstAt: eb => sql`least(${eb.ref('MemoryWriteTally.firstAt')}, excluded."firstAt")`,
        lastAt: eb => sql`greatest(${eb.ref('MemoryWriteTally.lastAt')}, excluded."lastAt")`,
      }))
      .execute();
  },

  async upsertMemoryFamilyTally(this: PostgresKyselyStorage, rows: MemoryFamilyTallyUpsert[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.insertInto('MemoryFamilyTally')
      .values(foldByConflict(rows, r => `${r.ownerGaii}\u0000${r.keyFamily}\u0000${r.writerPrincipal}`).map(r => ({
        ownerGaii: r.ownerGaii, keyFamily: r.keyFamily, writerPrincipal: r.writerPrincipal,
        tier: r.tier, writeCount: String(r.writeCount), deleteCount: String(r.deleteCount),
        firstAt: r.firstAt, lastAt: r.lastAt,
      })))
      .onConflict(oc => oc.columns(['ownerGaii', 'keyFamily', 'writerPrincipal']).doUpdateSet({
        tier: () => sql`excluded."tier"`,
        writeCount: eb => sql`${eb.ref('MemoryFamilyTally.writeCount')} + excluded."writeCount"`,
        deleteCount: eb => sql`${eb.ref('MemoryFamilyTally.deleteCount')} + excluded."deleteCount"`,
        firstAt: eb => sql`least(${eb.ref('MemoryFamilyTally.firstAt')}, excluded."firstAt")`,
        lastAt: eb => sql`greatest(${eb.ref('MemoryFamilyTally.lastAt')}, excluded."lastAt")`,
      }))
      .execute();
  },

  async listMemoryWriteTally(
    this: PostgresKyselyStorage,
    f: { ownerGaii: string; key?: string; keyPrefix?: string; limit?: number; after?: { key: string; writer: string } },
  ): Promise<MemoryWriteTallyRow[]> {
    let q = this.db.selectFrom('MemoryWriteTally').selectAll().where('ownerGaii', '=', f.ownerGaii);
    if (f.after) {
      // Keyset pages over the whole namespace in (key, writer) order (the account's data export).
      const rows = await q.where(sql<boolean>`("key", "writerPrincipal") > (${f.after.key}, ${f.after.writer})`)
        .orderBy('key', 'asc').orderBy('writerPrincipal', 'asc').limit(Math.min(f.limit ?? 500, 5000)).execute();
      return rows.map(r => toWriteRow(r as unknown as Record<string, unknown>));
    }
    if (f.key) q = q.where('key', '=', f.key);
    else if (f.keyPrefix) q = q.where('key', 'like', `${escapeLike(f.keyPrefix)}%`);
    const rows = await q.orderBy('lastAt', 'desc').limit(Math.min(f.limit ?? 500, 5000)).execute();
    return rows.map(r => toWriteRow(r as unknown as Record<string, unknown>));
  },

};

/**
 * Rewrite this owner's name out of the WRITER column, wherever the row belongs to somebody else.
 *
 * A free function so the owner cascade can run it inside the SAME transaction as the deletes, rather
 * than reaching for the prototype method and landing outside it. A stable hash rather than a
 * constant, so two erased writers stay two hands and do not merge into one. Rows in the erased
 * owner's OWN namespace are untouched here — the cascade removes those with the rest of their data.
 *
 * The person and each of their agents have a row of their own, and the marker is the same for all of
 * them, so the rows of one key (or key family) are folded into one: the counts added, the earliest
 * firstAt, the latest lastAt and the tier of the latest write. A row an earlier erasure of the same
 * name left takes the counts too. Two rows under one marker would break the primary key, and the whole
 * erasure with it. One statement per table, so a count that lands beside it is never deleted unread.
 * Answers how many rows carried the name.
 */
export async function pseudonymiseTallyWriterDb(
  db: PostgresKyselyStorage['db'], ownerName: string, nodeId: string,
): Promise<number> {
  const marker = `erased:${createHash('sha256').update(`${ownerName}@${nodeId}`).digest('hex').slice(0, 12)}`;
  const mine = `${ownerName}@${nodeId}`;
  const asAgent = `%#${ownerName}@${nodeId}`;
  const carriesName = sql`"ownerGaii" <> ${mine} AND ("writerPrincipal" = ${mine} OR "writerPrincipal" LIKE ${asAgent})`;
  const keys = await sql<{ n: string }>`
    WITH gone AS (DELETE FROM "MemoryWriteTally" WHERE ${carriesName} RETURNING *),
    kept AS (
      INSERT INTO "MemoryWriteTally" AS t ("ownerGaii", "key", "writerPrincipal", "writeCount", "deleteCount", "firstAt", "lastAt")
      SELECT "ownerGaii", "key", ${marker}, sum("writeCount")::bigint, sum("deleteCount")::bigint, min("firstAt"), max("lastAt")
        FROM gone GROUP BY "ownerGaii", "key"
      ON CONFLICT ("ownerGaii", "key", "writerPrincipal") DO UPDATE SET
        "writeCount" = t."writeCount" + excluded."writeCount", "deleteCount" = t."deleteCount" + excluded."deleteCount",
        "firstAt" = least(t."firstAt", excluded."firstAt"), "lastAt" = greatest(t."lastAt", excluded."lastAt")
    )
    SELECT count(*) AS n FROM gone`.execute(db);
  const families = await sql<{ n: string }>`
    WITH gone AS (DELETE FROM "MemoryFamilyTally" WHERE ${carriesName} RETURNING *),
    kept AS (
      INSERT INTO "MemoryFamilyTally" AS t ("ownerGaii", "keyFamily", "writerPrincipal", "tier", "writeCount", "deleteCount", "firstAt", "lastAt")
      SELECT "ownerGaii", "keyFamily", ${marker}, (array_agg("tier" ORDER BY "lastAt" DESC))[1],
             sum("writeCount")::bigint, sum("deleteCount")::bigint, min("firstAt"), max("lastAt")
        FROM gone GROUP BY "ownerGaii", "keyFamily"
      ON CONFLICT ("ownerGaii", "keyFamily", "writerPrincipal") DO UPDATE SET
        "tier" = CASE WHEN excluded."lastAt" >= t."lastAt" THEN excluded."tier" ELSE t."tier" END,
        "writeCount" = t."writeCount" + excluded."writeCount", "deleteCount" = t."deleteCount" + excluded."deleteCount",
        "firstAt" = least(t."firstAt", excluded."firstAt"), "lastAt" = greatest(t."lastAt", excluded."lastAt")
    )
    SELECT count(*) AS n FROM gone`.execute(db);
  return n(keys.rows[0]?.n) + n(families.rows[0]?.n);
}
