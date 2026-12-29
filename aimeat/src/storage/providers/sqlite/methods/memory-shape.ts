/**
 * @file src/storage/providers/sqlite/methods/memory-shape.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/memory-shape.ts
 *   (memoryShapeMethods): the MemoryShapeRepository reads (repositories/memory-shape.repository.ts),
 *   with the filter, the order and the window in SQL. The JSON tests use SQLite's built-in JSON
 *   functions over the TEXT value column; `truthy()` is JavaScript's truthiness for each JSON type.
 *
 *   `this` is typed by what the methods use (ShapeHost), not by SqliteStorage, so this file does not
 *   import ../index.ts, which imports it: no import cycle.
 * @structure ShapeHost · truthy · INBOX_WHERE · memoryShapeMethods
 * @usage Object.assign(SqliteStorage.prototype, memoryShapeMethods) in ../index.ts
 * @version-history
 *   2026-12-29 — newestMemoryChange: MAX(updatedAt) over countMemory's rows.
 *   2026-12-26 — A `valueContains` read passes over a row whose value is not JSON (security review portion 59).
 *   2026-12-16 — listAllMemoryByKeyShape takes `valueContains` and `includeArchived` (security review
 *     portion 23, F-824f202dd5).
 *   v1.1.0 — 2026-12-03 — listAllMemoryByKeyShape takes `infix` and `valueEquals` (the skills
 *     registry's manifest reads; repositories/memory-shape.repository.ts).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, item C7).
 */
import type Database from 'better-sqlite3';
import type { MemoryRecord } from '../../../types/commerce.js';
import type { InboxCounts, InboxRowOpts, KeyShapeOpts } from '../../../repositories/memory-shape.repository.js';
import { globPrefix, globShape, valueField } from '../../../key-prefix.js';
import { LIVE_SQL } from '../repos/memory.js';
import { completeInboxPage } from '../../../inbox-order.js';

/** What these methods use of SqliteStorage. */
interface ShapeHost {
  db: Database.Database;
  deserializeMemory(row: Record<string, unknown>): MemoryRecord;
}

/**
 * JavaScript's truthiness of the value's field `field`, as SQL: true is true, a number is true unless
 * 0, a string unless empty, an array or object always; null, false and an absent field are false. A
 * value that is not an object has no field, so false.
 */
const truthy = (field: 'id' | 'read'): string => {
  const path = `'$.${field}'`;
  return `(CASE json_type(value, ${path})`
    + ` WHEN 'true' THEN 1`
    + ` WHEN 'integer' THEN json_extract(value, ${path}) <> 0`
    + ` WHEN 'real' THEN json_extract(value, ${path}) <> 0`
    + ` WHEN 'text' THEN json_extract(value, ${path}) <> ''`
    + ` WHEN 'array' THEN 1 WHEN 'object' THEN 1 ELSE 0 END)`;
};

/** One owner's inbox rows under a prefix: live, not archived, not in the bin, id truthy. Binds owner, prefix, now. */
const INBOX_WHERE = `ownerGaii = ? AND key GLOB ? AND archived = 0 AND deletedAt IS NULL${LIVE_SQL} AND ${truthy('id')}`;

export const memoryShapeMethods = {

  async listInboxRows(this: ShapeHost, ownerGaii: string, prefix: string, opts?: InboxRowOpts): Promise<MemoryRecord[]> {
    const suffixes = opts?.keySuffixes;
    if (suffixes && suffixes.length === 0) return [];
    const read = (under: string, limit: number | undefined): MemoryRecord[] => {
      let sql = `SELECT * FROM memory WHERE ${INBOX_WHERE}`;
      const params: unknown[] = [ownerGaii, globPrefix(under), new Date().toISOString()];
      if (opts?.unreadOnly) sql += ` AND NOT ${truthy('read')}`;
      if (suffixes) {
        sql += ` AND (${suffixes.map(() => 'key GLOB ?').join(' OR ')})`;
        params.push(...suffixes.map(s => globShape('', `.${s}`)));
      }
      // By key, newest first: the (ownerGaii, key) index serves it and stops at the LIMIT.
      sql += ' ORDER BY key DESC';
      if (limit !== undefined) { sql += ' LIMIT ?'; params.push(limit); }
      return (this.db.prepare(sql).all(...params) as Record<string, unknown>[]).map(r => this.deserializeMemory(r));
    };
    return completeInboxPage(read(prefix, opts?.limit), opts?.limit, async stem => read(`${stem}.`, undefined));
  },

  async countInboxRows(this: ShapeHost, ownerGaii: string, prefix: string): Promise<InboxCounts> {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ${truthy('read')} THEN 0 ELSE 1 END), 0) AS unread FROM memory WHERE ${INBOX_WHERE}`,
    ).get(ownerGaii, globPrefix(prefix), new Date().toISOString()) as { total: number; unread: number };
    return { total: Number(row.total), unread: Number(row.unread) };
  },

  async listAllMemoryByKeyShape(this: ShapeHost, prefix: string, suffix: string, opts?: KeyShapeOpts): Promise<MemoryRecord[]> {
    // The filters, the order and the window of listAllMemory, for a key shape.
    let sql = `SELECT * FROM memory WHERE key GLOB ?${opts?.includeArchived ? '' : ' AND archived = 0'} AND deletedAt IS NULL${LIVE_SQL}`;
    const params: unknown[] = [globShape(prefix, suffix, opts?.infix), new Date().toISOString()];
    if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
    const field = valueField(opts?.valueEquals?.field);
    if (field !== undefined) {
      // json_extract answers NULL for a value that is not an object or lacks the field, so it never
      // matches; json_valid first (CASE evaluates lazily), because json_extract raises on text that
      // is not JSON.
      sql += ` AND (CASE WHEN json_valid(value) THEN json_extract(value, '$.${field}') END) = ?`;
      params.push(opts!.valueEquals!.value);
    }
    // The value column holds the JSON text; instr is case-sensitive. A text that is not JSON would stop the
    // whole read below, and no reader can use it.
    if (opts?.valueContains) { sql += ' AND instr(value, ?) > 0 AND json_valid(value)'; params.push(opts.valueContains); }
    sql += ' ORDER BY key, ownerGaii';
    if (opts?.limit !== undefined) { sql += ' LIMIT ?'; params.push(opts.limit); }
    return (this.db.prepare(sql).all(...params) as Record<string, unknown>[]).map(r => this.deserializeMemory(r));
  },

  /** The filters of countMemory (repos/memory.ts): owners, prefix, visibility, not archived, not in the bin. */
  async newestMemoryChange(this: ShapeHost, ownerGaiis: string[], opts?: { prefix?: string; visibility?: string }): Promise<string | null> {
    if (ownerGaiis.length === 0) return null;
    let sql = `SELECT MAX(updatedAt) AS newest FROM memory WHERE ownerGaii IN (${ownerGaiis.map(() => '?').join(',')}) AND archived = 0 AND deletedAt IS NULL`;
    const params: unknown[] = [...ownerGaiis];
    if (opts?.prefix) { sql += ' AND key GLOB ?'; params.push(globPrefix(opts.prefix)); }
    if (opts?.visibility) { sql += ' AND visibility = ?'; params.push(opts.visibility); }
    const row = this.db.prepare(sql).get(...params) as { newest: string | null } | undefined;
    if (!row || !row.newest) return null;
    const at = new Date(row.newest);
    return Number.isFinite(at.getTime()) ? at.toISOString() : String(row.newest);
  },
};
