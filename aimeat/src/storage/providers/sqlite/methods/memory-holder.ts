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
 *   2026-12-29 — listBinnedMemoryForOwners and getBinnedMemory: the bins of a person and their agents, and one
 *     record in the bin with its value.
 *   2026-12-29 — sumBinnedMemory: the count and bytes of the bin under a prefix (security review portion 92).
 *   2026-12-28 — A row of listBinnedMemory names who deleted it (security review portion 86).
 *   v1.7.0 — 2026-12-27 — rewriteBinnedMemory: a new value for a record that stays in the bin (security review portion 80).
 *   v1.6.0 — 2026-12-26 — skillVersionBytes, and a kept skill version in the bin counts no bytes of the
 *     memory quota (Jouni, 2026-12-26; security review portion 81).
 *   v1.5.0 — 2026-12-26 — archivedMemoryBytes, and an archived row in the bin counts no bytes, as on
 *     PostgreSQL (Jouni, 2026-12-26).
 *   v1.4.0 — 2026-12-22 — listBinnedMemory and purgeBinnedMemory: the oldest of one holder's bin,
 *     read past the first page with `skip` (services/quota/bin-room.ts).
 *   v1.3.0 — 2026-12-22 — binnedMemoryBytes and memoryTotalsOver: how much a holder holds, for the quota
 *     (services/quota/quota.ts, services/quota/over-quota.ts).
 *   v1.2.0 — 2026-12-06 — listOrganismHeldKeysTagged reads one page: LIMIT and a keyset after (holder, key).
 *   v1.1.0 — 2026-12-06 — listOrganismHeldKeysTagged: the organism-held rows carrying a writer tag.
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import type Database from 'better-sqlite3';
import type { MemoryRecord } from '../../../types/commerce.js';
import type { BinnedMemoryRow, TaggedKeysPage } from '../../../repositories/memory-holder.repository.js';
import { globPrefix } from '../../../key-prefix.js';
import { skillVersionKeySql } from '../../../memory-totals.js';
import { searchValueText } from '../../../search-text.js';

/** What these methods use of SqliteStorage. */
interface HolderHost { db: Database.Database; deserializeMemory(row: Record<string, unknown>): MemoryRecord }

/** Whether a row is a kept skill version (memory-totals.ts SKILL_VERSION_KEYS). */
const VERSION_KEY = skillVersionKeySql('key', 'GLOB');

export const memoryHolderMethods = {
  async binnedMemoryBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    // An archived row and a kept skill version count no bytes in the kept total (schema-memory-totals.ts), so they are left out here too.
    const row = this.db.prepare(`SELECT COALESCE(SUM(byteSize), 0) AS b FROM memory WHERE ownerGaii = ? AND deletedAt IS NOT NULL AND archived = 0 AND NOT ${VERSION_KEY}`).get(ownerGaii) as { b: number };
    return row.b;
  },

  async skillVersionBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    const row = this.db.prepare(`SELECT COALESCE(SUM(byteSize), 0) AS b FROM memory WHERE ownerGaii = ? AND archived = 0 AND ${VERSION_KEY}`).get(ownerGaii) as { b: number };
    return row.b;
  },

  async archivedMemoryBytes(this: HolderHost, ownerGaii: string): Promise<number> {
    const row = this.db.prepare('SELECT COALESCE(SUM(byteSize), 0) AS b FROM memory WHERE ownerGaii = ? AND archived = 1 AND deletedAt IS NULL').get(ownerGaii) as { b: number };
    return row.b;
  },

  async memoryTotalsOver(this: HolderHost, minBytes: number, limit: number): Promise<Array<{ ownerGaii: string; bytes: number }>> {
    return this.db.prepare('SELECT ownerGaii, bytes FROM memory_totals WHERE bytes > ? ORDER BY bytes DESC, ownerGaii LIMIT ?')
      .all(minBytes, Math.max(1, Math.floor(limit))) as Array<{ ownerGaii: string; bytes: number }>;
  },

  async listBinnedMemory(this: HolderHost, ownerGaii: string, opts: { limit: number; prefix?: string; skip?: number }): Promise<BinnedMemoryRow[]> {
    // An archived row and a kept skill version count no bytes in the kept total (binnedMemoryBytes above).
    return this.db.prepare(
      `SELECT key, CASE WHEN archived = 0 AND NOT ${VERSION_KEY} THEN COALESCE(byteSize, 0) ELSE 0 END AS byteSize, createdAt, deletedAt, deletedBy FROM memory
       WHERE ownerGaii = ? AND deletedAt IS NOT NULL${opts.prefix ? ' AND key GLOB ?' : ''} ORDER BY deletedAt, key LIMIT ? OFFSET ?`,
    ).all(ownerGaii, ...(opts.prefix ? [globPrefix(opts.prefix)] : []), Math.max(1, Math.floor(opts.limit)), Math.max(0, Math.floor(opts.skip ?? 0))) as BinnedMemoryRow[];
  },

  async getBinnedMemory(this: HolderHost, ownerGaii: string, key: string): Promise<MemoryRecord | null> {
    const row = this.db.prepare('SELECT * FROM memory WHERE ownerGaii = ? AND key = ? AND deletedAt IS NOT NULL').get(ownerGaii, key) as Record<string, unknown> | undefined;
    return row ? this.deserializeMemory(row) : null;
  },

  async listBinnedMemoryForOwners(this: HolderHost, ownerGaiis: string[], opts: { limit: number }): Promise<Array<BinnedMemoryRow & { ownerGaii: string }>> {
    if (ownerGaiis.length === 0) return [];
    return this.db.prepare(
      `SELECT ownerGaii, key, CASE WHEN archived = 0 AND NOT ${VERSION_KEY} THEN COALESCE(byteSize, 0) ELSE 0 END AS byteSize, createdAt, deletedAt, deletedBy FROM memory
       WHERE ownerGaii IN (${ownerGaiis.map(() => '?').join(',')}) AND deletedAt IS NOT NULL ORDER BY deletedAt DESC, ownerGaii, key LIMIT ?`,
    ).all(...ownerGaiis, Math.max(1, Math.floor(opts.limit))) as Array<BinnedMemoryRow & { ownerGaii: string }>;
  },

  async sumBinnedMemory(this: HolderHost, ownerGaii: string, prefix: string): Promise<{ keys: number; bytes: number }> {
    return this.db.prepare(
      `SELECT COUNT(*) AS keys, COALESCE(SUM(CASE WHEN archived = 0 AND NOT ${VERSION_KEY} THEN COALESCE(byteSize, 0) ELSE 0 END), 0) AS bytes FROM memory
       WHERE ownerGaii = ? AND key GLOB ? AND deletedAt IS NOT NULL`,
    ).get(ownerGaii, globPrefix(prefix)) as { keys: number; bytes: number };
  },

  async purgeBinnedMemory(this: HolderHost, ownerGaii: string, keys: string[]): Promise<number> {
    const row = this.db.prepare('DELETE FROM memory WHERE ownerGaii = ? AND key = ? AND deletedAt IS NOT NULL');
    const history = this.db.prepare('DELETE FROM memory_history WHERE ownerGaii = ? AND key = ?');
    let gone = 0;
    for (const key of keys) {
      if (row.run(ownerGaii, key).changes === 0) continue;
      history.run(ownerGaii, key);
      gone++;
    }
    return gone;
  },

  async rewriteBinnedMemory(this: HolderHost, record: MemoryRecord): Promise<boolean> {
    const value = JSON.stringify(record.value);
    return this.db.prepare(
      'UPDATE memory SET value = ?, tags = ?, byteSize = ?, searchValues = ?, version = version + 1 WHERE ownerGaii = ? AND key = ? AND version = ? AND deletedAt IS NOT NULL',
    ).run(value, JSON.stringify(record.tags), Buffer.byteLength(value, 'utf8'), searchValueText(record.value, record.key),
      record.ownerGaii, record.key, record.version).changes > 0;
  },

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
