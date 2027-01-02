/**
 * @file src/storage/providers/postgres-kysely/memory-write-columns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write of one memory record puts in its columns: a first write, the columns an UPDATE
 *   keeps as the row has them, and who changed a value that goes to the history. Used by methods/memory.ts.
 * @structure annotation(value, field) · insertCols(record) · archiveKept(column) · flagsAndOrigins(record)
 * @usage await this.db.insertInto('Memory').values(insertCols(record) as never).execute();
 * @version-history
 *   v1.0.0 — 2027-01-02 — Moved out of methods/memory.ts unchanged, which was over 800 lines.
 */
import { sql } from 'kysely';
import type { MemoryRecord } from '../../interface.js';
import { resolveGroupId } from '../../memory-sharing.js';
import { buildSearchBlob, byteSize, jsonb } from './helpers.js';

/** Annotation reader — the archived history keeps who/what changed a value (value._actor / _event). */
export function annotation(value: unknown, field: '_actor' | '_event'): string | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = (value as Record<string, unknown>)[field];
    if (typeof v === 'string') return v;
  }
  return null;
}

/** The columns a first write of a key stores, of setMemory and createMemoryIfAbsent alike. */
export const insertCols = (r: MemoryRecord) => ({
  ownerGaii: r.ownerGaii, key: r.key, value: jsonb(r.value), visibility: r.visibility, tags: r.tags ?? [],
  groupId: resolveGroupId(r, null), workspaceRef: r.workspaceRef ?? null, ttlHours: r.ttlHours,
  version: r.version, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt),
  flagCount: r.flagCount ?? 0, allowedOrigins: r.allowedOrigins ?? null, trackable: r.trackable ?? false,
  byteSize: byteSize(r.value), searchBlob: buildSearchBlob(r),
  aiProvenanceId: r.aiProvenanceId ?? null, writtenByApp: r.writtenByApp ?? null,
});

/** An archive column of a row that is written: a deleted record that is written again is a live, active one. */
export const archiveKept = (column: 'archived' | 'archivedAt' | 'archivedBy' | 'archivedRoot') =>
  sql`CASE WHEN "deletedAt" IS NULL THEN ${sql.ref(column)} ELSE ${column === 'archived' ? sql`false` : sql`NULL`} END`;

/** The flag count and the CORS origins an UPDATE sets: the ones the record names, otherwise the row's own
 *  as it is now: the count of a row in the bin too, and none of its origins (repositories/memory.repository.ts setMemory). */
export const flagsAndOrigins = (record: MemoryRecord) => ({
  flagCount: record.flagCount ?? sql<number>`"flagCount"`,
  allowedOrigins: Object.hasOwn(record, 'allowedOrigins') ? record.allowedOrigins ?? null
    : sql<string[] | null>`CASE WHEN "deletedAt" IS NULL THEN "allowedOrigins" ELSE NULL END`,
});
