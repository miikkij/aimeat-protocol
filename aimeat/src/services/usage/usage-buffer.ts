/**
 * @file src/services/usage/usage-buffer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one write door for the usage call stream. Every measured call anywhere in the
 *   node goes through `recordUsageCall`, which buffers in memory and flushes on an interval.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   WHY BUFFERED, AND WHY THIS IS NOT THE BILLING PATH. A call must never wait on a metrics write,
 *   and a metrics write must never be able to fail a call. That trade means at most one flush
 *   window is lost on a hard kill, which is fine for reporting and is exactly why the money paths
 *   (AgentUsageDaily, the budget alerts, the morsel settlement) stay synchronous and do not move
 *   behind this buffer. Reporting may be approximate at the edge; a ledger may not.
 *
 *   WHY IT IS SYNCHRONOUS AND RETURNS VOID. A door that could `await` this would eventually be
 *   written to `await` it inside a request path, and then a slow database would be a slow node. The
 *   signature refuses that: there is nothing to await and nothing to catch.
 * @structure
 *   - initUsageBuffer(storage, ms) -- wire storage + start the flush interval
 *   - recordUsageCall(input)       -- buffer one call (fire and forget, never throws)
 *   - pendingUsageCalls(filter)    -- the unflushed tail, so a just-made call is not invisible
 *   - readWithWaitingCalls(f, read) -- a read of the stored calls with the waiting ones beside it
 *   - flushUsageBuffer()           -- write the buffer out
 *   - storeWaitingCalls()          -- the same, and a write in progress ends first
 *   - shutdownUsageBuffer()        -- stop the interval + final flush
 *   - holdUsageForErasure(account) -- an account erasure: drop its calls, keep none until released
 * @usage
 *   import { recordUsageCall } from '../services/usage/usage-buffer.js';
 *   recordUsageCall({ ownerGhii, surface: 'mcp', coordinate: toolName, outcome: 'ok', durationMs });
 * @version-history
 *   2026-12-30 — The reason of a call is kept as text a database stores, at most 2048 characters: one row
 *     it refuses lost the whole window (security review portion 98, V3-5).
 *   2026-12-26 — A call recorded while its seller's erasure runs names the pseudonym in its product and app
 *     too (Jouni; security review U3-4).
 *   2026-12-23 — readWithWaitingCalls(): a read beside a write in progress missed the calls being
 *     written, which were in neither the buffer nor the database (security review portion 49).
 *   2026-12-23 — The final flush waits for a write in progress; an erasure stores the waiting calls of
 *     others first, so the ones that name the account get its pseudonym, and a call of another recorded
 *     while the erasure runs names a pseudonym at once (security review portion 49).
 *   2026-12-16 — pendingUsageCalls asks UsageCallFilter.mcpServerId as the storage does (security review
 *     portion 21, coherence C3).
 *   2026-11-24 — A call records `answerChars`, the size of the text it answered with (0 when the
 *     caller names none).
 *   v1.3.0 — 2026-11-14 — holdUsageForErasure: the erasure drops the account's waiting calls and waits
 *     for a write in progress before its cascade, and no call of the account is kept until it ends. A
 *     call that waited was stored after the cascade had deleted the account's calls (register finding
 *     f-2026-11-13-write-buffers-and-erasure).
 *   v1.2.0 — 2026-10-25 — The flush interval is the caller's (usage.buffer_ms from the config), not
 *     AIMEAT_USAGE_BUFFER_MS read at import.
 *   v1.1.0 — 2026-10-08 — onUsageRecorded(): a listener told of every call as it is recorded.
 *   v1.0.0 — 2026-08-14 — Initial: the buffered ingest door for the usage call stream.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, UsageCallRecord, UsageCallInput, UsageCallFilter } from '../../storage/interface.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { logger } from '../../utils/logger.js';
import { cutText } from '../../utils/stored-value.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { usageWithoutSeller, type SellerSide } from '../../storage/erased-seller-names.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

/**
 * Flush cadence when the caller names none. A dashboard reading raw calls is at most this stale, plus
 * the fold's own lag. The node passes usage.buffer_ms (config.usageBufferMs) at start.
 */
const DEFAULT_FLUSH_INTERVAL_MS = 15_000;

/**
 * Hard ceiling on the unflushed buffer. If storage is down, telemetry must degrade rather than grow
 * until the process dies: past this, the OLDEST entries drop. Losing the oldest reporting rows is a
 * gap in a chart; running out of memory takes the node with it.
 */
const MAX_BUFFERED = 20_000;

let storageRef: Storage | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushing = false;
/** The write in progress, or the last one: the final flush waits for it (shutdownUsageBuffer). */
// process-local: each process ends its own writes before its own final flush; a second one has its own.
let lastWrite: Promise<void> = Promise.resolve();
let buffer: UsageCallRecord[] = [];
let droppedSinceLastWarning = 0;
/** The accounts whose erasure runs now, whose calls are not kept, and the write in progress an
 *  erasure waits for (holdUsageForErasure). */
const erasing = new ErasureHolds();
const listeners: Array<(call: UsageCallRecord) => void> = [];

/**
 * Be told of every call as it is recorded, synchronously. For a counter that reads the same stream
 * (AI visibility's agent calls, services/visibility/agent-experience.ts). A listener must be cheap
 * and must not throw; a throw is logged and the call is recorded anyway. Returns the unsubscribe.
 */
export function onUsageRecorded(listener: (call: UsageCallRecord) => void): () => void {
  listeners.push(listener);
  return () => {
    const i = listeners.indexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}

/**
 * The reason of a call as text a database stores: another server's or a model's words arrive here, and
 * one row the database refuses fails the insert of the whole window, every account's rows with it.
 */
function reasonText(raw: unknown): string {
  return (cutText(raw, INPUT_LIMITS.line) ?? '').replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '');
}

/**
 * Buffer one call. Never throws and never blocks: a door records what happened and gets on with
 * answering the request.
 */
export function recordUsageCall(input: UsageCallInput): void {
  try {
    // A call of an account being erased: the cascade deletes its calls, so none is started again.
    if (erasing.covers(input.ownerGhii)) return;
    // Somebody else's call that names that account stays theirs; the cascade may have passed already.
    const unnamed = (identity: string): string => (erasing.covers(identity) ? erasedPartyPseudonym() : identity);
    const inspected = input.meta?.inspected;
    const side: SellerSide = {
      surface: input.surface, coordinate: input.coordinate, appId: input.appId ?? '', counterpartyGhii: input.counterpartyGhii ?? '',
    };
    // The product and the app name the seller too (`apptool:<name>/shop.html/quote`), by the same pseudonym.
    const seller = erasing.accountOf(side.counterpartyGhii) ?? erasing.accountOf(side.appId.split('/', 1)[0]);
    const pseudonym = seller ? erasedPartyPseudonym() : '';
    const named = seller ? usageWithoutSeller(side, seller.name, [seller.ghii], pseudonym) ?? side : side;
    const record: UsageCallRecord = {
      id: randomUUID(),
      ts: input.ts ?? new Date().toISOString(),
      ownerGhii: input.ownerGhii,
      actorGaii: input.actorGaii ?? '',
      actorKind: input.actorKind ?? 'owner',
      surface: input.surface,
      coordinate: named.coordinate,
      appId: named.appId,
      counterpartyGhii: erasing.covers(side.counterpartyGhii) ? pseudonym : side.counterpartyGhii,
      outcome: input.outcome ?? 'ok',
      reason: reasonText(input.reason),
      durationMs: Math.max(0, Math.round(input.durationMs ?? 0)),
      answerChars: Math.max(0, Math.round(input.answerChars ?? 0)),
      chargedUnits: Math.max(0, Math.round(input.chargedUnits ?? 0)),
      unit: input.unit ?? '',
      currency: input.currency ?? '',
      entitlementId: input.entitlementId ?? '',
      runId: input.runId ?? '',
      meta: typeof inspected === 'string' ? { ...input.meta, inspected: unnamed(inspected) } : input.meta ?? {},
    };
    buffer.push(record);
    for (const listener of listeners) {
      try { listener(record); } catch (e) {
        // A listener reads a copy of what happened; its failure is its own and the call stands.
        logger.warn('usage-buffer: a listener failed', { error: String(e) });
      }
    }

    if (buffer.length > MAX_BUFFERED) {
      const overflow = buffer.length - MAX_BUFFERED;
      buffer.splice(0, overflow);
      droppedSinceLastWarning += overflow;
    }
  } catch (err) {
    // Recording a call must never be able to fail the call. There is no retry that helps here:
    // whatever went wrong is in this process, and the row is not worth a second attempt.
    logger.warn('usage-buffer: dropped one call record', { error: String(err) });
  }
}

/**
 * The unflushed tail, filtered the same way `listUsageCalls` filters storage. Reader and writer
 * share a process, so there is no reason to make an operator wait out a flush interval to see a
 * call that has already happened: an empty view they cannot explain is what makes a UI look broken.
 */
export function pendingUsageCalls(filter: UsageCallFilter): UsageCallRecord[] {
  return buffer.filter(r =>
    (!filter.ownerGhii || r.ownerGhii === filter.ownerGhii)
    && (!filter.actorGaii || r.actorGaii === filter.actorGaii)
    && (!filter.surface || r.surface === filter.surface)
    && (!filter.appId || r.appId === filter.appId)
    && (!filter.outcome || r.outcome === filter.outcome)
    && (!filter.from || r.ts >= filter.from)
    && (!filter.to || r.ts <= filter.to)
    // The storage's own rule (types/usage.ts mcpServerId): this server's rows, and rows that name none.
    && (!filter.mcpServerId || r.meta?.serverId === undefined || r.meta?.serverId === null || r.meta.serverId === filter.mcpServerId));
}

/**
 * The answer of `read` (a read of the stored calls) with the calls that still wait here, each call in
 * one of the two. While the buffer is written out its calls are in neither, so the read waits for that
 * write; when another write began during the read, the calls may be in both, so it reads again. After
 * three times it answers with what it has: writes start seconds apart, so that is a store far behind.
 */
export async function readWithWaitingCalls<T>(
  filter: UsageCallFilter, read: (waiting: UsageCallRecord[]) => Promise<T>,
): Promise<{ stored: T; waiting: UsageCallRecord[] }> {
  for (let left = 2; ; left--) {
    await lastWrite;
    const write = lastWrite;
    const waiting = pendingUsageCalls(filter);
    const stored = await read(waiting);
    if (write === lastWrite || left === 0) return { stored, waiting };
  }
}

/**
 * Write the buffer out. Snapshot-and-clear up front so calls arriving mid-flush accumulate for the
 * next window. At-most-once by choice: a failed write drops that window rather than risking a
 * double count, which matches what this stream is for.
 */
export async function flushUsageBuffer(): Promise<void> {
  if (!storageRef || flushing || buffer.length === 0) return;
  lastWrite = writeOut(storageRef);
  await lastWrite;
}

async function writeOut(storage: Storage): Promise<void> {
  flushing = true;
  const batch = buffer;
  buffer = [];

  if (droppedSinceLastWarning > 0) {
    logger.warn('usage-buffer: dropped oldest records to stay under the memory ceiling', {
      dropped: droppedSinceLastWarning, ceiling: MAX_BUFFERED,
    });
    droppedSinceLastWarning = 0;
  }

  try {
    await erasing.track(storage.appendUsageCall(batch));
  } catch (err) {
    logger.warn('usage-buffer: flush failed, this window is lost', {
      count: batch.length, error: String(err),
    });
  } finally {
    flushing = false;
  }
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no call of the account is kept
 * from now on, a write in progress answers first so the cascade reaches what it stored, and the
 * account's waiting calls are dropped. The returned function ends the hold, after the cascade. The
 * calls are matched on their owner, the column the cascade deletes by; another owner's call made by
 * the erased person's agent stays, as the cascade keeps that stored row.
 */
export async function holdUsageForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  await erasing.writesSettled();
  buffer = buffer.filter(r => !ErasureHolds.isOf(r.ownerGhii, account));
  // Another owner's waiting call may name the account as its other party (what a seller sold, whose
  // data an operator read). Stored now, it gets the pseudonym from the cascade with the others.
  await storeWaitingCalls();
  return release;
}

/** Wire storage and start the flush interval. Idempotent: the interval is the first call's. */
export function initUsageBuffer(storage: Storage, flushIntervalMs: number = DEFAULT_FLUSH_INTERVAL_MS): void {
  storageRef = storage;
  if (flushTimer) return;
  flushTimer = setInterval(() => { void flushUsageBuffer(); }, Math.max(100, flushIntervalMs));
  // Don't keep the process alive solely for the flush timer (matters for in-process tests).
  flushTimer.unref?.();
}

/**
 * Store every call recorded so far. A write already in progress ends first: a flush beside it returns
 * at once, and the calls recorded meanwhile stay in the buffer.
 */
export async function storeWaitingCalls(): Promise<void> {
  await lastWrite;
  await flushUsageBuffer();
}

/** Stop the interval and perform one final flush. Called from graceful shutdown. */
export async function shutdownUsageBuffer(): Promise<void> {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  await storeWaitingCalls();
}

/** Test seam: drop everything in flight. Not used by the running node. */
export function resetUsageBuffer(): void {
  buffer = [];
  droppedSinceLastWarning = 0;
}
