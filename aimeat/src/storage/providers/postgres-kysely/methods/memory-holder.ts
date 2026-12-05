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
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';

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
};
