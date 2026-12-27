/**
 * @file src/services/owner/internal/erasure-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One clean-up step of an account erasure. Moved out of services/owner/erasure.ts, which
 *   runs every step through it, when that file passed the 800-line limit (code-files.md); the move
 *   changed nothing.
 * @structure step(label, fn, log, storage, failed)
 * @usage await step('publications', async () => ..., deletionLog, storage, failed);
 * @version-history
 *   2026-12-26 — A turn of the event loop before each step (Jouni, 2026-12-26).
 *   2026-12-16 — Moved from services/owner/erasure.ts.
 */
import { setImmediate as breathe } from 'node:timers/promises';
import type { Storage } from '../../../storage/interface.js';
import { inSavepoint } from '../../record/tolerant-step.js';
import { logger } from '../../../utils/logger.js';

/** Run one clean-up step, recording what it cleared and never letting a broken subsystem block the
 *  erasure. A step that throws is logged and skipped; the label stays out of the log so the caller
 *  can see what did NOT happen. */
export async function step(label: string, fn: () => Promise<string | null>, log: string[], storage: Storage, failed: string[]): Promise<void> {
  // Other requests run between two steps. On SQLite a storage call answers without a turn of the event loop,
  // so all the steps would hold the server as one. The erasure's transaction stays open and whole: a write of
  // another request waits for its end (storage/providers/sqlite/transaction-guard.ts), as on PostgreSQL.
  await breathe();
  try {
    // A savepoint per step: on PostgreSQL a statement the database rejects would otherwise mark the
    // whole transaction failed, and deleteOwner at the end would throw, so one broken step blocked
    // the whole erasure, the opposite of what the header promises (QA audit E6-01).
    const entry = await inSavepoint(storage, fn);
    if (entry) log.push(entry);
  } catch (err) {
    // Every step removes rows stored under the name or the GHII it gives, so a failed one keeps the
    // name reserved (erasure-pending.ts; F-2eeac82ed3).
    failed.push(label);
    logger.warn('eraseOwner: step failed, continuing', { step: label, error: String(err) });
  }
}

