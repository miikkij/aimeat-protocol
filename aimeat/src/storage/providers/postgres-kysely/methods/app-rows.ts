/**
 * @file src/storage/providers/postgres-kysely/methods/app-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppRowRepository on PostgreSQL (table "AppRow"; migration 0156). Mirrors the SQLite
 *   methods of the same file name. The keyset cursor is the one the workspace rows use
 *   (storage/workspace-row-cursor.ts): (occurredAt, id) for the time order, (rank, id) for the
 *   rank order.
 * @structure appRowMethods · toRow
 * @usage Object.assign(PostgresKyselyStorage.prototype, appRowMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-13 — listAppRowsByAuthor: the rows one person wrote in any app, by id pages (data export).
 *   v1.0.0 — 2026-12-08 — Initial
 */
import { jsonText } from '../json-text.js';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { AppRowFilter, AppRowPage, AppRowRecord, AppRowStats } from '../../../types/app-rows.js';
import { decodeRowCursor, encodeRowCursor } from '../../../workspace-row-cursor.js';

/** Only `db` is used here; importing the storage class from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB> };
type Row = Record<string, unknown>;
type Side = 'live' | 'draft';

function toRow(r: Row): AppRowRecord {
  const body = r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body as Record<string, unknown> : {};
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
    await this.db.insertInto('AppRow')
      .values(rows.map(r => ({
        id: r.id, appId: r.appId, side: r.side, space: r.space, rowId: r.rowId, author: r.author,
        writtenBy: r.writtenBy, k1: r.k1, k2: r.k2, k3: r.k3, rank: r.rank,
        occurredAt: r.occurredAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
        body: jsonText(r.body), bytes: r.bytes,
      })))
      .onConflict(oc => oc.columns(['appId', 'side', 'space', 'rowId']).doUpdateSet({
        writtenBy: () => sql`excluded."writtenBy"`,
        k1: () => sql`excluded."k1"`,
        k2: () => sql`excluded."k2"`,
        k3: () => sql`excluded."k3"`,
        rank: () => sql`excluded."rank"`,
        occurredAt: () => sql`excluded."occurredAt"`,
        updatedAt: () => sql`excluded."updatedAt"`,
        body: () => sql`excluded."body"`,
        bytes: () => sql`excluded."bytes"`,
      }))
      .execute();
  },

  async getAppRowsByIds(this: Db, appId: string, side: Side, space: string, rowIds: string[]): Promise<AppRowRecord[]> {
    if (!rowIds.length) return [];
    const rows = await this.db.selectFrom('AppRow').selectAll()
      .where('appId', '=', appId).where('side', '=', side).where('space', '=', space)
      .where('rowId', 'in', rowIds).execute();
    return rows.map(r => toRow(r as unknown as Row));
  },

  async listAppRows(this: Db, f: AppRowFilter): Promise<AppRowPage> {
    const order = f.order ?? 'desc';
    const byRank = order === 'rank-desc' || order === 'rank-asc';
    const desc = order === 'desc' || order === 'rank-desc';
    let q = this.db.selectFrom('AppRow').selectAll()
      .where('appId', '=', f.appId).where('side', '=', f.side).where('space', '=', f.space);
    if (f.k1) q = q.where('k1', '=', f.k1);
    if (f.k2) q = q.where('k2', '=', f.k2);
    if (f.k3) q = q.where('k3', '=', f.k3);
    if (f.author) q = q.where('author', '=', f.author);
    if (f.since) q = q.where('occurredAt', '>=', f.since);
    if (f.until) q = q.where('occurredAt', '<=', f.until);
    if (f.changedSince) q = q.where('updatedAt', '>', f.changedSince);
    if (byRank) q = q.where('rank', 'is not', null);
    const after = decodeRowCursor(f.cursor);
    if (after) {
      if (byRank) {
        const at = Number(after.occurredAt);
        q = desc
          ? q.where(sql<boolean>`("rank" < ${at} OR ("rank" = ${at} AND "id" < ${after.id}))`)
          : q.where(sql<boolean>`("rank" > ${at} OR ("rank" = ${at} AND "id" > ${after.id}))`);
      } else {
        q = desc
          ? q.where(sql<boolean>`("occurredAt" < ${after.occurredAt} OR ("occurredAt" = ${after.occurredAt} AND "id" < ${after.id}))`)
          : q.where(sql<boolean>`("occurredAt" > ${after.occurredAt} OR ("occurredAt" = ${after.occurredAt} AND "id" > ${after.id}))`);
      }
    }
    const limit = bounded(f.limit);
    const dir = desc ? 'desc' : 'asc';
    const rows = (await q.orderBy(byRank ? 'rank' : 'occurredAt', dir).orderBy('id', dir).limit(limit + 1).execute())
      .map(r => toRow(r as unknown as Row));
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const cursor = rows.length > limit && last
      ? encodeRowCursor(byRank ? String(last.rank) : last.occurredAt, last.id) : null;
    return { rows: page, cursor };
  },

  async deleteAppRow(this: Db, appId: string, side: Side, space: string, rowId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('AppRow')
      .where('appId', '=', appId).where('side', '=', side).where('space', '=', space).where('rowId', '=', rowId)
      .executeTakeFirst();
    return Number(res.numDeletedRows ?? 0) > 0;
  },

  async trimAppRows(this: Db, appId: string, side: Side, space: string, keep: number): Promise<number> {
    const r = await sql`
      DELETE FROM "AppRow" WHERE "id" IN (
        SELECT "id" FROM "AppRow" WHERE "appId" = ${appId} AND "side" = ${side} AND "space" = ${space}
        ORDER BY "createdAt" DESC, "id" DESC OFFSET ${Math.max(0, Math.floor(keep))}
      )`.execute(this.db);
    return Number(r.numAffectedRows ?? 0);
  },

  async countAppRows(this: Db, q: { appId: string; side: Side; space: string; author?: string; since?: string }): Promise<number> {
    let s = this.db.selectFrom('AppRow').select(sql<string>`count(*)`.as('n'))
      .where('appId', '=', q.appId).where('side', '=', q.side).where('space', '=', q.space);
    if (q.author) s = s.where('author', '=', q.author);
    if (q.since) s = s.where('createdAt', '>=', q.since);
    const r = await s.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async appRowStats(this: Db, appId: string): Promise<AppRowStats[]> {
    const rows = await this.db.selectFrom('AppRow')
      .select(['side', 'space', sql<string>`count(*)`.as('n'), sql<string>`coalesce(sum("bytes"), 0)`.as('b'), sql<string | null>`max("createdAt")`.as('last')])
      .where('appId', '=', appId).groupBy(['side', 'space']).orderBy('side').orderBy('space').execute();
    return rows.map(r => ({
      side: r.side as Side, space: r.space, rows: Number(r.n ?? 0), bytes: Number(r.b ?? 0), lastWriteAt: r.last ?? null,
    }));
  },

  async deleteAppRowsOfApp(this: Db, appId: string): Promise<number> {
    const res = await this.db.deleteFrom('AppRow').where('appId', '=', appId).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  },

  async deleteAppRowsByAuthor(this: Db, author: string): Promise<number> {
    const res = await this.db.deleteFrom('AppRow').where('author', '=', author).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  },

  async listAppRowsByAuthor(this: Db, author: string, page: { after?: string; limit: number }): Promise<AppRowRecord[]> {
    let q = this.db.selectFrom('AppRow').selectAll().where('author', '=', author);
    if (page.after) q = q.where('id', '>', page.after);
    const rows = await q.orderBy('id', 'asc').limit(bounded(page.limit)).execute();
    return rows.map(r => toRow(r as unknown as Row));
  },
};
