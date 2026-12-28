/**
 * @file src/services/consent-audit/audit-buffer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In-memory write buffer for consent-audit entries. The consent layer used to
 *   write one ConsentAudit row synchronously on EVERY data-access check (read/list/search),
 *   on the request hot path — which both slowed every read and grew the collection without
 *   bound (1.2M+ rows in prod). We now (1) only audit the events worth keeping — access
 *   DENIALS and consent MUTATIONS (grant/revoke) — and (2) write them off the request path
 *   via this buffer, flushed in batches within a second of the first entry, with a 60 s interval
 *   as the safety net. A separate core job prunes old rows (config.consentAuditRetentionDays).
 *
 *   WHY A SECOND AND NOT AT ONCE. Measured on 2026-11-04 (SQLite file, 500 rows): an awaited write
 *   costs 0.045 ms median, 0.12 ms p95, against 0.005 ms for the in-memory record; on PostgreSQL it
 *   is a network round trip and a commit per row. Writing within a second keeps the request free of
 *   it and batches a burst, and a process that ends without stopping loses at most that second
 *   instead of the 60 s it lost before (codebase analysis 2026-11-03, HA stage 1 item 1.6).
 *
 *   ONE KIND OF ALLOWED READ IS KEPT: what an extension read of a person's data on that person's
 *   permission (services/extension/internal/person-data.ts), so the person sees what was used.
 * @structure
 *   - bufferConsentAudit(entry)      -- enqueue an entry (no DB write, never throws)
 *   - flushConsentAudit()            -- write the queued entries to storage
 *   - storedAndPendingConsentAudit(s, holders, opts) -- the trail: the entries not stored yet and the rows
 *   - initConsentAuditBuffer(storage)-- wire storage + start the flush interval
 *   - shutdownConsentAuditBuffer()   -- stop the interval + final flush (graceful exit)
 *   - holdConsentAuditForErasure(a)  -- an account erasure: drop its rows, keep none until released
 * @usage
 *   import { bufferConsentAudit } from './audit-buffer.js';
 * @version-history
 *   2026-12-28 -- The trail is read with `action` and `limit`, and an entry the storage refuses for its
 *     content leaves the queue with a warning (security review portion 86).
 *   2026-12-26 -- An entry stays readable while it is being written: the batch left the queue before it was
 *     stored, so the trail and the export did not show it in that time. One function merges it with the
 *     stored rows for every reader (security review portion 72).
 *   2026-12-26 -- The header names the allowed read that is kept (ctx.person).
 *   2026-12-13 -- A full queue drops denials only, the newest of the accessor with the most denials
 *     waiting, and never a grant or a revoke. It dropped the oldest entries of every owner, so one
 *     caller's run of refused reads while storage was slow pushed other owners' grants and revokes out
 *     of the trail (security review F-7a21496b63).
 *   v1.2.0 -- 2026-11-14 -- holdConsentAuditForErasure: the erasure drops the account's waiting entries
 *     and waits for a write in progress before its cascade, and no entry of the account is kept until
 *     it ends. An entry that waited was stored after the cascade had deleted the account's audit rows
 *     (register finding f-2026-11-13-write-buffers-and-erasure).
 *   v1.1.0 -- 2026-11-04 -- An entry is written within a second (flushSoon), not up to 60 s later, so a
 *     crash loses at most that second (codebase analysis 2026-11-03, HA stage 1 item 1.6).
 *   v1.0.0 -- 2026-06-21 -- Initial: batched off-request-path consent-audit writes.
 */
import type { Storage, ConsentAuditEntry } from '../../storage/interface.js';
import type { ConsentAuditFilter } from '../../storage/repositories/consent.repository.js';
import { logger } from '../../utils/logger.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

/** The safety net: retries a failed write and catches anything the soon-flush missed. */
const FLUSH_INTERVAL_MS = 60_000;
/** How soon a recorded entry is written. The most a process that ends without stopping can lose;
 *  a stop (SIGTERM) loses nothing. Entries recorded within it go in one flush. */
const FLUSH_SOON_MS = 1_000;
/** Hard cap so a wedged DB can't grow the queue unbounded. Past it a denial drops, the newest of the
 *  accessor with the most denials waiting; a grant or a revoke never drops (shedDenial). */
const MAX_QUEUE = 10_000;

let storageRef: Storage | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
// process-local: the timer that writes this process's own buffered rows within 1 s; nothing is shared.
let soonTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let queue: ConsentAuditEntry[] = [];
/** The entries of the flush that runs now and are not stored yet: each leaves when the storage has it. A
 *  reader sees them too, or an entry is in no answer while it is being written. */
// process-local: this process's own flush; another process reads the entry when it is stored.
const writing = new Set<ConsentAuditEntry>();
let dropped = 0;
/** How many denials each accessor has waiting in `queue`; rebuilt by recount() when the queue is replaced. */
// process-local: counts this process's own queue only; a second process counts and drops its own.
let denialsByAccessor = new Map<string, number>();

/** A denied read, list or search. A grant or a revoke is a consent change and is never dropped. */
const isDenial = (e: ConsentAuditEntry): boolean => !e.allowed && e.action !== 'grant' && e.action !== 'revoke';

function countDenial(e: ConsentAuditEntry, by: 1 | -1): void {
  if (!isDenial(e)) return;
  const n = (denialsByAccessor.get(e.accessorGaii) ?? 0) + by;
  if (n > 0) denialsByAccessor.set(e.accessorGaii, n);
  else denialsByAccessor.delete(e.accessorGaii);
}

function recount(): void {
  denialsByAccessor = new Map();
  for (const e of queue) countDenial(e, 1);
}

/**
 * Drop one denial from a full queue: the newest of the accessor with the most denials waiting, so one
 * caller's run of refused reads cannot push another owner's entries, or any grant or revoke, out of the
 * trail (security review F-7a21496b63). False when no denial waits.
 */
function shedDenial(): boolean {
  let heaviest: string | null = null;
  let most = 0;
  for (const [accessor, n] of denialsByAccessor) if (n > most) { most = n; heaviest = accessor; }
  if (heaviest === null) return false;
  for (let i = queue.length - 1; i >= 0; i--) {
    const e = queue[i]!;
    if (e.accessorGaii === heaviest && isDenial(e)) {
      queue.splice(i, 1);
      countDenial(e, -1);
      return true;
    }
  }
  return false;
}
/** The accounts whose erasure runs now, whose entries are not kept, and the write in progress
 *  an erasure waits for (holdConsentAuditForErasure). */
const erasing = new ErasureHolds();

/** Write what waits within FLUSH_SOON_MS, once: entries arriving meanwhile join that flush. */
function flushSoon(): void {
  if (!storageRef || soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; void flushConsentAudit(); }, FLUSH_SOON_MS);
  soonTimer.unref?.();
}

/** Enqueue a consent-audit entry. In-memory only — never blocks the request, never throws. */
export function bufferConsentAudit(entry: ConsentAuditEntry): void {
  // The audit trail of an account being erased: the cascade deletes it, so it is not started again.
  if (erasing.covers(entry.ownerGaii)) return;
  flushSoon();
  queue.push(entry);
  countDenial(entry, 1);
  // Past the cap a denial drops; with none waiting, the grants and revokes stay over it.
  while (queue.length > MAX_QUEUE && shedDenial()) {
    dropped++;
    if (dropped === 1 || dropped % 100 === 0) {
      logger.warn(`consent-audit buffer over ${MAX_QUEUE}; dropping the newest denials of the busiest accessor (storage slow/down?)`, { dropped });
    }
  }
}

/** Current queued-entry count (used by tests / introspection). */
export function pendingConsentAuditCount(): number {
  return queue.length;
}

/**
 * Not-yet-stored entries for an owner, those being written now included, matching the same filters as
 * listConsentAudit. A reader of the trail asks storedAndPendingConsentAudit, which merges these with the
 * stored rows so a just-made denial or mutation is visible at once rather than after the next flush.
 */
export function getPendingConsentAudit(
  ownerGaii: string,
  opts?: ConsentAuditFilter,
): ConsentAuditEntry[] {
  const cutoff = opts?.days ? Date.now() - opts.days * 86400000 : null;
  const asked = (e: ConsentAuditEntry): boolean =>
    e.ownerGaii === ownerGaii &&
    (!opts?.consentId || e.consentId === opts.consentId) &&
    (!opts?.accessorGaii || e.accessorGaii === opts.accessorGaii) &&
    (!opts?.action || e.action === opts.action) &&
    (cutoff === null || new Date(e.timestamp).getTime() >= cutoff);
  return [...[...writing].filter(asked), ...queue.filter(asked)];
}

/**
 * The audit trail of one or several identities, newest first: the entries not stored yet ahead of the
 * stored rows, which one query reads whatever the number of identities. The waiting entries are taken
 * BEFORE the storage is read, so an entry that is stored between the two is in at least one of them, and
 * one that is in both is shown once. `limit` answers that many of the newest, and the storage reads no
 * more rows than that.
 */
export async function storedAndPendingConsentAudit(
  storage: Pick<Storage, 'listConsentAudit'>,
  holders: readonly string[],
  opts: ConsentAuditFilter & { limit?: number } = {},
): Promise<ConsentAuditEntry[]> {
  const pending = holders.flatMap(h => getPendingConsentAudit(h, opts))
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  const stored = await storage.listConsentAudit(holders.length === 1 ? holders[0]! : holders, opts);
  if (pending.length === 0) return stored;
  const ids = new Set(stored.map(e => e.id));
  const all = [...pending.filter(e => !ids.has(e.id)), ...stored];
  return opts.limit ? all.slice(0, opts.limit) : all;
}

/**
 * Whether the storage refused the entry for what it holds, so every later write of it is refused too:
 * a PostgreSQL error of class 22 (a value the column does not take, a NUL among them) or 54 (a row past
 * the index's size), or SQLite's answer for a value of the wrong type or size.
 */
function refusedForContent(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (/^(?:22|54)[0-9A-Z]{3}$/.test(code) || code === 'SQLITE_TOOBIG' || code === 'SQLITE_MISMATCH');
}

/**
 * Write queued entries to storage. Snapshot-and-clear first so new entries accumulate for the
 * next window. Entries that fail to write are returned to the queue (audit denials/mutations
 * matter more than perfect timing), bounded by MAX_QUEUE. An entry the storage can never take
 * (refusedForContent) is dropped with a warning: kept, it would be written again on every flush.
 */
export async function flushConsentAudit(): Promise<void> {
  if (!storageRef || flushing || queue.length === 0) return;
  flushing = true;
  const storage = storageRef;
  const batch = queue;
  queue = [];
  for (const entry of batch) writing.add(entry);
  recount();

  const failed: ConsentAuditEntry[] = [];
  try {
    await erasing.track((async () => {
      for (const entry of batch) {
        try {
          await storage.addConsentAuditEntry(entry);
          writing.delete(entry);
        } catch (err) {
          if (refusedForContent(err)) {
            writing.delete(entry);
            logger.warn('consent-audit flush: the storage cannot keep an entry; it is dropped', { consentId: entry.consentId, action: entry.action, code: (err as { code: string }).code });
            continue;
          }
          failed.push(entry);
          if (failed.length === 1) logger.warn('consent-audit flush: write failed, will retry next window', { error: String(err) });
        }
      }
    })());
  } finally {
    // No await between the two lines, so a failed entry is in one of the two at every moment.
    writing.clear();
    if (failed.length > 0) { queue.unshift(...failed); recount(); }
    flushing = false;
    // What arrived during this flush goes soon too; a failed write waits for the interval.
    if (failed.length === 0 && queue.length > 0) flushSoon();
  }
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no entry of the account is
 * kept from now on, a write in progress answers first so the cascade reaches what it stored, and the
 * account's waiting entries, a failed write's included, are dropped. The returned function ends the
 * hold, after the cascade. Entries whose owner is someone else stay, the erased person as accessor
 * included, as the cascade keeps those stored rows.
 */
export async function holdConsentAuditForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  await erasing.writesSettled();
  queue = queue.filter(e => !ErasureHolds.isOf(e.ownerGaii, account));
  recount();
  return release;
}

/** Wire storage and start the flush interval. Idempotent. */
export function initConsentAuditBuffer(storage: Storage): void {
  storageRef = storage;
  if (flushTimer) return;
  flushTimer = setInterval(() => { void flushConsentAudit(); }, FLUSH_INTERVAL_MS);
  flushTimer.unref?.();
}

/** Stop the interval and perform one final flush. Called from graceful shutdown. */
export async function shutdownConsentAuditBuffer(): Promise<void> {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (soonTimer) {
    clearTimeout(soonTimer);
    soonTimer = null;
  }
  await flushConsentAudit();
}
