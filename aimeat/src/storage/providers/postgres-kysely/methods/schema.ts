/**
 * @file src/storage/providers/postgres-kysely/methods/schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory JSON-schema locks for the Postgres+Kysely backend (SchemaLock table). Backs
 *   validateMemoryWrite (findApplicableSchema runs on EVERY write). Which lock governs a key is decided by
 *   the shared schema-lock-find.ts, so both backends answer alike and read nothing once the locks are cached.
 * @version-history
 *   2026-12-28 — setAccountSchemas counts and stores the account's locks under `csm.` with its own (security
 *     review portion 87, F-1). Parity with SQLite.
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-26 — setOrganismSchemas, the size of each lock (`bytes`), and lists without the schemas
 *     (`heads`); findApplicableSchema is storage/schema-lock-find.ts (security review portion 72).
 *   2026-12-25 — setAccountSchemas writes 500 rows to a statement: with one statement a lock, an account
 *     that sets thousands held its advisory lock for as many round trips.
 *   2026-12-26 — setSchemaHolder (security review portion 77). Parity with SQLite.
 *   2026-12-25 — The locks of one account are in AccountSchemaLock (Core 6.6); the matching moved to
 *     storage/schema-lock-match.ts. setAccountSchemas counts and stores under one lock per account.
 *   2026-10-16 — deleteSchema(keyPattern, applyTo?): with applyTo it deletes that one row (QA audit S2-04).
 *   v1.0.0 — 2026-07-15 — Phase 5: schema locks on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type { SchemaLockHead, SchemaRecord } from '../../../interface.js';
import { invalidateSchemaLockCache } from '../../../schema-lock-cache.js';
import { findGoverningLock } from '../../../schema-lock-find.js';
import { lockBytes, lockLimitHit, lockRowKey, type CsmLocksOf, type HeldLock, type LockLimitHit, type LockLimits } from '../../../schema-lock-size.js';
import type { AccountSchemaLock, Json, SchemaLock } from '../db-types.js';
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

/** The columns of a lock without its schema. An absent semantic context is stored as the JSON null. */
const HEAD = ['keyPattern', 'applyTo', 'schemaMode', 'lockedBy', 'setAt', 'updatedAt'] as const;
const CONTEXT = sql`NULLIF("semanticContext", 'null'::jsonb)`;
const hasSemantic = sql<boolean>`${CONTEXT} IS NOT NULL`.as('hasSemantic');
/** The size of a stored lock. A row from before the column has none, and its text is measured. */
const bytes = sql<number>`COALESCE("bytes", octet_length("schemaJson"::text) + COALESCE(octet_length(${CONTEXT}::text), 0))`.as('bytes');

type HeadRow = Pick<Selectable<SchemaLock>, typeof HEAD[number]> & { account?: string; hasSemantic: boolean; bytes: number };
const headOf = (r: HeadRow): SchemaLockHead => ({
  keyPattern: r.keyPattern, applyTo: r.applyTo as SchemaRecord['applyTo'], schemaMode: r.schemaMode as SchemaRecord['schemaMode'],
  lockedBy: r.lockedBy, setAt: new Date(r.setAt).toISOString(), updatedAt: new Date(r.updatedAt).toISOString(),
  hasSemantic: r.hasSemantic, bytes: r.bytes, ...(r.account ? { account: r.account } : {}),
});

const heldOf = (rows: ReadonlyArray<{ keyPattern: string; applyTo: string; bytes: number }>): HeldLock[] =>
  rows.map(r => ({ row: lockRowKey({ keyPattern: r.keyPattern, applyTo: r.applyTo as SchemaRecord['applyTo'] }), bytes: r.bytes }));
const addsOf = (records: readonly SchemaRecord[]): HeldLock[] => records.map(r => ({ row: lockRowKey(r), bytes: lockBytes(r) }));

/** Rows of one INSERT: 10 parameters each at most, far below the 65535 one statement can bind. */
const LOCKS_PER_INSERT = 500;

/** What a lock set again changes. `setAt` stays the first one's. */
const REPLACED = {
  schemaJson: sql<Json>`excluded."schemaJson"`, schemaMode: sql<string>`excluded."schemaMode"`, lockedBy: sql<string>`excluded."lockedBy"`,
  updatedAt: sql<Date>`excluded."updatedAt"`, semanticContext: sql<Json | null>`excluded."semanticContext"`, bytes: sql<number | null>`excluded."bytes"`,
};

const rowOf = (r: SchemaRecord) => ({
  keyPattern: r.keyPattern, applyTo: r.applyTo, setAt: new Date(r.setAt),
  schemaJson: jsonb(r.schemaJson), schemaMode: r.schemaMode, lockedBy: r.lockedBy,
  updatedAt: new Date(r.updatedAt), semanticContext: jsonb(r.semanticContext ?? null), bytes: lockBytes(r),
});

/** The records in groups for one statement each. One statement cannot change a row twice, so of two records on one row the later is written. */
function* insertGroups(records: readonly SchemaRecord[]): Generator<SchemaRecord[]> {
  const last = [...new Map(records.map(r => [lockRowKey(r), r])).values()];
  for (let i = 0; i < last.length; i += LOCKS_PER_INSERT) yield last.slice(i, i + LOCKS_PER_INSERT);
}

async function writeAccountLocks(db: PostgresKyselyStorage['db'], records: readonly SchemaRecord[]): Promise<void> {
  for (const group of insertGroups(records)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.insertInto('AccountSchemaLock').values(group.map(r => ({ account: r.account, ...rowOf(r) })) as any)
      .onConflict(oc => oc.columns(['account', 'keyPattern', 'applyTo']).doUpdateSet(REPLACED)).execute();
  }
}

async function writeNodeWideLock(db: PostgresKyselyStorage['db'], record: SchemaRecord): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await db.insertInto('SchemaLock').values(rowOf(record) as any)
    .onConflict(oc => oc.columns(['applyTo', 'keyPattern']).doUpdateSet(REPLACED)).execute();
}

export const schemaMethods = {
  /** The advisory lock holds the account's other calls until this one commits, so each counts the rows before it. */
  async setAccountSchemas(this: PostgresKyselyStorage, records: ReadonlyArray<SchemaRecord & { account: string }>, limits: LockLimits, csm?: CsmLocksOf): Promise<LockLimitHit | null> {
    const account = csm?.account ?? records[0]?.account;
    const nodeWide = csm?.records ?? [];
    if (!account || records.length + nodeWide.length === 0) return null;
    const hit = await this.transaction(async () => {
      const db = this.db;
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`account-schema-locks:${account}`}))`.execute(db);
      const held = await db.selectFrom('AccountSchemaLock').select(['keyPattern', 'applyTo', bytes]).where('account', '=', account).execute();
      // The locks under `csm.` the account's principals hold (CsmLocksOf).
      const shared = csm ? await db.selectFrom('SchemaLock').select(['keyPattern', 'applyTo', bytes]).where(sql<boolean>`starts_with("keyPattern", 'csm.')`)
        .where(eb => eb.or([eb('lockedBy', '=', csm.account), eb('lockedBy', '=', csm.ghii), sql<boolean>`right("lockedBy", ${csm.ghii.length + 1}::int) = ${`#${csm.ghii}`}`])).execute() : [];
      const over = lockLimitHit(heldOf([...held, ...shared]), addsOf([...records, ...nodeWide]), limits);
      if (over) return over;
      await writeAccountLocks(db, records);
      for (const r of nodeWide) await writeNodeWideLock(db, r);
      return null;
    });
    if (!hit && records.length) invalidateSchemaLockCache(account);
    if (!hit && nodeWide.length) invalidateSchemaLockCache();
    return hit;
  },

  /** As setAccountSchemas, with one advisory lock per organism, and each lock by setSchema. */
  async setOrganismSchemas(this: PostgresKyselyStorage, organismId: string, records: readonly SchemaRecord[], limits: LockLimits): Promise<LockLimitHit | null> {
    if (records.length === 0) return null;
    const root = `organism.${organismId}`;
    const hit = await this.transaction(async () => {
      const db = this.db;
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`organism-schema-locks:${organismId}`}))`.execute(db);
      const held = await db.selectFrom('SchemaLock').select(['keyPattern', 'applyTo', bytes])
        .where(eb => eb.or([eb('keyPattern', '=', root), sql<boolean>`starts_with("keyPattern", ${`${root}.`})`])).execute();
      const over = lockLimitHit(heldOf(held), addsOf(records), limits);
      if (!over) for (const r of records) await this.setSchema(r);
      return over;
    });
    if (!hit) invalidateSchemaLockCache();
    return hit;
  },

  async setSchema(this: PostgresKyselyStorage, record: SchemaRecord): Promise<SchemaRecord> {
    if (record.account) await writeAccountLocks(this.db, [record]);
    else await writeNodeWideLock(this.db, record);
    invalidateSchemaLockCache(record.account);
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

  async listSchemas(this: PostgresKyselyStorage, prefix?: string, opts?: { heads: true }): Promise<SchemaRecord[]> {
    if (opts?.heads) {
      const rows = await this.db.selectFrom('SchemaLock').select([...HEAD, hasSemantic, bytes])
        .$if(!!prefix, q => q.where('keyPattern', 'like', `${prefix}%`)).orderBy('keyPattern').orderBy('id').execute();
      // A caller that asks for heads gets the type without the schema (SchemaRepository).
      return rows.map(headOf) as SchemaRecord[];
    }
    let q = this.db.selectFrom('SchemaLock').selectAll();
    if (prefix) q = q.where('keyPattern', 'like', prefix + '%');
    return (await q.orderBy('keyPattern').orderBy('id').execute()).map(toSchema);
  },

  async listAccountSchemas(this: PostgresKyselyStorage, account: string, prefix?: string, opts?: { heads: true }): Promise<SchemaRecord[]> {
    if (opts?.heads) {
      const rows = await this.db.selectFrom('AccountSchemaLock').select(['account', ...HEAD, hasSemantic, bytes]).where('account', '=', account)
        .$if(!!prefix, q => q.where('keyPattern', 'like', `${prefix}%`)).orderBy('keyPattern').orderBy('applyTo').execute();
      return rows.map(headOf) as SchemaRecord[];
    }
    let q = this.db.selectFrom('AccountSchemaLock').selectAll().where('account', '=', account);
    if (prefix) q = q.where('keyPattern', 'like', prefix + '%');
    return (await q.orderBy('keyPattern').orderBy('applyTo').execute()).map(toAccountSchema);
  },

  // Runs on EVERY write, and reads nothing once the locks are cached.
  async findApplicableSchema(this: PostgresKyselyStorage, memoryKey: string, account?: string): Promise<SchemaRecord | null> {
    return findGoverningLock(this, memoryKey, account);
  },
};
