/**
 * @file src/storage/providers/sqlite/repos/memory-meta.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory row's metadata projection for the SQLite memory methods: the projected
 *   columns, the row-to-meta mapping, and a keyspace listing run unpaged or with its SQL page.
 * @structure META_COLS · keptColumn · flagsAndOrigins · rowToMeta · allPaged
 * @usage import { META_COLS, rowToMeta, allPaged } from '../repos/memory-meta.js';   // in ../methods/memory.ts
 * @version-history
 *   2026-12-27 — allPaged: a listing without a page is in the page's order.
 *   2026-12-27 — flagsAndOrigins keeps the count of a row in the bin (security review portion 72/73, 72-3).
 *   2026-12-26 — keptColumn and flagsAndOrigins, for setMemory's UPDATE (security review portion 72, C2).
 *   v1.0.0 — 2026-11-04 — Moved unchanged out of methods/memory.ts, which passed the 800-line limit when
 *     the wave 2 performance branches were merged (codebase analysis 2026-11-03).
 */
import type { MemoryListOpts, MemoryMetaRow } from '../../../repositories/memory.repository.js';
import type { MemoryRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { memoryPageSql } from './memory.js';

/** The projected columns, in one place so the three reads below cannot drift apart on what META means. */
export const META_COLS = 'key, ownerGaii, visibility, groupId, workspaceRef, allowedOrigins, aiProvenanceId, '
  + 'archived, tags, version, flagCount, byteSize, ttlHours, createdAt, updatedAt';

/** An UPDATE's assignment that keeps a live row's column, and gives a row in the bin `none`. */
export const keptColumn = (column: string, none: string): string => `${column} = CASE WHEN deletedAt IS NULL THEN ${column} ELSE ${none} END`;

/** The flag count and the CORS origins an UPDATE sets: the ones the record names, otherwise the row's own as
 *  it is now: the count of a row in the bin too, and none of its origins (repositories/memory.repository.ts
 *  setMemory). `args` are the values of the `?` in `set`, in order. */
export function flagsAndOrigins(record: MemoryRecord): { set: string; args: unknown[] } {
  const flags = record.flagCount !== undefined;
  const origins = Object.hasOwn(record, 'allowedOrigins');
  return {
    set: `flagCount = ${flags ? '?' : 'flagCount'}, ${origins ? 'allowedOrigins = ?' : keptColumn('allowedOrigins', 'NULL')}`,
    args: [...(flags ? [record.flagCount] : []), ...(origins ? [record.allowedOrigins ? JSON.stringify(record.allowedOrigins) : null] : [])],
  };
}

/** Shared row→meta mapping for the projections below (tags parsed, defaults applied). */
export function rowToMeta(row: Record<string, unknown>): MemoryMetaRow {
  return {
    key: row.key as string,
    ownerGaii: row.ownerGaii as string,
    visibility: row.visibility as MemoryMetaRow['visibility'],
    tags: JSON.parse((row.tags as string) ?? '[]') as string[],
    version: row.version as number,
    flagCount: (row.flagCount as number | null) ?? 0,
    byteSize: (row.byteSize as number | null) ?? 0,
    ttlHours: (row.ttlHours as number | null) ?? null,
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
    groupId: (row.groupId as string | null) ?? null,
    workspaceRef: (row.workspaceRef as string | null) ?? null,
    allowedOrigins: row.allowedOrigins ? JSON.parse(row.allowedOrigins as string) as string[] : null,
    aiProvenanceId: (row.aiProvenanceId as string | null) ?? null,
    archived: !!row.archived,
  };
}

/** A keyspace listing's statement run unpaged, or with the page memoryPageSql builds: by key and then owner either way. */
export function allPaged(db: SqliteStorage['db'], sql: string, params: unknown[], opts: MemoryListOpts | undefined): Record<string, unknown>[] {
  const page = memoryPageSql(opts, new Date().toISOString());
  if (!page) return db.prepare(sql + ' ORDER BY key, ownerGaii').all(...params) as Record<string, unknown>[];
  return db.prepare(sql + page.where + page.tail).all(...params, ...page.whereParams, ...page.tailParams) as Record<string, unknown>[];
}
