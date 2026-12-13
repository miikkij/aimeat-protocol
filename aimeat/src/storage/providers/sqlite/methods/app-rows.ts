/**
 * @file src/storage/providers/sqlite/methods/app-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppRowRepository on SQLite (table app_rows; schema-app-rows.ts). Mirrors the
 *   PostgreSQL methods of the same file name. The keyset cursor is the one the workspace rows use
 *   (storage/workspace-row-cursor.ts): (occurredAt, id) for the time order, (rank, id) for the
 *   rank order.
 * @structure appRowMethods · toRow
 * @usage Object.assign(SqliteStorage.prototype, appRowMethods) in ../index.ts
 * @version-history
 *   2026-12-13 — listAppRowsByAuthor: the rows one person wrote in any app, by id pages (data export).
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';
import type { AppRowFilter, AppRowPage, AppRowRecord, AppRowStats } from '../../../types/app-rows.js';
import { decodeRowCursor, encodeRowCursor } from '../../../workspace-row-cursor.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Database.Database };
type Row = Record<string, unknown>;
type Side = 'live' | 'draft';

function toRow(r: Row): AppRowRecord {
  // The column is written by appendAppRows alone, always JSON.stringify of an object.
  const parsed = JSON.parse(String(r.body ?? '{}')) as unknown;
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  return {
    id: r.id as string, appId: r.appId as string, side: r.side as Side, space: r.space as string,
    rowId: r.rowId as string, author: r.author as string, writtenBy: (r.writtenBy as string) ?? '',
    k1: (r.k1 as string) ?? '', k2: (r.k2 as string) ?? '', k3: (r.k3 as string) ?? '',
    rank: r.rank === null || r.rank === undefined ? null : Number(r.rank),
    occurredAt: r.occurredAt as string, createdAt: r.createdAt as string, updatedAt: r.updatedAt as string,
    body, bytes: Number(r.bytes ?? 0),
  };
}

const bounded = (n: number | undefined): number => Math.min(Math.max(Math.floor(n ?? 100), 1), 500);

export const appRowMethods = {
  async appendAppRows(this: Db, rows: AppRowRecord[]): Promise<void> {
    if (!rows.length) return;
    // ON CONFLICT keeps id, author and createdAt: who first wrote a row and when is not rewritten.
    const stmt = this.db.prepare(`
      INSERT INTO app_rows (id, appId, side, space, rowId, author, writtenBy, k1, k2, k3, rank, occurredAt, createdAt, updatedAt, body, bytes)
      VALUES (@id, @appId, @side, @space, @rowId, @author, @writtenBy, @k1, @k2, @k3, @rank, @occurredAt, @createdAt, @updatedAt, @body, @bytes)
      ON CONFLICT(appId, side, space, rowId) DO UPDATE SET
        writtenBy = excluded.writtenBy, k1 = excluded.k1, k2 = excluded.k2, k3 = excluded.k3, rank = excluded.rank,
        occurredAt = excluded.occurredAt, updatedAt = excluded.updatedAt, body = excluded.body, bytes = excluded.bytes
    `);
    this.db.transaction((list: AppRowRecord[]) => {
      for (const r of list) stmt.run({ ...r, body: JSON.stringify(r.body) });
    })(rows);
  },

  async getAppRowsByIds(this: Db, appId: string, side: Side, space: string, rowIds: string[]): Promise<AppRowRecord[]> {
    if (!rowIds.length) return [];
    const marks = rowIds.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM app_rows WHERE appId = ? AND side = ? AND space = ? AND rowId IN (${marks})`)
      .all(appId, side, space, ...rowIds) as Row[];
    return rows.map(toRow);
  },

  async listAppRows(this: Db, f: AppRowFilter): Promise<AppRowPage> {
    const order = f.order ?? 'desc';
    const byRank = order === 'rank-desc' || order === 'rank-asc';
    const desc = order === 'desc' || order === 'rank-desc';
    const where: string[] = ['appId = ?', 'side = ?', 'space = ?'];
    const args: unknown[] = [f.appId, f.side, f.space];
    for (const k of ['k1', 'k2', 'k3'] as const) {
      if (f[k]) { where.push(`${k} = ?`); args.push(f[k]); }
    }
    if (f.author) { where.push('author = ?'); args.push(f.author); }
    if (f.since) { where.push('occurredAt >= ?'); args.push(f.since); }
    if (f.until) { where.push('occurredAt <= ?'); args.push(f.until); }
    if (f.changedSince) { where.push('updatedAt > ?'); args.push(f.changedSince); }
    if (byRank) where.push('rank IS NOT NULL');
    const col = byRank ? 'rank' : 'occurredAt';
    const after = decodeRowCursor(f.cursor);
    if (after) {
      const at: unknown = byRank ? Number(after.occurredAt) : after.occurredAt;
      const cmp = desc ? '<' : '>';
      where.push(`(${col} ${cmp} ? OR (${col} = ? AND id ${cmp} ?))`);
      args.push(at, at, after.id);
    }
    const limit = bounded(f.limit);
    const dir = desc ? 'DESC' : 'ASC';
    const rows = (this.db.prepare(`SELECT * FROM app_rows WHERE ${where.join(' AND ')} ORDER BY ${col} ${dir}, id ${dir} LIMIT ?`)
      .all(...args, limit + 1) as Row[]).map(toRow);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const cursor = rows.length > limit && last
      ? encodeRowCursor(byRank ? String(last.rank) : last.occurredAt, last.id) : null;
    return { rows: page, cursor };
  },

  async deleteAppRow(this: Db, appId: string, side: Side, space: string, rowId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM app_rows WHERE appId = ? AND side = ? AND space = ? AND rowId = ?')
      .run(appId, side, space, rowId).changes > 0;
  },

  async trimAppRows(this: Db, appId: string, side: Side, space: string, keep: number): Promise<number> {
    return this.db.prepare(`
      DELETE FROM app_rows WHERE id IN (
        SELECT id FROM app_rows WHERE appId = ? AND side = ? AND space = ?
        ORDER BY createdAt DESC, id DESC LIMIT -1 OFFSET ?
      )`).run(appId, side, space, Math.max(0, Math.floor(keep))).changes;
  },

  async countAppRows(this: Db, q: { appId: string; side: Side; space: string; author?: string; since?: string }): Promise<number> {
    const where = ['appId = ?', 'side = ?', 'space = ?'];
    const args: unknown[] = [q.appId, q.side, q.space];
    if (q.author) { where.push('author = ?'); args.push(q.author); }
    if (q.since) { where.push('createdAt >= ?'); args.push(q.since); }
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM app_rows WHERE ${where.join(' AND ')}`).get(...args) as { n: number };
    return Number(r?.n ?? 0);
  },

  async appRowStats(this: Db, appId: string): Promise<AppRowStats[]> {
    const rows = this.db.prepare(`
      SELECT side, space, COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b, MAX(createdAt) AS last
      FROM app_rows WHERE appId = ? GROUP BY side, space ORDER BY side, space`).all(appId) as Row[];
    return rows.map(r => ({
      side: r.side as Side, space: r.space as string, rows: Number(r.n ?? 0), bytes: Number(r.b ?? 0),
      lastWriteAt: (r.last as string | null) ?? null,
    }));
  },

  async deleteAppRowsOfApp(this: Db, appId: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_rows WHERE appId = ?').run(appId).changes;
  },

  async deleteAppRowsByAuthor(this: Db, author: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_rows WHERE author = ?').run(author).changes;
  },

  async listAppRowsByAuthor(this: Db, author: string, page: { after?: string; limit: number }): Promise<AppRowRecord[]> {
    const after = page.after ? ' AND id > ?' : '';
    const args: unknown[] = [author, ...(page.after ? [page.after] : []), bounded(page.limit)];
    return (this.db.prepare(`SELECT * FROM app_rows WHERE author = ?${after} ORDER BY id ASC LIMIT ?`).all(...args) as Row[]).map(toRow);
  },
};
