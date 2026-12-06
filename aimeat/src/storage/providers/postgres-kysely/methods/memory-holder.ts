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
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page: LIMIT and a keyset after (holder, key).
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag,
 *     answered from the partial GIN index of migration 0151.
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { jsonb } from '../helpers.js';
import type { TaggedKeysPage } from '../../../repositories/memory-holder.repository.js';

/** What these methods use of PostgresKyselyStorage: `db` is the open transaction when there is one. */
interface HolderHost { readonly db: Kysely<DB> }

/** Keys per statement, so one move of a large workspace stays under the parameter limit. */
const BATCH = 500;

export const memoryHolderMethods = {

  async reassignMemoryOwner(this: HolderHost, fromOwner: string, toOwner: string, keys: string[]): Promise<string[]> {
    if (keys.length === 0 || fromOwner === toOwner) return [];
    const moved: string[] = [];
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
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
        moved.push(...keysMoved);
      }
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
