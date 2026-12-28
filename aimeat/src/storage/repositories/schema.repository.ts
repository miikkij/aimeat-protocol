/**
 * @file src/storage/repositories/schema.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface segment for locked memory schemas (CSM/MSM) — the contract each
 *   backend implements to set/get/delete/list schemas and resolve the schema applicable to a memory key.
 *
 * @structure
 *   - SchemaRepository: interface with setSchema, setAccountSchemas, setOrganismSchemas, getSchema
 *     (exact|prefix), deleteSchema, listSchemas, listAccountSchemas, findApplicableSchema
 *
 * @version-history
 *   2026-12-28 — setAccountSchemas counts and stores the account's locks under `csm.` too (portion 87, F-1).
 *   2026-12-26 — setSchemaHolder: one lock's holder changed only while it is the one named (portion 77).
 *   2026-12-26 — setOrganismSchemas, and both batch writes take LockLimits and answer the limit met. The
 *     lists give the locks without their schemas with `heads` (security review portion 72).
 *   2026-12-25 — A lock of one account: `account` on getSchema, deleteSchema and findApplicableSchema, and
 *     listAccountSchemas. listSchemas answers the node-wide locks only.
 *     setAccountSchemas stores an account's locks inside its limit in one step.
 *   2026-10-16 — deleteSchema takes an optional applyTo, so one row of a pattern can go without the
 *     other principal's row beside it (QA audit S2-04).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { SchemaLockHead, SchemaRecord } from '../interface.js';
import type { CsmLocksOf, LockLimitHit, LockLimits } from '../schema-lock-size.js';

export interface SchemaRepository {
  /** Stores the lock where it belongs: with `record.account` that account's, without it node-wide. */
  setSchema(record: SchemaRecord): Promise<SchemaRecord>;
  /**
   * Stores locks of ONE account (each record names it), all or none: the limit that the change would go
   * over (storage/schema-lock-size.ts), and nothing written, or null. Counted and written in one step, so
   * simultaneous calls never pass a limit together. `csm`: the node-wide locks under `csm.` its principals
   * hold count with them, and the new ones in it are stored node-wide in the same step.
   */
  setAccountSchemas(records: ReadonlyArray<SchemaRecord & { account: string }>, limits: LockLimits, csm?: CsmLocksOf): Promise<LockLimitHit | null>;
  /** The same for node-wide locks on the keys of ONE organism, against all the locks on its keys. */
  setOrganismSchemas(organismId: string, records: readonly SchemaRecord[], limits: LockLimits): Promise<LockLimitHit | null>;
  /**
   * Give one node-wide lock another holder, in one statement and only while `from` holds it. False, and
   * nothing written, when the lock is gone or has another holder. The rest of the lock stays as it is.
   */
  setSchemaHolder(lock: Pick<SchemaRecord, 'keyPattern' | 'applyTo'>, from: string, to: string): Promise<boolean>;
  /** The node-wide lock on a pattern, or with `account` that account's own. Never one for the other. */
  getSchema(keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<SchemaRecord | null>;
  /** Without `applyTo`, both rows of the pattern; with it, that one row. `account` as in getSchema. */
  deleteSchema(keyPattern: string, applyTo?: 'exact' | 'prefix', account?: string): Promise<boolean>;
  /**
   * The node-wide locks. With `heads` they come without their schemas: every caller that needs no schema
   * asks so, because the schemas of a whole node can take more memory than the process has.
   */
  listSchemas(prefix: string | undefined, opts: { heads: true }): Promise<SchemaLockHead[]>;
  listSchemas(prefix?: string): Promise<SchemaRecord[]>;
  /** The locks of one account. `heads` as in listSchemas. */
  listAccountSchemas(account: string, prefix: string | undefined, opts: { heads: true }): Promise<SchemaLockHead[]>;
  listAccountSchemas(account: string, prefix?: string): Promise<SchemaRecord[]>;
  /**
   * The lock that governs a key in the namespace of `account`: out of the node-wide locks and that
   * account's own. Without `account` (an extension's, an organism's or a visitor's namespace) out of
   * the node-wide ones.
   */
  findApplicableSchema(memoryKey: string, account?: string): Promise<SchemaRecord | null>;
}
