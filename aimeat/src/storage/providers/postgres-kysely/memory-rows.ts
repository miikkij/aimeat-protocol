/**
 * @file src/storage/providers/postgres-kysely/memory-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking memory rows out of the database, shared by the memory methods of this provider:
 *   a row goes together with its kept earlier versions ("MemoryVersion"), and a row that no read shows
 *   any more (in the bin, or past its time to live) leaves its key to a new record. Also the filter that
 *   leaves one owner's records under a key prefix out of a cross-owner read.
 * @structure RowHost · expiredRow · withoutKeys · deleteRowsAndVersions · deleteAbsentRow · flagsInBin ·
 *   versionKeysWithoutRecord · deleteVersionsWithoutRecord
 * @usage import { deleteRowsAndVersions } from '../memory-rows.js';   // in methods/memory.ts
 * @version-history
 *   2026-12-30 — withoutKeys (MemoryKeysLeftOut).
 *   2026-12-27 — flagsInBin (security review portion 72/73, 72-3).
 *   v1.1.0 — 2026-12-26 — versionKeysWithoutRecord and deleteVersionsWithoutRecord, for the versions that final
 *     deletes before 2026-12-25 left behind (services/memory-versions/left-versions-once.ts).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-dcd75c545e, F-20a94978d1, F-a49a7a1ec5,
 *     F-84321fcdfc).
 */
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { DB } from './db-types.js';
import type { MemoryKeysLeftOut, VersionKey, VersionKeyPage, VersionKeysWithoutRecord } from '../../repositories/memory.repository.js';
import { likePrefix } from '../../key-prefix.js';

/** What these functions use of PostgresKyselyStorage: `db` is the open transaction when there is one. */
interface RowHost {
  readonly db: Kysely<DB>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** The opposite of isLive (helpers.ts) in SQL: the row has a time to live, and it has passed. */
export const expiredRow = (now: Date) =>
  sql<boolean>`("ttlHours" IS NOT NULL AND "ttlHours" <> 0 AND "createdAt" + ("ttlHours" * interval '1 hour') < ${now})`;

/** The query without the records `left` names (MemoryKeysLeftOut); the query as it is when nothing is named. */
export function withoutKeys<Q>(q: Q, left: MemoryKeysLeftOut | undefined): Q {
  if (!left) return q;
  const kept = (left.except ?? []).map(p => sql`"key" LIKE ${likePrefix(p)}`);
  return (q as { where(e: RawBuilder<boolean>): Q }).where(sql<boolean>`NOT ("ownerGaii" = ${left.ownerGaii} AND "key" LIKE ${likePrefix(left.prefix)} AND NOT (${kept.length ? sql.join(kept, sql` OR `) : sql`false`}))`);
}

/** Keys per statement of the version delete. */
const BATCH = 1000;

/**
 * Delete the Memory rows `pick` names and the kept versions of each, in one transaction. The rows go
 * first: a writer that holds one of them keeps a version in its own transaction, so the version delete
 * starts after that writer has committed and sees what it kept. Answers the number of rows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deleteRowsAndVersions(host: RowHost, pick: (q: any) => any): Promise<number> {
  return host.transaction(async () => {
    const gone = await pick(host.db.deleteFrom('Memory')).returning(['ownerGaii', 'key']).execute() as Array<{ ownerGaii: string; key: string }>;
    for (let i = 0; i < gone.length; i += BATCH) {
      const part = gone.slice(i, i + BATCH);
      await sql`DELETE FROM "MemoryVersion" v
        USING unnest(${sql.val(part.map(r => r.ownerGaii))}::text[], ${sql.val(part.map(r => r.key))}::text[]) AS g("ownerGaii", "key")
        WHERE v."ownerGaii" = g."ownerGaii" AND v."key" = g."key"`.execute(host.db);
    }
    return gone.length;
  });
}

/**
 * Remove the row that holds a key although no read shows it: a row past its time to live and, with
 * `binned`, a row in the bin. A live row stays. A new record of the key then starts its own history.
 */
export async function deleteAbsentRow(host: RowHost, ownerGaii: string, key: string, opts: { binned: boolean }): Promise<number> {
  const expired = expiredRow(new Date());
  return deleteRowsAndVersions(host, q => q.where('ownerGaii', '=', ownerGaii).where('key', '=', key)
    .where(opts.binned ? sql<boolean>`("deletedAt" IS NOT NULL OR ${expired})` : expired));
}

/**
 * The flag count of the deleted record that waits in the bin under this key, 0 when there is none. Read
 * before the row is removed, and locked until the open transaction ends: the count follows the record
 * that replaces it.
 */
export async function flagsInBin(host: RowHost, ownerGaii: string, key: string): Promise<number> {
  const row = await host.db.selectFrom('Memory').select('flagCount')
    .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('deletedAt', 'is not', null).forUpdate().executeTakeFirst();
  return row?.flagCount ?? 0;
}

/** Any row of the key under the holder counts: live, archived, in the bin or expired. */
const recordOf = (row: string) => sql<boolean>`EXISTS (SELECT 1 FROM "Memory" m
  WHERE m."ownerGaii" = ${sql.ref(`${row}.ownerGaii`)} AND m."key" = ${sql.ref(`${row}.key`)})`;

/**
 * One page of the keys that have kept versions, in (holder, key) order after `after`: those of them that
 * have no record. `next` is the last key read, or null at the end.
 */
export async function versionKeysWithoutRecord(db: Kysely<DB>, page: VersionKeyPage): Promise<VersionKeysWithoutRecord> {
  const limit = Math.max(1, Math.floor(page.limit));
  const { rows } = await sql<VersionKey & { gone: boolean }>`
    SELECT k."ownerGaii", k."key", NOT ${recordOf('k')} AS "gone" FROM (
      SELECT DISTINCT "ownerGaii", "key" FROM "MemoryVersion"
      ${page.after ? sql`WHERE ("ownerGaii", "key") > (${page.after.ownerGaii}, ${page.after.key})` : sql``}
      ORDER BY "ownerGaii", "key" LIMIT ${limit}
    ) k ORDER BY k."ownerGaii", k."key"`.execute(db);
  const last = rows.at(-1);
  return {
    keys: rows.filter(r => r.gone).map(({ ownerGaii, key }) => ({ ownerGaii, key })),
    next: last && rows.length === limit ? { ownerGaii: last.ownerGaii, key: last.key } : null,
  };
}

/**
 * Delete the kept versions of those of `keys` that have no record when this statement runs. A version that
 * another transaction holds is left to it: that transaction deletes the account or moves the record, and
 * an erasure never waits for this one or ends in a deadlock with it.
 */
export async function deleteVersionsWithoutRecord(db: Kysely<DB>, keys: VersionKey[]): Promise<number> {
  if (keys.length === 0) return 0;
  const r = await sql`DELETE FROM "MemoryVersion" WHERE "id" IN (
      SELECT v."id" FROM unnest(${sql.val(keys.map(k => k.ownerGaii))}::text[], ${sql.val(keys.map(k => k.key))}::text[]) AS g("ownerGaii", "key")
      JOIN "MemoryVersion" v ON v."ownerGaii" = g."ownerGaii" AND v."key" = g."key"
      WHERE NOT ${recordOf('v')} FOR UPDATE OF v SKIP LOCKED)`.execute(db);
  return Number(r.numAffectedRows ?? 0);
}
