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
 *   2026-12-28 — setAccountSchemas counts and stores the account's locks under `csm.` with its own (security
 *     review portion 87, F-1). Parity with PostgreSQL.
 *   2026-12-26 — setSchemaHolder (security review portion 77). Parity with PostgreSQL.
 *   2026-12-26 — setOrganismSchemas, the size of each lock (`bytes`), and lists without the schemas
 *     (`heads`); findApplicableSchema is storage/schema-lock-find.ts (security review portion 72).
 *   2026-12-25 — The locks of one account are in account_schema_locks (Core 6.6); the matching moved to
 *     storage/schema-lock-match.ts. setAccountSchemas counts and stores in one transaction.
 *   2026-10-16 — deleteSchema(keyPattern, applyTo?): with applyTo it deletes that one row (QA audit S2-04).
 *   v1.0.0 — 2026-10-05 — setSchema, getSchema, deleteSchema, listSchemas, findApplicableSchema,
 *     deserializeSchema moved here from governance.ts so the file mirrors postgres-kysely/methods/schema.ts
 *     (secaudit 2026-10, M8).
 */
import type { SchemaLockHead, SchemaRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { invalidateSchemaLockCache } from '../../../schema-lock-cache.js';
import { findGoverningLock } from '../../../schema-lock-find.js';
import { lockBytes, lockLimitHit, lockRowKey, type CsmLocksOf, type HeldLock, type LockLimitHit, type LockLimits } from '../../../schema-lock-size.js';

/** The size of a stored lock. A row from before the column has none, and its text is measured. */
const BYTES = `COALESCE(bytes, LENGTH(CAST(schemaJson AS BLOB)) + COALESCE(LENGTH(CAST(semanticContext AS BLOB)), 0))`;
const HEAD = `keyPattern, applyTo, schemaMode, lockedBy, setAt, updatedAt, semanticContext IS NOT NULL AS hasSemantic, ${BYTES} AS bytes`;

const SET_NODE_WIDE = `INSERT OR REPLACE INTO schemas (keyPattern, applyTo, schemaJson, schemaMode, lockedBy, setAt, updatedAt, semanticContext, bytes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const SET_ACCOUNTS = `INSERT OR REPLACE INTO account_schema_locks (account, keyPattern, applyTo, schemaJson, schemaMode, lockedBy, setAt, updatedAt, semanticContext, bytes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
/** The locks under `csm.` one account's principals hold (CsmLocksOf). '/' follows '.' in the byte order of the index. */
const CSM_LOCKS_OF = `SELECT keyPattern, applyTo, ${BYTES} AS bytes FROM schemas
  WHERE keyPattern >= 'csm.' AND keyPattern < 'csm/' AND (lockedBy = ? OR lockedBy = ? OR substr(lockedBy, ?) = ?)`;
/** The values of a lock row, in the order both statements name them. */
const valuesOf = (r: SchemaRecord): unknown[] => [
  r.keyPattern, r.applyTo, JSON.stringify(r.schemaJson), r.schemaMode, r.lockedBy, r.setAt, r.updatedAt,
  r.semanticContext ? JSON.stringify(r.semanticContext) : null, lockBytes(r),
];

type HeadRow = Omit<SchemaLockHead, 'hasSemantic'> & { hasSemantic: number };
const headOf = (r: HeadRow): SchemaLockHead => ({
  keyPattern: r.keyPattern, applyTo: r.applyTo, schemaMode: r.schemaMode, lockedBy: r.lockedBy, setAt: r.setAt, updatedAt: r.updatedAt,
  hasSemantic: r.hasSemantic === 1, bytes: r.bytes, ...(r.account ? { account: r.account } : {}),
});

const heldOf = (rows: unknown[]): HeldLock[] => (rows as Array<Pick<SchemaRecord, 'keyPattern' | 'applyTo'> & { bytes: number }>)
  .map(r => ({ row: lockRowKey(r), bytes: r.bytes }));
const addsOf = (records: readonly SchemaRecord[]): HeldLock[] => records.map(r => ({ row: lockRowKey(r), bytes: lockBytes(r) }));

export const schemaMethods = {


  // ══════════════════════════════════════════════════════════
  // ── Schema Locking ──
  // ══════════════════════════════════════════════════════════

  async setSchema(this: SqliteStorage, record: SchemaRecord): Promise<SchemaRecord> {
    if (record.account) {
      this.db.prepare(SET_ACCOUNTS).run(record.account, ...valuesOf(record));
      invalidateSchemaLockCache(record.account);
      return record;
    }
    this.db.prepare(SET_NODE_WIDE).run(...valuesOf(record));
    invalidateSchemaLockCache();
    return record;
  },

  /** Count and write in one immediate transaction with no await between them. */
  async setAccountSchemas(this: SqliteStorage, records: ReadonlyArray<SchemaRecord & { account: string }>, limits: LockLimits, csm?: CsmLocksOf): Promise<LockLimitHit | null> {
    const account = csm?.account ?? records[0]?.account;
    const nodeWide = csm?.records ?? [];
    if (!account || records.length + nodeWide.length === 0) return null;
    const hit = this.db.transaction(() => {
      const held = heldOf(this.db.prepare(`SELECT keyPattern, applyTo, ${BYTES} AS bytes FROM account_schema_locks WHERE account = ?`).all(account));
      if (csm) held.push(...heldOf(this.db.prepare(CSM_LOCKS_OF).all(csm.account, csm.ghii, -(csm.ghii.length + 1), `#${csm.ghii}`)));
      const over = lockLimitHit(held, addsOf([...records, ...nodeWide]), limits);
      if (over) return over;
      const write = this.db.prepare(SET_ACCOUNTS);
      for (const r of records) write.run(account, ...valuesOf(r));
      const share = this.db.prepare(SET_NODE_WIDE);
      for (const r of nodeWide) share.run(...valuesOf(r));
      return null;
    }).immediate();
    if (!hit && records.length) invalidateSchemaLockCache(account);
    if (!hit && nodeWide.length) invalidateSchemaLockCache();
    return hit;
  },

  /**
   * Counts and writes in one transaction, each lock by setSchema.
   * '/' follows '.' in the byte order the key is indexed by, so the range is the organism's keys.
   */
  async setOrganismSchemas(this: SqliteStorage, organismId: string, records: readonly SchemaRecord[], limits: LockLimits): Promise<LockLimitHit | null> {
    if (records.length === 0) return null;
    const root = `organism.${organismId}`;
    const hit = await this.transaction(async () => {
      const held = heldOf(this.db.prepare(`SELECT keyPattern, applyTo, ${BYTES} AS bytes FROM schemas WHERE keyPattern = ? OR (keyPattern >= ? AND keyPattern < ?)`)
        .all(root, `${root}.`, `${root}/`));
      const over = lockLimitHit(held, addsOf(records), limits);
      if (!over) for (const r of records) await this.setSchema(r);
      return over;
    });
    if (!hit) invalidateSchemaLockCache();
    return hit;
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

  async listSchemas(this: SqliteStorage, prefix?: string, opts?: { heads: true }): Promise<SchemaRecord[]> {
    const rows = this.db.prepare(`SELECT ${opts?.heads ? HEAD : '*'} FROM schemas${prefix ? ' WHERE keyPattern LIKE ?' : ''}`)
      .all(...(prefix ? [prefix + '%'] : []));
    // A caller that asks for heads gets the type without the schema (SchemaRepository).
    if (opts?.heads) return (rows as HeadRow[]).map(headOf) as SchemaRecord[];
    return (rows as Record<string, unknown>[]).map(r => this.deserializeSchema(r));
  },

  async listAccountSchemas(this: SqliteStorage, account: string, prefix?: string, opts?: { heads: true }): Promise<SchemaRecord[]> {
    const rows = this.db.prepare(`SELECT ${opts?.heads ? `account, ${HEAD}` : '*'} FROM account_schema_locks WHERE account = ?${prefix ? ' AND keyPattern LIKE ?' : ''}`)
      .all(account, ...(prefix ? [prefix + '%'] : []));
    if (opts?.heads) return (rows as HeadRow[]).map(headOf) as SchemaRecord[];
    return (rows as Record<string, unknown>[]).map(r => this.deserializeSchema(r));
  },

  async findApplicableSchema(this: SqliteStorage, memoryKey: string, account?: string): Promise<SchemaRecord | null> {
    return findGoverningLock(this, memoryKey, account);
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
