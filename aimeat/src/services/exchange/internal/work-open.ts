/**
 * @file src/services/exchange/internal/work-open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The open agent work of one contract, counted before another task starts.
 *
 *   A task is charged when it is delivered, so the start took no part of the budget: a buyer whose budget pays
 *   for one task started a hundred, and the seller's agent did work it was never paid for (security review
 *   portion 36, F-f3ab27aead). One record per contract (the buyer's account and the coordinate) names the work
 *   that is open. A new task takes its place in it on the record's version, so of many started at the same
 *   moment only as many as the budget pays for get one.
 *
 *   The record is a count, never the work itself. A delivery and a cancel do not touch it: before a start is
 *   refused, and now and then as it grows, the entries are held against the stored work and the closed ones
 *   leave. A contract without a record (work started before 2026-12-22) reads its open work once.
 * @structure OPEN_WORK_MAX · takeOpenPlace(storage, slot, workId, check)
 * @usage
 *   const refused = await takeOpenPlace(storage, { consumerGaii, ext, action }, workId, open => (fits(open + 1) ? null : refusal));
 * @version-history
 *   2026-12-30 — WORK_NS comes from ./work-index.ts (security review portion 98, V8-4).
 *   v1.0.0 — 2026-12-22 — Initial (F-f3ab27aead).
 */
import { createHash } from 'node:crypto';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { heldSince } from '../../metered/holder.js';
import { getWork, listOpenWorkOf } from '../work.js';
import { WORK_NS } from './work-index.js';

/**
 * The most tasks one buyer keeps open with one seller on one task type. A buyer who orders work all day waits for
 * tens of answers at a time; two hundred unanswered ones mean that the seller is away or that nobody reads them.
 */
export const OPEN_WORK_MAX = 200;

/** How long an entry whose work is not stored yet is counted: the work is written right after the place is taken. */
const UNWRITTEN_MS = 60_000;
/** The entries are held against the stored work each time this many more are open. */
const REVIEW_EVERY = 25;
/** Tries one place takes: a buyer's agents may start many tasks of one contract at the same moment. */
const ATTEMPTS = 100;

interface OpenEntry { id: string; at: string }
interface OpenRecord { entries: OpenEntry[] }

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** The entries whose work is still open, and the ones too new to be stored. */
async function stillOpen(storage: Storage, entries: readonly OpenEntry[]): Promise<OpenEntry[]> {
  const open = await Promise.all(entries.map(async (e) => {
    const w = await getWork(storage, e.id);
    return w ? w.state === 'open' || w.state === 'delivering' : Date.now() - Date.parse(e.at) < UNWRITTEN_MS;
  }));
  return entries.filter((_, i) => open[i]);
}

/**
 * Take a place for `workId` among the open work of a contract, or answer the refusal `check` gives for the
 * number that is open already. `check` may run more than once and reads the contract itself each time: a
 * delivery moves a task from the open work to the spent budget, and a contract read before the count would
 * miss it in both. Nothing is written when it refuses.
 */
export async function takeOpenPlace<R>(
  storage: Storage, slot: { consumerGaii: string; ext: string; action: string }, workId: string, check: (open: number) => Promise<R | null>,
): Promise<R | null> {
  const buyer = ownerGhiiOf(slot.consumerGaii);
  const key = `xwopen.${createHash('sha256').update(`${buyer}|${slot.ext}|${slot.action}`).digest('hex').slice(0, 32)}`;
  // Work of an earlier holder of the account name is not this buyer's (services/metered/holder.ts).
  const since = await heldSince(storage, buyer);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const rec = await storage.getMemory(WORK_NS, key);
    let entries = rec ? (rec.value as OpenRecord).entries : (await listOpenWorkOf(storage, slot)).map(w => ({ id: w.workId, at: w.createdAt }));
    entries = entries.filter(e => Date.parse(e.at) >= since);
    let refusal = await check(entries.length);
    if (refusal || (entries.length > 0 && entries.length % REVIEW_EVERY === 0)) {
      const counted = entries.length;
      entries = await stillOpen(storage, entries);
      if (entries.length !== counted) refusal = await check(entries.length);
    }
    if (refusal) return refusal;
    const now = new Date().toISOString();
    const record: MemoryRecord = {
      key, ownerGaii: WORK_NS, value: { entries: [...entries, { id: workId, at: now }] } satisfies OpenRecord, visibility: 'private',
      tags: ['exchange-work-open'], ttlHours: null, version: (rec?.version ?? 0) + 1, createdAt: rec?.createdAt ?? now, updatedAt: now,
    };
    if (rec ? await storage.setMemoryIfVersion(record, rec.version) : await storage.createMemoryIfAbsent(record)) return null;
    await wait(Math.floor(Math.random() * Math.min(250, 4 * (attempt + 1) ** 2)));
  }
  throw new Error(`The open work of ${slot.ext}/${slot.action} kept changing while a task was started; nothing was started`);
}
