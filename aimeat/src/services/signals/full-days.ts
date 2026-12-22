/**
 * @file src/services/signals/full-days.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The streams whose day has reached MAX_HITS_PER_STREAM_PER_DAY, and the refused hits
 *   that wait to be written.
 *
 *   The daily ceiling bounds the numbers. Without this it did not bound the writes: every refused hit
 *   still read the whole month record and wrote it back to add one to `dropped`. Now the first
 *   refused hit writes, and for the next minute each further one only adds one here, with no read and
 *   no write. After the minute the next refused hit writes the sum. A report adds what is still
 *   waiting, so the owner sees every refusal the running process knows of.
 *
 *   What a restart costs: the refusals of at most the last minute of a flood. The counted hits are
 *   never here.
 * @structure FULL_DAY_WRITE_EVERY_MS · MAX_FULL_DAYS · noteRefused · markFull · waitingFor · written ·
 *   forgetFull · forgetFullDaysOf · resetFullDays (tests)
 * @usage if (noteRefused(id, day) === 'waits') return { counted: false, reason: 'daily-cap' };
 * @version-history
 *   v1.0.1 — 2026-12-23 — forgetFullDaysOf: an erased account's full days do not stay for the next holder
 *     of its name (security review portion 37, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37, F-e428e3fea3).
 */

/** At most one write of the refused count per stream in this time. */
export const FULL_DAY_WRITE_EVERY_MS = 60_000;
/** Streams held at once. Each took a full day of counted hits to get here, so real use holds a few. */
export const MAX_FULL_DAYS = 1_000;

interface FullDay { day: string; waiting: number; nextWriteAt: number }

// process-local: a second process keeps its own waiting count and writes it itself, at most once a
// minute per process; the two meet in the month record's version check.
const fullDays = new Map<string, FullDay>();

/**
 * A hit for `id` (owner and month key) on `day`. `waits`: the day is known to be full and the hit is
 * counted as refused here. `write`: the same, and this caller writes the waiting sum now. `open`: the
 * day is not known to be full.
 */
export function noteRefused(id: string, day: string): 'open' | 'waits' | 'write' {
  const full = fullDays.get(id);
  if (!full || full.day !== day) return 'open';
  full.waiting += 1;
  if (Date.now() < full.nextWriteAt) return 'waits';
  // Moved before the write starts, so of the hits that arrive together one writes.
  full.nextWriteAt = Date.now() + FULL_DAY_WRITE_EVERY_MS;
  return 'write';
}

/** The record says the day is full. Keeps the waiting count of a day that was already known. */
export function markFull(id: string, day: string): void {
  const known = fullDays.get(id);
  if (known) { known.day = day; return; }
  if (fullDays.size >= MAX_FULL_DAYS) {
    const oldest = fullDays.keys().next().value;
    if (oldest !== undefined) fullDays.delete(oldest);
  }
  fullDays.set(id, { day, waiting: 0, nextWriteAt: Date.now() + FULL_DAY_WRITE_EVERY_MS });
}

/** Refused hits not in the record yet. */
export function waitingFor(id: string): number {
  return fullDays.get(id)?.waiting ?? 0;
}

/** `count` waiting refusals are now in the record. */
export function written(id: string, count: number): void {
  const full = fullDays.get(id);
  if (full) full.waiting = Math.max(0, full.waiting - count);
}

/** The stream is gone or off, or the record says the day has room: ask the record again. */
export function forgetFull(id: string): void {
  fullDays.delete(id);
}

/** Every stream of one owner: the account is erased, and its GHII is free for the next person. */
export function forgetFullDaysOf(ownerGhii: string): void {
  for (const id of fullDays.keys()) if (id.startsWith(`${ownerGhii}|`)) fullDays.delete(id);
}

/** Test seam: the map is process-local and would otherwise leak between cases. */
export function resetFullDays(): void {
  fullDays.clear();
}
