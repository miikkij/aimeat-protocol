/**
 * @file src/storage/providers/postgres-kysely/methods/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory-domain methods for the Postgres+Kysely backend — the MemoryRepository contract
 *   implemented as thin Kysely queries over the Memory / MemoryVersion tables, with the same semantics
 *   the SQLite/Mongo backends have (version bump + trackable-history archive on overwrite, byteSize +
 *   searchBlob maintenance, TTL-live filtering, archived-filter handling). Postgres-specific wins: bulk
 *   upsert is one multi-row INSERT … ON CONFLICT, and searchText uses the GENERATED tsvector + GIN
 *   (ranked, best-first). Bound to PostgresKyselyStorage via the prototype merge in ../index.ts.
 * @version-history
 *   2026-12-30 — Every value goes to jsonb through jsonb() (helpers.ts).
 *   2026-12-30 — listAllMemoryMeta, listAllDeletedMemory and searchText take leaveOutKeys (../memory-rows.ts withoutKeys).
 *   2026-12-27 — A listing without a page has the page's order: a row written again moved in the list.
 *   2026-12-27 — A record written over a deleted one in the bin keeps its flag count (security review portion 72/73, 72-3).
 *   2026-12-27 — searchText and listAllMemory take leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-26 — A write that names no flag count or no origins keeps the row's own (security review portion 72).
 *   2026-12-26 — sumMemoryBytesForOwners leaves the kept versions of published skills out (Jouni, 2026-12-26).
 *   2026-12-26 — holdMemoryAtVersions (security review portion 65).
 *   2026-12-26 — listVersionKeysWithoutRecord and deleteVersionsWithoutRecord (../memory-rows.ts).
 *   2026-12-26 — bulkDeleteMemory takes the version that was read (security review portion 77).
 *   2026-12-25 — Security review portion 59. setMemory: the UPDATE computes the version and answers it, and
 *     a row that changed or went after the first read is read again (F-3002f45591); a write over a deleted
 *     record is not archived (C2). createMemoryIfAbsent over a deleted or expired row starts a new record
 *     with its own history (F-a49a7a1ec5, F-84321fcdfc). Every hard delete and the expiry take the kept
 *     versions (F-dcd75c545e, F-20a94978d1). bulkSetMemory writes every row it answers (C8). The bin has
 *     one order (F-410155ff1f); the cross-owner listings, the bin's too, take `after` (F-bc9dc1a667).
 *   2026-12-21 — deleteAllMemory and deleteMemorySubtree take writtenUpTo (rows last written at or before it only).
 *   2026-12-17 — deleteMemoryIfVersion: deleteMemory on the version that was read (security review
 *     portion 24, F-055e57a776).
 *   2026-12-13 — listMemoryHistoryOfOwner: one namespace's kept prior versions by pages, for the data export.
 *   2026-12-08 — writtenByApp written through on every write (migration 0154): the app whose grant wrote the value.
 *   2026-11-09 — countMemory counts one owner with count(*) (the key is unique per owner) instead of
 *     count(distinct), and takes `excludeExpired`; the memory lists test a wanted tag in SQL as before.
 *   2026-11-09 — pruneMemoryHistory keeps a key's newest N archived versions; purgeDeletedMemory
 *     deletes the archived versions of each key it purges, in one transaction with the purge.
 *   2026-11-04 — getMemoryTotals and compactMemoryTotals over the kept totals of migration 0125;
 *     sumMemoryBytes reads them; setMemory's first read of the row takes version, trackable and
 *     groupId only (codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — listMemory, listMemoryMeta and their many-owner twins take `limit` and a key cursor in
 *     SQL (applyPage); without them the query is unchanged (codebase analysis 2026-11-03, item C1).
 *   2026-11-04 — getMemoryMeta: one record's metadata without its value (codebase analysis 2026-11-03,
 *     item C2).
 *   2026-10-31 — listKeyActivity: key, owner and updatedAt under a key prefix since a time, newest
 *     first, never the value (the overview's activity counts).
 *   2026-10-31 — restoreMemory with a visibility stores it in the UPDATE that clears the tombstone
 *     (secaudit 2026-10-31 inv-24).
 *   2026-10-25 — countMemory takes excludePrefixes (secaudit2026oct22).
 *   2026-10-19 — getMemoryForOwners: one key under many owners in one SELECT (agent avatars on a list).
 *   2026-10-16 — deleteExpiredMemory: the TTL sweep as one DELETE (QA audit D4-01, E4-01). listAllMemory
 *     and listAllMemoryMeta take the TTL test, the order, the limit and the offset in SQL and the total
 *     from a COUNT (QA audit D4-05). Every key and owner prefix is a literal, case-sensitive prefix
 *     through likePrefix (QA audit D4-07).
 *   2026-10-16 -- setMemory on a trackable key reads the row FOR UPDATE inside a transaction, so two
 *     concurrent writers no longer both write version N+1 and lose the first value from the history
 *     (QA audit D4-10, F10b-02).
 *   2026-10-15 -- searchMemory is one owner's searchText (word-start), no longer a substring ILIKE over the blob (feature-list audit #52).
 *   v1.6.0 -- 2026-10-12 -- bulkBinMemory: many rows into the bin, chunked like bulkDeleteMemory.
 *   v1.5.0 -- 2026-09-08 -- countMemoryWithOrigins, for the operator's CORS page.
 *   v1.4.0 -- 2026-09-06 -- Review item 5.1: countArchivedByKeyPrefix returns { active, archived },
 *     the shape the interface declares. It returned a number, so structure-overview read
 *     `.archived` off it and got undefined on the production backend, with no throw to notice.
 *   v1.5.0 — 2026-09-03 — createMemoryIfAbsent treats a row in the bin as absent and takes it over
 *     (new value, tombstone cleared), as setMemory already did. A DO NOTHING against a binned row
 *     answered null on every retry, so the workspace append could never seed a draft for a
 *     document whose draft a publish had just binned (VERSION_CONFLICT "at version 0", 2026-09-03).
 *   v1.5.0 — 2026-09-12 — META_COLS carries the audience and the provenance: groupId, workspaceRef,
 *     allowedOrigins, aiProvenanceId and archived. `visibility` alone says "group" without saying
 *     which group, so a listing built on this projection could print the word and not the audience.
 *     Still no `value` column, which is the whole point of META. (Admin memory page.)
 *   v1.4.0 — 2026-08-17 — listAllMemoryMeta: cross-owner enumeration with the META_COLS projection
 *     (no value column), for scheduled scans that only decide from keys + timestamps.
 *   v1.3.0 — 2026-08-11 — `groupId` is written on the UPDATE paths and on createMemoryIfAbsent, not
 *     only on the first INSERT (shared rule in storage/memory-sharing.ts). It was frozen at creation,
 *     so a record could never be shared after it existed, and MOVING one to another group changed
 *     nothing while answering 200: the old audience kept reading it and the new one never saw it.
 *   v1.2.0 — 2026-07-25 — listAllMemory gains excludeOwnerPrefix (filters in SQL, so a windowed read
 *     is not emptied by rows it was going to drop) and newestFirst (key order made `limit` return an
 *     alphabetical slice here while SQLite returned the newest rows for the same call).
 *   v1.1.0 — 2026-07-16 — Add getMemoryByKeysAnyOwner (Phase 2 N×M): many keys across ALL owners in one query.
 *   v1.0.0 — 2026-07-15 — Phase 5: memory domain on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { ArchiveFilter, MemoryRecord } from '../../../interface.js';
import type { BinPosition, KeyActivityRow, MemoryKeysLeftOut, MemoryListOpts, MemoryMetaRow, MemoryPosition, MemoryTotals, MemoryTextHit, MemoryTextSearchOpts, MemoryVersionRecord, VersionKey, VersionKeyPage, VersionKeysWithoutRecord } from '../../../repositories/memory.repository.js';
import { clampKeyActivityLimit } from '../../../repositories/memory.repository.js';
import type { PostgresKyselyStorage } from '../index.js';
import { resolveGroupId } from '../../../memory-sharing.js';
import { buildSearchBlob, byteSize, isLive, jsonb, rowToMeta, rowToRecord } from '../helpers.js';
import { deleteAbsentRow, deleteRowsAndVersions, deleteVersionsWithoutRecord, expiredRow, flagsInBin, versionKeysWithoutRecord, withoutKeys } from '../memory-rows.js';
import { likePrefix } from '../../../key-prefix.js';
import { skillVersionKeySql } from '../../../memory-totals.js';
import { withheldForSql } from '../../../withheld-state.js';

type ListOpts = MemoryListOpts;
type CountOpts = { prefix?: string; visibility?: string; archived?: ArchiveFilter; excludePrefixes?: string[]; excludeExpired?: boolean };

/** Annotation reader — the archived history keeps who/what changed a value (value._actor / _event). */
function annotation(value: unknown, field: '_actor' | '_event'): string | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = (value as Record<string, unknown>)[field];
    if (typeof v === 'string') return v;
  }
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyArchive(q: any, archived?: ArchiveFilter) {
  // THE BIN IS HIDDEN ON EVERY BRANCH, `include` and `only` alike. A deleted record is not an
  // archived one: archived means kept and out of the way, deleted means on its way out, and an
  // archive search that returned the bin would make the two words mean one thing. Every bulk read
  // passes through here, which is why this is the only place it has to be said.
  q = q.where('deletedAt', 'is', null);
  if (archived === 'only') return q.where('archived', '=', true);
  if (archived === 'include') return q;
  return q.where('archived', '=', false);   // default: exclude archived
}

/** Live AND not in the bin. The by-key reads do not pass through applyArchive, so they ask here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isVisible = (r: any): boolean => isLive(r) && !r.deletedAt;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyList(q: any, opts?: ListOpts) {
  if (opts?.prefix) q = q.where('key', 'like', likePrefix(opts.prefix));
  if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
  if (typeof opts?.maxFlags === 'number') q = q.where('flagCount', '<=', opts.maxFlags);
  q = applyArchive(q, opts?.archived);
  if (opts?.tags?.length) q = q.where(sql<boolean>`"tags" @> ${sql.val(opts.tags)}`);   // array-contains-all
  return applyPage(q, opts);
}

/**
 * The page of a keyspace listing (MemoryListOpts `limit`, `after`), in SQL: live rows only, the key
 * cursor, and the LIMIT. Every listing, with a page or without, is in byte order of key and then owner
 * (COLLATE "C", the order SQLite's BINARY gives): PostgreSQL promises no order of its own.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyPage(q: any, opts?: ListOpts) {
  const ordered = q.orderBy(sql`"key" COLLATE "C"`).orderBy(sql`"ownerGaii" COLLATE "C"`);
  if (opts?.limit === undefined && opts?.after === undefined) return ordered;
  q = liveSql(ordered, new Date());
  const after = opts.after;
  if (after !== undefined) {
    const afterOwner = opts.afterOwner;
    q = afterOwner === undefined
      ? q.where(sql`"key" COLLATE "C"`, '>', after)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      : q.where((eb: any) => eb.or([
        eb(sql`"key" COLLATE "C"`, '>', after),
        eb.and([eb('key', '=', after), eb(sql`"ownerGaii" COLLATE "C"`, '>', afterOwner)]),
      ]));
  }
  return opts.limit === undefined ? q : q.limit(Math.max(0, Math.floor(opts.limit)));
}

type AllOpts = { prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; limit?: number; offset?: number; archived?: ArchiveFilter; excludeVersionRows?: boolean; newestFirst?: boolean; after?: MemoryPosition; leaveOutWithheld?: boolean; leaveOutKeys?: MemoryKeysLeftOut };

/** The records of no closed account (../../../withheld-state.ts); no clause while nobody is withheld. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withoutWithheldOwners(q: any) {
  const { accounts } = withheldForSql();
  return accounts.length ? q.where(sql<boolean>`regexp_replace("ownerGaii", '^.*#', '') <> ALL(${accounts}::text[])`) : q;
}

/** isLive as a WHERE clause: no TTL, or created + TTL is not yet past `now` (helpers.ts isLive). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function liveSql(q: any, now: Date) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return q.where((eb: any) => eb.or([
    eb('ttlHours', 'is', null),
    eb('ttlHours', '=', 0),
    eb(sql`"createdAt" + ("ttlHours" * interval '1 hour')`, '>=', now),
  ]));
}

/** The filters of the cross-owner listing, all in SQL so a LIMIT can follow them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyAll(q: any, opts: AllOpts | undefined, now: Date) {
  if (opts?.prefix) q = q.where('key', 'like', likePrefix(opts.prefix));
  if (opts?.ownerPrefix) q = q.where('ownerGaii', 'like', likePrefix(opts.ownerPrefix));
  // Excluded IN SQL, not after the slice: a windowed read whose window is entirely unwanted
  // rows would otherwise come back empty (how the landing ticker emptied itself).
  if (opts?.excludeOwnerPrefix) q = q.where('ownerGaii', 'not like', likePrefix(opts.excludeOwnerPrefix));
  if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
  // Drop `.version.N` workspace history rows in SQL (hot read paths always discard them).
  if (opts?.excludeVersionRows) q = q.where('key', 'not like', '%.version.%');
  if (opts?.leaveOutWithheld) q = withoutWithheldOwners(q);
  return liveSql(applyArchive(withoutKeys(q, opts?.leaveOutKeys), opts?.archived), now);
}

/**
 * Order and window. Key order unless newestFirst; ownerGaii breaks a tie, because two owners can hold
 * the same key and a reader that pages with offset must see each row exactly once. The offset applies
 * with a limit only, as it always did here. `after` compares in the collation the order uses, so the
 * next page begins at the row that follows, whatever was written or deleted meanwhile.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function windowAll(q: any, opts: AllOpts | undefined) {
  if (opts?.after) q = q.where(sql<boolean>`("key", "ownerGaii") > (${opts.after.key}, ${opts.after.ownerGaii})`);
  q = opts?.newestFirst ? q.orderBy('updatedAt', 'desc').orderBy('key').orderBy('ownerGaii') : q.orderBy('key').orderBy('ownerGaii');
  return opts?.limit ? q.limit(opts.limit).offset(opts.offset ?? 0) : q;
}

/** What setMemory reads of the current row before it writes: no value (codebase analysis 2026-11-03, item C3). */
export type MemoryWriteProbe = Pick<MemoryRecord, 'version' | 'trackable' | 'groupId'> & { expired?: boolean };

/** How many times setMemory reads again after another writer changed the row between its read and its write. */
const WRITE_ATTEMPTS = 20;

/** The columns a first write of a key stores, of setMemory and createMemoryIfAbsent alike. */
const insertCols = (r: MemoryRecord) => ({
  ownerGaii: r.ownerGaii, key: r.key, value: jsonb(r.value), visibility: r.visibility, tags: r.tags ?? [],
  groupId: resolveGroupId(r, null), workspaceRef: r.workspaceRef ?? null, ttlHours: r.ttlHours,
  version: r.version, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt),
  flagCount: r.flagCount ?? 0, allowedOrigins: r.allowedOrigins ?? null, trackable: r.trackable ?? false,
  byteSize: byteSize(r.value), searchBlob: buildSearchBlob(r),
  aiProvenanceId: r.aiProvenanceId ?? null, writtenByApp: r.writtenByApp ?? null,
});

/** An archive column of a row that is written: a deleted record that is written again is a live, active one. */
const archiveKept = (column: 'archived' | 'archivedAt' | 'archivedBy' | 'archivedRoot') =>
  sql`CASE WHEN "deletedAt" IS NULL THEN ${sql.ref(column)} ELSE ${column === 'archived' ? sql`false` : sql`NULL`} END`;

/** The flag count and the CORS origins an UPDATE sets: the ones the record names, otherwise the row's own
 *  as it is now: the count of a row in the bin too, and none of its origins (repositories/memory.repository.ts setMemory). */
const flagsAndOrigins = (record: MemoryRecord) => ({
  flagCount: record.flagCount ?? sql<number>`"flagCount"`,
  allowedOrigins: Object.hasOwn(record, 'allowedOrigins') ? record.allowedOrigins ?? null
    : sql<string[] | null>`CASE WHEN "deletedAt" IS NULL THEN "allowedOrigins" ELSE NULL END`,
});

const META_COLS = ['key', 'ownerGaii', 'visibility', 'groupId', 'workspaceRef', 'allowedOrigins',
  'aiProvenanceId', 'archived', 'tags', 'version', 'flagCount', 'byteSize', 'ttlHours', 'createdAt', 'updatedAt'] as const;

export const memoryMethods = {
  /**
   * The current row (any TTL, archive or bin state), as much of it as setMemory decides with: its
   * version, whether the key keeps a history, and its group. The value and the search text stay in the
   * database; a trackable key's full row is read again FOR UPDATE below (codebase analysis 2026-11-03,
   * item C3: this read took every column, value included, on every write).
   */
  async _rawMemory(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<MemoryWriteProbe | null> {
    const r = await this.db.selectFrom('Memory').select(['version', 'trackable', 'groupId', expiredRow(new Date()).as('expired')])
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    // The same mapping rowToRecord gives the first three columns.
    return r ? { version: r.version, trackable: r.trackable, ...(r.groupId ? { groupId: r.groupId } : {}), ...(r.expired ? { expired: true } : {}) } : null;
  },

  async setMemory(this: PostgresKyselyStorage, record: MemoryRecord): Promise<MemoryRecord> {
    // The write itself names the row it was decided on, and answers null when that row is no longer
    // there: another writer inserted, removed or changed it after the read. Then the row is read again.
    let binnedFlags = 0;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const existing = await this._rawMemory(record.ownerGaii, record.key);
      if (existing?.expired) {
        // No read shows this row; the write starts a new record, as on SQLite and after the sweep. A
        // deleted record's flag count goes to the new one.
        binnedFlags = await flagsInBin(this, record.ownerGaii, record.key);
        await deleteAbsentRow(this, record.ownerGaii, record.key, { binned: false });
        continue;
      }
      // A TRACKABLE key keeps every earlier value in MemoryVersion, and that promise needs the row
      // locked: with a plain read-then-write two writers both read version N, both wrote N+1, and the
      // first writer's value reached neither the record nor the history (QA audit D4-10). So for a
      // trackable key the read is repeated FOR UPDATE inside a transaction (joining one already open),
      // and the second writer waits, reads N+1 and writes N+2. A key without history keeps the
      // cheaper path: there, last writer wins, which is what a plain write has always meant.
      const stored = existing?.trackable
        ? await this.transaction(async () => {
          const locked = await this.db.selectFrom('Memory').selectAll()
            .where('ownerGaii', '=', record.ownerGaii).where('key', '=', record.key).forUpdate().executeTakeFirst();
          return locked ? this._writeMemoryRow(record, rowToRecord(locked)) : null;
        })
        : await this._writeMemoryRow(record, existing, binnedFlags);
      if (stored) return stored;
    }
    throw new Error('setMemory: the record changed at every attempt to write it, so nothing was stored');
  },

  /**
   * The body of setMemory once the current row is known (read FOR UPDATE for a trackable key). Null,
   * with nothing written and `record` unchanged, when the row is no longer the one that was read.
   * `binnedFlags`: the flag count a first write starts with when the record names none.
   */
  async _writeMemoryRow(this: PostgresKyselyStorage, record: MemoryRecord, existing: MemoryRecord | MemoryWriteProbe | null, binnedFlags = 0): Promise<MemoryRecord | null> {
    // trackable is a property of the KEY: inherit the existing setting if the writer didn't specify.
    const trackable = record.trackable ?? existing?.trackable ?? false;
    if (existing) {
      if (existing.trackable) {
        // A trackable key's row arrives whole: setMemory read it FOR UPDATE, every column.
        const full = existing as MemoryRecord;
        // keep the previous version before overwrite (INSERT … ON CONFLICT DO NOTHING = INSERT OR IGNORE)
        await this.db.insertInto('MemoryVersion').values({
          ownerGaii: full.ownerGaii, key: full.key, version: full.version,
          value: jsonb(full.value), actor: annotation(full.value, '_actor'), event: annotation(full.value, '_event'),
          recordedAt: new Date(full.updatedAt),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any).onConflict(oc => oc.columns(['ownerGaii', 'key', 'version']).doNothing()).execute();
      }
      // The group binding is written on the UPDATE too, not only on the INSERT. Without it a record
      // could never be shared after creation, and moving one between groups changed nothing while
      // reporting success — the old audience kept reading it.
      const updGroupId = resolveGroupId(record, existing as { groupId?: string | null });
      let q = this.db.updateTable('Memory').set({
        value: jsonb(record.value), visibility: record.visibility, tags: record.tags ?? [], ttlHours: record.ttlHours,
        // Computed on the row as it is now, never from the read before it: a second writer that waited
        // for the first counts on from the first one's version.
        version: sql<number>`"version" + 1`, createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt),
        ...flagsAndOrigins(record), trackable,
        groupId: updGroupId, workspaceRef: record.workspaceRef ?? null,
        byteSize: byteSize(record.value), searchBlob: buildSearchBlob(record),
        // Write-through, deliberately NOT inherited from `existing`: a new value is new content, and
        // keeping the old provenance id would assert something about bytes that no longer exist.
        aiProvenanceId: record.aiProvenanceId ?? null, writtenByApp: record.writtenByApp ?? null,
        // WRITING A KEY THAT IS IN THE BIN BRINGS IT BACK, with the new value. The bin protects
        // against a DELETE, not against an overwrite — exactly as nothing ever protected against
        // one — so the old value does not survive this and is not meant to. The archive mark of the
        // deleted record goes with it, or the new value would be in no list.
        deletedAt: null, deletedBy: null, archived: archiveKept('archived'), archivedAt: archiveKept('archivedAt'),
        archivedBy: archiveKept('archivedBy'), archivedRoot: archiveKept('archivedRoot'),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).where('ownerGaii', '=', record.ownerGaii).where('key', '=', record.key).where('trackable', '=', existing.trackable ?? false);
      // The group taken from the read is stored only while the row still has it. An empty group reads as
      // none (rowToRecord), so it compares as none here too.
      if (record.visibility === 'group' && !record.groupId) q = q.where(sql<boolean>`COALESCE("groupId", '') = ${updGroupId ?? ''}`);
      const written = await q.returning('version').executeTakeFirst();
      if (!written) return null;
      record.version = written.version;
      record.groupId = updGroupId ?? undefined;
    } else {
      // Two concurrent first writes of one (ownerGaii, key) must not raise a unique violation: the
      // loser inserts nothing, and setMemory reads the row and writes over it as its next version.
      const res = await this.db.insertInto('Memory').values(insertCols({ ...record, trackable, flagCount: record.flagCount ?? binnedFlags }) as never)
        .onConflict(oc => oc.columns(['ownerGaii', 'key']).doNothing()).executeTakeFirst();
      if (!res.numInsertedOrUpdatedRows) return null;
    }
    record.trackable = trackable || undefined;
    return record;
  },

  async createMemoryIfAbsent(this: PostgresKyselyStorage, record: MemoryRecord): Promise<MemoryRecord | null> {
    // The create half of the compare-and-swap pair. The unique index on (ownerGaii, key) decides the
    // winner, so two writers racing to start the same shared record cannot both think they created
    // it — the loser gets null and re-reads to merge.
    //
    // A ROW IN THE BIN IS ABSENT. It has left every read, so the caller that asked "only if absent"
    // saw nothing there; a DO NOTHING against it answered null forever (until the sweeper), and the
    // workspace append re-read and lost six times in a row on a document whose draft a publish had
    // just binned. A row past its time to live is absent in the same way. Either one is removed with its
    // kept versions and the record is inserted: the new record begins at the version it names, so an
    // old version left under that number would be shown as its history, and would keep the new
    // record's own version out of it (F-a49a7a1ec5). A writer that goes on from a deleted record
    // restores it first (services/memory/write.ts). The flag count of a row in the bin goes to the new
    // record. A LIVE row still wins.
    const insert = async (binnedFlags = 0): Promise<MemoryRecord | null> => {
      const res = await this.db.insertInto('Memory').values(insertCols({ ...record, flagCount: record.flagCount ?? binnedFlags }) as never)
        .onConflict(oc => oc.columns(['ownerGaii', 'key']).doNothing()).executeTakeFirst();
      return res.numInsertedOrUpdatedRows ? record : null;
    };
    return await insert() ?? this.transaction(async () => {
      const binnedFlags = await flagsInBin(this, record.ownerGaii, record.key);
      return await deleteAbsentRow(this, record.ownerGaii, record.key, { binned: true }) ? insert(binnedFlags) : null;
    });
  },

  async setMemoryIfVersion(this: PostgresKyselyStorage, record: MemoryRecord, expectedVersion: number): Promise<MemoryRecord | null> {
    // Atomic compare-and-swap: lock the row FOR UPDATE inside one transaction so two concurrent writers
    // at the same version are serialised — the first bumps to N+1 and commits, the second re-reads N+1,
    // sees it no longer equals its expectedVersion, and gets a conflict (null). A plain read-then-write
    // (as setMemory does) lets both pass the version check and both succeed.
    return this.transaction(async () => {
      const trx = this.db;
      const existing = await trx.selectFrom('Memory').selectAll()
        .where('ownerGaii', '=', record.ownerGaii).where('key', '=', record.key).forUpdate().executeTakeFirst();
      if (!existing || !isVisible(existing) || existing.version !== expectedVersion) return null;
      const trackable = record.trackable ?? existing.trackable ?? false;
      if (existing.trackable) {
        await trx.insertInto('MemoryVersion').values({
          ownerGaii: existing.ownerGaii, key: existing.key, version: existing.version,
          value: jsonb(existing.value), actor: annotation(existing.value, '_actor'), event: annotation(existing.value, '_event'),
          recordedAt: existing.updatedAt instanceof Date ? existing.updatedAt : new Date(existing.updatedAt),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any).onConflict(oc => oc.columns(['ownerGaii', 'key', 'version']).doNothing()).execute();
      }
      const newVersion = existing.version + 1;
      const cswGroupId = resolveGroupId(record, existing as { groupId?: string | null });
      await trx.updateTable('Memory').set({
        value: jsonb(record.value), visibility: record.visibility, tags: record.tags ?? [], ttlHours: record.ttlHours,
        version: newVersion, createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt),
        ...flagsAndOrigins(record), trackable,
        groupId: cswGroupId, workspaceRef: record.workspaceRef ?? null,
        byteSize: byteSize(record.value), searchBlob: buildSearchBlob(record),
        aiProvenanceId: record.aiProvenanceId ?? null, writtenByApp: record.writtenByApp ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).where('ownerGaii', '=', record.ownerGaii).where('key', '=', record.key).where('version', '=', expectedVersion).execute();
      record.version = newVersion;
      record.trackable = trackable || undefined;
      record.groupId = cswGroupId ?? undefined;
      return record;
    });
  },

  async getMemory(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<MemoryRecord | null> {
    const r = await this.db.selectFrom('Memory').selectAll().where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    if (!r || !isVisible(r)) return null;
    return rowToRecord(r);
  },

  // getMemory without the value (codebase analysis 2026-11-03, item C2): the same row test, META_COLS.
  async getMemoryMeta(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<MemoryMetaRow | null> {
    const r = await this.db.selectFrom('Memory').select([...META_COLS, 'deletedAt']).where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    if (!r || !isVisible(r)) return null;
    return rowToMeta(r);
  },

  async getMemoryByKeys(this: PostgresKyselyStorage, ownerGaii: string, keys: string[]): Promise<MemoryRecord[]> {
    if (keys.length === 0) return [];
    const rows = await this.db.selectFrom('Memory').selectAll().where('ownerGaii', '=', ownerGaii).where('key', 'in', keys).execute();
    return rows.filter(isVisible).map(rowToRecord);
  },

  // BULK PRIMITIVE (Phase 2) — many keys across ALL owners in ONE `key IN (…)` query (no owner filter).
  // Live rows only. Backs the organism discovery list's batched workspace-manifest read (N canReadWs
  // manifest scans → 1). A key forked across owners returns >1 row; the caller dedupes.
  async getMemoryByKeysAnyOwner(this: PostgresKyselyStorage, keys: string[]): Promise<MemoryRecord[]> {
    if (keys.length === 0) return [];
    const rows = await this.db.selectFrom('Memory').selectAll().where('key', 'in', keys).execute();
    return rows.filter(isVisible).map(rowToRecord);
  },

  // BULK PRIMITIVE — one key under many owners in ONE `ownerGaii IN (…)` query (an agent list's
  // per-agent avatar record). Live rows only.
  async getMemoryForOwners(this: PostgresKyselyStorage, ownerGaiis: string[], key: string): Promise<MemoryRecord[]> {
    if (ownerGaiis.length === 0) return [];
    // Chunked like the SQLite side, so a node-wide list stays well inside the bind limit.
    const out: MemoryRecord[] = [];
    for (let i = 0; i < ownerGaiis.length; i += 1000) {
      const rows = await this.db.selectFrom('Memory').selectAll().where('key', '=', key).where('ownerGaii', 'in', ownerGaiis.slice(i, i + 1000)).execute();
      out.push(...rows.filter(isVisible).map(rowToRecord));
    }
    return out;
  },

  async bulkSetMemory(this: PostgresKyselyStorage, records: MemoryRecord[]): Promise<MemoryRecord[]> {
    if (records.length === 0) return [];
    // Resolve which (ownerGaii,key) already exist in one chunked read; NEW rows → one multi-row INSERT
    // per 1000, EXISTING → per-row setMemory (version bump + trackable history — rare on an import).
    // So does a record whose key is named again in the call, and one that another writer inserted
    // after the read: the INSERT names the rows it stored, and every other record is written after it.
    const present = new Set<string>();
    const stored = new Set<MemoryRecord>();
    for (let i = 0; i < records.length; i += 500) {
      const chunk = records.slice(i, i + 500);
      const rows = await this.db.selectFrom('Memory').select(['ownerGaii', 'key'])
        .where(eb => eb.or(chunk.map(r => eb.and([eb('ownerGaii', '=', r.ownerGaii), eb('key', '=', r.key)])))).execute();
      for (const r of rows) present.add(r.ownerGaii + ' ' + r.key);
    }
    const first = new Map<string, MemoryRecord>();
    for (const r of records) {
      const id = r.ownerGaii + ' ' + r.key;
      if (!present.has(id) && !first.has(id)) first.set(id, r);
    }
    const fresh = [...first.values()];
    for (let i = 0; i < fresh.length; i += 1000) {
      const chunk = fresh.slice(i, i + 1000);
      const values = chunk.map(r => sql`(${r.ownerGaii}, ${r.key}, ${jsonb(r.value)}, ${r.visibility},
        ${sql.val(r.tags ?? [])}, ${r.ttlHours ?? null}, ${r.version}, ${r.flagCount ?? 0}, ${r.allowedOrigins ?? null},
        ${r.groupId ?? null}, ${r.workspaceRef ?? null}, ${byteSize(r.value)}, ${buildSearchBlob(r)}, ${r.trackable ?? false},
        ${new Date(r.createdAt)}, ${new Date(r.updatedAt)}, ${r.aiProvenanceId ?? null}, ${r.writtenByApp ?? null})`);
      const made = await sql<{ ownerGaii: string; key: string }>`
        INSERT INTO "Memory" ("ownerGaii","key","value","visibility","tags","ttlHours","version","flagCount","allowedOrigins","groupId","workspaceRef","byteSize","searchBlob","trackable","createdAt","updatedAt","aiProvenanceId","writtenByApp")
        VALUES ${sql.join(values)}
        ON CONFLICT ("ownerGaii","key") DO NOTHING
        RETURNING "ownerGaii", "key"
      `.execute(this.db);
      for (const r of made.rows) stored.add(first.get(r.ownerGaii + ' ' + r.key)!);
    }
    for (const r of records) if (!stored.has(r)) await this.setMemory(r);
    return records;
  },

  /**
   * INTO THE BIN, NOT OUT OF THE DATABASE. Every caller of `deleteMemory` gets the undo for free,
   * which is the point: a delete is a delete wherever it is pressed, and one place decides how long
   * it can be taken back. A key already in the bin answers false rather than being re-stamped —
   * deleting twice must not restart the clock.
   */
  async deleteMemory(this: PostgresKyselyStorage, ownerGaii: string, key: string, deletedBy?: string): Promise<boolean> {
    const r = await this.db.updateTable('Memory')
      .set({ deletedAt: new Date(), deletedBy: deletedBy ?? null })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('deletedAt', 'is', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  /** deleteMemory while the stored version is still the one read; the version is part of the UPDATE. */
  async deleteMemoryIfVersion(this: PostgresKyselyStorage, ownerGaii: string, key: string, expectedVersion: number, deletedBy?: string): Promise<boolean> {
    const r = await this.db.updateTable('Memory')
      .set({ deletedAt: new Date(), deletedBy: deletedBy ?? null })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('version', '=', expectedVersion).where('deletedAt', 'is', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  // SELECT … FOR UPDATE with the version in the WHERE: a row another writer holds is waited for, and then
  // tested again as it stands. Locked in key order, so two calls with the same rows do not wait for each other.
  async holdMemoryAtVersions(this: PostgresKyselyStorage, refs: readonly { ownerGaii: string; key: string; version: number }[]): Promise<{ ownerGaii: string; key: string }[]> {
    const order = (r: { ownerGaii: string; key: string }): string => `${r.key} ${r.ownerGaii}`;
    const sorted = [...refs].sort((a, b) => (order(a) < order(b) ? -1 : 1));
    const held: { ownerGaii: string; key: string }[] = [];
    for (let i = 0; i < sorted.length; i += 500) {
      const chunk = sorted.slice(i, i + 500);
      held.push(...await this.db.selectFrom('Memory').select(['ownerGaii', 'key']).where('deletedAt', 'is', null)
        .where(eb => eb.or(chunk.map(r => eb.and([eb('ownerGaii', '=', r.ownerGaii), eb('key', '=', r.key), eb('version', '=', r.version)]))))
        .orderBy(sql`"key" COLLATE "C"`).orderBy(sql`"ownerGaii" COLLATE "C"`).forUpdate().execute());
    }
    return held;
  },

  /** Out of the bin, whole. False when nothing of that key is in it — including after the sweeper
   *  has been past, which is the honest answer to "can I have it back". */
  async restoreMemory(this: PostgresKyselyStorage, ownerGaii: string, key: string, visibility?: string, opts?: { unarchive?: boolean }): Promise<boolean> {
    // With a visibility, the level is part of the same UPDATE that clears the tombstone.
    const r = await this.db.updateTable('Memory')
      .set({
        deletedAt: null, deletedBy: null,
        ...(visibility === undefined ? {} : { visibility, groupId: null, version: sql<number>`"version" + 1`, updatedAt: new Date() }),
        ...(opts?.unarchive ? { archived: false, archivedAt: null, archivedBy: null, archivedRoot: null } : {}),
      })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('deletedAt', 'is not', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  /** What is in this owner's bin, newest first. The one read allowed to see it. */
  async listDeletedMemory(this: PostgresKyselyStorage, ownerGaii: string): Promise<MemoryRecord[]> {
    const rows = await this.db.selectFrom('Memory').selectAll()
      .where('ownerGaii', '=', ownerGaii).where('deletedAt', 'is not', null)
      .orderBy('deletedAt', 'desc').orderBy('key').execute();
    return rows.map(rowToRecord);
  },

  /** The whole bin, across every owner — the operator's read. Names `deletedAt` itself rather than
   *  going through the archive filter, which hides the bin on every branch and must keep doing so. */
  async listAllDeletedMemory(this: PostgresKyselyStorage, opts?: { prefix?: string; ownerPrefix?: string; limit?: number; offset?: number; after?: BinPosition; leaveOutKeys?: MemoryKeysLeftOut }): Promise<{ items: MemoryRecord[]; total: number }> {
    const base = () => {
      let q = withoutKeys(this.db.selectFrom('Memory').where('deletedAt', 'is not', null), opts?.leaveOutKeys);
      if (opts?.ownerPrefix) q = q.where('ownerGaii', 'like', likePrefix(opts.ownerPrefix));
      if (opts?.prefix) q = q.where('key', 'like', likePrefix(opts.prefix));
      return q;
    };
    const counted = await base().select(({ fn }) => fn.countAll<string>().as('n')).executeTakeFirst();
    // One bulk delete stamps one time on every row, so owner and key decide the order inside it, and a
    // reader that pages by offset meets each row once.
    let q = base().selectAll().orderBy('deletedAt', 'desc').orderBy('ownerGaii').orderBy('key');
    const after = opts?.after;
    if (after) q = q.where(sql<boolean>`("deletedAt" < ${new Date(after.deletedAt)} OR ("deletedAt" = ${new Date(after.deletedAt)} AND ("ownerGaii", "key") > (${after.ownerGaii}, ${after.key})))`);
    if (opts?.limit) q = q.limit(opts.limit).offset(opts.offset ?? 0);
    const rows = await q.execute();
    return { items: rows.map(rowToRecord), total: Number(counted?.n ?? 0) };
  },

  /** The sweeper's hand: the one call in the memory path that destroys anything. */
  async purgeDeletedMemory(this: PostgresKyselyStorage, cutoffIso: string): Promise<number> {
    return deleteRowsAndVersions(this, q => q.where('deletedAt', 'is not', null).where('deletedAt', '<', new Date(cutoffIso)));
  },

  /**
   * The TTL sweep: every row past its time to live, whoever owns it, in one statement. Until
   * 2026-10-16 no statement on this backend deleted by TTL: reads hid an expired row and the cleanup
   * job listed through a read that had already hidden it, so the row stayed, counted against the key
   * ceiling and the byte budget, and blocked a create-only write to its key (QA audit D4-01, E4-01).
   * A hard delete, as SQLite's delete on read always was: the owner set the expiry when writing.
   */
  async deleteExpiredMemory(this: PostgresKyselyStorage, nowIso: string): Promise<number> {
    return deleteRowsAndVersions(this, q => q.where(expiredRow(new Date(nowIso))));
  },

  async deleteAllMemory(this: PostgresKyselyStorage, ownerGaii: string, writtenUpTo?: string): Promise<number> {
    return deleteRowsAndVersions(this, q => {
      q = q.where('ownerGaii', '=', ownerGaii);
      return writtenUpTo ? q.where('updatedAt', '<=', new Date(writtenUpTo)) : q;
    });
  },

  async deleteMemorySubtree(this: PostgresKyselyStorage, ownerGaii: string, baseKey: string, writtenUpTo?: string): Promise<number> {
    return deleteRowsAndVersions(this, q => {
      q = q.where('ownerGaii', '=', ownerGaii)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .where((eb: any) => eb.or([eb('key', '=', baseKey), eb('key', 'like', likePrefix(baseKey + '.'))]));
      return writtenUpTo ? q.where('updatedAt', '<=', new Date(writtenUpTo)) : q;
    });
  },

  async deleteMemoryByPrefix(this: PostgresKyselyStorage, keyPrefix: string): Promise<number> {
    return deleteRowsAndVersions(this, q => q.where('key', 'like', likePrefix(keyPrefix)));
  },

  async bulkDeleteMemory(this: PostgresKyselyStorage, refs: { ownerGaii: string; key: string; version?: number }[]): Promise<number> {
    let removed = 0;
    for (let i = 0; i < refs.length; i += 500) {
      const chunk = refs.slice(i, i + 500);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      removed += await deleteRowsAndVersions(this, q => q.where((eb: any) =>
        eb.or(chunk.map(x => eb.and([eb('ownerGaii', '=', x.ownerGaii), eb('key', '=', x.key),
          ...(x.version === undefined ? [] : [eb('version', '=', x.version)])])))));
    }
    return removed;
  },

  // deleteMemory's soft delete for many (ownerGaii, key) rows: each goes to the bin (deletedAt,
  // deletedBy) and stays restorable until the sweeper's grace ends. Chunked like bulkDeleteMemory.
  async bulkBinMemory(this: PostgresKyselyStorage, refs: { ownerGaii: string; key: string }[], deletedBy?: string): Promise<number> {
    if (refs.length === 0) return 0;
    const at = new Date();
    let binned = 0;
    for (let i = 0; i < refs.length; i += 500) {
      const chunk = refs.slice(i, i + 500);
      const r = await this.db.updateTable('Memory')
        .set({ deletedAt: at, deletedBy: deletedBy ?? null })
        .where('deletedAt', 'is', null)
        .where(eb => eb.or(chunk.map(x => eb.and([eb('ownerGaii', '=', x.ownerGaii), eb('key', '=', x.key)])))).executeTakeFirst();
      binned += Number(r.numUpdatedRows ?? 0);
    }
    return binned;
  },

  // Through applyArchive, which is where the bin is hidden. It used to write `archived = false` by
  // hand and say nothing about `deletedAt`, so this listing returned rows every by-key read answers
  // 404 for — the one bulk read that did not pass through the chokepoint whose own comment says
  // every bulk read does. The SQLite twin had both clauses from the start, so the two backends
  // disagreed and only production was wrong: a crew's pruned revisions kept appearing in its version
  // history, and e2e-agent-crew's "thirteen publishes keep the last ten" counted thirteen.
  async listMemoryKeysByPrefix(this: PostgresKyselyStorage, keyPrefix: string): Promise<{ ownerGaii: string; key: string }[]> {
    const rows = await applyArchive(
      this.db.selectFrom('Memory').select(['ownerGaii', 'key']).where('key', 'like', likePrefix(keyPrefix)),
    ).orderBy('key').orderBy('ownerGaii').execute() as Array<{ ownerGaii: string; key: string }>;
    return rows.map(r => ({ ownerGaii: r.ownerGaii, key: r.key }));
  },

  async listMemory(this: PostgresKyselyStorage, ownerGaii: string, opts?: ListOpts): Promise<MemoryRecord[]> {
    const rows = await applyList(this.db.selectFrom('Memory').selectAll().where('ownerGaii', '=', ownerGaii), opts).execute();
    return rows.filter(isVisible).map(rowToRecord);
  },

  async listMemoryMeta(this: PostgresKyselyStorage, ownerGaii: string, opts?: ListOpts): Promise<MemoryMetaRow[]> {
    const rows = await applyList(this.db.selectFrom('Memory').select(META_COLS).where('ownerGaii', '=', ownerGaii), opts).execute();
    return rows.filter(isLive).map(rowToMeta);
  },

  async listMemoryForOwners(this: PostgresKyselyStorage, ownerGaiis: string[], opts?: ListOpts): Promise<MemoryRecord[]> {
    if (ownerGaiis.length === 0) return [];
    const rows = await applyList(this.db.selectFrom('Memory').selectAll().where('ownerGaii', 'in', ownerGaiis), opts).execute();
    return rows.filter(isVisible).map(rowToRecord);
  },

  async listMemoryMetaForOwners(this: PostgresKyselyStorage, ownerGaiis: string[], opts?: ListOpts): Promise<MemoryMetaRow[]> {
    if (ownerGaiis.length === 0) return [];
    const rows = await applyList(this.db.selectFrom('Memory').select(META_COLS).where('ownerGaii', 'in', ownerGaiis), opts).execute();
    return rows.filter(isLive).map(rowToMeta);
  },

  async countMemory(this: PostgresKyselyStorage, ownerGaiis: string[], opts?: CountOpts): Promise<number> {
    if (ownerGaiis.length === 0) return 0;
    // One owner holds a key once (the unique (ownerGaii, key) index), so its count is count(*), which
    // needs no sort; count(distinct) sorted every key (85 ms at 17 782 keys, 2026-11-09).
    const counted = ownerGaiis.length === 1 ? sql<number>`count(*)` : sql<number>`count(distinct "key")`;
    let q = this.db.selectFrom('Memory').select(counted.as('n')).where('ownerGaii', 'in', ownerGaiis);
    if (opts?.prefix) q = q.where('key', 'like', likePrefix(opts.prefix));
    for (const p of opts?.excludePrefixes ?? []) q = q.where('key', 'not like', likePrefix(p));
    if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
    q = applyArchive(q, opts?.archived);
    if (opts?.excludeExpired) q = liveSql(q, new Date());
    const r = await q.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async countMemoryWithOrigins(this: PostgresKyselyStorage): Promise<number> {
    const r = await applyArchive(
      this.db.selectFrom('Memory').select(sql<number>`count(*)`.as('n'))
        .where('allowedOrigins', 'is not', null)
        .where(sql`cardinality("allowedOrigins")`, '>', 0),
    ).executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async sumMemoryBytes(this: PostgresKyselyStorage, ownerGaii: string): Promise<number> {
    // SUM("byteSize") of the owner's rows not archived, as the triggers of migration 0125 keep it on
    // every change; this summed every row of the owner on every memory write (item C3).
    // getMemoryTotals is optional on the Storage interface and always present on this provider.
    return (await this.getMemoryTotals!(ownerGaii)).bytes;
  },

  /** The kept totals: the sum of the owner's delta rows in "MemoryTotals" (migration 0125). */
  async getMemoryTotals(this: PostgresKyselyStorage, ownerGaii: string): Promise<MemoryTotals> {
    const r = await this.db.selectFrom('MemoryTotals')
      .select([sql<string>`coalesce(sum("keys"), 0)`.as('k'), sql<string>`coalesce(sum("bytes"), 0)`.as('b')])
      .where('ownerGaii', '=', ownerGaii).executeTakeFirst();
    return { keys: Number(r?.k ?? 0), bytes: Number(r?.b ?? 0) };
  },

  /**
   * Fold each owner's delta rows into one, and drop an owner whose rows sum to zero. One statement:
   * the DELETE takes the rows its snapshot sees and the INSERT puts back their sum, so a row another
   * writer appends meanwhile is neither deleted nor counted twice, and no total changes.
   */
  async compactMemoryTotals(this: PostgresKyselyStorage): Promise<number> {
    const r = await sql`
      WITH folded AS (
        DELETE FROM "MemoryTotals" WHERE "ownerGaii" IN (
          SELECT "ownerGaii" FROM "MemoryTotals" GROUP BY "ownerGaii"
          HAVING count(*) > 1 OR (sum("keys") = 0 AND sum("bytes") = 0)
        ) RETURNING "ownerGaii", "keys", "bytes"
      ), kept AS (
        INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
        SELECT "ownerGaii", sum("keys"), sum("bytes") FROM folded GROUP BY "ownerGaii"
        HAVING sum("keys") <> 0 OR sum("bytes") <> 0
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM folded) - (SELECT count(*) FROM kept) AS removed
    `.execute(this.db);
    return Number((r.rows[0] as { removed?: string | number } | undefined)?.removed ?? 0);
  },

  async sumMemoryBytesForOwners(this: PostgresKyselyStorage, ownerGaiis: string[]): Promise<number> {
    if (ownerGaiis.length === 0) return 0;
    const r = await this.db.selectFrom('Memory').select(sql<number>`coalesce(sum("byteSize"),0)`.as('b')).where('ownerGaii', 'in', ownerGaiis).where('archived', '=', false)
      .where(sql<boolean>`NOT ${sql.raw(skillVersionKeySql('"key"', 'LIKE'))}`).executeTakeFirst();
    return Number(r?.b ?? 0);
  },

  async incrementMemoryFlagCount(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<void> {
    await this.db.updateTable('Memory').set({ flagCount: sql`"flagCount" + 1` }).where('ownerGaii', '=', ownerGaii).where('key', '=', key).execute();
  },

  async searchMemory(this: PostgresKyselyStorage, ownerGaii: string, query: string, opts?: { visibility?: string; maxFlags?: number; prefix?: string; archived?: ArchiveFilter; limit?: number }): Promise<MemoryRecord[]> {
    // One owner's searchText: the same word-start match over the same indexed text. A substring match
    // over the blob here gave the MCP tool a second search rule (feature-list audit #52).
    const hits = await this.searchText(query, {
      ownerGaiis: [ownerGaii], keyPrefix: opts?.prefix, visibility: opts?.visibility,
      maxFlags: opts?.maxFlags, archived: opts?.archived, limit: opts?.limit ?? 100,
    });
    return hits.map(h => h.record);
  },

  async searchText(this: PostgresKyselyStorage, query: string, opts?: MemoryTextSearchOpts): Promise<MemoryTextHit[]> {
    // Prefix matching, parity with the SQLite FTS5 `token*` behaviour: tokenise to alphanumerics, lowercase,
    // and OR each token's prefix pattern so "qwopdoc" finds "qwopdocterm". Empty query → no hits.
    const tokens = query.toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!tokens || tokens.length === 0) return [];
    const tsquery = tokens.map(t => `${t}:*`).join(' | ');
    let q = this.db.selectFrom('Memory').selectAll()
      .select(sql<number>`ts_rank("searchTsv", to_tsquery('simple', ${tsquery}))`.as('score'))
      .where(sql<boolean>`"searchTsv" @@ to_tsquery('simple', ${tsquery})`);
    if (opts?.ownerGaiis?.length) q = q.where('ownerGaii', 'in', opts.ownerGaiis);
    if (opts?.keyPrefix) q = q.where('key', 'like', likePrefix(opts.keyPrefix));
    if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
    if (typeof opts?.maxFlags === 'number') q = q.where('flagCount', '<=', opts.maxFlags);
    if (opts?.leaveOutWithheld) q = withoutWithheldOwners(q);
    q = applyArchive(withoutKeys(q, opts?.leaveOutKeys), opts?.archived);
    const rows = await q.orderBy('score', 'desc').limit(opts?.limit ?? 50).execute();
    return rows.filter(isLive).map(r => ({ record: rowToRecord(r), score: Number((r as { score: number }).score) }));
  },

  async listAllMemory(this: PostgresKyselyStorage, opts?: AllOpts): Promise<{ items: MemoryRecord[]; total: number }> {
    // THE WINDOW IS TAKEN IN SQL (QA audit D4-05). This read loaded every matching row, values
    // included, dropped expired rows in JavaScript and then sliced the page, so the cost of a page of
    // 50 grew with the whole table on the production backend while SQLite ran LIMIT/OFFSET. The TTL
    // test is now a WHERE clause (liveSql), so the slice and the total are taken over live rows only,
    // as before, and the total is a COUNT.
    const now = new Date();
    const counted = await applyAll(this.db.selectFrom('Memory').select(sql<string>`count(*)`.as('n')), opts, now).executeTakeFirst();
    const rows = await windowAll(applyAll(this.db.selectFrom('Memory').selectAll(), opts, now), opts).execute();
    return { items: rows.map(rowToRecord), total: Number(counted?.n ?? 0) };
  },

  async listAllMemoryMeta(this: PostgresKyselyStorage, opts?: AllOpts): Promise<{ items: MemoryMetaRow[]; total: number }> {
    // listAllMemory with the META_COLS projection: same filters and windowing, no `value` column
    // ever leaves the database (see memory.repository.ts).
    const now = new Date();
    const counted = await applyAll(this.db.selectFrom('Memory').select(sql<string>`count(*)`.as('n')), opts, now).executeTakeFirst();
    const rows = await windowAll(applyAll(this.db.selectFrom('Memory').select(META_COLS), opts, now), opts).execute();
    return { items: rows.map(rowToMeta), total: Number(counted?.n ?? 0) };
  },

  async listMemoryHistoryOfOwner(this: PostgresKyselyStorage, ownerGaii: string, page: { after?: { key: string; version: number }; limit: number }): Promise<MemoryVersionRecord[]> {
    let q = this.db.selectFrom('MemoryVersion').selectAll().where('ownerGaii', '=', ownerGaii);
    if (page.after) q = q.where(sql<boolean>`("key", "version") > (${page.after.key}, ${page.after.version})`);
    const rows = await q.orderBy('key', 'asc').orderBy('version', 'asc').limit(Math.min(Math.max(page.limit, 1), 1000)).execute();
    return rows.map(r => ({
      ownerGaii: r.ownerGaii, key: r.key, version: r.version, value: r.value,
      actor: r.actor ?? null, event: r.event ?? null,
      recordedAt: (r.recordedAt instanceof Date ? r.recordedAt : new Date(r.recordedAt)).toISOString(),
    }));
  },

  async listMemoryHistory(this: PostgresKyselyStorage, ownerGaii: string, key: string, opts?: { limit?: number }): Promise<MemoryVersionRecord[]> {
    const rows = await this.db.selectFrom('MemoryVersion').selectAll().where('ownerGaii', '=', ownerGaii).where('key', '=', key)
      .orderBy('version', 'desc').limit(opts?.limit ?? 200).execute();
    return rows.map(r => ({
      ownerGaii: r.ownerGaii, key: r.key, version: r.version, value: r.value,
      actor: r.actor ?? null, event: r.event ?? null,
      recordedAt: (r.recordedAt instanceof Date ? r.recordedAt : new Date(r.recordedAt)).toISOString(),
    }));
  },

  async pruneMemoryHistory(this: PostgresKyselyStorage, ownerGaii: string, key: string, keep: number): Promise<number> {
    const cut = await this.db.selectFrom('MemoryVersion').select('version')
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key)
      .orderBy('version', 'desc').offset(Math.max(0, keep)).limit(1).executeTakeFirst();
    if (!cut) return 0;
    const r = await this.db.deleteFrom('MemoryVersion')
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('version', '<=', cut.version)
      .executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  async listVersionKeysWithoutRecord(this: PostgresKyselyStorage, page: VersionKeyPage): Promise<VersionKeysWithoutRecord> {
    return versionKeysWithoutRecord(this.db, page);
  },

  async deleteVersionsWithoutRecord(this: PostgresKyselyStorage, keys: VersionKey[]): Promise<number> {
    return deleteVersionsWithoutRecord(this.db, keys);
  },

  async archiveMemoryByKey(this: PostgresKyselyStorage, keyOrPrefix: string, opts: { archivedRoot: string; archivedBy: string; archivedAt: string; match?: 'exact' | 'prefix' | 'subtree' }): Promise<number> {
    let q = this.db.updateTable('Memory').set({ archived: true, archivedRoot: opts.archivedRoot, archivedBy: opts.archivedBy, archivedAt: new Date(opts.archivedAt) }).where('archived', '=', false);
    if (opts.match === 'prefix') q = q.where('key', 'like', likePrefix(keyOrPrefix));
    else if (opts.match === 'subtree') q = q.where(eb => eb.or([eb('key', '=', keyOrPrefix), eb('key', 'like', likePrefix(keyOrPrefix + '.'))]));
    else q = q.where('key', '=', keyOrPrefix);
    const r = await q.executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },

  async unarchiveMemoryByRoot(this: PostgresKyselyStorage, archivedRoot: string): Promise<number> {
    const r = await this.db.updateTable('Memory').set({ archived: false, archivedRoot: null, archivedBy: null, archivedAt: null }).where('archivedRoot', '=', archivedRoot).where('archived', '=', true).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },

  async unarchiveMemoryByKey(this: PostgresKyselyStorage, keyOrPrefix: string, opts?: { match?: 'exact' | 'prefix' | 'subtree' }): Promise<number> {
    const match = opts?.match ?? 'subtree';   // default subtree, matching the SQLite repo
    let q = this.db.updateTable('Memory').set({ archived: false, archivedRoot: null, archivedBy: null, archivedAt: null }).where('archived', '=', true);
    if (match === 'exact') q = q.where('key', '=', keyOrPrefix);
    else if (match === 'prefix') q = q.where('key', 'like', likePrefix(keyOrPrefix));
    else q = q.where(eb => eb.or([eb('key', '=', keyOrPrefix), eb('key', 'like', likePrefix(keyOrPrefix + '.'))]));
    const r = await q.executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },

  // THE ONE METHOD WHOSE RETURN TYPE CONTRADICTED THE INTERFACE. memory.repository.ts declares
  // `Promise<{ active, archived }>` and this returned `Promise<number>`, so on the production
  // backend services/structure/overview.ts read `.archived` off a number and got `undefined` — no
  // throw, so its try/catch never fired — and the `active` half did not exist there at all. Review
  // item 5.1, 2026-09-06. FILTER is the Postgres spelling of the CASE sum the SQLite repo uses.
  async countArchivedByKeyPrefix(this: PostgresKyselyStorage, keyPrefix: string): Promise<{ active: number; archived: number }> {
    const r = await this.db.selectFrom('Memory')
      .select([
        sql<number>`count(*) FILTER (WHERE archived = false)`.as('active'),
        sql<number>`count(*) FILTER (WHERE archived = true)`.as('archived'),
      ])
      .where('key', 'like', likePrefix(keyPrefix))
      .executeTakeFirst();
    return { active: Number(r?.active ?? 0), archived: Number(r?.archived ?? 0) };
  },

  // Three columns, never the value: an overview counts thousands of workspace records with this.
  // applyAll gives the filters every cross-owner read has (the bin, archived, TTL, `.version.N`).
  async listKeyActivity(this: PostgresKyselyStorage, prefix: string, sinceIso: string, limit: number): Promise<KeyActivityRow[]> {
    const q = applyAll(
      this.db.selectFrom('Memory').select(['key', 'ownerGaii', 'updatedAt']).where('updatedAt', '>=', new Date(sinceIso)),
      { prefix, excludeVersionRows: true },
      new Date(),
    );
    const rows = await q.orderBy('updatedAt', 'desc').orderBy('key').orderBy('ownerGaii')
      .limit(clampKeyActivityLimit(limit)).execute() as Array<{ key: string; ownerGaii: string; updatedAt: Date | string }>;
    return rows.map(r => ({
      key: r.key,
      ownerGaii: r.ownerGaii,
      updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : new Date(r.updatedAt).toISOString(),
    }));
  },
};
