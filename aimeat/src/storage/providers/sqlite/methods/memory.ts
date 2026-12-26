/**
 * @file src/storage/providers/sqlite/methods/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/memory.ts (memoryMethods), so a fix
 *   in one provider finds its twin by file name. Bodies moved verbatim from the files named in the version
 *   history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure memoryMethods
 * @usage Object.assign(SqliteStorage.prototype, memoryMethods) in ../index.ts
 * @version-history
 *   2026-12-27 — A record written over a deleted one in the bin keeps its flag count (security review portion 72/73, 72-3).
 *   2026-12-26 — A write that names no flag count or no origins keeps the row's own (security review portion 72).
 *   2026-12-26 — holdMemoryAtVersions (security review portion 65).
 *   2026-12-26 — listVersionKeysWithoutRecord and deleteVersionsWithoutRecord (../repos/memory-removal.ts).
 *   2026-12-26 — bulkDeleteMemory takes the version that was read (security review portion 77).
 *   2026-12-25 — Security review portion 59, as in the PostgreSQL twin: a create over a deleted or expired
 *     row and a write over an expired one start a new record with its own history (F-a49a7a1ec5,
 *     F-84321fcdfc); every hard delete and the expiry take the kept versions (F-dcd75c545e,
 *     F-20a94978d1); a write over a deleted record is not archived (C2); the bin has one order
 *     (F-410155ff1f); the cross-owner listings, the bin's too, take `after` (F-bc9dc1a667).
 *   2026-12-21 — deleteAllMemory and deleteMemorySubtree take writtenUpTo (rows last written at or before it only).
 *   2026-12-17 — deleteMemoryIfVersion: deleteMemory on the version that was read (security review
 *     portion 24, F-055e57a776).
 *   2026-12-13 — listMemoryHistoryOfOwner: one namespace's kept prior versions by pages, for the data export.
 *   2026-12-10 — bulkSetMemory, bulkDeleteMemory and bulkBinMemory begin IMMEDIATE (the reason is in
 *     ../index.ts, the constructor).
 *   2026-12-08 — writtenByApp written through on every write and read back (schema-columns-memory.ts).
 *   2026-11-09 — listMemory, listMemoryMeta, listMemoryForOwners and listMemoryMetaForOwners test a
 *     wanted tag in SQL (repos/memory.ts tagsSql), as the PostgreSQL provider does, so a row without it
 *     is never read; the check after the read stays.
 *   2026-11-08 — countMemory's type names the `archived` filter it already passed to the repository
 *     (secaudit2026nov08b round 15b, the archived-key count of services/memory-ceilings.ts).
 *   2026-11-04 — META_COLS, rowToMeta and allPaged moved unchanged to ../repos/memory-meta.ts (800-line limit).
 *   2026-11-04 — getMemoryTotals and compactMemoryTotals over memory_totals; sumMemoryBytes reads it
 *     (repos/memory.ts); setMemory's first read takes version, trackable and groupId, and the whole
 *     row only for a trackable key (codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — listMemory, listMemoryMeta and their many-owner twins take `limit` and a key cursor in
 *     SQL (allPaged, repos/memory.ts memoryPageSql); without them the statement is unchanged
 *     (codebase analysis 2026-11-03, item C1).
 *   2026-11-04 — getMemoryMeta: one record's metadata without its value (codebase analysis 2026-11-03,
 *     item C2).
 *   2026-11-09 — pruneMemoryHistory keeps a key's newest N archived versions; purgeDeletedMemory
 *     deletes the archived versions of each key it purges (services/context/history-keys.ts).
 *   2026-10-31 — listKeyActivity, over repos/memory.ts (the overview's activity counts).
 *   2026-10-31 — restoreMemory with a visibility stores it in the UPDATE that clears the tombstone
 *     (secaudit 2026-10-31 inv-24).
 *   2026-10-25 — countMemory passes excludePrefixes (secaudit2026oct22).
 *   2026-10-19 — getMemoryForOwners: one key under many owners in one SELECT (agent avatars on a list).
 *   2026-10-16 — deleteExpiredMemory, the TTL sweep (QA audit D4-01, E4-01); listAllMemory and
 *     listAllMemoryMeta filter expired rows in SQL and break order ties by owner (QA audit D4-05); key
 *     prefixes are literal, case-sensitive GLOB patterns (QA audit D4-07).
 *   2026-10-15 — setMemory and createMemoryIfAbsent write searchValues (the text the FTS index holds, storage/search-text.ts); searchMemory is one owner's searchText (feature-list audit #52).
 *   v1.1.0 — 2026-10-12 — bulkBinMemory: many rows into the bin in one transaction.
 *   v1.0.0 — 2026-10-05 — 27 methods (setMemory, listMemoryHistory, createMemoryIfAbsent, …) moved here from
 *     owner.ts; getMemoryByKeys, getMemoryByKeysAnyOwner, bulkSetMemory, deleteMemorySubtree,
 *     deleteMemoryByPrefix, bulkDeleteMemory, listMemoryKeysByPrefix moved here from owner-memory-bulk.ts;
 *     listMemoryMeta, listMemoryForOwners, listMemoryMetaForOwners, listAllMemoryMeta moved here from
 *     owner-memory-scope.ts so the file mirrors postgres-kysely/methods/memory.ts (secaudit 2026-10, M8).
 */
import type { MemoryRecord, ArchiveFilter } from '../../../interface.js';
import type {
  BinPosition, MemoryListOpts, MemoryPosition, MemoryTextHit, MemoryTextSearchOpts, MemoryTotals, MemoryVersionRecord, MemoryMetaRow, VersionKey, VersionKeyPage,
} from '../../../repositories/memory.repository.js';
import { resolveGroupId } from '../../../memory-sharing.js';
import { searchValueText } from '../../../search-text.js';
import type { SqliteStorage } from '../index.js';
import {
  searchTextMemory, countMemory as countMemoryRepo, countMemoryWithOrigins as countMemoryWithOriginsRepo,
  sumMemoryBytes as sumMemoryBytesRepo, sumMemoryBytesForOwners as sumMemoryBytesForOwnersRepo, archivedSql, tagsSql,
  archiveMemoryByKey as archiveMemoryByKeyRepo, unarchiveMemoryByRoot as unarchiveMemoryByRootRepo,
  unarchiveMemoryByKey as unarchiveMemoryByKeyRepo, countArchivedByKeyPrefix as countArchivedByKeyPrefixRepo,
  NOT_DELETED_SQL, LIVE_SQL, deleteExpiredMemory as deleteExpiredMemoryRepo,
  listKeyActivity as listKeyActivityRepo,
} from '../repos/memory.js';
import type { KeyActivityRow } from '../../../repositories/memory.repository.js';
import { globPrefix } from '../../../key-prefix.js';
import { META_COLS, rowToMeta, allPaged, keptColumn, flagsAndOrigins } from '../repos/memory-meta.js';
import { deleteRowAndVersions, deleteRowsAndVersions, deleteVersionsWithoutRecord, removeForNewRecord, replaceAbsentRow, versionKeysWithoutRecord, EXPIRED_SQL } from '../repos/memory-removal.js';

export const memoryMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Memory ──
  // ══════════════════════════════════════════════════════════

  async setMemory(this: SqliteStorage, record: MemoryRecord): Promise<MemoryRecord> {
    // WRITING A KEY THAT IS IN THE BIN BRINGS IT BACK, with the new value. The probe must therefore
    // see deleted rows, which `getMemory` deliberately does not: read through that and a key in the
    // bin looks absent, the write takes the INSERT branch, and it collides with the row that is
    // still there under the same primary key. That surfaced as a 500 on the workspace draft path.
    //
    // The old value is not recoverable after this, and that is the right rule: the bin protects
    // against a DELETE, not against an overwrite, exactly as it never protected against one before.
    //
    // The probe reads what this decides with (version, trackable, groupId); the value is read only for
    // a trackable key, whose history keeps it (codebase analysis 2026-11-03, item C3: every column,
    // value included, was read on every write). No read shows an expired row: the write replaces it.
    let probe = this.db.prepare(`SELECT version, trackable, groupId, ${EXPIRED_SQL} AS expired FROM memory WHERE ownerGaii = ? AND key = ?`)
      .get(new Date().toISOString(), record.ownerGaii, record.key) as { version: number; trackable: number; groupId: string | null; expired: number } | undefined;
    let binnedFlags = 0;
    if (probe?.expired) { binnedFlags = removeForNewRecord(this.db, record.ownerGaii, record.key); probe = undefined; }
    const existing: MemoryRecord | Pick<MemoryRecord, 'version' | 'trackable' | 'groupId'> | null = !probe ? null
      : probe.trackable
        ? this.deserializeMemory(this.db.prepare('SELECT * FROM memory WHERE ownerGaii = ? AND key = ?').get(record.ownerGaii, record.key) as Record<string, unknown>)
        // The same mapping deserializeMemory gives these three columns.
        : { version: probe.version, ...(probe.groupId ? { groupId: probe.groupId } : {}) };
    // Trackable is a property of the key: inherit the existing setting if the writer didn't specify, so
    // a generic rewrite never silently turns tracking off. Archiving keeps the PREVIOUS version.
    const trackable = record.trackable ?? existing?.trackable ?? false;
    record.trackable = trackable || undefined;
    // Which group this lands in — shared with the Postgres provider so the rule cannot drift.
    const groupId = resolveGroupId(record, existing);
    record.groupId = groupId ?? undefined;
    const valueStr = JSON.stringify(record.value);
    const byteSize = Buffer.byteLength(valueStr, 'utf8');   // cached for the O(1) total-size quota sum + ?include=meta
    // What the FTS index holds for this row: the scalar values to six levels, the PostgreSQL rule.
    const searchValues = searchValueText(record.value, record.key);
    if (existing) {
      if (existing.trackable) {
        // A trackable key's row was read whole above.
        const full = existing as MemoryRecord;
        // Archive the about-to-be-overwritten version into the separate history table (append-only).
        this.db.prepare(
          `INSERT OR IGNORE INTO memory_history (ownerGaii, key, version, value, actor, event, recordedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          full.ownerGaii, full.key, full.version,
          JSON.stringify(full.value),
          this.memoryAnnotation(full.value, '_actor'), this.memoryAnnotation(full.value, '_event'),
          full.updatedAt,
        );
      }
      record.version = existing.version + 1;
      // The archive mark of a deleted record goes with it, or the new value would be in no list.
      const own = flagsAndOrigins(record);
      this.db.prepare(
        `UPDATE memory SET ${keptColumn('archived', '0')}, ${['archivedAt', 'archivedBy', 'archivedRoot'].map(c => keptColumn(c, 'NULL')).join(', ')}, value = ?, visibility = ?, groupId = ?, workspaceRef = ?, tags = ?, ttlHours = ?, version = ?,
         createdAt = ?, updatedAt = ?, ${own.set}, trackable = ?, byteSize = ?,
         aiProvenanceId = ?, writtenByApp = ?, searchValues = ?, deletedAt = NULL, deletedBy = NULL WHERE ownerGaii = ? AND key = ?`
      ).run(
        valueStr, record.visibility, groupId, record.workspaceRef ?? null,
        JSON.stringify(record.tags), record.ttlHours,
        record.version, record.createdAt, record.updatedAt,
        ...own.args, trackable ? 1 : 0, byteSize,
        // Write-through, deliberately NOT inherited from `existing`: a new value is new content, and
        // keeping the old provenance id would assert something about bytes that no longer exist.
        record.aiProvenanceId ?? null, record.writtenByApp ?? null,
        searchValues,
        record.ownerGaii, record.key,
      );
    } else {
      this.db.prepare(
        `INSERT INTO memory (ownerGaii, key, value, visibility, groupId, workspaceRef, tags, ttlHours, version, createdAt, updatedAt, flagCount, allowedOrigins, trackable, byteSize, aiProvenanceId, writtenByApp, searchValues)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.ownerGaii, record.key,
        valueStr, record.visibility, groupId, record.workspaceRef ?? null,
        JSON.stringify(record.tags), record.ttlHours,
        record.version, record.createdAt, record.updatedAt,
        record.flagCount ?? binnedFlags,
        record.allowedOrigins ? JSON.stringify(record.allowedOrigins) : null,
        trackable ? 1 : 0, byteSize,
        record.aiProvenanceId ?? null, record.writtenByApp ?? null,
        searchValues,
      );
    }
    return record;
  },

  async listMemoryHistoryOfOwner(this: SqliteStorage, ownerGaii: string, page: { after?: { key: string; version: number }; limit: number }): Promise<MemoryVersionRecord[]> {
    const after = page.after ? ' AND (key > ? OR (key = ? AND version > ?))' : '';
    const args: unknown[] = [ownerGaii, ...(page.after ? [page.after.key, page.after.key, page.after.version] : []), Math.min(Math.max(page.limit, 1), 1000)];
    const rows = this.db.prepare(`SELECT * FROM memory_history WHERE ownerGaii = ?${after} ORDER BY key ASC, version ASC LIMIT ?`).all(...args) as Record<string, unknown>[];
    return rows.map(r => ({
      ownerGaii: r.ownerGaii as string, key: r.key as string, version: r.version as number,
      value: r.value == null ? null : JSON.parse(r.value as string),
      actor: (r.actor as string | null) ?? null, event: (r.event as string | null) ?? null, recordedAt: r.recordedAt as string,
    }));
  },

  async listMemoryHistory(this: SqliteStorage, ownerGaii: string, key: string, opts?: { limit?: number }): Promise<MemoryVersionRecord[]> {
    const limit = opts?.limit ?? 200;
    const rows = this.db.prepare(
      'SELECT * FROM memory_history WHERE ownerGaii = ? AND key = ? ORDER BY version DESC LIMIT ?'
    ).all(ownerGaii, key, limit) as Record<string, unknown>[];
    return rows.map(r => ({
      ownerGaii: r.ownerGaii as string,
      key: r.key as string,
      version: r.version as number,
      value: JSON.parse(r.value as string),
      actor: (r.actor as string | null) ?? null,
      event: (r.event as string | null) ?? null,
      recordedAt: r.recordedAt as string,
    }));
  },

  async createMemoryIfAbsent(this: SqliteStorage, record: MemoryRecord): Promise<MemoryRecord | null> {
    // The conflict clause makes the create a compare-and-swap against "the key does not exist".
    // changes === 0 means another writer got there first, and the caller re-reads and merges rather
    // than overwriting a subtree it never saw.
    //
    // A ROW IN THE BIN IS ABSENT: it has left every read, so the caller saw nothing there, and a
    // DO NOTHING against it answered null on every retry (the workspace append lost six times in a
    // row on a document whose draft a publish had just binned). A row past its time to live is absent
    // in the same way. Either one goes with its kept versions, because the new record begins at the
    // version it names and its history is its own (F-a49a7a1ec5); the flag count of a row in the bin
    // goes to the new record. A live row still wins.
    const valueStr = JSON.stringify(record.value);
    const insert = this.db.prepare(
      `INSERT INTO memory (ownerGaii, key, value, visibility, groupId, workspaceRef, tags, ttlHours, version, createdAt, updatedAt, flagCount, allowedOrigins, trackable, byteSize, aiProvenanceId, writtenByApp, searchValues)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ownerGaii, key) DO NOTHING`
    );
    const run = (binnedFlags = 0): number => insert.run(
      record.ownerGaii, record.key,
      valueStr, record.visibility, resolveGroupId(record, null), record.workspaceRef ?? null,
      JSON.stringify(record.tags), record.ttlHours,
      record.version, record.createdAt, record.updatedAt,
      record.flagCount ?? binnedFlags,
      record.allowedOrigins ? JSON.stringify(record.allowedOrigins) : null,
      record.trackable ? 1 : 0, Buffer.byteLength(valueStr, 'utf8'),
      record.aiProvenanceId ?? null, record.writtenByApp ?? null,
      searchValueText(record.value, record.key),
    ).changes;
    const made = run() || replaceAbsentRow(this.db, record.ownerGaii, record.key, run);
    return made ? record : null;
  },

  async setMemoryIfVersion(this: SqliteStorage, record: MemoryRecord, expectedVersion: number): Promise<MemoryRecord | null> {
    // Serialize the check with the write and reuse setMemory's history and field semantics.
    // The transaction guard also keeps an unrelated writer out while this call awaits.
    return this.transaction(async () => {
      const existing = await this.getMemory(record.ownerGaii, record.key);
      if (!existing || existing.version !== expectedVersion) return null;
      return this.setMemory(record);
    });
  },

  isMemoryExpired(this: SqliteStorage, record: MemoryRecord): boolean {
    if (!record.ttlHours) return false;
    const createdMs = new Date(record.createdAt).getTime();
    return Date.now() > createdMs + record.ttlHours * 3_600_000;
  },

  async getMemory(this: SqliteStorage, ownerGaii: string, key: string): Promise<MemoryRecord | null> {
    // A DELETED RECORD READS AS GONE, which is the difference between the bin and the archive: an
    // archived row is still resolvable by key on purpose, a deleted one must answer 404 or the
    // delete did nothing a person can see. The row is still there — that is what makes it undoable
    // — and the restore path reads it with its own query naming `deletedAt`.
    const row = this.db.prepare('SELECT * FROM memory WHERE ownerGaii = ? AND key = ? AND deletedAt IS NULL').get(ownerGaii, key) as Record<string, unknown> | undefined;
    if (!row) return null;
    const record = this.deserializeMemory(row);
    if (this.isMemoryExpired(record)) {
      deleteRowAndVersions(this.db, ownerGaii, key);
      return null;
    }
    return record;
  },

  // getMemory without the value (codebase analysis 2026-11-03, item C2): the same row test, META_COLS.
  // An expired row answers null as getMemory does; the TTL sweep and getMemory delete it.
  async getMemoryMeta(this: SqliteStorage, ownerGaii: string, key: string): Promise<MemoryMetaRow | null> {
    const row = this.db.prepare(`SELECT ${META_COLS} FROM memory WHERE ownerGaii = ? AND key = ? AND deletedAt IS NULL`).get(ownerGaii, key) as Record<string, unknown> | undefined;
    if (!row) return null;
    const ttlHours = row.ttlHours as number | null;
    if (ttlHours && Date.now() > new Date(row.createdAt as string).getTime() + ttlHours * 3_600_000) return null;
    return rowToMeta(row);
  },

  async listMemory(this: SqliteStorage, ownerGaii: string, opts?: MemoryListOpts): Promise<MemoryRecord[]> {
    let sql = 'SELECT * FROM memory WHERE ownerGaii = ?';
    const params: unknown[] = [ownerGaii];

    if (opts?.prefix) {
      sql += ' AND key GLOB ?';
      params.push(globPrefix(opts.prefix));
    }
    if (opts?.visibility) {
      sql += ' AND visibility = ?';
      params.push(opts.visibility);
    }
    sql += archivedSql(opts?.archived);
    const tagged = tagsSql(opts?.tags);
    sql += tagged.sql;
    params.push(...tagged.params);

    const rows = allPaged(this.db, sql, params, opts);
    const results: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) {
        deleteRowAndVersions(this.db, record.ownerGaii, record.key);
        continue;
      }
      if (opts?.tags?.length) {
        const hasTags = opts.tags.every(t => record.tags.includes(t));
        if (!hasTags) continue;
      }
      if (opts?.maxFlags !== undefined && (record.flagCount ?? 0) > opts.maxFlags) continue;
      results.push(record);
    }
    return results;
  },

  async countMemory(this: SqliteStorage, ownerGaiis: string[], opts?: { prefix?: string; visibility?: string; archived?: ArchiveFilter; excludePrefixes?: string[]; excludeExpired?: boolean }): Promise<number> {
    return countMemoryRepo(this.db, ownerGaiis, opts);
  },

  async countMemoryWithOrigins(this: SqliteStorage): Promise<number> {
    return countMemoryWithOriginsRepo(this.db);
  },

  async sumMemoryBytes(this: SqliteStorage, ownerGaii: string): Promise<number> {
    return sumMemoryBytesRepo(this.db, ownerGaii);
  },

  /** The kept totals (schema-memory-totals.ts): one row per owner, none when both are zero. */
  async getMemoryTotals(this: SqliteStorage, ownerGaii: string): Promise<MemoryTotals> {
    const row = this.db.prepare('SELECT keys, bytes FROM memory_totals WHERE ownerGaii = ?').get(ownerGaii) as { keys: number; bytes: number } | undefined;
    return { keys: row?.keys ?? 0, bytes: row?.bytes ?? 0 };
  },

  /** Nothing to fold: the triggers keep one row per owner and remove a row at zero. */
  async compactMemoryTotals(this: SqliteStorage): Promise<number> {
    return 0;
  },

  async sumMemoryBytesForOwners(this: SqliteStorage, ownerGaiis: string[]): Promise<number> {
    return sumMemoryBytesForOwnersRepo(this.db, ownerGaiis);
  },

  async listAllMemory(this: SqliteStorage, opts?: { prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; limit?: number; offset?: number; archived?: ArchiveFilter; excludeVersionRows?: boolean; newestFirst?: boolean; after?: MemoryPosition }): Promise<{ items: MemoryRecord[]; total: number }> {
    let whereClauses = '';
    const params: unknown[] = [];

    if (opts?.ownerPrefix) {
      whereClauses += ' AND ownerGaii GLOB ?';
      params.push(globPrefix(opts.ownerPrefix));
    }
    // Excluded IN SQL, not after the slice: a windowed read whose window is entirely unwanted
    // rows would otherwise come back empty (how the landing ticker emptied itself).
    if (opts?.excludeOwnerPrefix) {
      whereClauses += ' AND ownerGaii NOT GLOB ?';
      params.push(globPrefix(opts.excludeOwnerPrefix));
    }
    if (opts?.prefix) {
      whereClauses += ' AND key GLOB ?';
      params.push(globPrefix(opts.prefix));
    }
    if (opts?.visibility) {
      whereClauses += ' AND visibility = ?';
      params.push(opts.visibility);
    }
    // Workspace `.version.N` history rows are dropped IN SQL so the hot read paths never load
    // (or JSON.parse) the historic full-copy values they always discard. See memory.repository.ts.
    if (opts?.excludeVersionRows) {
      whereClauses += " AND key NOT LIKE '%.version.%'";
    }
    whereClauses += archivedSql(opts?.archived);
    // Live rows only, in SQL, so the page and the total agree with PostgreSQL (QA audit D4-05).
    whereClauses += LIVE_SQL;
    params.push(new Date().toISOString());

    let whereStr = ' WHERE ' + whereClauses.slice(5);

    const countRow = this.db.prepare('SELECT COUNT(*) as cnt FROM memory' + whereStr).get(...params) as { cnt: number };
    const total = countRow.cnt;
    if (opts?.after) { whereStr += ' AND (key, ownerGaii) > (?, ?)'; params.push(opts.after.key, opts.after.ownerGaii); }

    // ONE ORDER AND ONE DEFAULT, ON BOTH BACKENDS. This used to sort by updatedAt whatever the
    // caller asked, and default `limit` to 50, while Postgres sorted by key and returned everything
    // — so the same call gave a different page depending on which backend answered it, and the
    // contract's own comment told callers to work around that rather than defining it. Review item
    // 5.5, 2026-09-06. Postgres's semantics are the definition because they are what production
    // already does: this moves the LOCAL backend onto production's behaviour and leaves production's
    // untouched, which is the only direction that cannot break a live node.
    const offset = opts?.offset ?? 0;
    const orderSql = opts?.newestFirst ? ' ORDER BY updatedAt DESC, key, ownerGaii' : ' ORDER BY key, ownerGaii';
    const rows = (opts?.limit
      ? this.db.prepare('SELECT * FROM memory' + whereStr + orderSql + ' LIMIT ? OFFSET ?').all(...params, opts.limit, offset)
      : this.db.prepare('SELECT * FROM memory' + whereStr + orderSql).all(...params)
    ) as Record<string, unknown>[];

    const items: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) {
        deleteRowAndVersions(this.db, record.ownerGaii, record.key);
        continue;
      }
      items.push(record);
    }
    return { items, total };
  },

  /**
   * INTO THE BIN, NOT OUT OF THE DATABASE. Every caller of `deleteMemory` gets the undo for free,
   * which is the point: a delete is a delete wherever it is pressed, and there is exactly one place
   * that decides how long it can be taken back.
   *
   * A key already in the bin answers false rather than being re-stamped: deleting twice must not
   * restart the clock, or a loop that retries could keep a record out of reach forever.
   */
  async deleteMemory(this: SqliteStorage, ownerGaii: string, key: string, deletedBy?: string): Promise<boolean> {
    const result = this.db.prepare(
      'UPDATE memory SET deletedAt = ?, deletedBy = ? WHERE ownerGaii = ? AND key = ? AND deletedAt IS NULL'
    ).run(new Date().toISOString(), deletedBy ?? null, ownerGaii, key);
    return result.changes > 0;
  },

  /** deleteMemory while the stored version is still the one read; the version is part of the UPDATE. */
  async deleteMemoryIfVersion(this: SqliteStorage, ownerGaii: string, key: string, expectedVersion: number, deletedBy?: string): Promise<boolean> {
    const result = this.db.prepare(
      'UPDATE memory SET deletedAt = ?, deletedBy = ? WHERE ownerGaii = ? AND key = ? AND version = ? AND deletedAt IS NULL'
    ).run(new Date().toISOString(), deletedBy ?? null, ownerGaii, key, expectedVersion);
    return result.changes > 0;
  },

  // No lock to take: a transaction here holds the one write lock of the database (BEGIN IMMEDIATE).
  async holdMemoryAtVersions(this: SqliteStorage, refs: readonly { ownerGaii: string; key: string; version: number }[]): Promise<{ ownerGaii: string; key: string }[]> {
    const at = this.db.prepare('SELECT 1 FROM memory WHERE ownerGaii = ? AND key = ? AND version = ? AND deletedAt IS NULL');
    return refs.filter(r => at.get(r.ownerGaii, r.key, r.version)).map(({ ownerGaii, key }) => ({ ownerGaii, key }));
  },

  /** Out of the bin, whole. Returns false when nothing of that key is in it — including when the
   *  sweeper has already been past, which is the honest answer to "can I have it back". */
  async restoreMemory(this: SqliteStorage, ownerGaii: string, key: string, visibility?: string, opts?: { unarchive?: boolean }): Promise<boolean> {
    // With a visibility, the level is part of the same UPDATE that clears the tombstone.
    const lowered = visibility === undefined ? '' : ', visibility = ?, groupId = NULL, version = version + 1, updatedAt = ?';
    const active = opts?.unarchive ? ', archived = 0, archivedAt = NULL, archivedBy = NULL, archivedRoot = NULL' : '';
    const result = this.db.prepare(
      `UPDATE memory SET deletedAt = NULL, deletedBy = NULL${lowered}${active} WHERE ownerGaii = ? AND key = ? AND deletedAt IS NOT NULL`
    ).run(...(visibility === undefined ? [] : [visibility, new Date().toISOString()]), ownerGaii, key);
    return result.changes > 0;
  },

  /** What is in this owner's bin, newest first. The one read that is allowed to see it. */
  async listDeletedMemory(this: SqliteStorage, ownerGaii: string): Promise<MemoryRecord[]> {
    const rows = this.db.prepare(
      'SELECT * FROM memory WHERE ownerGaii = ? AND deletedAt IS NOT NULL ORDER BY deletedAt DESC, key'
    ).all(ownerGaii) as Array<Record<string, unknown>>;
    return rows.map(r => this.deserializeMemory(r));
  },

  /** The whole bin, across every owner — the operator's read. Names `deletedAt` itself rather than
   *  going through archivedSql, which hides the bin on every branch and must keep doing so. */
  async listAllDeletedMemory(this: SqliteStorage, opts?: { prefix?: string; ownerPrefix?: string; limit?: number; offset?: number; after?: BinPosition }): Promise<{ items: MemoryRecord[]; total: number }> {
    let where = ' WHERE deletedAt IS NOT NULL';
    const params: unknown[] = [];
    if (opts?.ownerPrefix) { where += ' AND ownerGaii GLOB ?'; params.push(globPrefix(opts.ownerPrefix)); }
    if (opts?.prefix) { where += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }

    const { cnt } = this.db.prepare('SELECT COUNT(*) AS cnt FROM memory' + where).get(...params) as { cnt: number };
    if (opts?.after) {
      where += ' AND (deletedAt < ? OR (deletedAt = ? AND (ownerGaii, key) > (?, ?)))';
      params.push(opts.after.deletedAt, opts.after.deletedAt, opts.after.ownerGaii, opts.after.key);
    }
    // One bulk delete stamps one time on every row, so owner and key decide the order inside it.
    const read = `SELECT * FROM memory${where} ORDER BY deletedAt DESC, ownerGaii, key`;
    const rows = (opts?.limit
      ? this.db.prepare(read + ' LIMIT ? OFFSET ?').all(...params, opts.limit, opts.offset ?? 0)
      : this.db.prepare(read).all(...params)
    ) as Array<Record<string, unknown>>;
    return { items: rows.map(r => this.deserializeMemory(r)), total: cnt };
  },

  /** The sweeper's hand. Everything deleted before `cutoff` goes for good — this is the call that
   *  makes "delete" mean delete, and the only one in the memory path that destroys anything. */
  async purgeDeletedMemory(this: SqliteStorage, cutoffIso: string): Promise<number> {
    return deleteRowsAndVersions(this.db, 'deletedAt IS NOT NULL AND deletedAt < ?', cutoffIso);
  },

  async pruneMemoryHistory(this: SqliteStorage, ownerGaii: string, key: string, keep: number): Promise<number> {
    const cut = this.db.prepare(
      'SELECT version FROM memory_history WHERE ownerGaii = ? AND key = ? ORDER BY version DESC LIMIT 1 OFFSET ?'
    ).get(ownerGaii, key, Math.max(0, keep)) as { version: number } | undefined;
    if (!cut) return 0;
    return this.db.prepare('DELETE FROM memory_history WHERE ownerGaii = ? AND key = ? AND version <= ?')
      .run(ownerGaii, key, cut.version).changes;
  },
  async listVersionKeysWithoutRecord(this: SqliteStorage, page: VersionKeyPage) { return versionKeysWithoutRecord(this.db, page); },
  async deleteVersionsWithoutRecord(this: SqliteStorage, keys: VersionKey[]) { return deleteVersionsWithoutRecord(this.db, keys); },

  /** The TTL sweep across every owner, one statement (repos/memory.ts deleteExpiredMemory). */
  async deleteExpiredMemory(this: SqliteStorage, nowIso: string): Promise<number> {
    return deleteExpiredMemoryRepo(this.db, nowIso);
  },

  /** STILL A HARD DELETE, deliberately. This is owner erasure — the cascade behind account deletion
   *  — and a person asking to be forgotten is not asking for a bin with their data in it. */
  async deleteAllMemory(this: SqliteStorage, ownerGaii: string, writtenUpTo?: string): Promise<number> {
    // julianday() compares the stored ISO text as a time, whatever its precision or offset.
    return writtenUpTo
      ? deleteRowsAndVersions(this.db, 'ownerGaii = ? AND julianday(updatedAt) <= julianday(?)', ownerGaii, writtenUpTo)
      : deleteRowsAndVersions(this.db, 'ownerGaii = ?', ownerGaii);
  },

  async incrementMemoryFlagCount(this: SqliteStorage, ownerGaii: string, key: string): Promise<void> {
    this.db.prepare(
      'UPDATE memory SET flagCount = COALESCE(flagCount, 0) + 1 WHERE ownerGaii = ? AND key = ?'
    ).run(ownerGaii, key);
  },

  async searchMemory(this: SqliteStorage, ownerGaii: string, query: string, opts?: { visibility?: string; maxFlags?: number; prefix?: string; archived?: ArchiveFilter; limit?: number }): Promise<MemoryRecord[]> {
    // One owner's searchText: the FTS word-start match over the indexed values, as on PostgreSQL. A
    // substring scan over the raw JSON (field names included) here gave the MCP tool a second search
    // rule (feature-list audit #52).
    return searchTextMemory(this.db, query, {
      ownerGaiis: [ownerGaii], keyPrefix: opts?.prefix, visibility: opts?.visibility,
      maxFlags: opts?.maxFlags, archived: opts?.archived, limit: opts?.limit ?? 100,
    }).map(h => h.record);
  },

  async searchText(this: SqliteStorage, query: string, opts?: MemoryTextSearchOpts): Promise<MemoryTextHit[]> {
    return searchTextMemory(this.db, query, opts);
  },

  async archiveMemoryByKey(this: SqliteStorage, keyOrPrefix: string, opts: { archivedRoot: string; archivedBy: string; archivedAt: string; match?: 'exact' | 'prefix' | 'subtree' }): Promise<number> {
    return archiveMemoryByKeyRepo(this.db, keyOrPrefix, opts);
  },

  async unarchiveMemoryByRoot(this: SqliteStorage, archivedRoot: string): Promise<number> {
    return unarchiveMemoryByRootRepo(this.db, archivedRoot);
  },

  async unarchiveMemoryByKey(this: SqliteStorage, keyOrPrefix: string, opts?: { match?: 'exact' | 'prefix' | 'subtree' }): Promise<number> {
    return unarchiveMemoryByKeyRepo(this.db, keyOrPrefix, opts);
  },

  async countArchivedByKeyPrefix(this: SqliteStorage, keyPrefix: string): Promise<{ active: number; archived: number }> {
    return countArchivedByKeyPrefixRepo(this.db, keyPrefix);
  },

  async listKeyActivity(this: SqliteStorage, prefix: string, sinceIso: string, limit: number): Promise<KeyActivityRow[]> {
    return listKeyActivityRepo(this.db, prefix, sinceIso, limit);
  },

  deserializeMemory(this: SqliteStorage, row: Record<string, unknown>): MemoryRecord {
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
    if (row.groupId) record.groupId = row.groupId as string;
    if (row.workspaceRef) record.workspaceRef = row.workspaceRef as string;
    if (row.trackable) record.trackable = true;
    if (row.archived) record.archived = true;
    if (row.archivedAt) record.archivedAt = row.archivedAt as string;
    if (row.archivedBy) record.archivedBy = row.archivedBy as string;
    if (row.archivedRoot) record.archivedRoot = row.archivedRoot as string;
    // The bin. Two deserialisers exist in this provider — this one and the private copy in
    // repos/memory.ts that only searchTextMemory uses — so a field added to one is invisible
    // through the other, which is exactly how the bin listing came back with no date on it.
    if (row.deletedAt) { record.deletedAt = row.deletedAt as string; record.deletedBy = (row.deletedBy as string) ?? null; }
    if (row.aiProvenanceId) record.aiProvenanceId = row.aiProvenanceId as string;
    if (row.writtenByApp) record.writtenByApp = row.writtenByApp as string;
    return record;
  },

  /** Read an optional `_actor` / `_event` annotation off a record value (the convention the structure
   *  timeline uses) so archived history rows carry who/why. Best-effort. */
  memoryAnnotation(this: SqliteStorage, value: unknown, field: '_actor' | '_event'): string | null {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const v = (value as Record<string, unknown>)[field];
      if (typeof v === 'string' && v) return v;
    }
    return null;
  },
  // BULK PRIMITIVE (Phase 1) — many keys under one owner in ONE `key IN (…)` query. Live rows only
  // (TTL-expired rows are pruned lazily, mirroring getMemory/listMemory). Order not guaranteed.
  async getMemoryByKeys(this: SqliteStorage, ownerGaii: string, keys: string[]): Promise<MemoryRecord[]> {
    if (keys.length === 0) return [];
    const placeholders = keys.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM memory WHERE ownerGaii = ? AND key IN (${placeholders})${NOT_DELETED_SQL}`).all(ownerGaii, ...keys) as Record<string, unknown>[];
    const out: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) {
        deleteRowAndVersions(this.db, record.ownerGaii, record.key);
        continue;
      }
      out.push(record);
    }
    return out;
  },

  // BULK PRIMITIVE (Phase 2) — many keys across ALL owners in ONE `key IN (…)` query (no owner filter).
  // Live rows only (TTL-expired rows pruned lazily, mirroring getMemoryByKeys). Backs the organism
  // discovery list's batched workspace-manifest read (N canReadWs manifest scans → 1). A key forked
  // across owners returns >1 row; the caller dedupes.
  async getMemoryByKeysAnyOwner(this: SqliteStorage, keys: string[]): Promise<MemoryRecord[]> {
    if (keys.length === 0) return [];
    const placeholders = keys.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM memory WHERE key IN (${placeholders})${NOT_DELETED_SQL}`).all(...keys) as Record<string, unknown>[];
    const out: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) {
        deleteRowAndVersions(this.db, record.ownerGaii, record.key);
        continue;
      }
      out.push(record);
    }
    return out;
  },

  // BULK PRIMITIVE — one key under many owners in ONE `ownerGaii IN (…)` query (an agent list's
  // per-agent avatar record). Live rows only, TTL-expired rows pruned lazily as getMemoryByKeys does.
  async getMemoryForOwners(this: SqliteStorage, ownerGaiis: string[], key: string): Promise<MemoryRecord[]> {
    if (ownerGaiis.length === 0) return [];
    // Chunked: SQLite caps the bound parameters of one statement, and a node-wide list (the
    // catalogue, the admin owner list) can name every agent on the node.
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < ownerGaiis.length; i += 500) {
      const chunk = ownerGaiis.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      rows.push(...this.db.prepare(`SELECT * FROM memory WHERE key = ? AND ownerGaii IN (${placeholders})${NOT_DELETED_SQL}`).all(key, ...chunk) as Record<string, unknown>[]);
    }
    const out: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) {
        deleteRowAndVersions(this.db, record.ownerGaii, record.key);
        continue;
      }
      out.push(record);
    }
    return out;
  },

  // BULK PRIMITIVE (Phase 1) — upsert many rows in ONE transaction. Reuses setMemory verbatim (version
  // bump + trackable-history + byteSize stay identical); a manual BEGIN/COMMIT wraps the loop into a
  // single commit. better-sqlite3 runs every statement synchronously, so the awaited setMemory calls
  // execute inside the open transaction with nothing else touching the connection between them.
  //
  // Inside a caller's storage.transaction() the loop runs bare: SQLite has no nested BEGIN, and the
  // Storage.transaction contract says a nested call joins the open transaction. Opening a second one
  // threw `cannot start a transaction within a transaction`, which reached the caller as a 500 —
  // every batch record publish did this, since publishDraftsBatch wraps the upsert and the delete in
  // one boundary. The caller's rollback covers a throw from here, so the try/catch drops with it.
  async bulkSetMemory(this: SqliteStorage, records: MemoryRecord[]): Promise<MemoryRecord[]> {
    if (records.length === 0) return [];
    const out: MemoryRecord[] = [];
    if (this.insideTransaction) {
      for (const r of records) out.push(await this.setMemory(r));
      return out;
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of records) out.push(await this.setMemory(r));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return out;
  },

  // BULK PRIMITIVE (Phase 1) — delete a record's whole family in ONE statement: the base key itself plus
  // its `base.*` children (.draft/.latest/.version.N), WITHOUT matching a sibling `baseX` (mirrors the
  // 'subtree' match archiveMemoryByKey uses). Replaces the per-key gated deletes a record teardown ran.
  async deleteMemorySubtree(this: SqliteStorage, ownerGaii: string, baseKey: string, writtenUpTo?: string): Promise<number> {
    const family = 'ownerGaii = ? AND (key = ? OR key GLOB ?)';
    const params = [ownerGaii, baseKey, globPrefix(baseKey + '.')];
    return writtenUpTo
      ? deleteRowsAndVersions(this.db, `${family} AND julianday(updatedAt) <= julianday(?)`, ...params, writtenUpTo)
      : deleteRowsAndVersions(this.db, family, ...params);
  },

  // BULK PRIMITIVE (Phase 2) — delete EVERY row under a key prefix, all owners, active AND archived, in
  // ONE statement (the AFTER DELETE trigger keeps both FTS tables in sync per row). Backs the workspace/
  // organism wipe, replacing its per-key deleteMemory loop over thousands of rows.
  async deleteMemoryByPrefix(this: SqliteStorage, keyPrefix: string): Promise<number> {
    return deleteRowsAndVersions(this.db, 'key GLOB ?', globPrefix(keyPrefix));
  },

  // BULK PRIMITIVE (Phase 2) — delete many explicit (ownerGaii, key) rows in ONE transaction (a manual
  // BEGIN/COMMIT round a prepared per-key delete — better-sqlite3 runs it synchronously). Backs the
  // batched record-family delete (rows collected across records, possibly spanning owner identities).
  // Same nesting rule as bulkSetMemory above: inside a caller's transaction the deletes run bare and
  // commit with it.
  async bulkDeleteMemory(this: SqliteStorage, refs: { ownerGaii: string; key: string; version?: number }[]): Promise<number> {
    if (refs.length === 0) return 0;
    const row = this.db.prepare('DELETE FROM memory WHERE ownerGaii = ? AND key = ? AND version = COALESCE(?, version)');
    const versions = this.db.prepare('DELETE FROM memory_history WHERE ownerGaii = ? AND key = ?');
    const run = (): number => refs.reduce((n, r) => {
      const { changes } = row.run(r.ownerGaii, r.key, r.version ?? null);
      if (changes) versions.run(r.ownerGaii, r.key);
      return n + changes;
    }, 0);
    if (this.insideTransaction) return run();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const removed = run();
      this.db.exec('COMMIT');
      return removed;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  },

  // BULK PRIMITIVE — deleteMemory's soft delete for many (ownerGaii, key) rows in ONE transaction:
  // each row goes to the bin (deletedAt, deletedBy) and stays restorable until the sweeper's grace ends.
  // Same nesting rule as bulkDeleteMemory above.
  async bulkBinMemory(this: SqliteStorage, refs: { ownerGaii: string; key: string }[], deletedBy?: string): Promise<number> {
    if (refs.length === 0) return 0;
    const stmt = this.db.prepare('UPDATE memory SET deletedAt = ?, deletedBy = ? WHERE ownerGaii = ? AND key = ? AND deletedAt IS NULL');
    const at = new Date().toISOString();
    const run = (): number => refs.reduce((n, r) => n + stmt.run(at, deletedBy ?? null, r.ownerGaii, r.key).changes, 0);
    if (this.insideTransaction) return run();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const binned = run();
      this.db.exec('COMMIT');
      return binned;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  },

  // BULK PRIMITIVE (Phase 2) — value-free (ownerGaii, key) enumeration under a prefix (SELECT projects
  // only the two columns, never the value). ACTIVE rows only (archived = 0), matching object_delete's
  // scan — an archived record is not deletable. Backs the batched record delete's addressing scan.
  async listMemoryKeysByPrefix(this: SqliteStorage, keyPrefix: string): Promise<{ ownerGaii: string; key: string }[]> {
    return this.db.prepare('SELECT ownerGaii, key FROM memory WHERE key GLOB ? AND archived = 0 AND deletedAt IS NULL').all(globPrefix(keyPrefix)) as { ownerGaii: string; key: string }[];
  },
  async listMemoryMeta(this: SqliteStorage, ownerGaii: string, opts?: MemoryListOpts): Promise<MemoryMetaRow[]> {
    // META projection: select metadata + byteSize, NEVER the `value` column (the whole point — a
    // keyspace of thousands of keys lists without loading/serialising any value). ttlHours + createdAt
    // are read only to prune lazily-expired rows, then dropped from the result.
    let sql = `SELECT ${META_COLS} FROM memory WHERE ownerGaii = ?`;
    const params: unknown[] = [ownerGaii];
    if (opts?.prefix) { sql += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
    if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
    sql += archivedSql(opts?.archived);
    const tagged = tagsSql(opts?.tags);
    sql += tagged.sql;
    params.push(...tagged.params);

    const rows = allPaged(this.db, sql, params, opts);
    const out: MemoryMetaRow[] = [];
    for (const row of rows) {
      const ttlHours = row.ttlHours as number | null;
      if (ttlHours) {
        const expiresAt = new Date(row.createdAt as string).getTime() + ttlHours * 3_600_000;
        if (Date.now() > expiresAt) {
          deleteRowAndVersions(this.db, ownerGaii, row.key as string);
          continue;
        }
      }
      const meta = rowToMeta(row);
      if (opts?.tags?.length && !opts.tags.every(t => meta.tags.includes(t))) continue;
      if (opts?.maxFlags !== undefined && meta.flagCount > opts.maxFlags) continue;
      out.push(meta);
    }
    return out;
  },

  async listMemoryForOwners(this: SqliteStorage, ownerGaiis: string[], opts?: MemoryListOpts): Promise<MemoryRecord[]> {
    if (ownerGaiis.length === 0) return [];
    const ph = ownerGaiis.map(() => '?').join(',');
    let sql = `SELECT * FROM memory WHERE ownerGaii IN (${ph})`;
    const params: unknown[] = [...ownerGaiis];
    if (opts?.prefix) { sql += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
    if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
    sql += archivedSql(opts?.archived);
    const tagged = tagsSql(opts?.tags);
    sql += tagged.sql;
    params.push(...tagged.params);
    const rows = allPaged(this.db, sql, params, opts);
    const results: MemoryRecord[] = [];
    for (const row of rows) {
      const record = this.deserializeMemory(row);
      if (this.isMemoryExpired(record)) { deleteRowAndVersions(this.db, record.ownerGaii, record.key); continue; }
      if (opts?.tags?.length && !opts.tags.every(t => record.tags.includes(t))) continue;
      if (opts?.maxFlags !== undefined && (record.flagCount ?? 0) > opts.maxFlags) continue;
      results.push(record);
    }
    return results;
  },

  async listMemoryMetaForOwners(this: SqliteStorage, ownerGaiis: string[], opts?: MemoryListOpts): Promise<MemoryMetaRow[]> {
    if (ownerGaiis.length === 0) return [];
    const ph = ownerGaiis.map(() => '?').join(',');
    let sql = `SELECT ${META_COLS} FROM memory WHERE ownerGaii IN (${ph})`;
    const params: unknown[] = [...ownerGaiis];
    if (opts?.prefix) { sql += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
    if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
    sql += archivedSql(opts?.archived);
    const tagged = tagsSql(opts?.tags);
    sql += tagged.sql;
    params.push(...tagged.params);
    const rows = allPaged(this.db, sql, params, opts);
    const out: MemoryMetaRow[] = [];
    for (const row of rows) {
      const ttlHours = row.ttlHours as number | null;
      if (ttlHours && Date.now() > new Date(row.createdAt as string).getTime() + ttlHours * 3_600_000) {
        deleteRowAndVersions(this.db, row.ownerGaii as string, row.key as string);
        continue;
      }
      const meta = rowToMeta(row);
      if (opts?.tags?.length && !opts.tags.every(t => meta.tags.includes(t))) continue;
      if (opts?.maxFlags !== undefined && meta.flagCount > opts.maxFlags) continue;
      out.push(meta);
    }
    return out;
  },

  async listAllMemoryMeta(this: SqliteStorage, opts?: { prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; limit?: number; offset?: number; archived?: ArchiveFilter; excludeVersionRows?: boolean; newestFirst?: boolean; after?: MemoryPosition }): Promise<{ items: MemoryMetaRow[]; total: number }> {
    // listAllMemory's filters + windowing with the META projection: the value column never leaves
    // the database. Lazily-expired rows are pruned here the same way the other meta reads do.
    let whereClauses = '';
    const params: unknown[] = [];
    if (opts?.ownerPrefix) { whereClauses += ' AND ownerGaii GLOB ?'; params.push(globPrefix(opts.ownerPrefix)); }
    if (opts?.excludeOwnerPrefix) { whereClauses += ' AND ownerGaii NOT GLOB ?'; params.push(globPrefix(opts.excludeOwnerPrefix)); }
    if (opts?.prefix) { whereClauses += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
    if (opts?.visibility) { whereClauses += ' AND visibility = ?'; params.push(opts.visibility); }
    if (opts?.excludeVersionRows) { whereClauses += " AND key NOT LIKE '%.version.%'"; }
    whereClauses += archivedSql(opts?.archived) + LIVE_SQL;
    params.push(new Date().toISOString());
    let whereStr = ' WHERE ' + whereClauses.slice(5);

    const countRow = this.db.prepare('SELECT COUNT(*) as cnt FROM memory' + whereStr).get(...params) as { cnt: number };
    if (opts?.after) { whereStr += ' AND (key, ownerGaii) > (?, ?)'; params.push(opts.after.key, opts.after.ownerGaii); }
    // The same order and the same default as listAllMemory beside it, which is now the same as the
    // Postgres backend's: key unless the caller asked for recency, and no implicit ceiling.
    const offset = opts?.offset ?? 0;
    const orderSql = opts?.newestFirst ? ' ORDER BY updatedAt DESC, key, ownerGaii' : ' ORDER BY key, ownerGaii';
    const cols = `SELECT ${META_COLS} FROM memory`;
    const rows = (opts?.limit
      ? this.db.prepare(cols + whereStr + orderSql + ' LIMIT ? OFFSET ?').all(...params, opts.limit, offset)
      : this.db.prepare(cols + whereStr + orderSql).all(...params)
    ) as Record<string, unknown>[];

    const items: MemoryMetaRow[] = [];
    for (const row of rows) {
      const ttlHours = row.ttlHours as number | null;
      if (ttlHours && Date.now() > new Date(row.createdAt as string).getTime() + ttlHours * 3_600_000) {
        deleteRowAndVersions(this.db, row.ownerGaii as string, row.key as string);
        continue;
      }
      items.push(rowToMeta(row));
    }
    return { items, total: countRow.cnt };
  },
};
