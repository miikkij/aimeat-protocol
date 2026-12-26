/**
 * @file src/storage/types/schema-locks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schema lock: the whole record, and the record without its schema.
 * @structure SchemaRecord · SchemaLockHead
 * @version-history
 *   2026-12-26 — SchemaRecord extracted from types/apps.ts (max-file-lines). SchemaLockHead: a schema lock
 *     without its schema (security review portion 72).
 */
import type { SemanticContext } from './common.js';

export interface SchemaRecord {
  keyPattern: string;         // memory key name or prefix
  applyTo: 'exact' | 'prefix'; // 'exact' = this key only, 'prefix' = this and all sub-keys
  schemaJson: Record<string, unknown>; // JSON Schema object
  schemaMode: 'open' | 'strict';      // open = additionalProperties: true, strict = false
  lockedBy: string;           // GAII or GHII that set the schema
  setAt: string;              // ISO timestamp
  updatedAt: string;          // ISO timestamp
  semanticContext?: SemanticContext;  // Phase 0.7 — optional JSON-LD-compatible semantic type
  /**
   * The account (bare owner name) whose records the lock governs. Absent on a node-wide lock: an
   * organism's, a registered CSM's, the node's own and the operator's. It is part of the lock's key
   * (services/schema-lock/account.ts decides it).
   */
  account?: string;
}

/** A schema lock without its schema: what a list, a count and the choice of the governing lock need. */
export type SchemaLockHead = Omit<SchemaRecord, 'schemaJson' | 'semanticContext'> & {
  hasSemantic?: boolean;
  /** The size of the schema and its semantic context (storage/schema-lock-size.ts lockBytes). */
  bytes?: number;
};
