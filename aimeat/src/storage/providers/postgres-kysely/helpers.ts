/**
 * @file src/storage/providers/postgres-kysely/helpers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared row↔record mapping + value helpers for the Postgres+Kysely memory methods. Keeps
 *   the JSONB/tsvector/byteSize conventions in one place so every method serialises a MemoryRecord the
 *   same way (matching the Mongo/SQLite backends: byteSize = utf8 bytes of the JSON value; searchBlob =
 *   key + tags + recursively-collected scalar values, which the DB turns into the ranked tsvector).
 * @version-history
 *   2026-12-30 — jsonb() writes its text with jsonText: half a surrogate pair no longer fails the write.
 *   2026-12-26 — INT4_MAX and addedWithinInt4: a running counter in an integer column stops at the column's
 *     largest value (security review portion 73, F-f83fcfa1df).
 *   2026-12-17 — lockAppWrites: the app's write lock, held by a publish from its read of the live row
 *     to its commit and taken by every writer of the app's rows (F-34f87f51fd).
 *   2026-12-08 — rowToRecord carries writtenByApp.
 *   2026-11-19 — appIdIs: the app-id compare of the app delete's grant and device removals.
 *   2026-10-18 — scopeListIs: the condition of the scope-list compare-and-swap (check:atomic-writes, boot migrations).
 *   2026-10-15 — buildSearchBlob moved to storage/search-text.ts and is re-exported here, so SQLite indexes the same text (feature-list audit #52).
 *   v1.0.0 — 2026-07-15 — Phase 5: memory-domain mappers + jsonb param helper.
 */
import { sql } from 'kysely';
import type { Kysely, Selectable } from 'kysely';
import type { MemoryRecord } from '../../interface.js';
import type { MemoryMetaRow } from '../../repositories/memory.repository.js';
import type { DB, Memory } from './db-types.js';
import { jsonText } from './json-text.js';

/**
 * Take one app's write lock in the open transaction: a transaction-scoped advisory lock on the owner
 * and the filename, released at COMMIT or ROLLBACK. An app is several version rows, and a publish adds
 * one. A read inside a transaction takes no lock here, and an UPDATE of the app's rows that started
 * before the new row was committed does not see that row, so without this a settings change made
 * while a publish ran reached only the older rows and was missing from the new latest one
 * (F-34f87f51fd). A publish holds the lock from its read of the live row to its commit
 * (getAppForWrite) and every writer of the app's rows takes it first; each writer's own statements
 * then start after the publish committed and see its row. Outside a transaction the lock would end
 * with its statement, so a caller runs this inside `transaction()`.
 */
export async function lockAppWrites(db: Kysely<DB>, ownerGaii: string, filename: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`app-write:${ownerGaii}/${filename}`}))`.execute(db);
}

/** The largest value a Postgres `integer` column holds. */
export const INT4_MAX = 2_147_483_647;

/**
 * `column + delta` for a running counter in an `integer` column, held at the column's largest value. A
 * plain addition past it is an error, and the error drops the whole upsert: a day's reported tokens
 * reached the limit and from then on that row's cost and call count stopped too, which a spending limit
 * reads (F-f83fcfa1df). `column` is the qualified name, "Table.column".
 */
export const addedWithinInt4 = (column: string, delta: number) =>
  sql<number>`LEAST(${sql.ref(column)}::bigint + ${delta}::bigint, ${sql.lit(INT4_MAX)})::int`;

/** utf8 byte length of a value's JSON encoding — the stored per-row byteSize (quota accounting). */
export const byteSize = (value: unknown): number => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');

/** The FTS source text for a row. One definition for both providers, in storage/search-text.ts, so
 *  the SQLite index holds the same text (feature-list audit #52). */
export { buildSearchBlob } from '../../search-text.js';

/** A jsonb parameter — pass a JS value, get a `<json>::jsonb` fragment (handles objects, arrays, null
 *  uniformly, unlike node-pg's default object/array coercion). */
export const jsonb = (value: unknown) => sql<unknown>`${jsonText(value ?? null)}::jsonb`;

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

/** Map a full Memory row to a MemoryRecord (drops null optionals so the shape matches the other backends). */
export function rowToRecord(r: Selectable<Memory>): MemoryRecord {
  const rec: MemoryRecord = {
    key: r.key,
    ownerGaii: r.ownerGaii,
    value: r.value,
    visibility: r.visibility as MemoryRecord['visibility'],
    tags: r.tags ?? [],
    ttlHours: r.ttlHours,
    version: r.version,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    flagCount: r.flagCount,
    trackable: r.trackable,
    archived: r.archived,
  };
  if (r.groupId) rec.groupId = r.groupId;
  if (r.workspaceRef) rec.workspaceRef = r.workspaceRef;
  if (r.allowedOrigins && r.allowedOrigins.length) rec.allowedOrigins = r.allowedOrigins;
  if (r.archivedAt) rec.archivedAt = iso(r.archivedAt);
  if (r.archivedBy) rec.archivedBy = r.archivedBy;
  if (r.archivedRoot) rec.archivedRoot = r.archivedRoot;
  if (r.deletedAt) { rec.deletedAt = (r.deletedAt instanceof Date ? r.deletedAt.toISOString() : String(r.deletedAt)); rec.deletedBy = r.deletedBy ?? null; }
  if (r.aiProvenanceId) rec.aiProvenanceId = r.aiProvenanceId;
  if (r.writtenByApp) rec.writtenByApp = r.writtenByApp;
  return rec;
}

/** The value-free META projection (`?include=meta`). */
export function rowToMeta(r: Pick<Selectable<Memory>, 'key' | 'ownerGaii' | 'visibility' | 'tags' | 'version' | 'flagCount' | 'byteSize' | 'ttlHours' | 'createdAt' | 'updatedAt' | 'groupId' | 'workspaceRef' | 'allowedOrigins' | 'aiProvenanceId' | 'archived'>): MemoryMetaRow {
  return {
    key: r.key,
    ownerGaii: r.ownerGaii,
    visibility: r.visibility as MemoryRecord['visibility'],
    tags: r.tags ?? [],
    version: r.version,
    flagCount: r.flagCount,
    byteSize: r.byteSize,
    ttlHours: r.ttlHours ?? null,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    // The audience and the provenance — see MemoryMetaRow. `visibility` says "group"; groupId says which.
    groupId: r.groupId ?? null,
    workspaceRef: r.workspaceRef ?? null,
    allowedOrigins: r.allowedOrigins ?? null,
    aiProvenanceId: r.aiProvenanceId ?? null,
    archived: !!r.archived,
  };
}

/**
 * The condition of a scope-list compare-and-swap (setAgentScopesIf and its twins): the text[] column
 * still holds exactly the list the caller read. An empty list also matches NULL, because the readers
 * map both to "no words". One UPDATE carries it, so two writers cannot both pass it.
 */
export function scopeListIs(column: string, expected: readonly string[]) {
  return expected.length === 0
    ? sql<boolean>`(${sql.ref(column)} IS NULL OR ${sql.ref(column)} = '{}'::text[])`
    : sql<boolean>`${sql.ref(column)} = ${sql.val([...expected])}::text[]`;
}

/**
 * The condition "the app id in `column` is `appId`": the owner part (before the first slash)
 * compares without case, the rest with case, as equalAppId (services/app-record/record-keys.ts) does.
 * The SQLite twin is appIdIsSql in sqlite/methods/app-grants.ts.
 */
export function appIdIs(column: string, appId: string) {
  const canon = (v: ReturnType<typeof sql.ref> | string) =>
    sql`lower(split_part(${v}::text, '/', 1)) || substr(${v}::text, length(split_part(${v}::text, '/', 1)) + 1)`;
  return sql<boolean>`${canon(sql.ref(column))} = ${canon(appId)}`;
}

/** Whether a TTL'd row is still live (matches the other backends' expiry check). */
export const isLive = (r: { ttlHours: number | null; createdAt: Date | string }): boolean =>
  !r.ttlHours || Date.now() <= (r.createdAt instanceof Date ? r.createdAt.getTime() : new Date(r.createdAt).getTime()) + r.ttlHours * 3600_000;

/**
 * Wrap a provider-level failure so it carries the method that failed, and rethrow it.
 *
 * Why this exists: these methods used to end in `catch { return null; }`. Every caller reads `null`
 * as "no such row", so a failed write was indistinguishable from a missing record — on the PRIMARY
 * production backend, while the SQLite provider (which throws) kept local tests green. That pairing
 * is what let an extension upsert report `200 success:true` over code it never wrote. `null` now
 * means exactly one thing: no row matched. Everything else reaches the route's error handler, which
 * already turns it into a 500.
 */
export function dbError(method: string, err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`${method} failed: ${message}`, { cause: err });
}
