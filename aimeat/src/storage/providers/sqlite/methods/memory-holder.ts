/**
 * @file src/storage/providers/sqlite/methods/memory-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/memory-holder.ts
 *   (memoryHolderMethods): giving memory rows to another holder
 *   (repositories/memory-holder.repository.ts). The memory_totals triggers follow an UPDATE of
 *   ownerGaii (schema-memory-totals.ts), and the full-text index is keyed by rowid, so neither needs
 *   a statement here.
 *
 *   `this` is typed by what the methods use (HolderHost), not by SqliteStorage, so this file does not
 *   import ../index.ts, which imports it: no import cycle.
 * @structure HolderHost · memoryHolderMethods
 * @usage Object.assign(SqliteStorage.prototype, memoryHolderMethods) in ../index.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import type Database from 'better-sqlite3';

/** What these methods use of SqliteStorage. */
interface HolderHost { db: Database.Database }

export const memoryHolderMethods = {

  async reassignMemoryOwner(this: HolderHost, fromOwner: string, toOwner: string, keys: string[]): Promise<string[]> {
    if (keys.length === 0 || fromOwner === toOwner) return [];
    // OR IGNORE: a key the new holder has already (in the bin too, which shares the primary key) is left.
    const move = this.db.prepare(
      'UPDATE OR IGNORE memory SET ownerGaii = ? WHERE ownerGaii = ? AND key = ? AND deletedAt IS NULL'
    );
    const history = this.db.prepare('UPDATE OR IGNORE memory_history SET ownerGaii = ? WHERE ownerGaii = ? AND key = ?');
    return this.db.transaction(() => {
      const moved: string[] = [];
      for (const key of keys) {
        if (move.run(toOwner, fromOwner, key).changes === 0) continue;
        history.run(toOwner, fromOwner, key);
        moved.push(key);
      }
      return moved;
    })();
  },
};
