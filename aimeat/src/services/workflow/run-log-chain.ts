/**
 * @file src/services/workflow/run-log-chain.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hash chain of a workflow run's log (run-log.ts writes it, the export route checks
 *   it). Every event carries the hash of the event before it (`prevHash`, null on the first) and its
 *   own `hash` = sha256(prevHash + canonical JSON of the event without `hash`), so an event changed
 *   or removed after it was written shows as the first seq whose recomputed hash, prevHash or number
 *   does not match. The storage layer has no update for an event (storage/types/workflow-runs.ts);
 *   this is how a change made around it, directly in the database, is seen.
 *
 *   Canonical JSON is utils/memory-content.ts canonicalJson (keys sorted, RFC 8785 order), so an event
 *   read back from either database hashes to the bytes it was written with.
 * @structure eventCore · eventHash · sealEvent · verifyChain · sha256Hex
 * @usage const row = sealEvent(draft, prev); …; const { ok, broken_at } = verifyChain(rows);
 * @version-history
 *   v1.2.0 — 2026-12-08 — MAX_EVENTS_PER_RUN lives here (run-log.ts re-exports it), so the save's check of a
 *     loop's worst case reads it without importing the log writer (loop-validation.ts).
 *   v1.1.0 — 2026-12-08 — The hash covers the line's holder (ownerGhii) too (security review of L2, F1).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../utils/memory-content.js';
import type { WorkflowRunEventRow } from '../../storage/interface.js';

/** The most events one run's log takes; the last is the `log-full` event of a run stopped for it (run-log.ts). */
export const MAX_EVENTS_PER_RUN = 20_000;

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The fields an event's hash covers: every column but `hash`, null where a column is empty. */
export function eventCore(row: Omit<WorkflowRunEventRow, 'hash'> | WorkflowRunEventRow): Omit<WorkflowRunEventRow, 'hash'> {
  return {
    ownerGhii: row.ownerGhii, runId: row.runId, seq: row.seq, at: row.at, kind: row.kind, stepId: row.stepId ?? null, round: row.round ?? null,
    actor: row.actor ?? null, onBehalfOf: row.onBehalfOf ?? null, model: row.model ?? null, provider: row.provider ?? null,
    provenanceId: row.provenanceId ?? null, outputHash: row.outputHash ?? null, prevHash: row.prevHash ?? null, detail: row.detail ?? null,
  };
}

/** An event's own hash: sha256 of the previous event's hash and the canonical JSON of the event without its hash. */
export function eventHash(row: Omit<WorkflowRunEventRow, 'hash'> | WorkflowRunEventRow): string {
  return sha256Hex((row.prevHash ?? '') + canonicalJson(eventCore(row)));
}

/** An event ready to append: numbered after `prev`, chained to its hash, and hashed. */
export function sealEvent(draft: Omit<WorkflowRunEventRow, 'seq' | 'prevHash' | 'hash'>, prev: { seq: number; hash: string | null }): WorkflowRunEventRow {
  const core = eventCore({ ...draft, seq: prev.seq + 1, prevHash: prev.hash || null });
  return { ...core, hash: eventHash(core) };
}

/**
 * Check a whole log, given in seq order from seq 1: every number follows the one before, every
 * prevHash is the hash before it, and every hash is what its content hashes to. `broken_at` is the
 * first seq that fails, null when none does.
 */
export function verifyChain(rows: WorkflowRunEventRow[]): { ok: boolean; broken_at: number | null } {
  let prevHash: string | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.seq !== i + 1 || (row.prevHash ?? null) !== prevHash || row.hash !== eventHash(row)) {
      return { ok: false, broken_at: row.seq === i + 1 ? row.seq : i + 1 };
    }
    prevHash = row.hash;
  }
  return { ok: true, broken_at: null };
}
