/**
 * @file src/storage/providers/postgres-kysely/memory-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking memory rows out of the database, shared by the memory methods of this provider:
 *   a row goes together with its kept earlier versions ("MemoryVersion"), and a row that no read shows
 *   any more (in the bin, or past its time to live) leaves its key to a new record.
 * @structure RowHost · expiredRow · deleteRowsAndVersions · deleteAbsentRow
 * @usage import { deleteRowsAndVersions } from '../memory-rows.js';   // in methods/memory.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-dcd75c545e, F-20a94978d1, F-a49a7a1ec5,
 *     F-84321fcdfc).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types.js';

/** What these functions use of PostgresKyselyStorage: `db` is the open transaction when there is one. */
interface RowHost {
  readonly db: Kysely<DB>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** The opposite of isLive (helpers.ts) in SQL: the row has a time to live, and it has passed. */
export const expiredRow = (now: Date) =>
  sql<boolean>`("ttlHours" IS NOT NULL AND "ttlHours" <> 0 AND "createdAt" + ("ttlHours" * interval '1 hour') < ${now})`;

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
