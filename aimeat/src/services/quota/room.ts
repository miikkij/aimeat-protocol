/**
 * @file src/services/quota/room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last step of a write that adds to a holder's memory or files: the quota asked again
 *   where it is close, so writes at the same moment do not each take the last room (security review
 *   portion 34, change-prover). services/quota/quota.ts answers whether a write fits; between that answer and
 *   the write another one lands, and since 2026-12-22 the quota is the only thing that stops them.
 *
 *   AN ORDINARY WRITE TAKES NO LOCK. A write that leaves the holder far from the quota goes straight
 *   through, on the total its own check read. "Far" adds to that total every write of the holder this
 *   process is making now or has made since it was read, and
 *   leaves EDGE_VALUES of the largest allowed values free, at most half the quota, for the writes of
 *   another process of the node.
 *
 *   NEAR THE QUOTA the holder's lock is taken, in one transaction with the question and the write. On
 *   PostgreSQL it is an advisory lock on the holder; on SQLite the open transaction is the lock.
 *
 *   NOTHING SLOW INSIDE. A write that goes over the network, or is many writes with other work between, asks
 *   under the lock and then writes outside it, and what it takes stays counted in this process until it
 *   is done (reserveRoom). Two processes of one node could still both take the last room that way.
 *
 *   THE BIN. A write that takes the holder's live records and bin past two quotas removes the oldest
 *   deleted records (services/quota/bin-room.ts), in the same step, or when a write made outside the lock
 *   is done. After the write, so one that was refused or stored nothing more gives up nothing. That ends the
 *   time in which they can be put back, so only the account holder in person, or an agent or app with
 *   `memory:purge`, makes it happen (mayEndBinned). Another writer is refused there, and the bin stays.
 * @structure RoomAsk · Measured · heldWhenMeasured · RoomRefused · RoomWriter · mayEndBinned · valueBytesOf · memoryRoom · fileRoom · writeInRoom · reserveRoom · batchInMemoryRoom ·
 *   lockMemoryRoom
 * @usage
 *   const out = await writeInRoom(deps, memoryRoom(deps, holder, measured.addedBytes), () => storage.setMemory(record));
 *   if (!out.ok) refuse(413, 'QUOTA_EXCEEDED', out.reason);
 * @version-history
 *   v1.2.0 — 2026-12-26 — memoryRoom takes the written keys: writes to kept skill version keys at the same
 *     moment each passed on a total that leaves those versions out (security review portion 81, change-prover).
 *   v1.1.0 — 2026-12-22 — The oldest of the bin go after the write and only when it stored something, in a
 *     batch too (change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { checkMemoryQuota, heldBytesFor, type QuotaCheckResult } from './quota.js';
import { sizeWords } from './full-words.js';
import { BIN_QUOTAS, afterBinnedDropped, dropOldestBinned } from './bin-room.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How many of the largest allowed values must stay free for a write to pass without the lock. */
const EDGE_VALUES = 4;
const MB = 1024 * 1024;

/** One write, as the room is asked for it. */
export interface RoomAsk {
  holder: string;
  store: 'memory' | 'files';
  /** What it adds to what is stored: a replaced value counts the difference. Nothing or less needs no room. */
  adds: number;
  quotaBytes: number;
  /** The size of the largest value this store takes. */
  largest: number;
  /** Whether deleted records may be given up for this write (mayEndBinned). */
  endsBinned?: boolean;
  /** What the caller's own check read a moment ago, and when it began to read, so an ordinary write reads no total again. */
  measured?: Measured;
  /** What the store holds for the holder now. */
  held(): Promise<number>;
  /** Whether it fits beside `others` bytes that are being written outside the lock. */
  fits(others: number): Promise<QuotaCheckResult>;
}

/** A holder's total as it was read, and the time from just before the read. */
export interface Measured { bytes: number; at: number }

/** The total memoryCeilings measured against (services/memory/ceilings.ts), read after the caller took the time `at`. */
export const heldWhenMeasured = (m: { usedBytes: number; addedBytes: number }, at: number): Measured => ({ bytes: m.usedBytes - m.addedBytes, at });

export interface RoomRefused { ok: false; reason: string }

/** A stored value's size, as the memory ceilings measure it (services/memory/ceilings.ts). */
export const valueBytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');

/** Who writes, as far as the bin asks: the session's roles and scopes. */
export interface RoomWriter { roles?: readonly string[]; scopes?: readonly string[]; federated?: boolean }

/**
 * Whether this writer may end the time of a deleted record early. That is a removal for good, which only
 * the account holder in person makes, or an agent or app they gave `memory:purge` (security DNA invariant
 * 8). Without it, writing and deleting in turn would be a purge that `memory:delete` opens.
 */
export const mayEndBinned = (writer: RoomWriter | null): boolean => !!writer
  && (isOwnerInPerson({ roles: writer.roles, federated: writer.federated }) || scopeIsCovered(writer.scopes ?? [], 'memory:purge'));

/**
 * The room of a memory write that adds `adds` bytes. With no `writer`, no deleted record is given up for it.
 * `keys` are the keys it writes, for a writer whose caller names them: a key shaped like a kept skill
 * version is asked with those versions counted, as the caller's own check does (services/quota/quota.ts heldBytesFor).
 */
export function memoryRoom(
  { storage, config }: Deps, holder: string, adds: number, writer: RoomWriter | null = null, measured?: Measured, keys: readonly string[] = [],
): RoomAsk {
  const held = async (): Promise<number> => heldBytesFor(storage, holder, keys, (await storage.getMemoryTotals(holder)).bytes);
  return {
    ...(measured ? { measured } : {}),
    holder, store: 'memory', adds, quotaBytes: config.memoryQuotaMb * MB, largest: config.memoryMaxValueSizeKb * 1024, endsBinned: mayEndBinned(writer),
    held,
    fits: async others => checkMemoryQuota(config, storage, holder, adds, 0, await held() + others),
  };
}

/** The room of a file write that adds `adds` bytes; `fits` is the file quota's own question for that file. */
export function fileRoom({ storage, config }: Deps, holder: string, adds: number, fits: RoomAsk['fits'], measured?: Measured): RoomAsk {
  return {
    ...(measured ? { measured } : {}),
    holder, store: 'files', adds, quotaBytes: config.storageQuotaMb * MB, largest: config.storageMaxFileSizeMb * MB,
    // Counts a file in the holder's own storage too, so it is never less than what the quota counts.
    held: async () => (await storage.sumStorageBytesForOwners([holder])).bytes, fits,
  };
}

/** The bytes this process is adding for one holder: every write under way, the ones that hold no lock, and the ones just done. */
interface UnderWay { all: number; unlocked: number; done: Array<{ at: number; bytes: number }> }
// process-local: a second process counts its own writes. EDGE_VALUES of free room, and the lock near the quota, hold both together.
const underWay = new Map<string, UnderWay>();
/** How long a write that is done is remembered: longer than any write takes from its measurement to its end. */
const DONE_MS = 60_000;
/** Holders remembered before the idle ones are let go. */
const HOLDERS_KEPT = 1_000;

const recent = (now: UnderWay): boolean => (now.done.at(-1)?.at ?? -Infinity) > performance.now() - DONE_MS;

function enter(ask: Pick<RoomAsk, 'store' | 'holder' | 'adds'>): { now: UnderWay; leave: () => void } {
  if (underWay.size > HOLDERS_KEPT) for (const [id, w] of underWay) if (w.all <= 0 && !recent(w)) underWay.delete(id);
  const id = `${ask.store}:${ask.holder}`;
  const now = underWay.get(id) ?? { all: 0, unlocked: 0, done: [] };
  underWay.set(id, now);
  const since = performance.now() - DONE_MS;
  const kept = now.done.findIndex(d => d.at > since);
  if (kept !== 0) now.done.splice(0, kept < 0 ? now.done.length : kept);
  now.all += ask.adds;
  return { now, leave: () => { now.all -= ask.adds; now.done.push({ at: performance.now(), bytes: ask.adds }); } };
}

/** Whether a write leaves too little room to pass without the lock. Reads the total only when it was not measured a moment ago. */
async function near(ask: RoomAsk, now: UnderWay): Promise<boolean> {
  const m = ask.measured;
  const held = m && performance.now() - m.at < DONE_MS / 2
    ? m.bytes + now.done.reduce((sum, d) => sum + (d.at > m.at ? d.bytes : 0), 0)
    : await ask.held();
  return held + now.all + Math.min(EDGE_VALUES * ask.largest, ask.quotaBytes / 2) > ask.quotaBytes;
}

/** Hold one holder's write lock until the open transaction ends. Called inside storage.transaction only. */
export async function lockMemoryRoom(storage: Storage, holder: string): Promise<void> {
  await storage.lockAppSpaceWrites(`quota:memory:${holder}`);
}

/** The words of a write refused because the bin is full and this writer may not end the time of what is in it. */
function binFullWords(binnedBytes: number, config: AimeatConfig): string {
  return `${sizeWords(binnedBytes)} of deleted records can still be put back here, and beside them this write does not fit: records and deleted records together hold at most ${BIN_QUOTAS * config.memoryQuotaMb} MB. `
    + 'Nothing was stored. When the account holder writes in person, the oldest deleted records make room. An agent or an app does that only with the permission to remove for good (memory:purge). '
    + `Else the room comes back as the time to put them back ends, ${config.memoryDeleteGraceDays} days after each delete.`;
}

/**
 * What a finished write pushes out of the bin: the oldest deleted records, for what live records and bin
 * hold past two quotas. Nothing when the write stored nothing: it was refused, it failed, or it put as much
 * in place as it took away. `before` is what was held before the write. Runs under the holder's lock.
 */
async function pushOut(storage: Storage, ask: Pick<RoomAsk, 'holder' | 'quotaBytes' | 'endsBinned'>, before: number): Promise<string[]> {
  if (!ask.endsBinned) return [];
  const after = (await storage.getMemoryTotals(ask.holder)).bytes;
  const over = after - BIN_QUOTAS * ask.quotaBytes;
  return after > before && over > 0 ? dropOldestBinned(storage, ask.holder, over) : [];
}

/**
 * The question under the lock, and `then` in the same transaction when it fits. `writes` says that `then`
 * is the write itself: the deleted records it pushes out then go after it, in the same transaction, and
 * what follows from that is done after the commit. `before` is what the holder held at the question.
 */
async function underLock<T>(deps: Deps, ask: RoomAsk, now: UnderWay, then: () => Promise<T>, writes: boolean): Promise<{ ok: true; value: T; before: number } | RoomRefused> {
  const { storage } = deps;
  let dropped: string[] = [];
  const out = await storage.transaction(async (): Promise<{ ok: true; value: T; before: number } | RoomRefused> => {
    dropped = [];
    await storage.lockAppSpaceWrites(`quota:${ask.store}:${ask.holder}`);
    const room = await ask.fits(now.unlocked);
    if (!room.allowed) return { ok: false, reason: room.reason! };
    if (ask.store !== 'memory') return { ok: true, value: await then(), before: 0 };
    // The kept total, which pushOut reads again after the write; `held` can count skill versions beside it.
    const before = (await storage.getMemoryTotals(ask.holder)).bytes;
    if (!ask.endsBinned && before + now.unlocked + ask.adds > BIN_QUOTAS * ask.quotaBytes) {
      return { ok: false, reason: binFullWords(await storage.binnedMemoryBytes(ask.holder), deps.config) };
    }
    const value = await then();
    if (writes) dropped = await pushOut(storage, ask, before);
    return { ok: true, value, before };
  });
  await afterBinnedDropped(deps, ask.holder, dropped);
  return out;
}

/**
 * Make one write, when there is room for it: near the quota, under the lock. `short` is asked only there:
 * false for a write that goes over the network, which asks under the lock and is made outside it.
 */
export async function writeInRoom<T>(
  deps: Deps, ask: RoomAsk, write: () => Promise<T>, short?: () => Promise<boolean>,
): Promise<{ ok: true; value: T } | RoomRefused> {
  if (!(ask.adds > 0)) return { ok: true, value: await write() };
  const { now, leave } = enter(ask);
  try {
    if (await near(ask, now)) {
      if (!short || await short()) return await underLock(deps, ask, now, write, true);
      const room = await reserveRoom(deps, ask);
      if (!room.ok) return room;
      try { return { ok: true, value: await write() }; } finally { await room.release(); }
    }
    now.unlocked += ask.adds;
    try { return { ok: true, value: await write() }; } finally { now.unlocked -= ask.adds; }
  } finally { leave(); }
}

/**
 * Take the room for a write that is made outside any lock: bytes that go over the network, or many writes
 * with other work between them. `release` when it is done, whatever came of it: the room is free at once,
 * and the deleted records the write pushed out go then, when it stored something. It never throws.
 */
export async function reserveRoom(deps: Deps, ask: RoomAsk): Promise<{ ok: true; release: () => Promise<void> } | RoomRefused> {
  if (!(ask.adds > 0)) return { ok: true, release: async () => { /* nothing was taken */ } };
  const { now, leave } = enter(ask);
  let taken = 0;
  const take = (): void => { taken = ask.adds; now.unlocked += taken; };
  let open = true;
  let before: number | null = null;
  const release = async (): Promise<void> => {
    if (!open) return;
    open = false;
    now.unlocked -= taken;
    leave();
    if (before !== null && ask.store === 'memory' && ask.endsBinned) await pushOutAfter(deps, ask, before);
  };
  try {
    if (await near(ask, now)) {
      const out = await underLock(deps, ask, now, async () => take(), false);
      if (!out.ok) { await release(); return out; }
      before = out.before;
    } else take();
  } catch (err) { await release(); throw err; }
  return { ok: true, release };
}

/** pushOut for a write that was made outside the lock. A failure is logged: the write is done, and the next one makes the room. */
async function pushOutAfter(deps: Deps, ask: RoomAsk, before: number): Promise<void> {
  const { storage } = deps;
  try {
    let dropped: string[] = [];
    await storage.transaction(async () => {
      await lockMemoryRoom(storage, ask.holder);
      dropped = await pushOut(storage, ask, before);
    });
    await afterBinnedDropped(deps, ask.holder, dropped);
  } catch (err) {
    logger.warn('memory bin: the oldest deleted records could not be removed after a write', { holder: ask.holder, error: String(err) });
  }
}

/**
 * Many memory writes of one holder measured and stored as one step, always under the lock: `write` gets
 * the most the kept total may reach, and decides itself what fits. `atMost` is the most it can add.
 */
export async function batchInMemoryRoom<T>(
  deps: Deps, holder: string, atMost: number, writer: RoomWriter | null, write: (totalAtMost: number) => Promise<T>,
): Promise<T> {
  const { storage, config } = deps;
  const { now, leave } = enter({ store: 'memory', holder, adds: Math.max(0, atMost) });
  let dropped: string[] = [];
  try {
    const value = await storage.transaction(async () => {
      dropped = [];
      await lockMemoryRoom(storage, holder);
      // The kept total counts the bin, which takes no room from the quota but has a bound of its own.
      const both = BIN_QUOTAS * config.memoryQuotaMb * MB;
      const quota = config.memoryQuotaMb * MB + await storage.binnedMemoryBytes(holder);
      const before = (await storage.getMemoryTotals(holder)).bytes;
      const endsBinned = mayEndBinned(writer);
      const out = await write((endsBinned ? quota : Math.min(quota, both)) - now.unlocked);
      dropped = await pushOut(storage, { holder, quotaBytes: config.memoryQuotaMb * MB, endsBinned }, before);
      return out;
    });
    await afterBinnedDropped(deps, holder, dropped);
    return value;
  } finally { leave(); }
}
