/**
 * @file src/storage/providers/postgres-kysely/app-space-sums.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What app spaces hold, counted from their own content only: the keys under
 *   `appspace.` and the files under `appspace/` (utils/app-id.ts APP_SPACE_KEY_PREFIX,
 *   APP_SPACE_FILE_PREFIX), and the app rows. One home for the three readers that sum app spaces on
 *   PostgreSQL: sumAppSpaceUsageOfOwner (methods/app-identity.ts), sumAppSpaceUsageOfOrganism
 *   (methods/app-organism.ts) and appSpaceTotalsFor (methods/app-space-stats.ts). Mirrors
 *   providers/sqlite/repos/app-space-sums.ts.
 *
 *   THE PREFIX IS COMPARED AS CHARACTERS, `left("key", n) = prefix`, never with LIKE: an `_` is LIKE's
 *   any-character, so `appspace_x` would count as `appspace.x`.
 *
 *   WHAT IS COUNTED. `keys` counts the live keys (not archived, not deleted); `keyBytes` every row
 *   under the prefix that is not deleted, a key's kept versions included. A deleted key makes room at
 *   once: a full space refuses what adds, so its owner must be able to make room (services/quota/app-space.ts).
 * @structure sumBinnedSpaces(db, filter) · listBinnedSpaces(db, filter, limit, skip) · sumSpaces(db, filter) ·
 *   spaceContentByOwner(db, owners)
 * @usage return sumSpaces(this.db, { ownerGhii });
 * @version-history
 *   v1.3.0 — 2026-12-29 — sumBinnedSpaces and listBinnedSpaces: the deleted keys of the same spaces
 *     (security review portion 92, N-1).
 *   v1.2.0 — 2026-12-26 — A file of 2 GiB or more counts whole (stored-file-size.ts, migration 0204).
 *   v1.1.0 — 2026-12-22 — A deleted key not yet purged takes no room (Jouni, 2026-12-22).
 *   v1.0.0 — 2026-12-09 — Initial: the space totals counted every memory row and file of the owner
 *     `app:<id>`, also outside the prefixes (app space phase 5).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types.js';
import { STORED_FILE_SIZE } from './stored-file-size.js';
import { APP_SPACE_FILE_PREFIX, APP_SPACE_KEY_PREFIX } from '../../../utils/app-id.js';
import type { AppsOfOneCeiling, BinnedSpaceKey } from '../../types/app-space-stats.js';

const KP = APP_SPACE_KEY_PREFIX;
const FP = APP_SPACE_FILE_PREFIX;
const FILE_SIZE = sql.raw(STORED_FILE_SIZE);

/** `apps` and `spaces`, the space owners of both sides, of the apps that share one ceiling. */
const spacesOf = (filter: AppsOfOneCeiling) => sql`
    WITH apps AS (SELECT "appId" FROM "AppIdentity" WHERE ${'ownerGhii' in filter
    ? sql`"ownerGhii" = ${filter.ownerGhii} AND "organismId" IS NULL`
    : sql`"organismId" = ${filter.organismId}`}),
    spaces AS (
      SELECT 'app:' || "appId" AS o FROM apps
      UNION ALL
      SELECT 'app:' || "appId" || '~draft' FROM apps
    )`;

/** The deleted keys of those spaces, for the two reads below. */
const BINNED = sql`m."ownerGaii" IN (SELECT o FROM spaces) AND left(m."key", ${KP.length}) = ${KP} AND m."deletedAt" IS NOT NULL`;

/** The bytes of the deleted keys in the bin of those spaces; an archived row counts none. One statement. */
export async function sumBinnedSpaces(db: Kysely<DB>, filter: AppsOfOneCeiling): Promise<number> {
  const r = await sql<{ b: string }>`${spacesOf(filter)}
    SELECT coalesce(sum(m."byteSize") FILTER (WHERE NOT m."archived"), 0) AS b FROM "Memory" m WHERE ${BINNED}`.execute(db);
  return Number(r.rows[0]?.b ?? 0);
}

/** Those deleted keys, the oldest delete first. */
export async function listBinnedSpaces(db: Kysely<DB>, filter: AppsOfOneCeiling, limit: number, skip: number): Promise<BinnedSpaceKey[]> {
  const r = await sql<{ o: string; k: string; b: number }>`${spacesOf(filter)}
    SELECT m."ownerGaii" AS o, m."key" AS k, CASE WHEN m."archived" THEN 0 ELSE m."byteSize" END AS b FROM "Memory" m WHERE ${BINNED}
    ORDER BY m."deletedAt", m."ownerGaii" COLLATE "C", m."key" COLLATE "C" LIMIT ${limit} OFFSET ${skip}`.execute(db);
  return r.rows.map(x => ({ ownerGaii: x.o, key: x.k, byteSize: Number(x.b ?? 0) }));
}

/**
 * Bytes and live keys of every app space of one owner's apps not bound to an organism, or of one
 * organism's apps, both sides, with the app rows' bytes. One statement.
 */
export async function sumSpaces(db: Kysely<DB>, filter: AppsOfOneCeiling): Promise<{ bytes: number; keys: number }> {
  const r = await sql<{ mb: string; mk: string; fb: string; rb: string }>`${spacesOf(filter)}
    SELECT
      (SELECT coalesce(sum(m."byteSize"), 0) FROM "Memory" m
        WHERE m."ownerGaii" IN (SELECT o FROM spaces) AND left(m."key", ${KP.length}) = ${KP} AND m."deletedAt" IS NULL) AS mb,
      (SELECT count(*) FROM "Memory" m
        WHERE m."ownerGaii" IN (SELECT o FROM spaces) AND left(m."key", ${KP.length}) = ${KP}
          AND m."archived" = false AND m."deletedAt" IS NULL) AS mk,
      (SELECT coalesce(sum(${FILE_SIZE}), 0) FROM "StorageFile" f
        WHERE f."ownerGaii" IN (SELECT o FROM spaces) AND left(f."key", ${FP.length}) = ${FP}) AS fb,
      (SELECT coalesce(sum(a."bytes"), 0) FROM "AppRow" a WHERE a."appId" IN (SELECT "appId" FROM apps)) AS rb
  `.execute(db);
  const row = r.rows[0];
  return { bytes: Number(row?.mb ?? 0) + Number(row?.fb ?? 0) + Number(row?.rb ?? 0), keys: Number(row?.mk ?? 0) };
}

/** Per space owner (`app:<id>` or `app:<id>~draft`): the bytes and live keys under the key prefix, the files and their bytes under the file prefix. */
export async function spaceContentByOwner(db: Kysely<DB>, owners: string[]): Promise<{
  keys: Array<{ o: string; k: number; b: number }>; files: Array<{ o: string; n: number; b: number }>;
}> {
  if (!owners.length) return { keys: [], files: [] };
  const keys = await sql<{ o: string; k: string; b: string }>`
    SELECT "ownerGaii" AS o, count(*) FILTER (WHERE "archived" = false AND "deletedAt" IS NULL) AS k,
           coalesce(sum("byteSize") FILTER (WHERE "deletedAt" IS NULL), 0) AS b
    FROM "Memory" WHERE "ownerGaii" = ANY(${owners}) AND left("key", ${KP.length}) = ${KP} GROUP BY "ownerGaii"`.execute(db);
  const files = await sql<{ o: string; n: string; b: string }>`
    SELECT "ownerGaii" AS o, count(*) AS n, coalesce(sum(${FILE_SIZE}), 0) AS b
    FROM "StorageFile" WHERE "ownerGaii" = ANY(${owners}) AND left("key", ${FP.length}) = ${FP} GROUP BY "ownerGaii"`.execute(db);
  return {
    keys: keys.rows.map(r => ({ o: r.o, k: Number(r.k ?? 0), b: Number(r.b ?? 0) })),
    files: files.rows.map(r => ({ o: r.o, n: Number(r.n ?? 0), b: Number(r.b ?? 0) })),
  };
}
