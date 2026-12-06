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
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page: LIMIT and a keyset after (holder, key).
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag.
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import type Database from 'better-sqlite3';
import type { TaggedKeysPage } from '../../../repositories/memory-holder.repository.js';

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

  async reassignStorageFile(this: HolderHost, fromOwner: string, key: string, toOwner: string, toKey: string): Promise<boolean> {
    // OR IGNORE: a file the new holder has at that key already is left, and the caller picks another key.
    return this.db.prepare('UPDATE OR IGNORE storage_files SET ownerGaii = ?, key = ? WHERE ownerGaii = ? AND key = ?')
      .run(toOwner, toKey, fromOwner, key).changes > 0;
  },

  async setMemoryHistoryValue(this: HolderHost, ownerGaii: string, key: string, version: number, value: unknown, actor: string | null): Promise<boolean> {
    return this.db.prepare('UPDATE memory_history SET value = ?, actor = ? WHERE ownerGaii = ? AND key = ? AND version = ?')
      .run(JSON.stringify(value), actor, ownerGaii, key, version).changes > 0;
  },

  async deleteMemoryHistoryVersion(this: HolderHost, ownerGaii: string, key: string, version: number): Promise<boolean> {
    return this.db.prepare('DELETE FROM memory_history WHERE ownerGaii = ? AND key = ? AND version = ?')
      .run(ownerGaii, key, version).changes > 0;
  },

  async listOrganismHeldKeysTagged(this: HolderHost, tags: string[], page: TaggedKeysPage): Promise<Array<{ ownerGaii: string; key: string }>> {
    if (tags.length === 0) return [];
    const limit = Math.max(1, Math.floor(page.limit));
    // GLOB on the holder takes the primary key's range (case-sensitive, so the index serves it), and
    // the tag test reads the JSON array of those rows only, inside the database.
    const marks = tags.map(() => '?').join(', ');
    const after = page.after ? 'AND (ownerGaii > ? OR (ownerGaii = ? AND key > ?))' : '';
    const afterArgs = page.after ? [page.after.ownerGaii, page.after.ownerGaii, page.after.key] : [];
    return this.db.prepare(
      `SELECT ownerGaii, key FROM memory WHERE ownerGaii GLOB 'organism:*' AND deletedAt IS NULL
         AND EXISTS (SELECT 1 FROM json_each(memory.tags) WHERE json_each.value IN (${marks}))
         ${after}
       ORDER BY ownerGaii, key LIMIT ?`,
    ).all(...tags, ...afterArgs, limit) as Array<{ ownerGaii: string; key: string }>;
  },
};
