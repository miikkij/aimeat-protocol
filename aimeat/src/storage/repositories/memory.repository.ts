/**
 * @file src/storage/repositories/memory.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic storage contract for the memory subsystem — set/get/list/delete/count,
 *   optimistic-locked updates, per-owner and cross-owner substring search, native ranked full-text
 *   search (the Tier-1 librarian primitive), flag counting, admin-wide listing, and version-history
 *   for trackable keys. Implemented per storage backend (SQLite FTS5 / MongoDB $text / Postgres).
 *
 * @structure
 *   - MemoryVersionRecord / MemoryTextHit / MemoryTextSearchOpts: supporting types for history + FTS
 *   - MemoryRepository: the interface (setMemory, getMemory, listMemory, countMemory, searchMemory)
 *   - searchText(query, opts): indexed, best-first cross-owner full-text retrieval
 *   - listMemoryVersions/listAllMemory: trackable-key history and admin-wide enumeration
 *
 * @version-history
 *   2026-12-30 — MemoryKeysLeftOut: searchText, listAllMemoryMeta and listAllDeletedMemory leave out one
 *     owner's records under a key prefix (the operator's memory browser, services/kyc/staff-view.ts).
 *   2026-12-27 — MemoryListOpts: a listing without a page has an order too, by key and then owner.
 *   2026-12-27 — The flag count of a deleted record follows its key while it is in the bin (security review portion 72/73, 72-3).
 *   2026-12-27 — searchText and listAllMemory take leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-26 — setMemory states what a write that names no flag count or no origins keeps (security review portion 72, C2).
 *   2026-12-26 — skillVersionBytes, and the byte sums leave the kept skill versions out (Jouni, 2026-12-26).
 *   2026-12-26 — holdMemoryAtVersions: many rows held at the versions that were read, for a publish that
 *     decides on several records and writes them together (security review portion 65, coherence C1).
 *   2026-12-26 — listVersionKeysWithoutRecord and deleteVersionsWithoutRecord, for the versions final deletes left (portion 59, D6).
 *   2026-12-26 — archivedMemoryBytes, and the byte sums leave archived rows out on both providers (Jouni, 2026-12-26).
 *   2026-12-26 — bulkDeleteMemory: a pair may name the version that was read, and a row written since then
 *     stays (security review portion 77).
 *   2026-12-25 — Security review portion 59: a hard delete and the expiry take the kept versions with the
 *     row, a create over a deleted or expired record starts a history of its own, restoreMemory takes
 *     `unarchive`, listAllMemory, listAllMemoryMeta and listAllDeletedMemory take `after`, and the bin has one order.
 *   2026-12-22 — binnedMemoryBytes and memoryTotalsOver, for the quota (services/quota/quota.ts, services/quota/over-quota.ts).
 *   2026-12-21 — deleteAllMemory and deleteMemorySubtree take writtenUpTo: only the rows last written
 *     at or before that time (the erasure's sweep after the commit spares the name's next holder).
 *   2026-12-17 — deleteMemoryIfVersion: the delete that the record-cas read decided, bound to the version
 *     it read, so a write landed meanwhile is not removed (security review portion 24, F-055e57a776).
 *   2026-12-13 — listMemoryHistoryOfOwner: one namespace's kept prior versions by pages, for the data export.
 *   2026-11-09 — pruneMemoryHistory; purgeDeletedMemory also deletes the purged keys' archived versions.
 *   2026-11-04 — The 14 memory methods that were optional are required: both providers implement
 *     them, and a missing CAS method no longer turns a conditional write into a blind one (codebase
 *     analysis 2026-11-03, item D-e).
 *   2026-11-04 — getMemoryTotals and compactMemoryTotals: the kept per-principal key count and byte
 *     total (codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — MemoryListOpts: the four keyspace listings take `limit` and a key cursor, applied in
 *     SQL on both providers (codebase analysis 2026-11-03, item C1).
 *   2026-10-31 — listKeyActivity: key, owner and updatedAt of the records under a key prefix changed
 *     since a time, newest first, without the value (the overview's activity counts).
 *   2026-10-31 — restoreMemory takes an optional visibility, stored in the same UPDATE that clears the
 *     tombstone (secaudit 2026-10-31 inv-24).
 *   2026-10-25 — countMemory takes excludePrefixes, keys left out of the count (secaudit2026oct22).
 *   2026-10-19 — getMemoryForOwners: one key under many owners in one read (agent avatars on a list).
 *   2026-10-16 — deleteExpiredMemory, the TTL sweep (QA audit D4-01, E4-01). A prefix in every filter
 *     is a literal, case-sensitive string on both backends (QA audit D4-07).
 *   2026-10-15 — searchText states the one match rule for both backends; searchMemory is one owner's searchText (feature-list audit #52).
 *   v1.3.0 — 2026-10-12 — bulkBinMemory: the batched workspace record delete puts rows in the bin.
 *   v1.2.0 — 2026-09-08 — countMemoryWithOrigins: how many records carry a CORS list of their own,
 *     for the operator's CORS page.
 *   v1.1.0 — 2026-08-17 — listAllMemoryMeta: the cross-owner enumeration gains the same value-free
 *     META projection listMemoryMeta has, so scheduled scans stop loading values they discard.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { ArchiveFilter, MemoryRecord } from '../interface.js';

/** One archived prior version of a TRACKABLE memory key — appended to the history table when the key
 *  is overwritten, so memory keeps only the latest version while history is queried on demand. */
export interface MemoryVersionRecord {
  ownerGaii: string;
  key: string;
  version: number;
  value: unknown;
  /** Who/what caused the change that retired this version (optional, set by the writer). */
  actor?: string | null;
  /** A short label for the change (e.g. a structure-diff summary), optional. */
  event?: string | null;
  /** ISO timestamp this version was archived (the retired version's updatedAt). */
  recordedAt: string;
}

/** Lightweight memory row WITHOUT the (potentially large) `value` — key + metadata + the stored
 *  per-row `byteSize`. Backs the profile Memory tab's `?include=meta` listing so opening a keyspace of
 *  thousands of keys never loads or serialises a single value: the DB projects these columns only. */
export interface MemoryMetaRow {
  key: string;
  ownerGaii: string;
  visibility: MemoryRecord['visibility'];
  tags: string[];
  version: number;
  flagCount: number;
  /** Byte size of the value (the stored per-row byteSize; 0 for legacy rows not yet rewritten). */
  byteSize: number;
  /** TTL in hours when the record carries one — lets the TTL sweeper run without values. */
  ttlHours?: number | null;
  createdAt: string;
  updatedAt: string;
  /**
   * WHO CAN ACTUALLY READ THIS, and where the value came from. `visibility` alone does not answer the
   * first question: `group` and `workspace` name an audience the record carries but the word does not,
   * and a per-key origin list narrows every one of the six further. A listing that shows the word and
   * not the audience says "someone" where the record says who, which is the one thing an operator
   * looking at somebody else's knowledge has to be able to see.
   *
   * All four are scalars or short arrays already on the row, so the projection stays value-free and
   * the cost is the same JSON.parse `tags` has always paid.
   */
  groupId?: string | null;
  workspaceRef?: string | null;
  allowedOrigins?: string[] | null;
  /** Absent means UNSTATED, never "a person wrote it" — the distinction the record itself insists on. */
  aiProvenanceId?: string | null;
  /** Kept and out of every default read. Not the same as deleted, which these projections never return. */
  archived?: boolean;
}

/**
 * The filters of a keyspace listing ({@link MemoryRepository.listMemory} and its three siblings), and
 * the page. Every listing is ordered by key and then owner in byte order on both providers (PostgreSQL
 * `COLLATE "C"`, SQLite BINARY), so a list a person reads keeps its order when a row is written again.
 * Without `limit` and `after` it returns every match. With either, the page is taken in SQL: live rows
 * only, the tag and flag filters applied before the LIMIT, so it counts only rows the caller keeps.
 */
export interface MemoryListOpts {
  prefix?: string;
  visibility?: string;
  tags?: string[];
  maxFlags?: number;
  archived?: ArchiveFilter;
  /** At most this many rows. */
  limit?: number;
  /** Key cursor: only keys after this one in byte order (the last key of the previous page). */
  after?: string;
  /** With `after`, on a many-owner listing: the last owner of the previous page, for the rows of the same key. */
  afterOwner?: string;
}

/**
 * One principal's memory as the write ceilings count it, kept by the database in the statement that
 * changes a row (codebase analysis 2026-11-03, item C3), so a write no longer sums every row of the
 * writer. `keys` is what `countMemory([owner], { excludePrefixes: MEMORY_COUNT_EXCLUDED_PREFIXES })`
 * answers; `bytes` is what {@link MemoryRepository.sumMemoryBytes} answers on the same provider.
 */
export interface MemoryTotals {
  keys: number;
  bytes: number;
}

/** A single ranked full-text hit from {@link MemoryRepository.searchText}. */
export interface MemoryTextHit {
  record: MemoryRecord;
  /** Relevance score, backend-normalized so HIGHER is always better (best-first order). */
  score: number;
}

/**
 * Records a cross-owner read leaves out in the database: those of one owner under a key prefix, but not
 * the ones under a prefix in `except`. The limit, the total and the page then count only what is shown.
 */
export interface MemoryKeysLeftOut {
  ownerGaii: string;
  prefix: string;
  except?: readonly string[];
}

/** Options for {@link MemoryRepository.searchText} — the Tier-1 librarian retrieval primitive. */
export interface MemoryTextSearchOpts {
  /** Restrict to memory owned by any of these GAIIs/GHIIs (OR). Omit to search every owner. */
  ownerGaiis?: string[];
  /** Restrict to keys beginning with this prefix (e.g. `organism.{id}.`). */
  keyPrefix?: string;
  /** Restrict to a single visibility value. */
  visibility?: string;
  /** Drop records whose flagCount exceeds this. */
  maxFlags?: number;
  /** Max hits to return (default 50). */
  limit?: number;
  /** Archived-row handling. Default `exclude` (live FTS index only) → archived content never leaks into
   *  a normal librarian search; `only` searches the archive index; `include` searches both. */
  archived?: ArchiveFilter;
  /** Leave out the records of closed accounts (storage/withheld-state.ts), so a public search's `limit` counts only what it shows. */
  leaveOutWithheld?: boolean;
  leaveOutKeys?: MemoryKeysLeftOut;
}

/** A place in the (key, owner) order of the cross-owner listings: the last row of the page before. */
export interface MemoryPosition {
  key: string;
  ownerGaii: string;
}

/** The key of a record or of its kept versions: who holds it, and its name. */
export type VersionKey = Pick<MemoryVersionRecord, 'ownerGaii' | 'key'>;

/** One page of {@link MemoryRepository.listVersionKeysWithoutRecord}: at most `limit` keys are read. */
export interface VersionKeyPage {
  after?: VersionKey;
  limit: number;
}

export interface VersionKeysWithoutRecord {
  /** The keys read that have versions and no record. */
  keys: VersionKey[];
  /** The last key read, the next page's `after`; null at the end. */
  next: VersionKey | null;
}

/** A place in the order of the bin: the last row of the page before, or a time with an empty owner and key for every row deleted up to it. */
export interface BinPosition extends MemoryPosition {
  deletedAt: string;
}

/**
 * EVERY METHOD HERE THAT REMOVES A ROW FOR GOOD takes the kept earlier versions of that key with it, in
 * the same transaction: bulkDeleteMemory, deleteMemorySubtree, deleteMemoryByPrefix, deleteAllMemory,
 * deleteExpiredMemory and purgeDeletedMemory. deleteMemory and bulkBinMemory remove nothing: a record in
 * the bin keeps its versions, and restoreMemory brings both back.
 */
export interface MemoryRepository {
  /**
   * Write a record. Over a stored one the answer's `version` is one more than the version the write
   * replaced, so two writers never answer the same one. Over a record in the bin it goes on from that
   * version and the record is live and not archived; over an expired record it is a new record.
   *
   * THE FLAG COUNT AND THE CORS ORIGINS BELONG TO THE KEY. A record without `flagCount`, or without the
   * property `allowedOrigins`, keeps the ones stored at the moment of the write; a number sets the count,
   * and `allowedOrigins` present as undefined clears the list. Over a record in the bin the count goes on
   * from the deleted record and the origins start empty: a deletion takes back what the holder set, and
   * other people's reports on the key are not the holder's to clear. When the deleted record has left the
   * bin, the count starts at 0. setMemoryIfVersion and bulkSetMemory follow the same rule.
   */
  setMemory(record: MemoryRecord): Promise<MemoryRecord>;
  /** Atomically update memory only if the current version matches expectedVersion. Returns null on conflict. */
  setMemoryIfVersion(record: MemoryRecord, expectedVersion: number): Promise<MemoryRecord | null>;
  /**
   * Atomically INSERT a record only if the key does not exist yet. Returns null when another writer
   * created it first, so the caller can re-read and merge instead of clobbering.
   *
   * The companion to setMemoryIfVersion, which can only UPDATE. Together they close the read-merge-write
   * loop that PATCH /v1/memory/:key runs: CAS covers every write after the first, and this covers the
   * first, where there is no version to compare against. Without it the create is last-write-wins and
   * two agents starting the same shared record at the same moment lose one of their subtrees.
   *
   * A record in the bin and an expired one are absent. The create removes either one with its kept
   * versions, because the new record begins at the version it names and its history is its own. A
   * writer that wants the old history restores the record first and writes over it. A record without
   * `flagCount` takes the count of the deleted one that lay in the bin, as in setMemory.
   */
  createMemoryIfAbsent(record: MemoryRecord): Promise<MemoryRecord | null>;
  getMemory(ownerGaii: string, key: string): Promise<MemoryRecord | null>;
  /**
   * getMemory without the value: the same row (live, not in the bin, archived or not) as a
   * MemoryMetaRow, or null where getMemory answers null. For a reader that needs a record's
   * metadata only, such as its allowedOrigins for a CORS answer (middleware/cors.ts), so a large
   * value is never loaded for it (codebase analysis 2026-11-03, item C2).
   */
  getMemoryMeta(ownerGaii: string, key: string): Promise<MemoryMetaRow | null>;
  /**
   * BULK PRIMITIVE — read MANY keys under ONE owner in a single `key IN (…)` query (data-access
   * redesign, Phase 1). Backs the batched existing-row lookup a bulk write does, replacing one
   * getMemory per entry (an N-entry import was N serial round-trips just to check existence). Returns
   * only the keys that exist (live, non-expired); order is not guaranteed — the caller indexes by key.
   */
  getMemoryByKeys(ownerGaii: string, keys: string[]): Promise<MemoryRecord[]>;
  /**
   * BULK PRIMITIVE — read MANY keys ACROSS ALL owners in one `key IN (…)` query (Phase 2). Unlike
   * {@link getMemoryByKeys} (single owner), this fetches every live row whose key is in the set no matter
   * which owner holds it — for a fixed, caller-known key list whose owners are NOT known up front (e.g.
   * the `…meta.manifest` key of each workspace in an organism: one owner per workspace, but a different
   * member may own each). Collapses a per-key `listAllMemory` probe loop (the discovery list's
   * per-workspace canReadWs manifest scan) into ONE query. Returns only existing (live, non-expired) rows;
   * order is not guaranteed and a key forked across owners may return more than one row (the caller
   * dedupes, e.g. by freshest).
   */
  getMemoryByKeysAnyOwner(keys: string[]): Promise<MemoryRecord[]>;
  /**
   * BULK PRIMITIVE — read ONE key under MANY owners in a single `ownerGaii IN (…)` query. Backs a
   * per-principal record a listing shows on every row (an agent's `agent.avatar`), so a list of N
   * agents is one read instead of N point reads. Live rows only; order is not guaranteed — the caller
   * indexes by ownerGaii.
   */
  getMemoryForOwners(ownerGaiis: string[], key: string): Promise<MemoryRecord[]>;
  /**
   * BULK PRIMITIVE — upsert MANY rows as ONE unit (Phase 1). Same per-row semantics as
   * {@link setMemory} (version bump, trackable-history archive, byteSize), but committed together
   * (SQLite: one transaction) so a bulk import pays one commit instead of N.
   */
  bulkSetMemory(records: MemoryRecord[]): Promise<MemoryRecord[]>;
  /**
   * BULK PRIMITIVE — delete a record's whole family (`baseKey` itself plus its `baseKey.*` children:
   * `.draft` / `.latest` / `.version.N`) under one owner in ONE statement (Phase 1), WITHOUT matching a
   * sibling `baseKeyX`. Replaces the per-key gated deletes a record teardown does today (a 550-record
   * CADENCE delete was thousands of round-trips). Returns the number of rows removed. With `writtenUpTo`
   * (an ISO time), only the rows whose updatedAt is at or before it.
   */
  deleteMemorySubtree(ownerGaii: string, baseKey: string, writtenUpTo?: string): Promise<number>;
  /**
   * BULK PRIMITIVE — delete EVERY memory row whose key begins with `keyPrefix`, across ALL owners, in
   * ONE statement (Phase 2). Backs the whole-workspace / whole-organism wipe (organism.{id}.[w.{ws}.]*),
   * replacing its per-key deleteMemory loop over thousands of rows. Deletes active AND archived rows —
   * a wipe removes the container entirely. Pass a prefix ending at a key boundary (e.g. `organism.{id}.`)
   * so a sibling id can't be caught. Returns the number of rows removed.
   */
  deleteMemoryByPrefix(keyPrefix: string): Promise<number>;
  /**
   * BULK PRIMITIVE — delete MANY rows addressed by explicit (ownerGaii, key) pairs in ONE unit (Phase 2:
   * SQLite = one transaction; Prisma = chunked deleteMany). Backs the batched record-family delete
   * (a caller-authorized set of rows collected across records that may span owner identities). Returns
   * the number of rows removed. A pair with a `version` removes the row only while it is at that
   * version, live or in the bin, so a write made after the caller's read is never removed with it.
   */
  bulkDeleteMemory(refs: { ownerGaii: string; key: string; version?: number }[]): Promise<number>;
  /**
   * BULK PRIMITIVE — put MANY rows addressed by (ownerGaii, key) into the deleted-memory bin in ONE unit:
   * the per-row semantics of {@link deleteMemory} (deletedAt and deletedBy set, a row already in the bin
   * left alone), so each key is restorable with restoreMemory until the sweeper's grace period ends.
   * Backs the batched workspace record delete (POST /v1/organisms/:id/workspace/records/delete).
   * Returns the number of rows binned.
   */
  bulkBinMemory(refs: { ownerGaii: string; key: string }[], deletedBy?: string): Promise<number>;
  /**
   * BULK PRIMITIVE — enumerate the (ownerGaii, key) ADDRESSES of every row under a key prefix, across ALL
   * owners, WITHOUT loading any value (Phase 2). Backs the batched record delete: it needs only the
   * addresses to filter (same-owner + role) and delete, so a value-loading `listAllMemory` scan per
   * record was pure waste (the value bytes dominated the delete cost). Cheap even over a whole namespace.
   */
  listMemoryKeysByPrefix(keyPrefix: string): Promise<{ ownerGaii: string; key: string }[]>;
  listMemory(ownerGaii: string, opts?: MemoryListOpts): Promise<MemoryRecord[]>;
  /**
   * List one owner's memory as lightweight META rows — key + metadata + stored `byteSize`, with the
   * `value` NEVER loaded or transferred (the DB projects only the metadata columns). Backs
   * `GET /v1/memory?include=meta`: the profile Memory tab lists thousands of keys + their sizes without
   * paying to deserialise + re-serialise every value (the old meta path loaded all values just to omit
   * them from the response and sum bytes in JS). Same filters as {@link listMemory}.
   */
  listMemoryMeta(ownerGaii: string, opts?: MemoryListOpts): Promise<MemoryMetaRow[]>;
  /**
   * List memory across MANY owner identities in ONE query (ownerGaii IN …) — the owner-scope union in
   * a single round-trip instead of one {@link listMemory} per identity (an owner with ~100 agents was
   * ~65 serial reads). Rows may contain the same key under several identities; the caller
   * (services/owner-scope/memory.ts) dedups GHII-first. `*Meta` is the value-free variant for ?include=meta.
   */
  listMemoryForOwners(ownerGaiis: string[], opts?: MemoryListOpts): Promise<MemoryRecord[]>;
  listMemoryMetaForOwners(ownerGaiis: string[], opts?: MemoryListOpts): Promise<MemoryMetaRow[]>;
  /**
   * Count DISTINCT memory keys across the given owner identities (GHII + agents + GEAIs) — cheap
   * (no values loaded/transferred), mirroring listOwnerScopeMemory's key-dedup. For stat displays
   * (e.g. "N Muistit") that need only the number, not the records.
   */
  /** `excludeExpired` leaves out a key whose time to live has passed but which no sweep has removed
   *  yet, as the lists do; without it the count is the stat-display approximation it always was. */
  countMemory(ownerGaiis: string[], opts?: { prefix?: string; visibility?: string; archived?: ArchiveFilter; excludePrefixes?: string[]; excludeExpired?: boolean }): Promise<number>;
  /**
   * Count the active memory records, across every owner, that carry a CORS list of their own
   * (allowedOrigins set and non-empty). One number for the operator's CORS page; nothing is loaded.
   */
  countMemoryWithOrigins(): Promise<number>;
  /**
   * Sum the byte size of ONE owner's memory VALUES, computed DB-side (no values loaded/
   * transferred): every row not archived, a row in the bin included, the kept versions of published
   * skills left out (../memory-totals.ts). Backs the memory total-size quota (§8.2). Cheap and O(1)-ish via a stored
   * per-row `byteSize`, unlike loading every record and re-serialising its value on each write —
   * that load-all was O(N) per write / O(N²) per bulk import.
   */
  sumMemoryBytes(ownerGaii: string): Promise<number>;
  /**
   * One principal's memory as the write ceilings count it ({@link MemoryTotals}), kept by the database
   * in the statement that changes a row (codebase analysis 2026-11-03, item C3), so a write reads one
   * small row set instead of counting and summing every row of the writer.
   */
  getMemoryTotals(ownerGaii: string): Promise<MemoryTotals>;
  /** How many of the bytes {@link getMemoryTotals} counts lie in the bin: a deleted record keeps them there until the purge. */
  binnedMemoryBytes(ownerGaii: string): Promise<number>;
  /**
   * The byte size of one principal's archived records outside the bin, which {@link getMemoryTotals}
   * leaves out. Summed from the rows: only an archive asks it, and only when the operator limits
   * archived memory (services/memory/ceilings.ts).
   */
  archivedMemoryBytes(ownerGaii: string): Promise<number>;
  /**
   * The byte size of the kept versions of one principal's published skills, not archived, the bin
   * included: what {@link getMemoryTotals} leaves out as {@link SKILL_VERSION_KEYS} (../memory-totals.ts).
   * Summed from the rows: a skill publish asks it for its own bound, and a write to such a key.
   */
  skillVersionBytes(ownerGaii: string): Promise<number>;
  /** The principals whose kept total is over `minBytes`, the fullest first, at most `limit`: one grouped read of the kept totals. */
  memoryTotalsOver(minBytes: number, limit: number): Promise<Array<{ ownerGaii: string; bytes: number }>>;
  /**
   * Fold each principal's kept-total rows into one, and drop the principals whose rows sum to zero
   * (PostgreSQL keeps a row per changing statement; SQLite keeps one per principal and answers 0). The
   * memory TTL job runs it. Returns the rows removed.
   */
  compactMemoryTotals(): Promise<number>;
  /**
   * Sum the byte size of memory VALUES across MANY owner identities (GHII + agents + GEAIs) in ONE
   * DB-side aggregate — the owner-scope total-usage figure (profile Home). Replaces calling
   * {@link sumMemoryBytes} once per identity (an owner with ~100 agents = ~100 serial round-trips).
   * Archived rows and the kept versions of published skills are left out there and here.
   */
  sumMemoryBytesForOwners(ownerGaiis: string[]): Promise<number>;
  /**
   * INTO THE BIN, NOT OUT OF THE DATABASE. This node had no delete at all until 2026-09-03, on
   * purpose: a value could be emptied but never removed. That principle cost something real — an
   * agent could write memory through a tool and never clean up after itself — so the delete exists
   * now and keeps the principle by being undoable for `memoryDeleteGraceDays`.
   *
   * Every caller gets the undo for free, which is the point: a delete is a delete wherever it is
   * pressed. A key already in the bin answers false rather than being re-stamped, so deleting twice
   * cannot restart the clock.
   */
  deleteMemory(ownerGaii: string, key: string, deletedBy?: string): Promise<boolean>;
  /**
   * deleteMemory only while the stored version is still `expectedVersion`: the delete a read decided,
   * in one statement, so a write made after the read is never removed with it. False when the record
   * changed, is gone or is already in the bin; the caller reads again and decides again.
   */
  deleteMemoryIfVersion(ownerGaii: string, key: string, expectedVersion: number, deletedBy?: string): Promise<boolean>;
  /**
   * Hold MANY rows, each only while it is still at the version that was read, until the open transaction
   * ends. Answers the rows it holds: they are stored, not in the bin, and nobody else writes them before
   * the commit, so the writes and deletes that follow are decided on what is there. A row that changed, is
   * gone or is in the bin is not in the answer. Called inside `transaction()` only: outside one nothing is
   * held after the call. For one row, setMemoryIfVersion and deleteMemoryIfVersion do it in one step.
   */
  holdMemoryAtVersions(refs: readonly { ownerGaii: string; key: string; version: number }[]): Promise<{ ownerGaii: string; key: string }[]>;
  /** Out of the bin, whole. False when nothing of that key is in it — including after the sweeper
   *  has been past, which is the honest answer to "can I have it back". With `visibility`, the record
   *  comes back at that level in the same UPDATE (version + 1, groupId cleared), so it is never
   *  readable at the level it went in at (services/memory-bin/bin.ts, a closed node's lowering). An
   *  archived record comes back archived; `unarchive` clears that too, for a writer that is about to
   *  store a new value over it. */
  restoreMemory(ownerGaii: string, key: string, visibility?: string, opts?: { unarchive?: boolean }): Promise<boolean>;
  /** What is in this owner's bin, newest first, and by key within one moment. The one read allowed to see it: every other memory
   *  read hides deleted rows, by key and in bulk alike. */
  listDeletedMemory(ownerGaii: string): Promise<MemoryRecord[]>;
  /**
   * THE WHOLE BIN, across every owner — the operator's read, newest first, and by owner and key within
   * one moment (a bulk delete stamps one time on many rows), so an offset meets each row once.
   *
   * A deliberate second method rather than a flag on the bulk reads. Those all funnel through one
   * archive filter that appends `deletedAt IS NULL` on EVERY branch, which is what keeps the bin out
   * of ordinary reads and out of any AI-facing material assembly by construction. Teaching that
   * filter to sometimes show deleted rows would put the whole invariant one boolean away from
   * failing. So this names `deletedAt` explicitly and stands beside {@link listDeletedMemory},
   * {@link restoreMemory} and {@link purgeDeletedMemory}, which already do the same.
   *
   * `after` is the last row of the page before: the next page begins at the row that follows it, also
   * when a row was restored, purged or deleted between the two reads, which an `offset` does not.
   * `total` counts every match, also those before `after`.
   *
   * Gate it on the operator role at the door. A bin holds other people's records.
   */
  listAllDeletedMemory(opts?: { prefix?: string; ownerPrefix?: string; limit?: number; offset?: number; after?: BinPosition; leaveOutKeys?: MemoryKeysLeftOut }): Promise<{ items: MemoryRecord[]; total: number }>;
  /** The sweeper's hand — everything deleted before `cutoffIso` goes for good. The one call in the
   *  memory path that destroys anything, and what makes "delete" mean delete. The archived versions
   *  of each purged key (memory_history) go in the same call, so a deleted record leaves no copy. */
  purgeDeletedMemory(cutoffIso: string): Promise<number>;
  /** Every row of one owner. With `writtenUpTo` (an ISO time), only the rows whose updatedAt is at or
   *  before it: the account erasure's sweep after the commit, which must spare what the name's next holder made. */
  deleteAllMemory(ownerGaii: string, writtenUpTo?: string): Promise<number>;
  incrementMemoryFlagCount(ownerGaii: string, key: string): Promise<void>;
  /** One owner's {@link searchText}, answered as records: the same match rule, kept for the callers
   *  that ask about a single owner. */
  searchMemory(ownerGaii: string, query: string, opts?: { visibility?: string; maxFlags?: number; prefix?: string; archived?: ArchiveFilter; limit?: number }): Promise<MemoryRecord[]>;
  /**
   * Native full-text search over memory (Tier-1 librarian retrieval). Indexed + ranked (SQLite FTS5 /
   * PostgreSQL tsvector), best-first. ONE RULE ON BOTH BACKENDS (storage/search-text.ts): each query
   * word matches a word that begins with it, in the key, the tags and the scalar values to six levels
   * deep; field names are not searched. The cross-owner primitive the librarian fans across organisms with.
   */
  searchText(query: string, opts?: MemoryTextSearchOpts): Promise<MemoryTextHit[]>;
  /**
   * List all memory across all owners with optional filtering and pagination (admin).
   *
   * `excludeVersionRows` drops `.version.N` workspace history rows IN SQL (`key NOT LIKE '%.version.%'`)
   * — the hot workspace read paths (index/overview/REST read/publish) collapse instances to
   * `.latest`/`.draft` and always DISCARD version rows, so loading + JSON.parsing every historic
   * full-copy value was pure waste that grew with publish count. Callers that genuinely consume
   * history (activity feed, object delete, export) must NOT set it.
   */
  /**
   * Admin-wide enumeration.
   *
   * `excludeOwnerPrefix` filters IN SQL, which matters for windowed reads: a caller that fetches
   * N rows and drops unwanted ones afterwards gets whatever survives — nothing at all once the
   * unwanted rows fill the whole window. The public activity feed (`system@…`) does exactly that
   * on a busy node, which is what emptied the landing ticker.
   *
   * ORDER AND DEFAULT ARE THE SAME ON EVERY BACKEND, as of 2026-09-06. Key order unless
   * `newestFirst` is set, which orders by updatedAt DESC; and an omitted `limit` means everything,
   * with no implicit ceiling. Until then SQLite always sorted by updatedAt and capped at 50 while
   * Postgres sorted by key and returned all, so the same call answered differently depending on
   * which backend ran it — and this comment said so instead of the code fixing it. Review item 5.5.
   *
   * Set `newestFirst` whenever `limit` is used and recency is what you meant: a window over key
   * order is an alphabetical slice, which is rarely what a "most recent N" caller wants.
   *
   * To read everything in pages, pass `after`, the last row of the page before: it stays true while
   * other writers insert and delete, which an `offset` does not. In key order only (not with
   * `newestFirst`). `total` counts every match, also those before `after`.
   *
   * `leaveOutWithheld` leaves out the records of closed accounts (storage/withheld-state.ts), for a public
   * list: the limit and the total then count only what the list shows.
   */
  listAllMemory(opts?: { prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; limit?: number; offset?: number; archived?: ArchiveFilter; excludeVersionRows?: boolean; newestFirst?: boolean; after?: MemoryPosition; leaveOutWithheld?: boolean }): Promise<{ items: MemoryRecord[]; total: number }>;
  /**
   * {@link listAllMemory} as value-free META rows — same filters and windowing, but the DB projects
   * only the metadata columns (see {@link listMemoryMeta}). For cross-owner scans that decide FROM
   * key + timestamps which few records to actually read: the living-pulse due-scan walked 10,000
   * full `organism.*` values per tick when all it needed was keys, updatedAt, and a handful of
   * config records it then fetches with getMemory.
   */
  listAllMemoryMeta(opts?: { prefix?: string; ownerPrefix?: string; excludeOwnerPrefix?: string; visibility?: string; limit?: number; offset?: number; archived?: ArchiveFilter; excludeVersionRows?: boolean; newestFirst?: boolean; after?: MemoryPosition; leaveOutWithheld?: boolean; leaveOutKeys?: MemoryKeysLeftOut }): Promise<{ items: MemoryMetaRow[]; total: number }>;
  /**
   * List archived prior versions of a TRACKABLE memory key, newest version first. Only keys marked
   * `trackable` accumulate history (the latest value always lives in `getMemory`). Empty for keys that
   * were never trackable or never overwritten. Backs the organism structure timeline (Osa D).
   */
  listMemoryHistory(ownerGaii: string, key: string, opts?: { limit?: number }): Promise<MemoryVersionRecord[]>;
  /**
   * Every kept prior version of every key of one namespace, by (key, version) pages strictly after
   * `after`: what the account cascade deletes, read for the account's data export.
   */
  listMemoryHistoryOfOwner(ownerGaii: string, page: { after?: { key: string; version: number }; limit: number }): Promise<MemoryVersionRecord[]>;
  /**
   * Keep only the newest `keep` archived versions of one key and delete the older ones. Returns how
   * many were deleted. The lifecycle of a key that keeps history (services/context/history-keys.ts).
   */
  pruneMemoryHistory(ownerGaii: string, key: string, keep: number): Promise<number>;
  /**
   * The keys that have kept versions and no record, a page at a time in (holder, key) order. A record of
   * any state counts as one: live, archived, in the bin or expired. Every holder's keys, with no
   * authorization: the caller is the node's start (services/memory-versions/left-versions-once.ts).
   */
  listVersionKeysWithoutRecord(page: VersionKeyPage): Promise<VersionKeysWithoutRecord>;
  /**
   * Delete the kept versions of those of `keys` that have no record. The delete itself tests it, so a key
   * whose record was made after the read keeps its versions. Returns how many versions were deleted.
   */
  deleteVersionsWithoutRecord(keys: VersionKey[]): Promise<number>;

  /**
   * ARCHIVE — flag every currently-ACTIVE memory row under a key (exact or prefix) as archived,
   * stamping archivedAt/By/Root. Operates by KEY across all owners (organism content is keyed
   * `organism.{id}.*` but owned by member GHIIs), so it cascades a record-table / workspace /
   * organism in one statement. Already-archived rows are left untouched so they keep their own
   * `archivedRoot` (smart restore). Returns the number of rows newly archived.
   */
  archiveMemoryByKey(keyOrPrefix: string, opts: { archivedRoot: string; archivedBy: string; archivedAt: string; match?: 'exact' | 'prefix' | 'subtree' }): Promise<number>;
  /**
   * UNARCHIVE — clear the archive flag on every row whose `archivedRoot` matches (smart restore:
   * restores ONLY what THIS root's archival flagged; rows archived under a different root stay
   * archived). Used by CONTAINER unarchive (organism/workspace/space). Returns rows restored.
   */
  unarchiveMemoryByRoot(archivedRoot: string): Promise<number>;
  /**
   * UNARCHIVE BY KEY — clear the archive flag on every archived row under a key (exact/prefix/subtree),
   * regardless of which `archivedRoot` flagged it. Used by RECORD-level unarchive: "make THIS record
   * active" is unambiguous, so it restores the whole instance even if parts were archived by an
   * earlier container cascade (or, in a multi-writer workspace, a co-owner's copy). Returns rows restored.
   */
  unarchiveMemoryByKey(keyOrPrefix: string, opts?: { match?: 'exact' | 'prefix' | 'subtree' }): Promise<number>;
  /**
   * TTL SWEEP — delete every row, of any owner, whose time to live passed before `nowIso`, in one
   * statement, and return how many went. A hard delete, the same as SQLite's delete on read: the
   * writer chose the expiry. Called by the core memory-ttl-cleanup job on both backends (QA audit
   * D4-01, E4-01: on PostgreSQL no statement deleted by TTL, and the job walked agents only).
   */
  deleteExpiredMemory(nowIso: string): Promise<number>;
  /** Count active vs archived memory rows under a key prefix (for "N active, M archived" overview counts). */
  countArchivedByKeyPrefix(keyPrefix: string): Promise<{ active: number; archived: number }>;
  /**
   * KEY ACTIVITY — the records of ANY owner whose key starts with `prefix` (a literal, case-sensitive
   * prefix) and whose updatedAt is at or after `sinceIso`, newest first, at most `limit` rows (clamped
   * to 1..20000). Projects key, owner and updatedAt only: the value never leaves the database, so an
   * overview can count thousands of workspace records cheaply. The same rows as the other bulk reads:
   * no archived record, nothing in the bin, no expired TTL row, and no workspace `.version.N`
   * history row. Owner-agnostic, so the caller fences the prefix to what the reader may see.
   */
  listKeyActivity(prefix: string, sinceIso: string, limit: number): Promise<KeyActivityRow[]>;
}

/** One row of listKeyActivity: no value, no metadata beyond what an activity count needs. */
export interface KeyActivityRow {
  key: string;
  ownerGaii: string;
  updatedAt: string;
}

/** The bounds listKeyActivity clamps its `limit` to, shared by both providers. */
export const KEY_ACTIVITY_MAX_ROWS = 20_000;

/** Clamp a listKeyActivity limit to 1..KEY_ACTIVITY_MAX_ROWS; a non-finite value takes the maximum. */
export function clampKeyActivityLimit(limit: number): number {
  if (!Number.isFinite(limit)) return KEY_ACTIVITY_MAX_ROWS;
  return Math.min(KEY_ACTIVITY_MAX_ROWS, Math.max(1, Math.floor(limit)));
}
