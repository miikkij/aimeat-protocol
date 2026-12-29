/**
 * @file src/storage/providers/sqlite/repos/app-space-sums.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What app spaces hold, counted from their own content only: the keys under
 *   `appspace.` and the files under `appspace/` (utils/app-id.ts APP_SPACE_KEY_PREFIX,
 *   APP_SPACE_FILE_PREFIX), and the app rows. One home for the three readers that sum app spaces on
 *   SQLite: sumAppSpaceUsageOfOwner (methods/app-identity.ts), sumAppSpaceUsageOfOrganism
 *   (methods/app-organism.ts) and appSpaceTotalsFor (methods/app-space-stats.ts). Mirrors
 *   providers/postgres-kysely/app-space-sums.ts.
 *
 *   THE PREFIX IS COMPARED AS CHARACTERS, `substr(key, 1, n) = prefix`, never with LIKE or GLOB: an
 *   `_` is LIKE's any-character, so `appspace_x` would count as `appspace.x`.
 *
 *   WHAT IS COUNTED. `keys` counts the live keys (not archived, not deleted); `keyBytes` every row
 *   under the prefix that is not deleted, a key's kept versions included. A deleted key makes room at
 *   once: a full space refuses what adds, so its owner must be able to make room (services/quota/app-space.ts).
 * @structure sumBinnedSpaces(db, apps) · listBinnedSpaces(db, apps, limit, skip) · sumSpaces(db, where, param) ·
 *   spaceContentByOwner(db, owners)
 * @usage return sumSpaces(this.db, 'ownerGhii = ? AND organismId IS NULL', ownerGhii);
 * @version-history
 *   v1.2.0 — 2026-12-29 — sumBinnedSpaces and listBinnedSpaces: the deleted keys of the same spaces
 *     (security review portion 92, N-1).
 *   v1.1.0 — 2026-12-22 — A deleted key not yet purged takes no room (Jouni, 2026-12-22).
 *   v1.0.0 — 2026-12-09 — Initial: the space totals counted every memory row and file of the owner
 *     `app:<id>`, also outside the prefixes (app space phase 5).
 */
import type Database from 'better-sqlite3';
import { APP_SPACE_FILE_PREFIX, APP_SPACE_KEY_PREFIX } from '../../../../utils/app-id.js';
import type { AppsOfOneCeiling, BinnedSpaceKey } from '../../../types/app-space-stats.js';

const KP = APP_SPACE_KEY_PREFIX;
const FP = APP_SPACE_FILE_PREFIX;
const KEY_IN = 'substr(key, 1, ?) = ?';
const FILE_IN = 'substr(key, 1, ?) = ?';

/** `apps` and `spaces`, the space owners of both sides, of the apps whose app_identity row matches `where` (one `?`). */
const spacesOf = (where: string): string => `
    WITH apps AS (SELECT appId FROM app_identity WHERE ${where}),
    spaces AS (
      SELECT 'app:' || appId AS o FROM apps
      UNION ALL
      SELECT 'app:' || appId || '~draft' FROM apps
    )`;

/** The apps that share one ceiling, as the condition and its parameter that spacesOf takes. */
const ceiling = (apps: AppsOfOneCeiling): [string, string] => ('ownerGhii' in apps
  ? ['ownerGhii = ? AND organismId IS NULL', apps.ownerGhii]
  : ['organismId = ?', apps.organismId]);

/** The deleted keys of those spaces, for the two reads below. */
const BINNED = `ownerGaii IN (SELECT o FROM spaces) AND ${KEY_IN} AND deletedAt IS NOT NULL`;
const BINNED_BYTES = 'CASE WHEN archived = 0 THEN COALESCE(byteSize, 0) ELSE 0 END';

/** The bytes of the deleted keys in the bin of those spaces; an archived row counts none. One statement. */
export function sumBinnedSpaces(db: Database.Database, apps: AppsOfOneCeiling): number {
  const [where, param] = ceiling(apps);
  const row = db.prepare(`${spacesOf(where)} SELECT COALESCE(SUM(${BINNED_BYTES}), 0) AS b FROM memory WHERE ${BINNED}`)
    .get(param, KP.length, KP) as { b: number };
  return row.b;
}

/** Those deleted keys, the oldest delete first. */
export function listBinnedSpaces(db: Database.Database, apps: AppsOfOneCeiling, limit: number, skip: number): BinnedSpaceKey[] {
  const [where, param] = ceiling(apps);
  return db.prepare(`${spacesOf(where)} SELECT ownerGaii, key, ${BINNED_BYTES} AS byteSize FROM memory WHERE ${BINNED}
    ORDER BY deletedAt, ownerGaii, key LIMIT ? OFFSET ?`).all(param, KP.length, KP, limit, skip) as BinnedSpaceKey[];
}

/**
 * Bytes and live keys of every app space whose app_identity row matches `where` (one `?`, `param`),
 * both sides, with the app rows' bytes. One statement.
 */
export function sumSpaces(db: Database.Database, where: string, param: string): { bytes: number; keys: number } {
  const row = db.prepare(`${spacesOf(where)}
    SELECT
      (SELECT COALESCE(SUM(byteSize), 0) FROM memory WHERE ownerGaii IN (SELECT o FROM spaces) AND ${KEY_IN} AND deletedAt IS NULL) AS mb,
      (SELECT COUNT(*) FROM memory WHERE ownerGaii IN (SELECT o FROM spaces) AND ${KEY_IN} AND archived = 0 AND deletedAt IS NULL) AS mk,
      (SELECT COALESCE(SUM(size), 0) FROM storage_files WHERE ownerGaii IN (SELECT o FROM spaces) AND ${FILE_IN}) AS fb,
      (SELECT COALESCE(SUM(bytes), 0) FROM app_rows WHERE appId IN (SELECT appId FROM apps)) AS rb
  `).get(param, KP.length, KP, KP.length, KP, FP.length, FP) as { mb: number; mk: number; fb: number; rb: number } | undefined;
  return { bytes: (row?.mb ?? 0) + (row?.fb ?? 0) + (row?.rb ?? 0), keys: row?.mk ?? 0 };
}

/** Per space owner (`app:<id>` or `app:<id>~draft`): the bytes and live keys under the key prefix, the files and their bytes under the file prefix. */
export function spaceContentByOwner(db: Database.Database, owners: string[]): {
  keys: Array<{ o: string; k: number; b: number }>; files: Array<{ o: string; n: number; b: number }>;
} {
  if (!owners.length) return { keys: [], files: [] };
  const marks = owners.map(() => '?').join(',');
  const keys = db.prepare(`SELECT ownerGaii AS o, SUM(CASE WHEN archived = 0 AND deletedAt IS NULL THEN 1 ELSE 0 END) AS k,
      COALESCE(SUM(CASE WHEN deletedAt IS NULL THEN byteSize ELSE 0 END), 0) AS b FROM memory WHERE ownerGaii IN (${marks}) AND ${KEY_IN} GROUP BY ownerGaii`)
    .all(...owners, KP.length, KP) as Array<{ o: string; k: number; b: number }>;
  const files = db.prepare(`SELECT ownerGaii AS o, COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM storage_files
      WHERE ownerGaii IN (${marks}) AND ${FILE_IN} GROUP BY ownerGaii`)
    .all(...owners, FP.length, FP) as Array<{ o: string; n: number; b: number }>;
  return { keys, files };
}
