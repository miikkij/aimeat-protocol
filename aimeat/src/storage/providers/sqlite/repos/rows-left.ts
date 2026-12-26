/**
 * @file src/storage/providers/sqlite/repos/rows-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite reads and one delete for the rows older account erasures left (../../../rows-left.ts):
 *   the count of one place by account name, and the operator's decision that the rows older than the
 *   account that has a name now were an earlier holder's. The PostgreSQL twin is
 *   postgres-kysely/methods/rows-left.ts.
 * @structure countLeftRowsIn(db, input) · eraseRowsOlderThanHolderIn(db, input)
 * @usage return this.db.transaction(() => eraseRowsOlderThanHolderIn(this.db, input))();
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (rows of older erasures; Jouni, 2026-12-26).
 */
import type Database from 'better-sqlite3';
import { erasedNames } from '../../../erased-names.js';
import { ERASED_PARTY_PREFIX } from '../../../erased-party.js';
import { LEFT_ROW_PARTS, eventAccounts, foldLeftRows, type LeftRowGroup, type LeftRowPart, type LeftRowsInput, type LeftRowsPage } from '../../../rows-left.js';
import { eraseListedColumns } from './account-records-erasure.js';
import { eraseEventNames, eraseForkSources, eventDataOf } from './seller-names-erasure.js';
import { holdersOf } from './names-left-in-others.js';

type Db = Database.Database;

/** Events read in one page. */
const EVENT_PAGE = 1000;

/** The condition for a row written before `@before`. A summary counts a whole day or hour, so only one that ended. */
const older = (p: LeftRowPart): string =>
  `(@before IS NULL OR ${p.at.as === 'bucket' ? `${p.at.column} < substr(@before, 1, length(${p.at.column}))` : `${p.at.column} < @before`})`;

/** What each kind of column selects: the value that holds the name, and which rows can have one. */
function groupsOf(db: Db, p: LeftRowPart, input: LeftRowsInput): LeftRowGroup[] {
  const params = { before: input.before, node: input.nodeId, like: `%@${input.nodeId.replace(/[\\%_]/g, m => `\\${m}`)}` };
  const times = `count(*) AS n, min(${p.at.column}) AS oldest, max(${p.at.column}) AS newest`;
  if (p.holds === 'source') {
    // The copy was made when its first version was; a later version still names the same source. The
    // publisher and the publishing app count from their own version, and an owner's own are no copy.
    const owner = "json_extract(manifest, '$.forkedFrom.owner')", by = "json_extract(manifest, '$.publishedBy')", app = "json_extract(manifest, '$.publishedByApp')";
    return db.prepare(`SELECT v, count(*) AS n, min(at) AS oldest, max(at) AS newest FROM (
        SELECT ${owner} AS v, min(createdAt) AS at FROM ${p.sqlite}
        WHERE manifest LIKE '%"forkedFrom"%' AND json_valid(manifest) AND ${owner} IS NOT NULL AND COALESCE(json_extract(manifest, '$.forkedFrom.node'), @node) = @node
        GROUP BY ownerGaii, filename, v
        UNION ALL SELECT ${by}, createdAt FROM ${p.sqlite} WHERE json_valid(manifest) AND ${by} <> ownerGaii AND ${by} IS NOT ${owner} || '@' || @node
        UNION ALL SELECT ${app}, createdAt FROM ${p.sqlite} WHERE manifest LIKE '%"publishedByApp"%' AND json_valid(manifest) AND instr(${app}, '/') > 1)
      WHERE @before IS NULL OR at < @before GROUP BY v`).all(params) as LeftRowGroup[];
  }
  // The app's owner is read from its address, and the names asked for are chosen, in foldLeftRows.
  const which = p.holds === 'app' ? `instr(${p.column}, '/') > 1`
    : p.holds === 'coordinate' ? `counterpartyGhii LIKE '${ERASED_PARTY_PREFIX}%'`
    : p.holds === 'registrant' ? `${p.column} NOT LIKE '${ERASED_PARTY_PREFIX}%'`
    : `${p.column} LIKE @like ESCAPE '\\'`;
  return db.prepare(`SELECT ${p.column} AS v, ${times} FROM ${p.sqlite} WHERE ${which} AND ${older(p)} GROUP BY 1`).all(params) as LeftRowGroup[];
}

function eventPage(db: Db, p: LeftRowPart, input: LeftRowsInput): LeftRowsPage {
  const names = new Set(input.names ?? []);
  const rows = db.prepare(`SELECT id, at, actorGaii, subject, link, data FROM ${p.sqlite} WHERE (? IS NULL OR id > ?) ORDER BY id LIMIT ?`)
    .all(input.after, input.after, EVENT_PAGE) as Array<{ id: string; at: string; actorGaii: string; subject: string; link: string; data: string }>;
  const groups = rows.filter(r => input.before === null || r.at < input.before)
    .flatMap(r => eventAccounts({ ...r, data: eventDataOf(r.data) }, names, input.nodeId).map(name => ({ v: `${name}@${input.nodeId}`, n: 1, oldest: r.at, newest: r.at })));
  return { rows: foldLeftRows(p, input, groups), next: rows.length === EVENT_PAGE ? rows.at(-1)!.id : null };
}

/** The rows of one place by the account name they hold (HeldAccountNameRepository.countLeftRows). */
export function countLeftRowsIn(db: Db, input: LeftRowsInput): LeftRowsPage {
  const p = LEFT_ROW_PARTS.find(x => x.id === input.part);
  if (!p) return { rows: [], next: null };
  return p.holds === 'event' ? eventPage(db, p, input) : { rows: foldLeftRows(p, input, groupsOf(db, p, input)), next: null };
}

/** The operator's decision on one name (HeldAccountNameRepository.eraseRowsOlderThanHolder). */
export function eraseRowsOlderThanHolderIn(db: Db, input: { name: string; nodeId: string; pseudonym: string }): number {
  const { name, nodeId, pseudonym } = input;
  const ghii = `${name}@${nodeId}`;
  const since = holdersOf(db, [name], nodeId).get(name);
  if (since === undefined || !Number.isFinite(since)) return 0;
  const before = new Date(since).toISOString();
  const who = erasedNames(name, [ghii], pseudonym, before);
  return eraseListedColumns(db, name, [ghii], [], pseudonym, before)
    + eraseEventNames(db, name, [ghii], who) + eraseForkSources(db, name, [ghii], who)
    + db.prepare('DELETE FROM app_drafts WHERE ownerGaii = ? AND updatedAt < ?').run(ghii, before).changes;
}
