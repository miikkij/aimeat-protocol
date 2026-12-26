/**
 * @file src/storage/providers/sqlite/methods/schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/schema.ts (schemaMethods), so a fix
 *   in one provider finds its twin by file name. Bodies moved verbatim from the files named in the version
 *   history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure schemaMethods
 * @usage Object.assign(SqliteStorage.prototype, schemaMethods) in ../index.ts
 * @version-history
 *   2026-12-26 — setSchemaHolder (security review portion 77). Parity with PostgreSQL.
 *   2026-12-25 — The locks of one account are in account_schema_locks (Core 6.6); the matching moved to
 *     storage/schema-lock-match.ts. setAccountSchemas counts and stores in one transaction.
 *   2026-10-16 — deleteSchema(keyPattern, applyTo?): with applyTo it deletes that one row (QA audit S2-04).
 *   v1.0.0 — 2026-10-05 — setSchema, getSchema, deleteSchema, listSchemas, findApplicableSchema,
 *     deserializeSchema moved here from governance.ts so the file mirrors postgres-kysely/methods/schema.ts
 *     (secaudit 2026-10, M8).
 */
import type { SchemaRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { governingLock } from '../../../schema-lock-match.js';
import {
  getCachedAccountLocks, getCachedSchemaLocks, invalidateSchemaLockCache, setCachedAccountLocks, setCachedSchemaLocks,
} from '../../../schema-lock-cache.js';

export const schemaMethods = {


  // ══════════════════════════════════════════════════════════
  // ── Schema Locking ──
  // ══════════════════════════════════════════════════════════

  async setSchema(this: SqliteStorage, record: SchemaRecord): Promise<SchemaRecord> {
    if (record.account) {
      this.db.prepare(
        `INSERT OR REPLACE INTO account_schema_locks (account, keyPattern, applyTo, schemaJson, schemaMode, lockedBy, setAt, updatedAt, semanticContext)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.account, record.keyPattern, record.applyTo,
        JSON.stringify(record.schemaJson), record.schemaMode,
        record.lockedBy, record.setAt, record.updatedAt,
        record.semanticContext ? JSON.stringify(record.semanticContext) : null,
      );
      invalidateSchemaLockCache(record.account);
      return record;
    }
    this.db.prepare(
      `INSERT OR REPLACE INTO schemas (keyPattern, applyTo, schemaJson, schemaMode, lockedBy, setAt, updatedAt, semanticContext)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.keyPattern, record.applyTo,
      JSON.stringify(record.schemaJson), record.schemaMode,
      record.lockedBy, record.setAt, record.updatedAt,
      record.semanticContext ? JSON.stringify(record.semanticContext) : null,
    );
    invalidateSchemaLockCache();
    return record;
  },

  /** Count and write in one immediate transaction with no await between them. */
  async setAccountSchemas(this: SqliteStorage, records: ReadonlyArray<SchemaRecord & { account: string }>, limit: number): Promise<boolean> {
    const account = records[0]?.account;
    if (!account) return true;
    const stored = this.db.transaction(() => {
      const held = new Set((this.db.prepare('SELECT keyPattern, applyTo FROM account_schema_locks WHERE account = ?')
        .all(account) as Array<{ keyPattern: string; applyTo: string }>).map(r => `${r.applyTo} ${r.keyPattern}`));
      const added = new Set(records.map(r => `${r.applyTo} ${r.keyPattern}`).filter(k => !held.has(k)));
      if (added.size > 0 && held.size + added.size > limit) return false;
      const write = this.db.prepare(
        `INSERT OR REPLACE INTO account_schema_locks (account, keyPattern, applyTo, schemaJson, schemaMode, lockedBy, setAt, updatedAt, semanticContext)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const r of records) {
        write.run(account, r.keyPattern, r.applyTo, JSON.stringify(r.schemaJson), r.schemaMode, r.lockedBy, r.setAt, r.updatedAt,
          r.semanticContext ? JSON.stringify(r.semanticContext) : null);
      }
      return true;
    }).immediate();
    if (stored) invalidateSchemaLockCache(account);
    return stored;
  },

  async setSchemaHolder(this: SqliteStorage, lock: Pick<SchemaRecord, 'keyPattern' | 'applyTo'>, from: string, to: string): Promise<boolean> {
    const result = this.db.prepare('UPDATE schemas SET lockedBy = ?, updatedAt = ? WHERE keyPattern = ? AND applyTo = ? AND lockedBy = ?')
      .run(to, new Date().toISOString(), lock.keyPattern, lock.applyTo, from);
    if (result.changes > 0) invalidateSchemaLockCache();
    return result.changes > 0;
  },

  async getSchema(this: SqliteStorage, keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<SchemaRecord | null> {
    if (account) {
      // 'exact' sorts before 'prefix', so without applyTo the exact row is the one.
      const own = this.db.prepare(`SELECT * FROM account_schema_locks WHERE account = ? AND keyPattern = ?${applyTo ? ' AND applyTo = ?' : ''} ORDER BY applyTo LIMIT 1`)
        .get(account, keyPattern, ...(applyTo ? [applyTo] : [])) as Record<string, unknown> | undefined;
      return own ? this.deserializeSchema(own) : null;
    }
    if (applyTo) {
      const row = this.db.prepare('SELECT * FROM schemas WHERE keyPattern = ? AND applyTo = ?').get(keyPattern, applyTo) as Record<string, unknown> | undefined;
      return row ? this.deserializeSchema(row) : null;
    }
    // Try exact first, then prefix
    const exactRow = this.db.prepare('SELECT * FROM schemas WHERE keyPattern = ? AND applyTo = ?').get(keyPattern, 'exact') as Record<string, unknown> | undefined;
    if (exactRow) return this.deserializeSchema(exactRow);
    const prefixRow = this.db.prepare('SELECT * FROM schemas WHERE keyPattern = ? AND applyTo = ?').get(keyPattern, 'prefix') as Record<string, unknown> | undefined;
    return prefixRow ? this.deserializeSchema(prefixRow) : null;
  },

  async deleteSchema(this: SqliteStorage, keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<boolean> {
    if (account) {
      const own = this.db.prepare(`DELETE FROM account_schema_locks WHERE account = ? AND keyPattern = ?${applyTo ? ' AND applyTo = ?' : ''}`)
        .run(account, keyPattern, ...(applyTo ? [applyTo] : []));
      if (own.changes > 0) invalidateSchemaLockCache(account);
      return own.changes > 0;
    }
    const result = applyTo
      ? this.db.prepare('DELETE FROM schemas WHERE keyPattern = ? AND applyTo = ?').run(keyPattern, applyTo)
      : this.db.prepare('DELETE FROM schemas WHERE keyPattern = ?').run(keyPattern);
    if (result.changes > 0) invalidateSchemaLockCache();
    return result.changes > 0;
  },

  async listSchemas(this: SqliteStorage, prefix?: string): Promise<SchemaRecord[]> {
    let sql = 'SELECT * FROM schemas';
    const params: unknown[] = [];
    if (prefix) { sql += ' WHERE keyPattern LIKE ?'; params.push(prefix + '%'); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeSchema(r));
  },

  async listAccountSchemas(this: SqliteStorage, account: string, prefix?: string): Promise<SchemaRecord[]> {
    const rows = this.db.prepare(`SELECT * FROM account_schema_locks WHERE account = ?${prefix ? ' AND keyPattern LIKE ?' : ''}`)
      .all(account, ...(prefix ? [prefix + '%'] : [])) as Record<string, unknown>[];
    return rows.map(r => this.deserializeSchema(r));
  },

  async findApplicableSchema(this: SqliteStorage, memoryKey: string, account?: string): Promise<SchemaRecord | null> {
    // Resolve against the process-cached locks (loaded once, dropped by setSchema/deleteSchema).
    // findApplicableSchema runs on every write; matching in memory keeps it off the DB after warm-up.
    let locks = getCachedSchemaLocks();
    if (!locks) { locks = await this.listSchemas(); setCachedSchemaLocks(locks); }
    if (!account) return governingLock(locks, memoryKey);
    let own = getCachedAccountLocks(account);
    if (!own) { own = await this.listAccountSchemas(account); setCachedAccountLocks(account, own); }
    return governingLock(own.length ? [...locks, ...own] : locks, memoryKey);
  },

  deserializeSchema(this: SqliteStorage, row: Record<string, unknown>): SchemaRecord {
    const record: SchemaRecord = {
      keyPattern: row.keyPattern as string,
      applyTo: row.applyTo as SchemaRecord['applyTo'],
      schemaJson: JSON.parse(row.schemaJson as string),
      schemaMode: row.schemaMode as SchemaRecord['schemaMode'],
      lockedBy: row.lockedBy as string,
      setAt: row.setAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.semanticContext) record.semanticContext = JSON.parse(row.semanticContext as string);
    if (row.account) record.account = row.account as string;
    return record;
  },
};
