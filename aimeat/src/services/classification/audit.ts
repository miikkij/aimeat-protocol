/**
 * @file src/services/classification/audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification audit log (TARGET-082 V4). When content whose label has
 *   `audit: true` is SHOWN to an AI reader or USED in an AI call, one event is recorded: who, when,
 *   which item, which label, shown or used, and for what (capability and model). A REFUSAL (content
 *   hidden from or refused to a reader) and a label CHANGE are always recorded, whatever the label.
 *   Deciding which events to record is the caller's job; this module only records them.
 *
 *   BOUNDED FROM THE START, because the earlier per-read audit (services/consent-audit/audit-buffer.ts)
 *   grew production to 1.2 million rows. Three limits:
 *   1. Recording is synchronous and returns void. It never awaits and never throws, so a slow
 *      database cannot slow a read. Rows wait in memory and are flushed in one batch within a second
 *      of the first one (a 60 s interval retries a failed write). Measured on 2026-11-04 (SQLite
 *      file, 500 rows): an awaited write costs 0.12 ms median, 0.39 ms p95, against 0.005 ms for
 *      the record; on PostgreSQL it is a round trip and a commit per row, on every AI read of
 *      audited content. So the row is not written on the read, and a process that ends without
 *      stopping loses at most the last second; it lost up to 60 s before 2026-11-04.
 *   2. The same reader, the same item and the same action in the same minute is ONE row with a
 *      count. The queue merges on that address as events arrive, so the queue stays small too, and
 *      storage adds the count to a row that an earlier flush already wrote.
 *   3. Rows older than the operator's retention are pruned by the core job that prunes the consent
 *      audit (services/core-jobs/core-jobs.ts). The retention is a number of days, or null to keep everything.
 *
 *   A reader of the log gets the stored rows and the not-yet-flushed ones together
 *   (listClassificationAuditMerged), so an event is visible at once rather than after the flush.
 *   A failed flush puts its rows back for the next window, bounded by the queue cap; a hard kill
 *   loses at most the last second.
 *
 *   EVIDENCE IS NEVER EVICTED (review of 2026-09-29). The buffer keeps two lists: routine rows
 *   (shown, used) and evidence (refused, changed, exception). Past the cap the oldest ROUTINE row goes; evidence
 *   is kept up to a larger cap of its own, and past that a new evidence row is refused and logged
 *   rather than an older one dropped. Evidence is flushed first. A CHANGE is recorded to the
 *   millisecond (its `minute` is the exact time), so two changes of one item in one minute are two
 *   rows, each with its own from → to in `purpose`, and neither is merged into the other. The
 *   caller aggregates a long list of `shown` items into one row per label (reader.ts, key `*:<label>`
 *   and a `count`), so one AI list call cannot fill the buffer. `ownerGaii` is always the person:
 *   an agent's or an app's identity is collapsed to its owner, so the owner's log and the owner's
 *   erasure find the rows.
 *
 *   A WRITE IN PROGRESS IS ORDERED AGAINST DELETES AND READS. While a batch is being written it has
 *   left the queue and is not yet in storage. A storage delete that takes audit rows with it (an
 *   organism going, a person erased) runs through removeWithClassificationAudit: after the write in
 *   progress, with no flush beside it, and with the waiting rows of the deleted subject dropped
 *   before and after. The merged read waits for the write in progress too. All of it orders one
 *   process: the queue of another process of the same node is not reached, as before.
 * @structure ClassificationAuditEvent · asReader · asWriter · recordClassificationAudit ·
 *   purgeClassificationAudit · removeWithClassificationAudit · flushClassificationAudit ·
 *   initClassificationAudit · shutdownClassificationAudit · pendingClassificationAudit ·
 *   listClassificationAuditMerged · sumClassificationAuditMerged · pruneClassificationAuditOlderThan ·
 *   minuteOf · resetClassificationAudit · APPROVED_RESULT_LABEL
 * @usage
 *   import { recordClassificationAudit } from '../classification/audit.js';
 *   recordClassificationAudit({ scope, ownerGaii, kind: 'memory', key, label: 'luottamuksellinen',
 *     reader: 'claude#alice@node', readerKind: 'ai', action: 'used', purpose: 'chat:anthropic/claude' });
 * @version-history
 *   2026-12-28 -- sumClassificationAuditMerged: the use added up over every row, in the database. An
 *     approved result still waiting is kept through the erasure of its approver (security review portion 88).
 *   2026-12-24 -- A waiting row matches a filter's keyPrefix (services/ai-permission).
 *   v1.6.0 -- 2026-11-21 -- The action `regulated` is evidence: a mark of regulated content that went to
 *     an outside model is never evicted (feature audit item 1.3, compliance/regulated-ai.ts).
 *   v1.5.0 -- 2026-11-13 -- A flush, a storage delete of audit rows and the merged read are ordered:
 *     removeWithClassificationAudit, and flushClassificationAudit answers when the rows are stored. A
 *     delete during a write had been followed by the write, and a read during it missed the batch.
 *   v1.4.0 -- 2026-11-10 -- A waiting row matches a filter's ownerGaiis too (many holders in one read).
 *   v1.3.0 -- 2026-11-04 -- A recorded row is written within a second (flushSoon), not up to 60 s later
 *     (codebase analysis 2026-11-03, HA stage 1 item 1.6).
 *   v1.2.0 — 2026-09-30 — The action `exception` (an entry of the exceptions list made, used or
 *     withdrawn): evidence, never evicted, and to the millisecond like a change.
 *   v1.1.0 — 2026-09-29 — Review fixes: evidence (refused, changed) is never evicted and flushes
 *     first; a change is its own row to the millisecond; an event may carry a count; ownerGaii is
 *     collapsed to the owner; purgeClassificationAudit for erasure and organism delete.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V4. Initial.
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  Storage, ClassificationAuditRow, ClassificationAuditFilter, ClassificationAuditSum, ClassificationAuditSumFilter, ContentLabelKind,
  ClassificationAuditReaderKind, ClassificationAuditAction,
} from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/** One thing that happened to one labelled item, or to `count` items at once. `at` defaults to now. */
export interface ClassificationAuditEvent {
  scope: string;
  ownerGaii: string | null;
  kind: ContentLabelKind;
  key: string;
  label: string;
  reader: string;
  readerKind: ClassificationAuditReaderKind;
  action: ClassificationAuditAction;
  purpose?: string | null;
  at?: string;
  /** How many events this one stands for (an aggregated `shown` row). Defaults to 1. */
  count?: number;
}

/** The safety net: retries a failed write. The merged read is never behind. */
const FLUSH_INTERVAL_MS = 60_000;
/**
 * The label of a row that says a person took an AI's work into an organism's material
 * (services/ai-permission/results.ts). Its `ownerGaii` is that person, and the row is the organism's:
 * the erasure of their account keeps it under the pseudonym.
 */
export const APPROVED_RESULT_LABEL = 'permission-result';
/** How many sums the merged read asks the database for: one place and one AI are one sum. */
const MAX_SUMS = 5_000;
/** How soon a recorded row is written: the most a process that ends without stopping can lose (a
 *  stop loses nothing). Rows recorded within it are merged and go in one flush. */
const FLUSH_SOON_MS = 1_000;
/** Rows per storage call. A failed call puts back only its own rows, so no row is counted twice. */
const FLUSH_CHUNK = 500;
/** Hard cap on distinct rows waiting, so a stuck database cannot grow the queue without bound. */
const MAX_QUEUE = 10_000;
/** The cap on waiting evidence rows. Past it a NEW evidence row is refused; none is evicted. */
const MAX_EVIDENCE = 50_000;

let storageRef: Storage | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
// process-local: the timer that writes this process's own buffered rows within 1 s; nothing is shared.
let soonTimer: ReturnType<typeof setTimeout> | null = null;

// ── One writer at a time, and never beside a reader ──
// A batch that is being written is in neither place: it has left the queue, and storage has not
// answered. On SQLite a write is synchronous and that state has no length; on PostgreSQL it is a
// round trip. So a WRITER (a flush, or a storage delete that takes audit rows with it) runs alone,
// and a READER (the merged read of the log) never runs beside one. A writer that waits goes ahead of
// every reader and writer that arrives after it, so neither side holds the other off without end.
// It orders this process's own flushes, deletes and reads. The queue is per process too, so a
// second process's waiting rows are outside it, as they are outside purgeClassificationAudit.
/** The writer this call chain runs in. `running` goes false when it ends, so a timer or a promise
 *  it started and did not await is an ordinary caller afterwards. */
const insideWriter = new AsyncLocalStorage<{ running: boolean }>();
const isInsideWriter = (): boolean => insideWriter.getStore()?.running === true;
/** Settles when the writer that runs or waits is done. Null when there is none. Never rejects. */
// process-local: orders this process's own audit writes; a second process orders its own queue.
let writer: Promise<void> | null = null;
// process-local: the merged reads this process has in progress; a second process counts its own.
let readers = 0;
/** Wakes the writer that waits for the readers in progress to end. */
// process-local: wakes this process's own waiting writer; nothing is shared.
let readersEnded: (() => void) | null = null;

/** Run `fn` with no write in progress. Inside a writer it runs at once: the writer is the only one. */
async function asReader<T>(fn: () => Promise<T>): Promise<T> {
  if (isInsideWriter()) return fn();
  while (writer) await writer;
  readers++;
  try {
    return await fn();
  } finally {
    readers--;
    if (readers === 0 && readersEnded) { const wake = readersEnded; readersEnded = null; wake(); }
  }
}

/** Run `fn` alone: after the writer before it, and after the readers in progress. Re-entrant. */
async function asWriter<T>(fn: () => Promise<T>): Promise<T> {
  if (isInsideWriter()) return fn();
  while (writer) await writer;
  let done!: () => void;
  writer = new Promise<void>(resolve => { done = resolve; });
  const me = { running: true };
  try {
    if (readers > 0) await new Promise<void>(resolve => { readersEnded = resolve; });
    return await insideWriter.run(me, fn);
  } finally {
    me.running = false;
    writer = null;
    done();
  }
}
/** Waiting rows, by address, in insertion order (a Map keeps it), so the oldest go first.
 *  `routine` holds shown and used, `evidence` holds refused and changed. */
let routine = new Map<string, ClassificationAuditRow>();
let evidence = new Map<string, ClassificationAuditRow>();
let dropped = 0;
let refusedEvidence = 0;

const isEvidence = (a: ClassificationAuditAction) => a === 'refused' || a === 'changed' || a === 'exception' || a === 'regulated';
/** An event recorded to the millisecond and never merged into another (a change, an exception). */
const isEvent = (a: ClassificationAuditAction) => a === 'changed' || a === 'exception';
const waitingRows = (): ClassificationAuditRow[] => [...evidence.values(), ...routine.values()];

/** Write what waits within FLUSH_SOON_MS, once: rows arriving meanwhile merge into that flush. */
function flushSoon(): void {
  if (!storageRef || soonTimer) return;
  soonTimer = setTimeout(() => { soonTimer = null; void flushClassificationAudit(); }, FLUSH_SOON_MS);
  soonTimer.unref?.();
}

/** The ISO timestamp of the minute `at` falls in, in UTC. An unreadable `at` counts as now. */
export function minuteOf(at: string): string {
  const d = new Date(at);
  const t = Number.isNaN(d.getTime()) ? new Date() : d;
  t.setUTCSeconds(0, 0);
  return t.toISOString();
}

function addressOf(r: Pick<ClassificationAuditRow, 'minute' | 'reader' | 'action' | 'scope' | 'kind' | 'key'>): string {
  return [r.minute, r.reader, r.action, r.scope, r.kind, r.key].join('\u0000');
}

/** Fold `r` into `into`, the way storage folds a row into the table: the later row's label wins. */
function mergeInto(into: ClassificationAuditRow, r: ClassificationAuditRow): void {
  into.count += r.count;
  if (r.firstAt < into.firstAt) into.firstAt = r.firstAt;
  if (r.lastAt >= into.lastAt) {
    into.lastAt = r.lastAt;
    into.label = r.label;
    into.readerKind = r.readerKind;
  }
  if (r.purpose) into.purpose = r.purpose;
  if (r.ownerGaii) into.ownerGaii = r.ownerGaii;
}

/**
 * Put a row in the buffer, merging on its address. Past the cap the oldest routine row is evicted;
 * evidence is never evicted, and past its own cap a new evidence row is refused and logged.
 */
function enqueue(r: ClassificationAuditRow): void {
  const address = addressOf(r);
  const into = isEvidence(r.action) ? evidence : routine;
  const had = into.get(address);
  if (had) { mergeInto(had, r); return; }
  if (into === evidence && evidence.size >= MAX_EVIDENCE) {
    refusedEvidence++;
    if (refusedEvidence === 1 || refusedEvidence % 100 === 0) {
      logger.warn(`classification-audit: ${MAX_EVIDENCE} refusals and changes wait for storage; this one is not recorded (storage down?)`, { refusedEvidence });
    }
    return;
  }
  if (routine.size + evidence.size >= MAX_QUEUE) {
    const oldest = routine.keys().next().value;
    if (oldest === undefined && into === routine) {
      // Everything waiting is evidence: the new routine row is the one that goes.
      dropped++;
      return;
    }
    if (oldest !== undefined) routine.delete(oldest);
    dropped++;
    if (dropped === 1 || dropped % 100 === 0) {
      logger.warn(`classification-audit buffer over ${MAX_QUEUE} rows; dropping the oldest shown or used row (storage slow or down?)`, { dropped });
    }
  }
  into.set(address, r);
}

/**
 * Record one event. In memory only: never awaits, never throws. An event without a reader, a scope
 * or a key is ignored, because a row that cannot say who or what is not evidence.
 */
export function recordClassificationAudit(e: ClassificationAuditEvent): void {
  try {
    if (!e || !e.reader || !e.scope || !e.key || !e.action) return;
    const at = e.at && !Number.isNaN(new Date(e.at).getTime()) ? new Date(e.at).toISOString() : new Date().toISOString();
    const count = typeof e.count === 'number' && Number.isFinite(e.count) && e.count >= 1 ? Math.floor(e.count) : 1;
    flushSoon();
    enqueue({
      id: randomUUID(),
      // A change or an exception is an event, not a count: to the millisecond, so a second one is a
      // second row.
      minute: isEvent(e.action) ? at : minuteOf(at),
      scope: e.scope,
      // The person, never their agent or app: the owner's log and erasure read this column.
      ownerGaii: e.ownerGaii ? ownerGhiiOf(e.ownerGaii) : null,
      kind: e.kind,
      key: e.key,
      label: e.label,
      reader: e.reader,
      readerKind: e.readerKind,
      action: e.action,
      purpose: e.purpose ?? null,
      count,
      firstAt: at,
      lastAt: at,
    });
  } catch (err) {
    logger.warn('classification-audit: an event could not be recorded', { error: String(err) });
  }
}

/**
 * Drop the waiting rows of an erased person (`owner`, their GHII) or of a deleted scope (`scope`,
 * such as `organism:<id>`). Answers how many waiting rows were dropped. It reaches the queue only: a
 * storage delete goes through removeWithClassificationAudit, which also orders it against a write
 * in progress.
 */
export function purgeClassificationAudit(what: { owner?: string; scope?: string }, keep: { ownersResults?: boolean } = {}): number {
  const owner = what.owner ? ownerGhiiOf(what.owner) : null;
  const scope = what.scope ?? null;
  if (!owner && !scope) return 0;
  let n = 0;
  for (const m of [routine, evidence]) {
    for (const [address, r] of m) {
      const hit = (scope && r.scope === scope)
        || (owner && (ownerGhiiOf(r.scope) === owner
          || (r.ownerGaii === owner && !(keep.ownersResults && r.label === APPROVED_RESULT_LABEL))));
      if (hit) { m.delete(address); n++; }
    }
  }
  return n;
}

/**
 * Run a storage delete that takes audit rows with it (an organism going, a person erased), so that
 * no row of theirs is written after it. `remove` runs as the only writer: a write in progress has
 * answered before it starts, so the delete reaches those rows, and no flush starts until it has
 * answered. The waiting rows of `what` are dropped before it and again after it, which takes the
 * rows a request recorded while the delete ran. Inside `remove`, flushClassificationAudit writes at
 * once.
 *
 * A waiting row of an approved result (APPROVED_RESULT_LABEL) stays in the first drop of a person's
 * rows: it is the organism's record. The flush inside `remove` writes it, and the erasure puts the
 * pseudonym on it with the stored ones (services/team/erasure.ts). The second drop takes any left.
 */
export async function removeWithClassificationAudit<T>(what: { owner?: string; scope?: string }, remove: () => Promise<T>): Promise<T> {
  return asWriter(async () => {
    purgeClassificationAudit(what, { ownersResults: true });
    try {
      return await remove();
    } finally {
      purgeClassificationAudit(what);
    }
  });
}

/**
 * Write the waiting rows to storage. The queue is swapped out first, so events arriving during the
 * write wait for the next one. A chunk that fails goes back into the queue, merged by address.
 * Never throws.
 */
async function writeWaitingRows(): Promise<void> {
  const storage = storageRef;
  if (!storage || routine.size + evidence.size === 0) return;
  // Evidence first, so a failing store loses routine rows before it loses a refusal or a change.
  const batch = waitingRows();
  routine = new Map();
  evidence = new Map();
  const failed: ClassificationAuditRow[] = [];
  try {
    for (let i = 0; i < batch.length; i += FLUSH_CHUNK) {
      const part = batch.slice(i, i + FLUSH_CHUNK);
      try {
        await storage.addClassificationAudit(part);
      } catch (err) {
        if (failed.length === 0) logger.warn('classification-audit flush: write failed, will retry next window', { error: String(err) });
        failed.push(...part);
      }
    }
  } finally {
    if (failed.length > 0) {
      // Put the failed rows back ahead of what arrived meanwhile, so they are the first to go
      // when the cap is reached rather than the newest.
      const arrived = waitingRows();
      routine = new Map();
      evidence = new Map();
      for (const r of failed) enqueue(r);
      for (const r of arrived) enqueue(r);
    }
    // What arrived during this write goes soon too; a failed write waits for the interval.
    if (failed.length === 0 && routine.size + evidence.size > 0) flushSoon();
  }
}

/**
 * Write the waiting rows to storage, and answer when every row recorded before the call is stored
 * (or back in the queue, when its write failed). A flush asked for while another writer runs waits
 * for it and then writes what arrived meanwhile.
 */
export async function flushClassificationAudit(): Promise<void> {
  if (!storageRef) return;
  if (!writer && routine.size + evidence.size === 0) return;
  // A flush asked for from inside a writer writes now; from anywhere else it takes its turn.
  await asWriter(writeWaitingRows);
}

/** Wire storage and start the flush interval. Idempotent; a second call only swaps the storage. */
export function initClassificationAudit(storage: Storage): void {
  storageRef = storage;
  if (flushTimer) return;
  flushTimer = setInterval(() => { void flushClassificationAudit(); }, FLUSH_INTERVAL_MS);
  flushTimer.unref?.();
}

/** Stop the interval and flush once more. Called from graceful shutdown. */
export async function shutdownClassificationAudit(): Promise<void> {
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (soonTimer) { clearTimeout(soonTimer); soonTimer = null; }
  await flushClassificationAudit();
}

function matches(r: ClassificationAuditRow, f: ClassificationAuditFilter): boolean {
  return (!f.ownerGaii || r.ownerGaii === f.ownerGaii)
    && (!f.ownerGaiis || (r.ownerGaii !== null && f.ownerGaiis.includes(r.ownerGaii)))
    && (!f.scope || r.scope === f.scope)
    && (!f.since || r.lastAt >= f.since)
    && (!f.keyPrefix || r.key.startsWith(f.keyPrefix))
    && (!f.action || r.action === f.action);
}

/** Copies of the rows not yet flushed that match the filter. */
export function pendingClassificationAudit(filter: { ownerGaii?: string; scope?: string } = {}): ClassificationAuditRow[] {
  const out: ClassificationAuditRow[] = [];
  for (const r of waitingRows()) if (matches(r, filter)) out.push({ ...r });
  return out;
}

/**
 * The stored rows and the waiting rows together, newest first by lastAt, at most `limit` (default
 * 200, cap 1000). A waiting row with the same address as a stored one is shown as one row with the
 * two counts added, which is what the table will hold after the next flush. It runs as a reader:
 * after a write in progress has answered and with no write beside it, so every row is in exactly
 * one of the two places it reads.
 */
export async function listClassificationAuditMerged(storage: Storage, filter: ClassificationAuditFilter): Promise<ClassificationAuditRow[]> {
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
  return asReader(async () => {
    const stored = await storage.listClassificationAudit({ ...filter, limit });
    const byAddress = new Map<string, ClassificationAuditRow>();
    for (const r of stored) byAddress.set(addressOf(r), { ...r });
    for (const r of waitingRows()) {
      if (!matches(r, filter)) continue;
      const address = addressOf(r);
      const had = byAddress.get(address);
      if (had) mergeInto(had, r); else byAddress.set(address, { ...r });
    }
    return [...byAddress.values()]
      .sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0))
      .slice(0, limit);
  });
}

/**
 * The stored rows and the waiting rows added up by reader and key, newest first: over every row that
 * matches, however long the log is. `limit` (default 1000) bounds the sums in the answer, and `more`
 * says that there were more of them. It runs as a reader, as the merged read does.
 */
export async function sumClassificationAuditMerged(storage: Storage, filter: ClassificationAuditSumFilter): Promise<{ sums: ClassificationAuditSum[]; more: boolean }> {
  const limit = Math.min(Math.max(filter.limit ?? 1000, 1), MAX_SUMS);
  return asReader(async () => {
    const stored = await storage.sumClassificationAudit({ ...filter, limit: MAX_SUMS });
    const byPlace = new Map<string, ClassificationAuditSum>(stored.map(s => [`${s.reader}\u0000${s.key}`, { ...s }]));
    for (const r of waitingRows()) {
      if (!matches(r, { scope: filter.scope, keyPrefix: filter.keyPrefix, since: filter.since }) || !r.label.startsWith(filter.labelPrefix)) continue;
      const place = `${r.reader}\u0000${r.key}`;
      const sum = byPlace.get(place) ?? { reader: r.reader, key: r.key, shown: 0, used: 0, refused: 0, lastAt: r.lastAt };
      if (r.action === 'shown' || r.action === 'used' || r.action === 'refused') sum[r.action] += r.count;
      if (r.lastAt > sum.lastAt) sum.lastAt = r.lastAt;
      byPlace.set(place, sum);
    }
    const sums = [...byPlace.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
    return { sums: sums.slice(0, limit), more: sums.length > limit || stored.length >= MAX_SUMS };
  });
}

/**
 * Remove stored rows whose lastAt is more than `days` days before `now`. `days` comes from the
 * node's classification policy; null, zero or a negative number keeps everything. Returns the
 * number of rows removed.
 */
export async function pruneClassificationAuditOlderThan(storage: Storage, days: number | null, now: Date = new Date()): Promise<number> {
  if (days === null || !Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  return storage.pruneClassificationAudit(cutoff);
}

/** Test seam: drop everything waiting and forget the storage. Not used by the running node. */
export function resetClassificationAudit(): void {
  if (soonTimer) { clearTimeout(soonTimer); soonTimer = null; }
  routine = new Map();
  evidence = new Map();
  dropped = 0;
  refusedEvidence = 0;
  storageRef = null;
}
