/**
 * @file src/storage/providers/postgres-kysely/methods/memory-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PostgreSQL methods for giving memory rows to another holder
 *   (repositories/memory-holder.repository.ts), over the Memory and MemoryVersion tables. The
 *   Memory_totals triggers follow an UPDATE of the holder (migration 0125), and the search columns
 *   are the row's own, so neither needs a statement here.
 *
 *   `this` is typed by what the methods use (HolderHost), not by PostgresKyselyStorage, so this file
 *   does not import ../index.ts, which imports it: no import cycle.
 * @structure HolderHost · memoryHolderMethods
 * @usage Object.assign(PostgresKyselyStorage.prototype, memoryHolderMethods) in ../index.ts
 * @version-history
 *   2026-12-29 — listBinnedMemoryForOwners and getBinnedMemory: the bins of a person and their agents, and one
 *     record in the bin with its value.
 *   2026-12-29 — sumBinnedMemory: the count and bytes of the bin under a prefix (security review portion 92).
 *   2026-12-28 — A row of listBinnedMemory names who deleted it (security review portion 86).
 *   v1.7.0 — 2026-12-27 — rewriteBinnedMemory: a new value for a record that stays in the bin (security review portion 80).
 *   v1.6.0 — 2026-12-26 — skillVersionBytes, and a kept skill version in the bin counts no bytes of the
 *     memory quota (Jouni, 2026-12-26; security review portion 81).
 *   v1.5.1 — 2026-12-26 — reassignMemoryOwner moves the rows and their versions in one transaction.
 *   v1.5.0 — 2026-12-26 — archivedMemoryBytes, for the operator's limit on archived memory (Jouni, 2026-12-26).
 *   v1.4.0 — 2026-12-22 — listBinnedMemory and purgeBinnedMemory: the oldest of one holder's bin,
 *     read past the first page with `skip` (services/quota/bin-room.ts).
 *   v1.3.0 — 2026-12-22 — binnedMemoryBytes and memoryTotalsOver: how much a holder holds, for the quota
 *     (services/quota/quota.ts, services/quota/over-quota.ts).
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page: LIMIT and a keyset after (holder, key).
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag,
 *     answered from the partial GIN index of migration 0151.
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { buildSearchBlob, byteSize, jsonb, rowToRecord } from '../helpers.js';
import type { MemoryRecord } from '../../../types/commerce.js';
import type { BinnedMemoryRow, TaggedKeysPage } from '../../../repositories/memory-holder.repository.js';
import { likePrefix } from '../../../key-prefix.js';
import { isSkillVersionKey, skillVersionKeySql } from '../../../memory-totals.js';

/** What these methods use of PostgresKyselyStorage: `db` is the open transaction when there is one. */
interface HolderHost { readonly db: Kysely<DB>; transaction<T>(fn: () => Promise<T>): Promise<T> }

/** Whether a row is a kept skill version: a condition made of the constants of memory-totals.ts alone. */
const VERSION_KEY = sql.raw<boolean>(skillVersionKeySql('"key"', 'LIKE'));

const iso = (t: Date | string): string => new Date(t).toISOString();

/** Keys per statement, so one move of a large workspace stays under the parameter limit. */
const BATCH = 500;

export const memoryHolderMethods = {
  async binnedMemoryBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    // An archived row and a kept skill version count no bytes in the kept total (migrations 0125 and 0202),
    // so they are left out here too.
    const r = await this.db.selectFrom('Memory').select(sql<string>`coalesce(sum("byteSize"), 0)`.as('b'))
      .where('ownerGaii', '=', ownerGaii).where('deletedAt', 'is not', null).where('archived', '=', false)
      .where(sql<boolean>`NOT ${VERSION_KEY}`).executeTakeFirst();
    return Number(r?.b ?? 0);
  },

  async skillVersionBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    const r = await this.db.selectFrom('Memory').select(sql<string>`coalesce(sum("byteSize"), 0)`.as('b'))
      .where('ownerGaii', '=', ownerGaii).where('archived', '=', false).where(VERSION_KEY).executeTakeFirst();
    return Number(r?.b ?? 0);
  },

  async archivedMemoryBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    const r = await this.db.selectFrom('Memory').select(sql<string>`coalesce(sum("byteSize"), 0)`.as('b'))
      .where('ownerGaii', '=', ownerGaii).where('archived', '=', true).where('deletedAt', 'is', null).executeTakeFirst();
    return Number(r?.b ?? 0);
  },

  async memoryTotalsOver(this: HolderHost, minBytes: number, limit: number): Promise<Array<{ ownerGaii: string; bytes: number }>> {
    const rows = await this.db.selectFrom('MemoryTotals')
      .select(['ownerGaii', sql<string>`sum("bytes")`.as('b')])
      .groupBy('ownerGaii').having(sql<boolean>`sum("bytes") > ${minBytes}`)
      .orderBy('b', 'desc').orderBy('ownerGaii').limit(Math.max(1, Math.floor(limit))).execute();
    return rows.map(r => ({ ownerGaii: r.ownerGaii, bytes: Number(r.b) }));
  },

  async listBinnedMemory(this: HolderHost, ownerGaii: string, opts: { limit: number; prefix?: string; skip?: number }): Promise<BinnedMemoryRow[]> {
    let q = this.db.selectFrom('Memory').select(['key', 'byteSize', 'archived', 'createdAt', 'deletedAt', 'deletedBy'])
      .where('ownerGaii', '=', ownerGaii).where('deletedAt', 'is not', null);
    if (opts.prefix) q = q.where('key', 'like', likePrefix(opts.prefix));
    const rows = await q.orderBy('deletedAt').orderBy(sql`"key" COLLATE "C"`).limit(Math.max(1, Math.floor(opts.limit))).offset(Math.max(0, Math.floor(opts.skip ?? 0))).execute();
    // An archived row and a kept skill version count no bytes in the kept total here (binnedMemoryBytes above).
    return rows.map(r => ({ key: r.key, byteSize: r.archived || isSkillVersionKey(r.key) ? 0 : r.byteSize, createdAt: iso(r.createdAt), deletedAt: iso(r.deletedAt!), deletedBy: r.deletedBy }));
  },

  async getBinnedMemory(this: HolderHost, ownerGaii: string, key: string): Promise<MemoryRecord | null> {
    const row = await this.db.selectFrom('Memory').selectAll()
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('deletedAt', 'is not', null).limit(1).executeTakeFirst();
    return row ? rowToRecord(row) : null;
  },

  async listBinnedMemoryForOwners(this: HolderHost, ownerGaiis: string[], opts: { limit: number }): Promise<Array<BinnedMemoryRow & { ownerGaii: string }>> {
    if (ownerGaiis.length === 0) return [];
    const rows = await this.db.selectFrom('Memory').select(['ownerGaii', 'key', 'byteSize', 'archived', 'createdAt', 'deletedAt', 'deletedBy'])
      .where('ownerGaii', 'in', ownerGaiis).where('deletedAt', 'is not', null)
      .orderBy('deletedAt', 'desc').orderBy(sql`"ownerGaii" COLLATE "C"`).orderBy(sql`"key" COLLATE "C"`)
      .limit(Math.max(1, Math.floor(opts.limit))).execute();
    return rows.map(r => ({ ownerGaii: r.ownerGaii, key: r.key, byteSize: r.archived || isSkillVersionKey(r.key) ? 0 : r.byteSize, createdAt: iso(r.createdAt), deletedAt: iso(r.deletedAt!), deletedBy: r.deletedBy }));
  },

  async sumBinnedMemory(this: HolderHost, ownerGaii: string, prefix: string): Promise<{ keys: number; bytes: number }> {
    const r = await this.db.selectFrom('Memory')
      .select([
        sql<string>`count(*)`.as('keys'),
        sql<string>`coalesce(sum("byteSize") FILTER (WHERE NOT "archived" AND NOT ${VERSION_KEY}), 0)`.as('bytes'),
      ])
      .where('ownerGaii', '=', ownerGaii).where('key', 'like', likePrefix(prefix)).where('deletedAt', 'is not', null)
      .executeTakeFirst();
    return { keys: Number(r?.keys ?? 0), bytes: Number(r?.bytes ?? 0) };
  },

  async purgeBinnedMemory(this: HolderHost, ownerGaii: string, keys: string[]): Promise<number> {
    let gone = 0;
    for (let i = 0; i < keys.length; i += BATCH) {
      const rows = await this.db.deleteFrom('Memory')
        .where('ownerGaii', '=', ownerGaii).where('key', 'in', keys.slice(i, i + BATCH)).where('deletedAt', 'is not', null)
        .returning('key').execute();
      if (rows.length) await this.db.deleteFrom('MemoryVersion').where('ownerGaii', '=', ownerGaii).where('key', 'in', rows.map(r => r.key)).execute();
      gone += rows.length;
    }
    return gone;
  },

  async rewriteBinnedMemory(this: HolderHost, record: MemoryRecord): Promise<boolean> {
    const r = await this.db.updateTable('Memory')
      .set({
        value: jsonb(record.value), tags: record.tags ?? [], byteSize: byteSize(record.value), searchBlob: buildSearchBlob(record),
        version: sql<number>`"version" + 1`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)
      .where('ownerGaii', '=', record.ownerGaii).where('key', '=', record.key).where('version', '=', record.version).where('deletedAt', 'is not', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async reassignMemoryOwner(this: HolderHost, fromOwner: string, toOwner: string, keys: string[]): Promise<string[]> {
    if (keys.length === 0 || fromOwner === toOwner) return [];
    const moved: string[] = [];
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      // The rows and their versions move in one transaction, as on SQLite: between two commits the versions
      // would stand under the former holder with no record there, which deleteVersionsWithoutRecord removes.
      moved.push(...await this.transaction(async () => {
        // A key the new holder has already (in the bin too: the unique index covers it) is left.
        const rows = await this.db.updateTable('Memory')
          .set({ ownerGaii: toOwner })
          .where('ownerGaii', '=', fromOwner).where('key', 'in', batch).where('deletedAt', 'is', null)
          .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM "Memory" t WHERE t."ownerGaii" = ${toOwner} AND t."key" = "Memory"."key")`)
          .returning('key').execute();
        const keysMoved = rows.map(r => r.key);
        if (keysMoved.length) {
          await this.db.updateTable('MemoryVersion')
            .set({ ownerGaii: toOwner })
            .where('ownerGaii', '=', fromOwner).where('key', 'in', keysMoved)
            .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM "MemoryVersion" t WHERE t."ownerGaii" = ${toOwner} AND t."key" = "MemoryVersion"."key" AND t."version" = "MemoryVersion"."version")`)
            .execute();
        }
        return keysMoved;
      }));
    }
    return moved;
  },

  async reassignStorageFile(this: HolderHost, fromOwner: string, key: string, toOwner: string, toKey: string): Promise<boolean> {
    // A file the new holder has at that key already is left, and the caller picks another key.
    const r = await this.db.updateTable('StorageFile')
      .set({ ownerGaii: toOwner, key: toKey })
      .where('ownerGaii', '=', fromOwner).where('key', '=', key)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM "StorageFile" t WHERE t."ownerGaii" = ${toOwner} AND t."key" = ${toKey})`)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async setMemoryHistoryValue(this: HolderHost, ownerGaii: string, key: string, version: number, value: unknown, actor: string | null): Promise<boolean> {
    const r = await this.db.updateTable('MemoryVersion')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ value: jsonb(value), actor } as any)
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('version', '=', version)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async deleteMemoryHistoryVersion(this: HolderHost, ownerGaii: string, key: string, version: number): Promise<boolean> {
    const r = await this.db.deleteFrom('MemoryVersion')
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).where('version', '=', version)
      .executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async listOrganismHeldKeysTagged(this: HolderHost, tags: string[], page: TaggedKeysPage): Promise<Array<{ ownerGaii: string; key: string }>> {
    if (tags.length === 0) return [];
    const limit = Math.max(1, Math.floor(page.limit));
    const after = page.after
      ? sql`AND ("ownerGaii", "key") > (${page.after.ownerGaii}, ${page.after.key})`
      : sql``;
    // The holder test is the literal of the partial index "Memory_organism_tags_gin" (migration
    // 0151), so the planner answers the overlap (&&) from that index.
    const rows = await sql<{ ownerGaii: string; key: string }>`
      SELECT "ownerGaii", "key" FROM "Memory"
      WHERE "ownerGaii" LIKE 'organism:%' AND "deletedAt" IS NULL AND "tags" && ${sql.val(tags)}::text[]
      ${after}
      ORDER BY "ownerGaii", "key" LIMIT ${limit}`.execute(this.db);
    return rows.rows;
  },
};
