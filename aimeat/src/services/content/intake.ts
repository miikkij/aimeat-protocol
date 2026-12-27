/**
 * @file src/services/content/intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content class pipeline on arrival: when a file is stored, or a memory record or a
 *   workspace document is written, the item is inspected with the owner's settings
 *   (contentclass.settings: `onArrival`, `sources`, the stages). Jouni, 2026-10-20: when
 *   the data arrives, on or off, and the same pipeline on request for what is
 *   already there (scan.ts).
 *
 *   OFF THE REQUEST PATH. The hooks only put the item in an in-process list and return; WORKERS
 *   workers, started with setImmediate, take the next item of the account that was served longest ago,
 *   one item of an account at a time, so one account's slow files do not hold the others back. The write
 *   never awaits it, and a failure logs a warning with the key and never reaches the write. The list is bounded
 *   (MAX_PENDING, MAX_PENDING_PER_OWNER); an item past the bound is not inspected on arrival, and the
 *   scan's "missing only" run picks it up later.
 *
 *   WHAT ARRIVES. A stored file: every upload route stores through writeStorageFile, which calls
 *   contentAfterStore. A memory record or a published workspace document: the memoryWritten event
 *   every central write path emits (event-bus.ts), read by the listener installContentIntake adds.
 *   A memory record is inspected only when it is words (a string, or a document's markdown; an app's
 *   JSON state is not) at least `minTextChars` long (a short note needs no facts), only once it has
 *   gone MEMORY_QUIET_MS without a new write (a note saved while it is typed is read once), and of a
 *   workspace document only its published `.latest`.
 *
 *   WHAT IS SKIPPED. The pipeline's own records (`contentclass.` keys, and every `contentclass-` file:
 *   the kept text and a fingerprint's sections),
 *   the node's reserved and server-written keys, app icons and screenshots, the node's own and
 *   anonymous namespaces, and an extension's or ecosystem app's namespace.
 * @structure contentAfterStore · contentAfterRemove · contentAfterMemoryRemove · contentAfterMemoryRestore ·
 *   installContentIntake · flushContentIntake · pendingContentIntake · holdContentIntakeForErasure
 * @usage contentAfterStore({ storage, config }, file.ownerGaii, file.key);
 * @version-history
 *   2026-12-23 — A record restored while its removal is worked through keeps its facts and its hold
 *     (facts-store.ts whereSourceIs; security review portion 41).
 *   2026-12-23 — What was decided on a deleted memory record's risk marks stays with it in the bin and
 *     counts again after a restore (risk-bin.ts; security review portion 41).
 *   v1.5.0 — 2026-12-23 — The queue is one list per account, served in turn by two workers (F-5569fb8acc);
 *     a deleted memory record takes its facts with it as a file does, and one put back from the bin is
 *     read again (F-d52d69b5cf; security review portion 41).
 *   2026-11-20 — The class an arrived item is given is counted in the data counts (services/value/data-buffer.ts), never the item.
 *   v1.4.0 — 2026-11-14 — holdContentIntakeForErasure: before the erasure cascade, the account's
 *     waiting items are dropped and the inspection in progress answers, and no item of the account is
 *     queued until it ends. An inspection that had read the facts record before the cascade stored the
 *     facts of the erased person's file after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   v1.0.0 — 2026-10-20 — Initial (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.0.1 — 2026-11-02 — A removed file's profile sections file goes with its facts.
 *   v1.1.0 — 2026-11-03 — A published workspace document gets its shared fingerprint on arrival when
 *     its workspace or organism turned that on and the publisher's own settings run the profile step.
 *   v1.2.0 — 2026-11-04 — A memory write another process made is not read here: the process that
 *     wrote reads it, once (event-bus.ts origin rule; codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   v1.3.0 — 2026-11-06 — A fingerprint's sections file (`contentclass-profile/`) is not read on
 *     arrival. It was: each fingerprint stored one, the file arrived, was fingerprinted, and stored the
 *     next, without end (4601 of one owner's 4654 fingerprints in three days).
 */
import { recordDataClass } from '../value/data-buffer.js';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { isReservedServerKey, isServerWrittenKey } from '../../utils/reserved-keys.js';
import { emitChange, onMemoryWrittenEvent, isRemoteEvent, type MemoryWriteEvent } from '../event-bus.js';
import { setMemoryRemovalHooks } from '../memory/removal-hooks.js';
import { callerFromAuth } from '../caller-context.js';
import { setStorageFileHooks } from '../stored-files/write.js';
import { inspectSource, isTextValue, memoryValueText } from './internal/pipeline.js';
import { readSettings } from './internal/settings.js';
import { removeFactsOf, sourceIdOf, whereSourceIs } from '../content-record/facts-store.js';
import { NOT_READ_PREFIXES, OWN_FILE_PREFIX } from '../stored-files/own-files.js';
import { riskBackFromBin, settleRiskOf } from './risk-bin.js';
import { getRiskMarks, homeOf } from '../content-record/risk-store.js';
import { makeSharedProfile } from './internal/shared-profile.js';
import { autoProfileOn } from './internal/shared-profile-settings.js';
import { workspaceDocOfKey } from '../place/shared-profile-key.js';
import type { ContentSource } from '../content-record/types.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';

type Deps = { storage: Storage; config: AimeatConfig };

const MAX_PENDING = 5000;
const MAX_PENDING_PER_OWNER = 50;
/** How many items are read at once, each of another account. */
const WORKERS = 2;

interface Pending { deps: Deps; source: ContentSource }
/** The waiting items per account. The account whose turn is next is first; a served one goes last. */
const queued = new Map<string, Pending[]>();
let total = 0;
/** The accounts one of whose items is being read: the next one of the same account waits for it. */
const busy = new Set<string>();
const workers = new Set<Promise<void>>();
/** The removals of facts, one after another: many at once would write the same shard against each other. */
let removals: Promise<void> = Promise.resolve();
let dropped = 0;
let installed = false;
/** The accounts whose erasure runs now, whose items are not queued, and the inspection in progress
 *  an erasure waits for (holdContentIntakeForErasure). */
const erasing = new ErasureHolds();

const SKIP_FILE_PREFIXES = [...NOT_READ_PREFIXES, 'anonymous/'];

/** The account an identity belongs to, when it is a local person or one of their agents; else null. */
function ownerOf(identity: string, nodeId: string): string | null {
  if (!identity || identity.startsWith('system@') || identity.startsWith('ext:') || identity.startsWith('eco:')) return null;
  if (identity.startsWith('anonymous')) return null;
  const ghii = ownerGhiiOf(identity);
  return ghii.endsWith(`@${nodeId}`) && !ghii.startsWith('system@') ? ghii : null;
}

function enqueue(deps: Deps, source: ContentSource, ownerGhii: string): void {
  // An item of an account being erased: the cascade deletes its facts, so none is read again.
  if (erasing.covers(ownerGhii)) return;
  const own = queued.get(ownerGhii) ?? [];
  if (total >= MAX_PENDING || own.length >= MAX_PENDING_PER_OWNER) {
    dropped += 1;
    if (dropped === 1 || dropped % 200 === 0) {
      logger.info('contentclass: too many items wait; this one is left for a scan', { key: source.key, dropped });
    }
    return;
  }
  own.push({ deps, source });
  queued.set(ownerGhii, own);
  total += 1;
  if (workers.size < WORKERS) startWorker();
}

/** The next item of the account that was served longest ago and has none being read; null when there is none. */
function nextItem(): { owner: string; item: Pending } | null {
  for (const [owner, own] of queued) {
    if (busy.has(owner)) continue;
    const item = own.shift()!;
    total -= 1;
    queued.delete(owner);
    if (own.length) queued.set(owner, own);
    return { owner, item };
  }
  return null;
}

async function inspectOne(item: Pending): Promise<void> {
  const { deps, source } = item;
  const ownerGhii = ownerOf(source.owner, deps.config.nodeId);
  if (!ownerGhii) return;
  try {
    const settings = await readSettings(deps.storage, ownerGhii);
    if (!settings.onArrival) return;
    const isWs = source.kind === 'memory' && source.key.startsWith('organism.');
    if (source.kind === 'file' ? !settings.sources.files : isWs ? !settings.sources.workspace : !settings.sources.memory) return;
    if (source.kind === 'memory') {
      // Only words: a string, or a document's markdown. An app's own JSON state is not a text, and
      // reading it on every save would add a write to every write the app makes.
      const rec = await deps.storage.getMemory(source.owner, source.key);
      if (!rec || !isTextValue(rec.value) || memoryValueText(rec.value).length < settings.minTextChars) return;
    }
    const name = localAccountName(ownerGhii);
    const caller = callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, deps.config.nodeId, deps.storage);
    const inspected = await inspectSource(deps, caller, source, { automatic: true });
    // The data counts take the class the inspection gave, never the item (services/value/data-buffer.ts).
    const cls = inspected.facts.classes?.[0]?.id;
    if (cls) recordDataClass({ ownerGaii: source.owner, kind: source.kind === 'file' ? 'file' : isWs ? 'workspace' : 'memory', contentClass: cls });
    if (isWs && settings.stages.profile) await sharedProfileOnPublish(deps, caller, source.key);
  } catch (e) {
    logger.warn('contentclass: inspecting an arrived item failed; the write stands', { kind: source.kind, key: source.key, error: String((e as Error)?.message ?? e) });
  }
}

/**
 * A published workspace document gets its shared fingerprint when the workspace (or its organism)
 * turned that on AND the publisher's own settings run the profile step: the publisher's key pays,
 * with their own consent (shared-profile-settings.ts). A current fingerprint is left as it is.
 */
async function sharedProfileOnPublish(deps: Deps, caller: ReturnType<typeof callerFromAuth>, key: string): Promise<void> {
  const at = workspaceDocOfKey(key);
  if (!at || !(await autoProfileOn(deps.storage, deps.config.nodeId, at.organismId, at.ws))) return;
  try {
    await makeSharedProfile(deps, caller, key, { automatic: true });
  } catch (e) {
    logger.warn('contentclass: the shared fingerprint of a published document was not made; the write stands', { key, error: String((e as Error)?.message ?? e) });
  }
}

async function drain(): Promise<void> {
  for (let next = nextItem(); next; next = nextItem()) {
    // Queued before an erasure began and reached after it: the erased person's item is not read.
    if (erasing.covers(next.owner)) continue;
    busy.add(next.owner);
    try { await erasing.track(inspectOne(next.item)); } finally { busy.delete(next.owner); }
  }
}

function startWorker(): void {
  const worker = new Promise<void>(resolve => setImmediate(resolve))
    .then(drain)
    .finally(() => {
      workers.delete(worker);
      // Queued between this one's last look and now, for an account no other worker serves.
      if (workers.size < WORKERS && [...queued.keys()].some((owner) => !busy.has(owner))) startWorker();
    });
  workers.add(worker);
}

/** A file was stored under `ownerGaii`. Returns at once; with the pipeline off this does nothing. */
export function contentAfterStore(deps: Deps, ownerGaii: string, key: string): void {
  if (deps.config.contentClassMode === 'off') return;
  if (SKIP_FILE_PREFIXES.some((p) => key.startsWith(p))) return;
  const ownerGhii = ownerOf(ownerGaii, deps.config.nodeId);
  if (!ownerGhii) return;
  enqueue(deps, { kind: 'file', owner: ownerGaii, key }, ownerGhii);
}

/**
 * A file or a memory record was removed: its facts and its kept text go with it. Awaited by nobody; a
 * failure is logged and the daily run removes what stayed (leftovers.ts pruneFactsOfGoneItems). An item
 * stored again under the same name by then keeps its facts. What was decided on a memory record's risk
 * marks stays with it while it is in the bin (risk-bin.ts).
 */
function removed(deps: Deps, source: ContentSource): void {
  const ownerGhii = ownerOf(source.owner, deps.config.nodeId);
  if (!ownerGhii) return;
  removals = removals.then(async () => {
    const memory = source.kind === 'memory' ? { kind: 'memory' as const, owner: source.owner, key: source.key } : null;
    const where = await whereSourceIs(deps.storage, source);
    if (where === 'stored') {
      // The marks of the deleted words are not about the words another write stored at the key.
      const entry = memory && homeOf(memory).kind === 'person' ? await getRiskMarks(deps, memory) : null;
      if (memory && entry) await settleRiskOf(deps, memory, entry);
      return;
    }
    if (await removeFactsOf(deps, ownerGhii, sourceIdOf(source), { forGood: where === 'gone' })) emitChange('contentclass', ownerGhii);
  }).catch((e: unknown) => {
    logger.warn('contentclass: the facts of a removed item were not removed', { kind: source.kind, key: source.key, error: String((e as Error)?.message ?? e) });
  });
}

export function contentAfterRemove(deps: Deps, ownerGaii: string, key: string): void {
  if (!key.startsWith(OWN_FILE_PREFIX)) removed(deps, { kind: 'file', owner: ownerGaii, key });
}

/** The same for a memory record that was deleted (services/memory/removal-hooks.ts). */
export function contentAfterMemoryRemove(deps: Deps, ownerGaii: string, key: string): void {
  if (!key.startsWith('contentclass.')) removed(deps, { kind: 'memory', owner: ownerGaii, key });
}

/**
 * A memory record came back from the bin: what was decided on its risk marks is its again, whatever the
 * pipeline's own switch says, and it is read as a written one is, under the owner's settings.
 */
export function contentAfterMemoryRestore(deps: Deps, ownerGaii: string, key: string): void {
  // After the removal, which may still be waiting: the restore can follow the delete at once.
  removals = removals.then(() => riskBackFromBin(deps, ownerGaii, key)).catch((e: unknown) => {
    logger.warn('contentrisk: the marks of a restored record were not settled; the next daily run tries again', { key, error: String((e as Error)?.message ?? e) });
  });
  memoryArrived(deps, ownerGaii, key);
}

/**
 * How long a memory record must stay unwritten before it is read. A note saved every few seconds
 * while a person types is read once, after they stop, and not once per save: with the model steps on,
 * every read would be a paid call.
 */
export const MEMORY_QUIET_MS = 10_000;
const MAX_WAITING = 2000;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();

function onMemoryWritten(deps: Deps, evt: MemoryWriteEvent): void {
  // The process that wrote reads it, once: a write another process made is that process's to read
  // (event-bus.ts, the origin rule).
  if (!isRemoteEvent(evt)) memoryArrived(deps, evt.ownerGaii, evt.key);
}

function memoryArrived(deps: Deps, ownerGaii: string, key: string): void {
  if (deps.config.contentClassMode === 'off') return;
  if (key.startsWith('contentclass.') || isReservedServerKey(key) || isServerWrittenKey(key)) return;
  if (key.startsWith('organism.') && !key.endsWith('.latest')) return;
  const ownerGhii = ownerOf(ownerGaii, deps.config.nodeId);
  if (!ownerGhii) return;
  const id = `${ownerGaii}\u0000${key}`;
  const earlier = waiting.get(id);
  if (earlier) clearTimeout(earlier);
  else if (waiting.size >= MAX_WAITING) return;
  const timer = setTimeout(() => {
    waiting.delete(id);
    enqueue(deps, { kind: 'memory', owner: ownerGaii, key }, ownerGhii);
  }, MEMORY_QUIET_MS);
  timer.unref?.();
  waiting.set(id, timer);
}

/**
 * Listen for stored and removed files and for memory writes. Called once at boot; a second call is a
 * no-op. The file hooks go through setStorageFileHooks because facts-store.ts stores its text files
 * through storage-file-write.ts, which may therefore not import this file.
 */
export function installContentIntake(deps: Deps): void {
  if (installed) return;
  installed = true;
  setStorageFileHooks({ afterStore: contentAfterStore, afterRemove: contentAfterRemove });
  onMemoryWrittenEvent((evt) => onMemoryWritten(deps, evt));
  setMemoryRemovalHooks({ afterRemove: contentAfterMemoryRemove, afterRestore: contentAfterMemoryRestore });
}

/** Resolves when every arrived item has been inspected and the facts of every removed one are gone. For tests and an orderly shutdown. */
export async function flushContentIntake(): Promise<void> {
  while (workers.size) await Promise.all([...workers]);
  await removals;
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no item of the account is queued
 * from now on, its waiting items and its memory records still settling are dropped, and the inspection
 * in progress answers first, so the cascade deletes the facts it stored. Only that one is waited for:
 * the worker goes on with other accounts' items, and none of this account's starts once it is held.
 * The returned function ends the hold, after the cascade.
 */
export async function holdContentIntakeForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  for (const [owner, own] of [...queued]) {
    if (!ErasureHolds.isOf(owner, account)) continue;
    total -= own.length;
    queued.delete(owner);
  }
  for (const [id, timer] of [...waiting]) {
    if (!ErasureHolds.isOf(id.split('\u0000')[0], account)) continue;
    clearTimeout(timer);
    waiting.delete(id);
  }
  await erasing.currentWritesSettled();
  return release;
}

/** How many arrived items wait, the one in progress and the memory records still settling included. */
export function pendingContentIntake(): number {
  return total + workers.size + waiting.size;
}
