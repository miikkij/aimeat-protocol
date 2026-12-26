/**
 * @file src/services/workflow/internal/run-log-chain.ts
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
 * @structure eventCore · eventHash · sealEvent · verifyChain · verifyLog · sha256Hex
 * @usage const row = sealEvent(draft, prev); …; const { ok, broken_at } = verifyChain(rows);
 * @version-history
 *   v1.3.0 — 2026-12-23 — verifyLog: events taken off the end of a log show too, against the run's own mark and
 *     the end event an ended run has (security review portion 39, F-dc62a5f7e2).
 *   v1.2.0 — 2026-12-08 — MAX_EVENTS_PER_RUN lives here (run-log.ts re-exports it), so the save's check of a
 *     loop's worst case reads it without importing the log writer (loop-validation.ts).
 *   v1.1.0 — 2026-12-08 — The hash covers the line's holder (ownerGhii) too (security review of L2, F1).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../utils/memory-content.js';
import type { WorkflowRunEventRow } from '../../../storage/interface.js';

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

/** The verdict on a run's whole log. `missing: 'end'`: what is stored verifies, and the events from `broken_at` on are gone. */
export interface LogVerdict { ok: boolean; broken_at: number | null; missing?: 'end' }

/** The event an ended run's log ends with; `log-full` is the last one a full log takes. */
const END_EVENTS = new Set(['run-ended', 'run-cancelled', 'log-full']);

/**
 * Check a run's log against the run: the chain, then its end. A chain says nothing of events taken off its
 * end, so the run's own mark (WorkflowRun.logged) says how far the log was written and with which hash,
 * and the log of an ended run holds an end event. The log can be ahead of the mark: the
 * engine writes events before it saves the run. A run with neither a mark nor an event was never logged.
 */
export function verifyLog(rows: WorkflowRunEventRow[], run: { logged?: { seq: number; hash: string }; ended: boolean }): LogVerdict {
  const chain = verifyChain(rows);
  if (!chain.ok) return chain;
  const mark = run.logged;
  if (mark && mark.seq > rows.length) return { ok: false, broken_at: rows.length + 1, missing: 'end' };
  // The whole log written again with other content chains well, and its hash at the mark is another one.
  if (mark && mark.seq > 0 && rows[mark.seq - 1]!.hash !== mark.hash) return { ok: false, broken_at: mark.seq };
  if (run.ended && (rows.length > 0 || mark) && !rows.some(r => END_EVENTS.has(r.kind))) return { ok: false, broken_at: rows.length + 1, missing: 'end' };
  return chain;
}
