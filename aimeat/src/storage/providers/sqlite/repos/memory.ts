/**
 * @file repos/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite memory helpers that do NOT fit as prototype methods: the shared archive-filter
 *   SQL fragment, the DB-side byte/row aggregates behind the quota + stats, and the FTS5 full-text
 *   search path. Every export here is called from methods/memory.ts.
 *
 *   THIS IS NOT A PARALLEL MEMORY IMPLEMENTATION, and the header used to say it was. Until
 *   2026-08-01 the module also carried get/set/list/listAll/delete/search/history copies of the core
 *   memory methods, with a note telling the reader to "keep the two in sync". Nothing imported them —
 *   the live CRUD was methods/owner.ts, now methods/memory.ts — and predictably the two did NOT stay in sync: the copies here
 *   never learned `workspaceRef` or `groupId`. A duplicate that nothing calls cannot be kept honest by
 *   a comment, so the copies were deleted rather than repaired. If you need memory CRUD, it lives in
 *   methods/memory.ts; do not reintroduce a second one here.
 * @structure archivedSql · allMemoryWhere · sumMemoryBytes / sumMemoryBytesForOwners / countMemory / countMemoryWithOrigins ·
 *   searchTextMemory (+ its private FTS helpers) · archive/unarchive/countArchivedByKeyPrefix ·
 *   listKeyActivity
 * @usage import { searchTextMemory, archivedSql } from './repos/memory.js';
 * @version-history
 *   2026-12-30 — withoutKeysSql: one owner's records under a key prefix left out (MemoryKeysLeftOut).
 *   2026-12-27 — notWithheldSql, and searchTextMemory takes leaveOutWithheld (consumer accounts phase 5). allMemoryWhere:
 *     the one filter of listAllMemory and listAllMemoryMeta, moved from methods/memory.ts.
 *   2026-12-26 — sumMemoryBytesForOwners leaves the kept versions of published skills out (Jouni, 2026-12-26).
 *   2026-12-26 — sumMemoryBytesForOwners leaves archived rows out, as PostgreSQL's does (Jouni, 2026-12-26).
 *   2026-12-25 — An expired row goes with its kept versions (./memory-removal.ts, F-20a94978d1).
 *   2026-12-08 — The private deserialiser carries writtenByApp, as methods/memory.ts does.
 *   2026-11-09 — tagsSql: a wanted tag tested in SQL on the row's JSON tag list.
 *   2026-11-04 — sumMemoryBytes reads the kept total (memory_totals) (codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — memoryPageSql: the page of a keyspace listing in SQL (codebase analysis 2026-11-03, item C1).
 *   2026-10-31 — listKeyActivity: key, owner and updatedAt under a key prefix since a time, newest
 *     first, never the value (the overview's activity counts).
 *   2026-10-25 — countMemory takes excludePrefixes (secaudit2026oct22).
 *   2026-10-16 — LIVE_SQL and deleteExpiredMemory (QA audit D4-01, E4-01, D4-05); key prefixes are GLOB
 *     patterns from storage/key-prefix.ts, literal and case-sensitive (QA audit D4-07).
 *   v2.1.1 — 2026-10-05 — The memory methods are in methods/memory.ts now (secaudit 2026-10, M8).
 *   v2.1.0 — 2026-09-08 — countMemoryWithOrigins, for the operator's CORS page.
 *   v2.0.0 — 2026-08-01 — Removed nine dead exports (getMemory, setMemory, listMemory, listAllMemory,
 *     deleteMemory, deleteAllMemory, listMemoryHistory, incrementMemoryFlagCount, searchMemory) and the
 *     two private helpers only they used (annotationOf, appendHistory). No importer existed for any of
 *     them. deserializeMemory + isMemoryExpired STAY — searchTextMemory calls both.
 *   v1.1.0 — 2026-06-22 — Trackable-memory versioning: archive prior versions to memory_history (Osa D1).
 */
import type Database from 'better-sqlite3';
import type { ArchiveFilter, MemoryRecord } from '../../../interface.js';
import type { KeyActivityRow, MemoryKeysLeftOut, MemoryListOpts, MemoryTextHit, MemoryTextSearchOpts } from '../../../repositories/memory.repository.js';
import { clampKeyActivityLimit } from '../../../repositories/memory.repository.js';
import { globPrefix } from '../../../key-prefix.js';
import { skillVersionKeySql } from '../../../memory-totals.js';
import { withheldForSql } from '../../../withheld-state.js';
import { deleteRowAndVersions, deleteRowsAndVersions, EXPIRED_SQL } from './memory-removal.js';

/** SQL fragment (with leading ` AND`) restricting the `memory.archived` column by filter. Default
 *  `exclude` → active rows only. Shared by every bulk read so archived content stays out of the
 *  working set unless a caller explicitly asks for `include`/`only`.
 *
 *  IT ALSO HIDES THE BIN, ON EVERY BRANCH INCLUDING `include` AND `only`. A deleted record is not
 *  an archived one and must not surface in an archive search either: archived means kept and out of
 *  the way, deleted means on its way out. Putting it here rather than in eight call sites is the
 *  whole reason this function exists — every bulk read already passes through it, so the bin is
 *  invisible by construction rather than by eight people remembering. The sweeper and the restore
 *  path read the bin with their own queries, which name `deletedAt` explicitly. */
/**
 * The bin clause on its own, for a read that filters by key rather than by archive state.
 *
 * Exported because the claim above — "every bulk read already passes through it" — was not true:
 * getMemoryByKeys and getMemoryByKeysAnyOwner select by `key IN (…)` and never call archivedSql, so
 * they returned rows that getMemory answers 404 for. A chokepoint reachable only through one of two
 * shapes is a chokepoint two people have to remember, which is the thing this file set out not to
 * have.
 */
export const NOT_DELETED_SQL = ' AND deletedAt IS NULL';

/**
 * isMemoryExpired as a SQL condition (with a leading ` AND`), bound to one `?`: the ISO time of now.
 * The cross-owner listings take it so their LIMIT, OFFSET and COUNT see live rows only, as the
 * PostgreSQL twin does (QA audit D4-05). createdAt is an ISO-8601 string, which julianday() reads.
 */
export const LIVE_SQL = ' AND (ttlHours IS NULL OR ttlHours = 0 OR julianday(createdAt) + ttlHours / 24.0 >= julianday(?))';

/** The rows of no closed account (../../../withheld-state.ts), with a leading ` AND`; its one value goes to `params`. No clause while nobody is withheld. */
export function notWithheldSql(params: unknown[], ownerColumn = 'ownerGaii'): string {
  const { accounts } = withheldForSql();
  if (accounts.length === 0) return '';
  params.push(JSON.stringify(accounts));
  return ` AND substr(${ownerColumn}, instr(${ownerColumn}, '#') + 1) NOT IN (SELECT value FROM json_each(?))`;
}

/** The rows `left` does not name (MemoryKeysLeftOut), with a leading ` AND`; its values go to `params`. No clause when nothing is named. */
export function withoutKeysSql(params: unknown[], left: MemoryKeysLeftOut | undefined, table = ''): string {
  if (!left) return '';
  const except = left.except ?? [];
  params.push(left.ownerGaii, globPrefix(left.prefix), ...except.map(globPrefix));
  const kept = except.length ? ` AND NOT (${except.map(() => `${table}key GLOB ?`).join(' OR ')})` : '';
  return ` AND NOT (${table}ownerGaii = ? AND ${table}key GLOB ?${kept})`;
}

/**
 * The TTL sweep: every row past its time to live, whoever owns it, in one statement. A hard delete,
 * as the delete on read is. The cleanup job used to walk agents only and put their rows in the bin,
 * so a person's own TTL records (notifications, 90 days) waited for a read (QA audit E4-01).
 */
export function deleteExpiredMemory(db: Database.Database, nowIso: string): number {
  return deleteRowsAndVersions(db, EXPIRED_SQL, nowIso);
}

/**
 * The page of a keyspace listing (MemoryListOpts `limit`, `after`) as SQL, or null when the caller
 * asked for every row (allPaged then adds the order alone). On the paged path the tag and flag
 * filters, which the unpaged path applies in JavaScript, and the TTL test move into SQL, so the LIMIT
 * counts only rows the caller keeps; the order is key and then owner, BINARY, as PostgreSQL's
 * COLLATE "C". `where` has a leading ` AND` and goes before `tail`, which holds ORDER BY and LIMIT.
 */
export function memoryPageSql(opts: MemoryListOpts | undefined, nowIso: string): { where: string; whereParams: unknown[]; tail: string; tailParams: unknown[] } | null {
  if (opts?.limit === undefined && opts?.after === undefined) return null;
  let where = '';
  const whereParams: unknown[] = [];
  for (const tag of opts.tags ?? []) { where += ' AND EXISTS (SELECT 1 FROM json_each(memory.tags) WHERE json_each.value = ?)'; whereParams.push(tag); }
  if (opts.maxFlags !== undefined) { where += ' AND COALESCE(flagCount, 0) <= ?'; whereParams.push(opts.maxFlags); }
  where += LIVE_SQL; whereParams.push(nowIso);
  if (opts.after !== undefined) {
    if (opts.afterOwner === undefined) { where += ' AND key > ?'; whereParams.push(opts.after); }
    else { where += ' AND (key > ? OR (key = ? AND ownerGaii > ?))'; whereParams.push(opts.after, opts.after, opts.afterOwner); }
  }
  const limited = opts.limit !== undefined;
  return {
    where, whereParams,
    tail: ' ORDER BY key, ownerGaii' + (limited ? ' LIMIT ?' : ''),
    tailParams: limited ? [Math.max(0, Math.floor(opts.limit!))] : [],
  };
}

/** The filters of a whole-table read (methods/memory.ts listAllMemory and listAllMemoryMeta) as one WHERE. */
export function allMemoryWhere(opts: {
  prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; archived?: ArchiveFilter; excludeVersionRows?: boolean; leaveOutWithheld?: boolean; leaveOutKeys?: MemoryKeysLeftOut;
} | undefined, nowIso: string): { where: string; params: unknown[] } {
  let where = '';
  const params: unknown[] = [];
  if (opts?.ownerPrefix) { where += ' AND ownerGaii GLOB ?'; params.push(globPrefix(opts.ownerPrefix)); }
  // Excluded IN SQL, not after the slice: a windowed read whose window is entirely unwanted
  // rows would otherwise come back empty (how the landing ticker emptied itself).
  if (opts?.excludeOwnerPrefix) { where += ' AND ownerGaii NOT GLOB ?'; params.push(globPrefix(opts.excludeOwnerPrefix)); }
  if (opts?.prefix) { where += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
  if (opts?.visibility) { where += ' AND visibility = ?'; params.push(opts.visibility); }
  // Workspace `.version.N` history rows are dropped IN SQL so the hot read paths never load
  // (or JSON.parse) the historic full-copy values they always discard. See memory.repository.ts.
  if (opts?.excludeVersionRows) where += " AND key NOT LIKE '%.version.%'";
  if (opts?.leaveOutWithheld) where += notWithheldSql(params);
  where += withoutKeysSql(params, opts?.leaveOutKeys);
  // Live rows only, in SQL, so the page and the total agree with PostgreSQL (QA audit D4-05).
  where += archivedSql(opts?.archived) + LIVE_SQL;
  params.push(nowIso);
  return { where: ' WHERE ' + where.slice(5), params };
}

/**
 * Each wanted tag as a test in SQL on the row's JSON tag list, so a row without it is never read:
 * the tag was tested in JavaScript after every row of the owner, values included, had been read and
 * parsed (readAgentTies read 35 564 rows to find none, 374 ms at 20 000 keys, 2026-11-09). The
 * caller's own check after the read stays, so the answer is the same.
 */
export function tagsSql(tags?: readonly string[]): { sql: string; params: string[] } {
  if (!tags?.length) return { sql: '', params: [] };
  return {
    sql: tags.map(() => ' AND EXISTS (SELECT 1 FROM json_each(memory.tags) WHERE json_each.value = ?)').join(''),
    params: [...tags],
  };
}

export function archivedSql(archived?: ArchiveFilter): string {
  const notDeleted = NOT_DELETED_SQL;
  if (archived === 'include') return notDeleted;
  if (archived === 'only') return ' AND archived = 1' + notDeleted;
  return ' AND archived = 0' + notDeleted;
}

/**
 * Turn a free-text query into an FTS5 MATCH expression: extract unicode word/number tokens,
 * prefix-match each (`tok*`) and OR them together for recall (bm25 still ranks multi-token hits
 * highest). Tokens are pure alphanumerics so no FTS5 escaping is needed. Returns null when the
 * query has no usable tokens (caller returns no hits).
 */
function toFtsMatch(raw: string): string | null {
  const tokens = raw.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!tokens || tokens.length === 0) return null;
  return tokens.map(t => `${t}*`).join(' OR ');
}

function deserializeMemory(row: Record<string, unknown>): MemoryRecord {
  const record: MemoryRecord = {
    key: row.key as string,
    ownerGaii: row.ownerGaii as string,
    value: JSON.parse(row.value as string),
    visibility: row.visibility as MemoryRecord['visibility'],
    tags: JSON.parse(row.tags as string) as string[],
    ttlHours: row.ttlHours as number | null,
    version: row.version as number,
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
  if (row.flagCount !== null && row.flagCount !== undefined) {
    record.flagCount = row.flagCount as number;
  }
  if (row.allowedOrigins) record.allowedOrigins = JSON.parse(row.allowedOrigins as string);
  if (row.trackable) record.trackable = true;
  if (row.archived) record.archived = true;
  if (row.archivedAt) record.archivedAt = row.archivedAt as string;
  if (row.archivedBy) record.archivedBy = row.archivedBy as string;
  if (row.archivedRoot) record.archivedRoot = row.archivedRoot as string;
  if (row.deletedAt) { record.deletedAt = row.deletedAt as string; record.deletedBy = (row.deletedBy as string) ?? null; }
  if (row.aiProvenanceId) record.aiProvenanceId = row.aiProvenanceId as string;
  if (row.writtenByApp) record.writtenByApp = row.writtenByApp as string;
  return record;
}

function isMemoryExpired(record: MemoryRecord): boolean {
  if (!record.ttlHours) return false;
  const createdMs = new Date(record.createdAt).getTime();
  return Date.now() > createdMs + record.ttlHours * 3_600_000;
}

/** Sum the byte size of one owner's memory values, computed entirely in SQLite (no rows/values
 *  transferred to JS). Backs the memory total-size quota — replaces a load-all + re-serialise. */
export function sumMemoryBytes(db: Database.Database, ownerGaii: string): number {
  // SUM(byteSize) over the owner's rows not archived, as the triggers of schema-memory-totals.ts keep it on
  // every change; this summed every row of the owner on every memory write (codebase analysis
  // 2026-11-03, item C3).
  const row = db.prepare('SELECT bytes FROM memory_totals WHERE ownerGaii = ?').get(ownerGaii) as { bytes: number } | undefined;
  return row?.bytes ?? 0;
}

/** Sum value bytes across MANY owner identities in one SQL SUM — the owner-scope total-usage figure
 *  (replaces one sumMemoryBytes call per identity), an archived row and a kept skill version left out as there. */
export function sumMemoryBytesForOwners(db: Database.Database, ownerGaiis: string[]): number {
  if (ownerGaiis.length === 0) return 0;
  const placeholders = ownerGaiis.map(() => '?').join(',');
  const row = db.prepare(`SELECT COALESCE(SUM(byteSize), 0) AS s FROM memory WHERE ownerGaii IN (${placeholders}) AND archived = 0 AND NOT ${skillVersionKeySql('key', 'GLOB')}`).get(...ownerGaiis) as { s: number };
  return row.s;
}

/** Active records, any owner, that carry a CORS list of their own (a JSON array with at least one entry). */
export function countMemoryWithOrigins(db: Database.Database): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM memory WHERE allowedOrigins IS NOT NULL AND allowedOrigins <> '[]'${archivedSql()}`).get() as { c: number };
  return row.c;
}

export function countMemory(db: Database.Database, ownerGaiis: string[], opts?: { prefix?: string; visibility?: string; archived?: ArchiveFilter; excludePrefixes?: string[]; excludeExpired?: boolean }): number {
  if (ownerGaiis.length === 0) return 0;
  const placeholders = ownerGaiis.map(() => '?').join(',');
  let sql = `SELECT COUNT(DISTINCT key) AS c FROM memory WHERE ownerGaii IN (${placeholders})`;
  const params: unknown[] = [...ownerGaiis];
  if (opts?.prefix) { sql += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
  for (const p of opts?.excludePrefixes ?? []) { sql += ' AND key NOT GLOB ?'; params.push(globPrefix(p)); }
  if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
  sql += archivedSql(opts?.archived);
  // Without `excludeExpired` it does not subtract not-yet-pruned TTL-expired rows (a stat-display
  // approximation); the list paths prune those lazily. With it, the lists' own rule, in SQL: the
  // expression the expiry index (schema-memory-indexes.ts) is built on.
  if (opts?.excludeExpired) sql += " AND (ttlHours IS NULL OR ttlHours = 0 OR julianday(createdAt) + ttlHours / 24.0 >= julianday('now'))";
  const row = db.prepare(sql).get(...params) as { c: number };
  return row.c;
}

/** One FTS branch: search a single `*_fts` table joined back to memory. Default `exclude` runs over
 *  `memory_fts` (active rows only); `only` over `memory_archive_fts`. Returns raw rows + bm25 rank. */
function searchOneFts(db: Database.Database, ftsTable: string, match: string, opts?: MemoryTextSearchOpts): Record<string, unknown>[] {
  // THE BIN IS NOT IN archivedSql's REACH HERE. This path routes by CHOOSING an index rather than by
  // adding a predicate, so the shared fragment never runs — and a deleted row keeps `archived = 0`,
  // stays in `memory_fts`, and would come back from a text search after answering 404 by key. Said
  // here because it is the one memory read that does not pass through the choke point.
  const where: string[] = [`${ftsTable} MATCH ?`, 'm.deletedAt IS NULL'];
  const params: unknown[] = [match];

  if (opts?.ownerGaiis?.length) {
    where.push(`m.ownerGaii IN (${opts.ownerGaiis.map(() => '?').join(', ')})`);
    params.push(...opts.ownerGaiis);
  }
  if (opts?.keyPrefix) {
    where.push('m.key GLOB ?');
    params.push(globPrefix(opts.keyPrefix));
  }
  if (opts?.visibility) {
    where.push('m.visibility = ?');
    params.push(opts.visibility);
  }
  const open = (opts?.leaveOutWithheld ? notWithheldSql(params, 'm.ownerGaii') : '') + withoutKeysSql(params, opts?.leaveOutKeys, 'm.');

  const limit = opts?.limit ?? 50;
  // bm25(): lower is more relevant → ORDER BY ASC, fetch extra to survive TTL/flag filtering.
  const sql = `
    SELECT m.*, bm25(${ftsTable}) AS _rank
    FROM ${ftsTable}
    JOIN memory m ON m.rowid = ${ftsTable}.rowid
    WHERE ${where.join(' AND ')}${open}
    ORDER BY _rank
    LIMIT ?`;
  return db.prepare(sql).all(...params, limit * 2) as Record<string, unknown>[];
}

export function searchTextMemory(db: Database.Database, query: string, opts?: MemoryTextSearchOpts): MemoryTextHit[] {
  const match = toFtsMatch(query);
  if (!match) return [];

  // Route by archive filter. `exclude` (default) → live index only (archived content never scanned);
  // `only` → archive index; `include` → both, merged best-first by bm25 rank.
  const archived = opts?.archived;
  let rows: Record<string, unknown>[];
  if (archived === 'only') {
    rows = searchOneFts(db, 'memory_archive_fts', match, opts);
  } else if (archived === 'include') {
    rows = [...searchOneFts(db, 'memory_fts', match, opts), ...searchOneFts(db, 'memory_archive_fts', match, opts)]
      .sort((a, b) => (a._rank as number) - (b._rank as number));
  } else {
    rows = searchOneFts(db, 'memory_fts', match, opts);
  }

  const limit = opts?.limit ?? 50;
  const hits: MemoryTextHit[] = [];
  for (const row of rows) {
    if (hits.length >= limit) break;
    const record = deserializeMemory(row);
    if (isMemoryExpired(record)) {
      deleteRowAndVersions(db, record.ownerGaii, record.key);
      continue;
    }
    if (opts?.maxFlags !== undefined && (record.flagCount ?? 0) > opts.maxFlags) continue;
    hits.push({ record, score: -(row._rank as number) });
  }
  return hits;
}

/** ARCHIVE — flag active rows under a key as archived. `match`: `exact` one key; `prefix` everything
 *  under `key%` (containers, whose prefix ends in `.`); `subtree` an instance (`key` itself + its
 *  `key.*` children — bare/.draft/.latest/.version.N — without matching a sibling `keyX`). */
export function archiveMemoryByKey(db: Database.Database, keyOrPrefix: string, opts: { archivedRoot: string; archivedBy: string; archivedAt: string; match?: 'exact' | 'prefix' | 'subtree' }): number {
  const match = opts.match ?? 'prefix';
  let keyClause: string;
  const keyParams: unknown[] = [];
  if (match === 'exact') { keyClause = 'key = ?'; keyParams.push(keyOrPrefix); }
  else if (match === 'subtree') { keyClause = '(key = ? OR key GLOB ?)'; keyParams.push(keyOrPrefix, globPrefix(keyOrPrefix + '.')); }
  else { keyClause = 'key GLOB ?'; keyParams.push(globPrefix(keyOrPrefix)); }
  const res = db.prepare(
    `UPDATE memory SET archived = 1, archivedAt = ?, archivedBy = ?, archivedRoot = ?
     WHERE ${keyClause} AND archived = 0`
  ).run(opts.archivedAt, opts.archivedBy, opts.archivedRoot, ...keyParams);
  return res.changes;
}

/** UNARCHIVE — clear the archive flag on every row whose archivedRoot matches (smart restore). */
export function unarchiveMemoryByRoot(db: Database.Database, archivedRoot: string): number {
  const res = db.prepare(
    `UPDATE memory SET archived = 0, archivedAt = NULL, archivedBy = NULL, archivedRoot = NULL
     WHERE archived = 1 AND archivedRoot = ?`
  ).run(archivedRoot);
  return res.changes;
}

/** UNARCHIVE BY KEY — clear archive on every archived row under a key (root-independent). See repository. */
export function unarchiveMemoryByKey(db: Database.Database, keyOrPrefix: string, opts?: { match?: 'exact' | 'prefix' | 'subtree' }): number {
  const match = opts?.match ?? 'subtree';
  let keyClause: string;
  const keyParams: unknown[] = [];
  if (match === 'exact') { keyClause = 'key = ?'; keyParams.push(keyOrPrefix); }
  else if (match === 'subtree') { keyClause = '(key = ? OR key GLOB ?)'; keyParams.push(keyOrPrefix, globPrefix(keyOrPrefix + '.')); }
  else { keyClause = 'key GLOB ?'; keyParams.push(globPrefix(keyOrPrefix)); }
  const res = db.prepare(
    `UPDATE memory SET archived = 0, archivedAt = NULL, archivedBy = NULL, archivedRoot = NULL
     WHERE archived = 1 AND ${keyClause}`
  ).run(...keyParams);
  return res.changes;
}

/** Count active vs archived memory rows under a key prefix. */
export function countArchivedByKeyPrefix(db: Database.Database, keyPrefix: string): { active: number; archived: number } {
  const row = db.prepare(
    `SELECT
       SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END) AS archived
     FROM memory WHERE key GLOB ?`
  ).get(globPrefix(keyPrefix)) as { active: number | null; archived: number | null };
  return { active: row.active ?? 0, archived: row.archived ?? 0 };
}

/**
 * Key activity under a prefix since a time, any owner, newest first: three columns, never the value.
 * The same filters as listAllMemoryMeta with excludeVersionRows (the bin and archived through
 * archivedSql, expired TTL rows through LIVE_SQL, `.version.N` history rows by key). updatedAt is an
 * ISO-8601 string here, so the string comparison with `sinceIso` orders as the times do.
 */
export function listKeyActivity(db: Database.Database, prefix: string, sinceIso: string, limit: number): KeyActivityRow[] {
  return db.prepare(
    `SELECT key, ownerGaii, updatedAt FROM memory
     WHERE key GLOB ? AND updatedAt >= ? AND key NOT LIKE '%.version.%'${archivedSql()}${LIVE_SQL}
     ORDER BY updatedAt DESC, key, ownerGaii LIMIT ?`
  ).all(globPrefix(prefix), sinceIso, new Date().toISOString(), clampKeyActivityLimit(limit)) as KeyActivityRow[];
}
