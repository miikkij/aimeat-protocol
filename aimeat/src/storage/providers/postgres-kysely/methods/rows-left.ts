/**
 * @file src/storage/providers/postgres-kysely/methods/rows-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres reads and one delete for the rows older account erasures left (../../../rows-left.ts):
 *   the count of one place by account name, and the operator's decision that the rows older than the
 *   account that has a name now were an earlier holder's. The SQLite twin is sqlite/repos/rows-left.ts.
 * @structure countLeftRowsDb(db, input) · eraseRowsOlderThanHolderDb(db, input)
 * @usage return this.transaction(() => eraseRowsOlderThanHolderDb(this.db, input), { againOnDeadlock: true });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (rows of older erasures; Jouni, 2026-12-26).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { erasedNames } from '../../../erased-names.js';
import { ERASED_PARTY_PREFIX } from '../../../erased-party.js';
import { LEFT_ROW_PARTS, eventAccounts, foldLeftRows, type LeftRowGroup, type LeftRowPart, type LeftRowsInput, type LeftRowsPage } from '../../../rows-left.js';
import { eraseListedColumnsDb } from './account-records-erasure.js';
import { eraseEventNamesDb, eraseForkSourcesDb } from './seller-names-erasure.js';
import { holdersDb } from './names-left-in-others.js';

type Db = Kysely<DB>;

/** Events read in one page. */
const EVENT_PAGE = 1000;

/** What each kind of column selects: the value that holds the name, and which rows can have one. */
async function groupsOf(db: Db, p: LeftRowPart, input: LeftRowsInput): Promise<LeftRowGroup[]> {
  const { before, nodeId } = input;
  const table = sql.table(p.pg), column = sql.ref(p.column), at = sql.ref(p.at.column);
  if (p.holds === 'source') {
    // The copy was made when its first version was; a later version still names the same source. The
    // publisher and the publishing app count from their own version, and an owner's own are no copy.
    const { rows } = await sql<LeftRowGroup>`SELECT v, count(*) AS n, min(at) AS oldest, max(at) AS newest FROM (
        SELECT "manifest"->'forkedFrom'->>'owner' AS v, min("createdAt") AS at FROM ${table}
        WHERE "manifest"->'forkedFrom'->>'owner' IS NOT NULL AND COALESCE("manifest"->'forkedFrom'->>'node', ${nodeId}) = ${nodeId}
        GROUP BY "ownerGaii", "filename", 1
        UNION ALL SELECT "manifest"->>'publishedBy', "createdAt" FROM ${table}
        WHERE "manifest"->>'publishedBy' <> "ownerGaii" AND "manifest"->>'publishedBy' IS DISTINCT FROM ("manifest"->'forkedFrom'->>'owner') || ${`@${nodeId}`}::text
        UNION ALL SELECT "manifest"->>'publishedByApp', "createdAt" FROM ${table} WHERE "manifest"->>'publishedByApp' LIKE '%/%') AS copies
      WHERE ${before === null ? sql`TRUE` : sql`at < ${new Date(before)}`} GROUP BY v`.execute(db);
    return rows;
  }
  // A summary counts a whole day or hour, so only one that ended before the time is older.
  const older = before === null ? sql`TRUE`
    : p.at.as === 'bucket' ? sql`${at} < left(${before}::text, length(${at}))`
    : p.at.as === 'timestamp' ? sql`${at} < ${new Date(before)}` : sql`${at} < ${before}`;
  // The app's owner is read from its address, and the names asked for are chosen, in foldLeftRows.
  const which = p.holds === 'app' ? sql`${column} LIKE '%/%'`
    : p.holds === 'coordinate' ? sql`"counterpartyGhii" LIKE ${`${ERASED_PARTY_PREFIX}%`}`
    : p.holds === 'registrant' ? sql`${column} NOT LIKE ${`${ERASED_PARTY_PREFIX}%`}`
    : sql`right(${column}, ${nodeId.length + 1}::int) = ${`@${nodeId}`}`;
  const { rows } = await sql<LeftRowGroup>`SELECT ${column} AS v, count(*) AS n, min(${at}) AS oldest, max(${at}) AS newest
    FROM ${table} WHERE ${which} AND ${older} GROUP BY 1`.execute(db);
  return rows;
}

async function eventPageDb(db: Db, p: LeftRowPart, input: LeftRowsInput): Promise<LeftRowsPage> {
  const names = new Set(input.names ?? []);
  const { rows } = await sql<{ id: string; at: string; actorGaii: string; subject: string; link: string; data: unknown }>`
    SELECT "id", "at", "actorGaii", "subject", "link", "data" FROM ${sql.table(p.pg)}
    WHERE ${input.after === null ? sql`TRUE` : sql`"id" > ${input.after}`} ORDER BY "id" LIMIT ${EVENT_PAGE}`.execute(db);
  const groups = rows.filter(r => input.before === null || r.at < input.before)
    .flatMap(r => eventAccounts(r, names, input.nodeId).map(name => ({ v: `${name}@${input.nodeId}`, n: 1, oldest: r.at, newest: r.at })));
  return { rows: foldLeftRows(p, input, groups), next: rows.length === EVENT_PAGE ? rows.at(-1)!.id : null };
}

/** The rows of one place by the account name they hold (HeldAccountNameRepository.countLeftRows). */
export async function countLeftRowsDb(db: Db, input: LeftRowsInput): Promise<LeftRowsPage> {
  const p = LEFT_ROW_PARTS.find(x => x.id === input.part);
  if (!p) return { rows: [], next: null };
  return p.holds === 'event' ? eventPageDb(db, p, input) : { rows: foldLeftRows(p, input, await groupsOf(db, p, input)), next: null };
}

/** The operator's decision on one name (HeldAccountNameRepository.eraseRowsOlderThanHolder). */
export async function eraseRowsOlderThanHolderDb(db: Db, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
  const { name, nodeId, pseudonym } = input;
  const ghii = `${name}@${nodeId}`;
  const since = (await holdersDb(db, [name], nodeId)).get(name);
  if (since === undefined || !Number.isFinite(since)) return 0;
  const before = new Date(since).toISOString();
  const who = erasedNames(name, [ghii], pseudonym, before);
  const whoNow = () => Promise.resolve({ who });
  const listed = await eraseListedColumnsDb(db, name, [ghii], [], pseudonym, before);
  const others = await eraseEventNamesDb(db, name, [ghii], whoNow) + await eraseForkSourcesDb(db, name, [ghii], whoNow);
  const drafts = await sql`DELETE FROM "AppDraft" WHERE "ownerGaii" = ${ghii} AND "updatedAt" < ${new Date(before)}`.execute(db);
  return listed + others + Number(drafts.numAffectedRows ?? 0);
}
