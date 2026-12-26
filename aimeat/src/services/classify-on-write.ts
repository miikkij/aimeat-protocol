/**
 * @file src/services/classify-on-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Write-time classification of memory records (TARGET-082 V3, spec §7 (a)). After a
 *   content write lands, the Content Classifier judges the stored value: the detection rules always
 *   (they cost no model call), the model only when the policy lists `memory` in classifier.onWrite.
 *
 *   OFF THE REQUEST PATH. classifyAfterWrite() only puts the write in an in-process list and returns;
 *   one worker, started with setImmediate, works through the list one item at a time. The write
 *   never awaits it, and a failure logs a warning with the key and never reaches the write.
 *
 *   ZERO COST WHEN OFF. With config.classificationMode 'off' the call returns before it schedules
 *   anything, so nothing is read. The mode is read synchronously from the config.
 *
 *   WHAT IS SKIPPED. Keys under `classification.` (the classifier's own records and the owner's
 *   policy), writes into the node's own `system@` namespace, and a value that holds no content
 *   (undefined, null, an empty string).
 *
 *   BOUNDED. The list holds at most MAX_PENDING writes. Past that a write is not judged in process:
 *   its address goes to the classifier's persistent queue instead (classifier.ts enqueue, origin
 *   'write', so the model runs there only where classifier.onWrite says), in batches of up to
 *   OVERFLOW_BATCH, and the hourly queue job judges it from the value stored then. Only when that
 *   buffer too is full (storage down) is a write dropped, with a warning. The value is held, not its
 *   text, so the text is made only when the item is judged.
 *
 *   ONE POLICY READ PER WRITE. The worker reads the switch and the policy once
 *   (reader.ts activePolicies) and hands the policy to the classifier, which then reads neither again.
 *
 *   THE CLASSIFIER IS SET AT BOOT (setWriteClassifier), as the workflow engine and the AI job service
 *   are. A static import would close an import cycle: the classifier reaches the decision service,
 *   which reaches the data map, which writes through memory-write.ts, which imports this file.
 *   services/core-jobs.ts registerCoreHandlers() sets it through classification-queue-job.ts. A
 *   process that never sets it (a CLI tool) classifies nothing on write and says so once.
 *
 *   The callers: services/memory/write.ts writeMemoryRecord, services/workspace/write.ts
 *   writeWorkspaceRecord, services/memory/batch-write.ts writeMemoryBatch, PUT and PATCH
 *   /v1/memory/:key, POST /v1/memory/copy, and the organism publish paths in services/workspace/operations/gate.ts.
 *
 *   A CONTAINER (an organism, a workspace, a board, an app) is judged on its name and description
 *   when it is created or renamed (classifyContainerAfterWrite, plan doc-mvdipuyqraas, L1.6), by the
 *   detection rules only, in the same list as the writes.
 * @structure WriteClassifier · WriteQueue · MAX_TEXT · contentText() · setWriteClassifier() ·
 *   classifyAfterWrite() · classifyContainerAfterWrite() · flushWriteClassification() ·
 *   pendingWriteClassifications() · holdWriteClassificationForErasure()
 * @usage classifyAfterWrite({ storage, config }, record.ownerGaii, record.key, record.value);
 * @version-history
 *   v1.5.0 — 2026-12-23 — The per-owner limit counts for the person behind the writing identities, and
 *     a container that meets a full list is logged (security review portion 51, F-10e406e90f).
 *   v1.4.0 — 2026-11-14 — holdWriteClassificationForErasure: before the erasure cascade, the account's
 *     waiting writes are dropped and the one being judged answers, and no write in the account's own
 *     scope is queued until it ends. A waiting write was labelled after the cascade, and the label
 *     named the erased person's key (register finding f-2026-11-13-write-buffers-and-erasure).
 *   v1.3.0 — 2026-10-18 — classifyContainerAfterWrite: a container's name and description meet the
 *     detection rules written for its kind (plan doc-mvdipuyqraas, L1.6).
 *   v1.2.0 — 2026-09-30 — At most MAX_PENDING_PER_OWNER writes of one owner are held with their
 *     values; the rest go to the persistent queue by address (TARGET-082 second review, S4).
 *   v1.1.0 — 2026-09-29 — Review fixes: past MAX_PENDING a write goes to the persistent queue in
 *     batches instead of being dropped; the policy is read once and passed to the classifier.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V3. Initial.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage, ContentLabelTarget } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { ownerGhiiOf } from '../utils/gaii.js';
import type { ClassificationPolicy } from './classification/defaults.js';
import { memoryTarget } from './classification/labels.js';
import { activePolicies } from './classification/reader.js';
import { ErasureHolds, type ErasedAccount } from './erasure/holds.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The shape of services/classification-run/classifier.ts classifyText, as far as this file uses it. */
export type WriteClassifier = (
  deps: Deps, target: ContentLabelTarget, text: string, opts: { useModel?: boolean; policy?: ClassificationPolicy },
) => Promise<unknown>;

/** The shape of services/classification-run/classifier.ts enqueue, as far as this file uses it. */
export type WriteQueue = (deps: Deps, targets: readonly ContentLabelTarget[], opts: { origin: 'write' }) => Promise<void>;

/** The most text the classifier is given from one value. */
export const MAX_TEXT = 200_000;
const MAX_PENDING = 2000;
/**
 * The most writes of one owner the list holds, with their values. Past it the owner's writes go to
 * the persistent queue by address, so one owner writing large values in a loop cannot fill the
 * process with them (TARGET-082 second review, S4). Counted for the person behind the writing
 * identity, so the person and all their agents and apps share the 50 (security review portion 51,
 * F-10e406e90f). A container is counted under its own scope.
 */
const MAX_PENDING_PER_OWNER = 50;
const pendingByOwner = new Map<string, number>();
const placesOf = (ownerGaii: string): number => pendingByOwner.get(ownerGhiiOf(ownerGaii)) ?? 0;
function takePlace(ownerGaii: string): void {
  pendingByOwner.set(ownerGhiiOf(ownerGaii), placesOf(ownerGaii) + 1);
}
function givePlaceBack(ownerGaii: string): void {
  const n = placesOf(ownerGaii) - 1;
  if (n > 0) pendingByOwner.set(ownerGhiiOf(ownerGaii), n); else pendingByOwner.delete(ownerGhiiOf(ownerGaii));
}
/** Writes past MAX_PENDING wait here for the persistent queue, at most this many per enqueue. */
const OVERFLOW_BATCH = 500;
const MAX_OVERFLOW = 20_000;
// The reserved prefix only (utils/reserved-keys.ts): an app's own `classification.*` data is user
// data and is classified like any other.
const RESERVED_PREFIX = 'classification.policy.';

/** A write waiting for the classifier. `target` is set for a container, whose text is its name and description. */
interface PendingWrite { deps: Deps; ownerGaii: string; key: string; value: unknown; target?: ContentLabelTarget }

const pending: PendingWrite[] = [];
let worker: Promise<void> | null = null;
let classifier: WriteClassifier | null = null;
let writeQueue: WriteQueue | null = null;
const overflow: Array<{ deps: Deps; target: ContentLabelTarget }> = [];
let overflowFlush: Promise<void> | null = null;
let dropped = 0;
/** Containers that met a full list, for the warning. */
// process-local: each process counts the containers its own full list passed over, for its own log line.
let passedOver = 0;
let saidUnset = false;
/** The accounts whose erasure runs now, whose own-scope writes are not judged, and the judgement in
 *  progress an erasure waits for (holdWriteClassificationForErasure). */
const erasing = new ErasureHolds();
/** The scope a label of the write lands in: the person's own, or an organism's (which outlives them). */
const scopeOf = (item: { ownerGaii: string; key: string; target?: ContentLabelTarget }): string =>
  item.target?.scope ?? memoryTarget(item.ownerGaii, item.key).scope;

/** Set the classifier the write hook calls, and the queue it hands overflow to. Called once at boot. */
export function setWriteClassifier(fn: WriteClassifier | null, queue: WriteQueue | null = null): void {
  classifier = fn;
  writeQueue = queue;
}

/** A stored value as the text the classifier reads: a string as it is, anything else as JSON. */
export function contentText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof text !== 'string' || !text) return null;
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
}

function isContentWrite(ownerGaii: string, key: string, value: unknown): boolean {
  if (key.startsWith(RESERVED_PREFIX)) return false;
  if (ownerGaii.startsWith('system@')) return false;
  if (value === undefined || value === null || value === '') return false;
  return true;
}

async function classifyOne(fn: WriteClassifier, item: PendingWrite): Promise<void> {
  const { deps, ownerGaii, key, value } = item;
  const target = item.target ?? memoryTarget(ownerGaii, key);
  try {
    const text = contentText(value);
    if (!text) return;
    // The switch and the policy, once; the classifier reads neither again.
    const policy = (await activePolicies(deps, [target.scope])).get(target.scope);
    if (!policy) return;
    // A container's name and description meet the detection rules only, never the model.
    await fn(deps, target, text, { useModel: !item.target && policy.classifier.onWrite.includes('memory'), policy });
  } catch (e) {
    logger.warn('classification: classifying a memory write failed; the write stands', { key, error: String(e) });
  }
}

/** Hand the overflow to the persistent queue, a batch per storage at a time, until it is empty. */
async function flushOverflow(): Promise<void> {
  while (overflow.length && writeQueue) {
    const first = overflow[0]!.deps;
    const batch: ContentLabelTarget[] = [];
    for (let i = 0; i < overflow.length && batch.length < OVERFLOW_BATCH;) {
      if (overflow[i]!.deps === first) {
        const target = overflow.splice(i, 1)[0]!.target;
        if (!erasing.covers(target.scope)) batch.push(target);
      } else i++;
    }
    if (!batch.length) continue;
    try {
      await erasing.track(writeQueue(first, batch, { origin: 'write' }));
    } catch (e) {
      dropped += batch.length;
      logger.warn('classification: writes past the in-process limit could not be queued; they are not classified on write', { count: batch.length, dropped, error: String(e) });
    }
  }
}

function startOverflowFlush(): void {
  if (overflowFlush) return;
  overflowFlush = new Promise<void>(resolve => setImmediate(resolve))
    .then(flushOverflow)
    .finally(() => {
      overflowFlush = null;
      if (overflow.length && writeQueue) startOverflowFlush();
    });
}

async function drain(): Promise<void> {
  for (let item = pending.shift(); item; item = pending.shift()) {
    givePlaceBack(item.ownerGaii);
    // Queued before an erasure began and reached after it: the erased person's content is not judged.
    if (erasing.covers(scopeOf(item))) continue;
    if (classifier) await erasing.track(classifyOne(classifier, item));
  }
}

function startWorker(): void {
  worker = new Promise<void>(resolve => setImmediate(resolve))
    .then(drain)
    .finally(() => {
      worker = null;
      // A write that arrived after the loop ended and before this ran still gets a worker.
      if (pending.length) startWorker();
    });
}

/**
 * Schedule the classification of one content write that has landed. Returns at once; the work runs
 * after the current request work, one item at a time. With classification off this does nothing.
 */
export function classifyAfterWrite(deps: Deps, ownerGaii: string, key: string, value: unknown): void {
  if (deps.config.classificationMode === 'off') return;
  if (!isContentWrite(ownerGaii, key, value)) return;
  // A write in the own scope of an account being erased: the cascade deletes its labels.
  if (erasing.covers(scopeOf({ ownerGaii, key }))) return;
  if (!classifier) {
    if (!saidUnset) {
      saidUnset = true;
      logger.warn('classification: no classifier is set in this process, so writes are not classified on write', { key });
    }
    return;
  }
  if (pending.length >= MAX_PENDING || placesOf(ownerGaii) >= MAX_PENDING_PER_OWNER) {
    // Past the in-process limit, the whole list's or this owner's, the write waits in the persistent
    // queue, which reads the value again.
    if (writeQueue && overflow.length < MAX_OVERFLOW) {
      overflow.push({ deps, target: memoryTarget(ownerGaii, key) });
      startOverflowFlush();
      return;
    }
    dropped += 1;
    if (dropped === 1 || dropped % 500 === 0) {
      logger.warn('classification: too many writes wait for the classifier; this one is not classified on write', { key, dropped });
    }
    return;
  }
  pending.push({ deps, ownerGaii, key, value });
  takePlace(ownerGaii);
  if (!worker) startWorker();
}

/**
 * Schedule the detection rules over a container's name and description, after it was created or
 * renamed (plan doc-mvdipuyqraas, L1.6). Only a rule whose appliesTo.kinds names the container's
 * kind matches (detect.ts ruleApplies), and a rule never lowers a label. Returns at once; with
 * classification off this does nothing. Past the in-process limit the container is not judged, and a
 * warning says so: the persistent queue reads a memory value, which a container is not.
 */
export function classifyContainerAfterWrite(deps: Deps, target: ContentLabelTarget, name: string, description?: string | null): void {
  if (deps.config.classificationMode === 'off' || !classifier || erasing.covers(target.scope)) return;
  const text = [name, description ?? ''].filter(Boolean).join('\n');
  if (!text.trim()) return;
  if (pending.length >= MAX_PENDING) {
    passedOver += 1;
    if (passedOver === 1 || passedOver % 500 === 0) {
      logger.warn('classification: too many writes wait for the classifier; this container is not judged by its name until it is renamed',
        { kind: target.kind, key: target.key, scope: target.scope, passedOver });
    }
    return;
  }
  pending.push({ deps, ownerGaii: target.scope, key: target.key, value: text, target });
  takePlace(target.scope);
  if (!worker) startWorker();
}

/** Resolves when every scheduled write has been judged or queued. For tests and an orderly shutdown. */
export async function flushWriteClassification(): Promise<void> {
  while (worker || overflowFlush) {
    if (worker) await worker;
    if (overflowFlush) await overflowFlush;
  }
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no write in the account's own
 * scope is queued from now on, its waiting writes are dropped (those held here and those on their way
 * to the persistent queue), and the judgement in progress answers first, so the cascade deletes a
 * label it stored. Only that one is waited for: the worker goes on with other accounts' writes, and
 * none of this account's starts once it is held. A write the person made into an organism's
 * workspace is the organism's and stays. The returned function ends the hold, after the cascade.
 */
export async function holdWriteClassificationForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  for (let i = pending.length - 1; i >= 0; i--) {
    const item = pending[i]!;
    if (!ErasureHolds.isOf(scopeOf(item), account)) continue;
    pending.splice(i, 1);
    givePlaceBack(item.ownerGaii);
  }
  for (let i = overflow.length - 1; i >= 0; i--) {
    if (ErasureHolds.isOf(overflow[i]!.target.scope, account)) overflow.splice(i, 1);
  }
  await erasing.currentWritesSettled();
  return release;
}

/** How many writes wait for the classifier, the one in progress included, and those on their way to the queue. */
export function pendingWriteClassifications(): number {
  return pending.length + (worker ? 1 : 0) + overflow.length;
}
