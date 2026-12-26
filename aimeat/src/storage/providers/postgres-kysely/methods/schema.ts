/**
 * @file src/storage/providers/postgres-kysely/methods/schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory JSON-schema locks for the Postgres+Kysely backend (SchemaLock table). Backs
 *   validateMemoryWrite (findApplicableSchema runs on EVERY write). Reuses the shared process cache
 *   (schema-lock-cache) + matcher (schema-lock-match) so the resolution logic + 0-DB-after-warmup
 *   behaviour match the other backends exactly.
 * @version-history
 *   2026-12-25 — setAccountSchemas writes 500 rows to a statement: with one statement a lock, an account
 *     that sets thousands held its advisory lock for as many round trips.
 *   2026-12-26 — setSchemaHolder (security review portion 77). Parity with SQLite.
 *   2026-12-25 — The locks of one account are in AccountSchemaLock (Core 6.6); the matching moved to
 *     storage/schema-lock-match.ts. setAccountSchemas counts and stores under one lock per account.
 *   2026-10-16 — deleteSchema(keyPattern, applyTo?): with applyTo it deletes that one row (QA audit S2-04).
 *   v1.0.0 — 2026-07-15 — Phase 5: schema locks on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type { SchemaRecord } from '../../../interface.js';
import { governingLock } from '../../../schema-lock-match.js';
import {
  getCachedAccountLocks, getCachedSchemaLocks, invalidateSchemaLockCache, setCachedAccountLocks, setCachedSchemaLocks,
} from '../../../schema-lock-cache.js';
import type { AccountSchemaLock, SchemaLock } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

function toAccountSchema(r: Selectable<AccountSchemaLock>): SchemaRecord {
  return { ...toSchema(r), account: r.account };
}

function toSchema(r: Omit<Selectable<SchemaLock>, 'id'>): SchemaRecord {
  return {
    keyPattern: r.keyPattern, applyTo: r.applyTo as SchemaRecord['applyTo'],
    schemaJson: r.schemaJson as Record<string, unknown>, schemaMode: r.schemaMode as SchemaRecord['schemaMode'],
    lockedBy: r.lockedBy, setAt: (r.setAt instanceof Date ? r.setAt : new Date(r.setAt)).toISOString(),
    updatedAt: (r.updatedAt instanceof Date ? r.updatedAt : new Date(r.updatedAt)).toISOString(),
    semanticContext: (r.semanticContext ?? undefined) as SchemaRecord['semanticContext'],
  };
}

/** Rows of one INSERT: 9 parameters each, far below the 65535 one statement can bind. */
const LOCKS_PER_INSERT = 500;

/** Write account locks, many rows to a statement. One statement cannot change a row twice, so of two records on one row the later is written. */
async function writeAccountLocks(db: PostgresKyselyStorage['db'], records: readonly SchemaRecord[]): Promise<void> {
  const rows = [...new Map(records.map(r => [`${r.applyTo} ${r.keyPattern}`, {
    account: r.account, keyPattern: r.keyPattern, applyTo: r.applyTo, setAt: new Date(r.setAt),
    schemaJson: jsonb(r.schemaJson), schemaMode: r.schemaMode, lockedBy: r.lockedBy,
    updatedAt: new Date(r.updatedAt), semanticContext: jsonb(r.semanticContext ?? null),
  }])).values()];
  for (let i = 0; i < rows.length; i += LOCKS_PER_INSERT) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.insertInto('AccountSchemaLock').values(rows.slice(i, i + LOCKS_PER_INSERT) as any)
      .onConflict(oc => oc.columns(['account', 'keyPattern', 'applyTo']).doUpdateSet({
        schemaJson: sql`excluded."schemaJson"`, schemaMode: sql`excluded."schemaMode"`, lockedBy: sql`excluded."lockedBy"`,
        updatedAt: sql`excluded."updatedAt"`, semanticContext: sql`excluded."semanticContext"`,
      })).execute();
  }
}

export const schemaMethods = {
  /** The advisory lock holds the account's other calls until this one commits, so each counts the rows before it. */
  async setAccountSchemas(this: PostgresKyselyStorage, records: ReadonlyArray<SchemaRecord & { account: string }>, limit: number): Promise<boolean> {
    const account = records[0]?.account;
    if (!account) return true;
    const stored = await this.transaction(async () => {
      const db = this.db;
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`account-schema-locks:${account}`}))`.execute(db);
      const held = new Set((await db.selectFrom('AccountSchemaLock').select(['keyPattern', 'applyTo']).where('account', '=', account).execute())
        .map(r => `${r.applyTo} ${r.keyPattern}`));
      const added = new Set(records.map(r => `${r.applyTo} ${r.keyPattern}`).filter(k => !held.has(k)));
      if (added.size > 0 && held.size + added.size > limit) return false;
      await writeAccountLocks(db, records);
      return true;
    });
    if (stored) invalidateSchemaLockCache(account);
    return stored;
  },

  async setSchema(this: PostgresKyselyStorage, record: SchemaRecord): Promise<SchemaRecord> {
    if (record.account) {
      await writeAccountLocks(this.db, [record]);
      invalidateSchemaLockCache(record.account);
      return record;
    }
    await this.db.insertInto('SchemaLock').values({
      keyPattern: record.keyPattern, applyTo: record.applyTo, schemaJson: jsonb(record.schemaJson),
      schemaMode: record.schemaMode, lockedBy: record.lockedBy, setAt: new Date(record.setAt),
      updatedAt: new Date(record.updatedAt), semanticContext: jsonb(record.semanticContext ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).onConflict(oc => oc.columns(['applyTo', 'keyPattern']).doUpdateSet({
      schemaJson: jsonb(record.schemaJson), schemaMode: record.schemaMode, lockedBy: record.lockedBy,
      updatedAt: new Date(record.updatedAt), semanticContext: jsonb(record.semanticContext ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)).execute();
    invalidateSchemaLockCache();
    return record;
  },

  async setSchemaHolder(this: PostgresKyselyStorage, lock: Pick<SchemaRecord, 'keyPattern' | 'applyTo'>, from: string, to: string): Promise<boolean> {
    const r = await this.db.updateTable('SchemaLock').set({ lockedBy: to, updatedAt: new Date() })
      .where('keyPattern', '=', lock.keyPattern).where('applyTo', '=', lock.applyTo).where('lockedBy', '=', from).executeTakeFirst();
    const changed = Number(r.numUpdatedRows ?? 0) > 0;
    if (changed) invalidateSchemaLockCache();
    return changed;
  },

  async getSchema(this: PostgresKyselyStorage, keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<SchemaRecord | null> {
    if (account) {
      // 'exact' sorts before 'prefix', so without applyTo the exact row is the one.
      const own = await this.db.selectFrom('AccountSchemaLock').selectAll()
        .where('account', '=', account).where('keyPattern', '=', keyPattern)
        .$if(applyTo !== undefined, q => q.where('applyTo', '=', applyTo as string))
        .orderBy('applyTo').limit(1).executeTakeFirst();
      return own ? toAccountSchema(own) : null;
    }
    if (applyTo) {
      const r = await this.db.selectFrom('SchemaLock').selectAll().where('keyPattern', '=', keyPattern).where('applyTo', '=', applyTo).executeTakeFirst();
      return r ? toSchema(r) : null;
    }
    const exact = await this.db.selectFrom('SchemaLock').selectAll().where('keyPattern', '=', keyPattern).where('applyTo', '=', 'exact').executeTakeFirst();
    if (exact) return toSchema(exact);
    const prefix = await this.db.selectFrom('SchemaLock').selectAll().where('keyPattern', '=', keyPattern).where('applyTo', '=', 'prefix').executeTakeFirst();
    return prefix ? toSchema(prefix) : null;
  },

  async deleteSchema(this: PostgresKyselyStorage, keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<boolean> {
    if (account) {
      const own = await this.db.deleteFrom('AccountSchemaLock').where('account', '=', account).where('keyPattern', '=', keyPattern)
        .$if(applyTo !== undefined, q => q.where('applyTo', '=', applyTo as string)).executeTakeFirst();
      const gone = Number(own.numDeletedRows ?? 0) > 0;
      if (gone) invalidateSchemaLockCache(account);
      return gone;
    }
    let q = this.db.deleteFrom('SchemaLock').where('keyPattern', '=', keyPattern);
    if (applyTo) q = q.where('applyTo', '=', applyTo);
    const r = await q.executeTakeFirst();
    const deleted = Number(r.numDeletedRows ?? 0) > 0;
    if (deleted) invalidateSchemaLockCache();
    return deleted;
  },

  async listSchemas(this: PostgresKyselyStorage, prefix?: string): Promise<SchemaRecord[]> {
    let q = this.db.selectFrom('SchemaLock').selectAll();
    if (prefix) q = q.where('keyPattern', 'like', prefix + '%');
    return (await q.execute()).map(toSchema);
  },

  async listAccountSchemas(this: PostgresKyselyStorage, account: string, prefix?: string): Promise<SchemaRecord[]> {
    let q = this.db.selectFrom('AccountSchemaLock').selectAll().where('account', '=', account);
    if (prefix) q = q.where('keyPattern', 'like', prefix + '%');
    return (await q.execute()).map(toAccountSchema);
  },

  // Runs on EVERY write — resolve against the process-cached locks (loaded once, dropped on
  // set/delete), node-wide first. 0 DB round-trips after warm-up.
  async findApplicableSchema(this: PostgresKyselyStorage, memoryKey: string, account?: string): Promise<SchemaRecord | null> {
    let locks = getCachedSchemaLocks();
    if (!locks) { locks = await this.listSchemas(); setCachedSchemaLocks(locks); }
    if (!account) return governingLock(locks, memoryKey);
    let own = getCachedAccountLocks(account);
    if (!own) { own = await this.listAccountSchemas(account); setCachedAccountLocks(account, own); }
    return governingLock(own.length ? [...locks, ...own] : locks, memoryKey);
  },
};
