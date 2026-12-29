/**
 * @file src/services/quota/bin-room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much the bin of deleted records may hold beside the quota.
 *
 *   A delete makes room at once: what lies in the bin does not count in what a write is measured against
 *   (services/quota/quota.ts). Without a bound of its own, writing and deleting in turn kept many times the
 *   quota on the node, each of it ready to be put back (security review portion 34, change-prover). So an
 *   account's live records and its bin together hold at most two quotas. A write that passes that
 *   removes the oldest deleted records for good, once it is made: a write that was refused, or that added
 *   nothing, removes none (services/quota/room.ts). A delete is never refused, and gives nothing up:
 *   whoever deletes and goes on writing gives up the oldest of what was deleted before its time is over,
 *   and the texts that name the time say so.
 *
 *   ONLY FOR A WRITER WHO MAY REMOVE FOR GOOD: the account holder in person, or an agent or app with
 *   `memory:purge` (services/quota/room.ts mayEndBinned). `memory:delete` promises that every delete can be
 *   taken back (security DNA invariant 8), and an agent that deletes and then writes until the bin is
 *   full would otherwise end that for all of it. Such a write is refused, and the bin stays.
 *
 *   WHAT GOES WITH A RECORD. Its earlier versions, and the comments of a workspace document whose last copy
 *   it was, as when the hourly sweep ends the time (services/memory-bin/sweep.ts). Records a law or a
 *   contract keeps are never in the bin (services/memory-bin/bin.ts refuses their delete).
 *
 *   A CHECKOUT OF TODAY STAYS, removed or not: the size a full account may open in a day is counted from
 *   it (services/quota/purchase-records.ts).
 *   AN EXTENSION'S SPACE IN A PERSON'S MEMORY HAS A BIN OF ITS OWN SIZE. What the extension deleted there
 *   stays restorable up to the space's own limits (keepBinnedWithin), so an extension that writes and
 *   deletes in turn does not use the room of the person's bin.
 *   AN APP'S OWN SPACE HAS A BIN OF ITS OWN SIZE TOO, on each side (keepNewestBinned, asked by
 *   services/app-space/memory.ts deleteSpaceKey). No account holds that space, so nobody's bin counts it.
 *   All app spaces of one owner, or of one organism, together keep at most their shared ceiling again
 *   (keepNewestOfSpaces, asked by ./app-space.ts).
 *   So has an extension's own namespace `ext:<name>` (services/extension/internal/ctx.ts ctx.memory.delete).
 * @structure BIN_QUOTAS · isTodaysCheckout · CHECKOUT_PREFIX · dropOldestBinned · keepBinnedWithin · keepNewestBinned ·
 *   keepNewestBinnedAfter · keepNewestOfSpaces · afterBinnedDropped
 * @usage const { keys } = await dropOldestBinned(storage, holder, bytes); // in the write's transaction
 *   await afterBinnedDropped(deps, holder, keys);                          // after it committed
 * @version-history
 *   2026-12-29 — keepNewestOfSpaces: the deleted keys of all app spaces under one ceiling, held to it
 *     together (security review portion 92, N-1).
 *   2026-12-29 — keepNewestBinned: the deleted keys of an app's own space, held to the space's limits
 *     (security review portion 92).
 *   2026-12-28 — keepBinnedWithin: what one writer deleted under one prefix, held to that prefix's limits
 *     (security review portion 86).
 *   v1.2.0 — 2026-12-27 — dropOldestBinned answers the bytes that went too: an account counted together has
 *     several bins, asked one after the other (services/quota/room.ts; consumer accounts phase 5).
 *   v1.1.0 — 2026-12-22 — dropOldestBinned reads on past the records that stay (change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppsOfOneCeiling } from '../../storage/types/app-space-stats.js';
import { workspaceDocCopyOfKey } from '../place/shared-profile-key.js';
import { dropThreadsOfPurgedDocuments, type PurgedDocument } from '../place/document-purge.js';
import { logger } from '../../utils/logger.js';

/** Live records and the bin together hold at most this many quotas: one is the quota, the rest is the bin's. */
export const BIN_QUOTAS = 2;

/** The key prefix of a buyer's checkout sessions (commerce/session-record.ts SESSION_KEY_PREFIX). */
export const CHECKOUT_PREFIX = 'commerce.session.';
const DAY_MS = 24 * 3_600_000;
/** Records read from the bin at a time. */
const PASS = 500;

/** Whether a record is a checkout opened in the last 24 hours. */
export function isTodaysCheckout(r: { key: string; createdAt: string }, now = Date.now()): boolean {
  return r.key.startsWith(CHECKOUT_PREFIX) && Date.parse(r.createdAt) > now - DAY_MS;
}

/**
 * Remove the oldest deleted records of one holder for good until `bytes` are free, or nothing is left
 * that may go. Runs in the transaction of the write that needs the room. Answers the keys that went and
 * the bytes they held.
 */
export async function dropOldestBinned(storage: Storage, holder: string, bytes: number): Promise<{ keys: string[]; bytes: number }> {
  const gone: string[] = [];
  let left = bytes;
  /** The rows read so far that stay: the next page starts after them. */
  let stay = 0;
  while (left > 0) {
    const rows = await storage.listBinnedMemory(holder, { limit: PASS, skip: stay });
    const keys: string[] = [];
    for (const r of rows) {
      if (left <= 0) break;
      if (!(r.byteSize > 0) || isTodaysCheckout(r)) continue;
      keys.push(r.key);
      left -= r.byteSize;
    }
    if (keys.length) {
      await storage.purgeBinnedMemory(holder, keys);
      gone.push(...keys);
    }
    if (rows.length < PASS) break;
    stay += rows.length - keys.length;
  }
  return { keys: gone, bytes: bytes - left };
}

/**
 * Hold what `deletedBy` deleted under `prefix` to `maxKeys` records and `maxBytes` bytes: the oldest past
 * them are removed for good, and the newest always stays. 0 is no limit. A record someone else deleted
 * there, the account holder first of all, neither counts nor goes. Answers the keys that went.
 */
export async function keepBinnedWithin(
  storage: Storage, holder: string, prefix: string, deletedBy: string, limits: { maxKeys: number; maxBytes: number },
): Promise<string[]> {
  const { maxKeys, maxBytes } = limits;
  if (maxKeys <= 0 && maxBytes <= 0) return [];
  const theirs: Array<{ key: string; byteSize: number }> = [];
  for (let skip = 0; ; skip += PASS) {
    const rows = await storage.listBinnedMemory(holder, { limit: PASS, prefix, skip });
    theirs.push(...rows.filter(r => r.deletedBy === deletedBy));
    if (rows.length < PASS) break;
  }
  let bytes = 0;
  // From the newest back to the first one that does not fit; it and everything older go.
  let first = theirs.length;
  while (first > 0) {
    bytes += theirs[first - 1]!.byteSize;
    const kept = theirs.length - first + 1;
    if (kept > 1 && ((maxKeys > 0 && kept > maxKeys) || (maxBytes > 0 && bytes > maxBytes))) break;
    first--;
  }
  const gone = theirs.slice(0, first).map(r => r.key);
  if (gone.length) await storage.purgeBinnedMemory(holder, gone);
  return gone;
}

/**
 * Hold everything deleted under `prefix`, whoever deleted it, to `maxKeys` records and `maxBytes` bytes
 * after the delete of `newest`: the oldest past them are removed for good, and `newest` always stays.
 * Below the limits it reads one sum and no list, so a delete costs the same however much the bin holds.
 * Runs in the transaction of the delete. Answers the keys that went.
 */
export async function keepNewestBinned(
  storage: Storage, holder: string, prefix: string, newest: string, limits: { maxKeys: number; maxBytes: number },
): Promise<string[]> {
  const held = await storage.sumBinnedMemory(holder, prefix);
  const over = (): boolean => held.keys > limits.maxKeys || held.bytes > limits.maxBytes;
  const gone: string[] = [];
  /** The rows read so far that stay: only `newest`, which may share its moment with older ones. */
  let stay = 0;
  while (over()) {
    const rows = await storage.listBinnedMemory(holder, { limit: PASS, prefix, skip: stay });
    const keys: string[] = [];
    for (const r of rows) {
      if (!over()) break;
      if (r.key === newest) { stay++; continue; }
      keys.push(r.key);
      held.keys--;
      held.bytes -= r.byteSize;
    }
    if (keys.length) await storage.purgeBinnedMemory(holder, keys);
    gone.push(...keys);
    if (rows.length < PASS) break;
  }
  return gone;
}

/**
 * keepNewestBinned for a delete that is committed already and has no transaction of its own, as an
 * extension's delete in its namespace. Below the limits it reads one sum and takes no lock. Past them the
 * sum is read again and the removal made one at a time for each holder: two deletes that both counted the
 * same excess removed it twice, down to a bin with one record (change-prover, portion 92).
 */
export async function keepNewestBinnedAfter(
  storage: Storage, holder: string, newest: string, limits: { maxKeys: number; maxBytes: number },
): Promise<string[]> {
  const held = await storage.sumBinnedMemory(holder, '');
  if (held.keys <= limits.maxKeys && held.bytes <= limits.maxBytes) return [];
  return storage.transaction(async () => {
    await storage.lockAppSpaceWrites(`bin:${holder}`);
    return keepNewestBinned(storage, holder, '', newest, limits);
  });
}

/**
 * Hold the deleted keys of every app space of these apps, both sides, to `maxBytes` together after the
 * delete of `newest`: the oldest go for good, whichever app they were deleted in, and `newest` always
 * stays. Below the limit it reads one sum and no list. Runs in the transaction of the delete, under the
 * write lock of the apps' shared ceiling. Answers the keys that went, by the space that held them.
 */
export async function keepNewestOfSpaces(
  storage: Storage, apps: AppsOfOneCeiling, newest: { ownerGaii: string; key: string }, maxBytes: number,
): Promise<Map<string, string[]>> {
  const gone = new Map<string, string[]>();
  let over = await storage.sumBinnedAppSpaces(apps) - maxBytes;
  /** The rows read so far that stay: `newest`, and an archived row, which counts no bytes. */
  let stay = 0;
  while (over > 0) {
    const rows = await storage.listBinnedAppSpaces(apps, { limit: PASS, skip: stay });
    const page = new Map<string, string[]>();
    for (const r of rows) {
      if (over <= 0) break;
      if (!(r.byteSize > 0) || (r.key === newest.key && r.ownerGaii === newest.ownerGaii)) { stay++; continue; }
      page.set(r.ownerGaii, [...page.get(r.ownerGaii) ?? [], r.key]);
      over -= r.byteSize;
    }
    for (const [holder, keys] of page) {
      await storage.purgeBinnedMemory(holder, keys);
      gone.set(holder, [...gone.get(holder) ?? [], ...keys]);
    }
    if (rows.length < PASS) break;
  }
  return gone;
}

/** What follows once the removal is committed: the comments of ended documents, and a line in the log. */
export async function afterBinnedDropped(deps: { storage: Storage; config: AimeatConfig }, holder: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  logger.info('memory bin: the oldest deleted records were removed to make room', { event: 'memory.bin.room', holder, removed: keys.length });
  const docs = new Map<string, PurgedDocument>();
  for (const key of keys) {
    const at = workspaceDocCopyOfKey(key);
    if (!at) continue;
    const base = `organism.${at.organismId}.w.${at.ws}.${at.rest}`;
    if (!docs.has(base)) docs.set(base, { organismId: at.organismId, ws: at.ws, base, key });
  }
  if (!docs.size) return;
  await dropThreadsOfPurgedDocuments(deps.storage, deps.config, [...docs.values()]).catch((err: unknown) => {
    logger.warn('memory bin: the comment threads of removed documents stay', { holder, error: String(err) });
  });
}
