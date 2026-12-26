/**
 * @file src/services/file-store/file-store-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removes the objects in a file store that no stored file names any more. That is how the
 *   bytes of an erased account leave a store: its rows go by a cascade inside each database provider
 *   that never passes through the storage wrapper, and the next sweep finds every object they named.
 *   It also removes what a failed removal left (a re-upload whose old object could not be deleted).
 *
 *   ONLY ITS OWN FOLDER, ONLY OLD OBJECTS. A sweep lists the store's prefix and nothing else, so it
 *   never touches what someone keeps beside the node's files in the same bucket; a store with no
 *   prefix is not swept at all. An object younger than a day is left alone, because a write puts the
 *   object before the row that names it, and a sweep between the two must not take it.
 *
 *   EVERY STORE OF THE SAME BUCKET COUNTS. Two stores may name one bucket (the environment's and a
 *   named one an operator added for the same container, or a person's two folders), and one folder may
 *   lie inside another. An object is kept when a row names it under ANY store id of its bucket, so the
 *   sweep of one store never takes the objects of another.
 *
 *   THE STORES TAKE TURNS, AND A RUN ENDS. A listing says itself whether there is more, and some of the
 *   stores belong to people, so the number of pages is not the node's to decide. A store is swept for
 *   STORE_TURN_MS (store-turns.ts) and goes on from its page in its next turn, after the others had
 *   theirs; a large store is swept to its last page over several turns. After SWEEP_RUN_MS the run stops,
 *   before the next daily run starts. What was removed by then stays removed, so the next run gets further.
 *
 *   UNFINISHED UPLOADS TOO. A large file moves to a store in pieces (storage/blob/blob-pieces.ts). When
 *   the process stops in the middle, S3 keeps the pieces and bills them; the sweep aborts the uploads in
 *   the store's folder that are older than a day.
 * @structure SweepResult · SweepTarget · sweepStore · sweepFileStores · SWEEP_MIN_AGE_MS · SWEEP_RUN_MS
 * @usage scheduler.registerCoreHandler('file-store-sweep', () => sweepFileStores({ storage, config }));
 * @version-history
 *   v1.3.0 — 2026-12-26 — Aborts the uploads in pieces that a stopped process left; the turns are
 *     store-turns.ts, which the return of files uses too.
 *   v1.2.0 — 2026-12-25 — The stores take turns and a run has a limit, so a store whose listing does not
 *     end no longer keeps the others from their sweep (security review portion 59).
 *   v1.1.0 — 2026-10-30 — Sweeps the named node stores and every store of every person, and keeps an
 *     object a sibling store of the same bucket names (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.0.0 — 2026-10-29 — Initial (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 */
import { formatBlobRef, nodeStoreId, type BlobStore } from '../../storage/blob/blob-types.js';
import { logger } from '../../utils/logger.js';
import { nodeStoreSpec, storeFor } from './internal/file-store-specs.js';
import { listOwnerStores, ownerStoreSpec, type FileStoreCtx } from './owner-file-store.js';
import { nodeEntrySpec, nodeEntryStoreId, readNodeStores } from './node-file-stores.js';
import { placeKey, targetOfSpec } from './store-target.js';
import { takeTurns } from './internal/store-turns.js';

/** A day: an object this young may be one whose row is still being written. */
export const SWEEP_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** How long one run sweeps in all. With the return of files before it (file-store-return.ts
 *  RETURN_RUN_MS) less than a day, so a run has ended when the next one starts. */
export const SWEEP_RUN_MS = 20 * 60 * 60 * 1000;

export interface SweepResult {
  storeId: string; listed: number; removed: number;
  /** Uploads in pieces that never finished and were aborted. Present only when there were some. */
  aborted?: number;
  error?: string;
}

export interface SweepTarget { storeId: string; store: BlobStore; prefix: string; place: string }

interface SweepOpts { now?: number; minAgeMs?: number; siblings?: readonly string[] }

/** One store's sweep between its turns: the counts so far, and the page it goes on from. */
interface SweepProgress {
  result: SweepResult;
  /** The token of the page the next turn starts with; undefined is the first page. */
  page?: string;
  /** The turn ended inside that page, whose objects are counted already. */
  inPage: boolean;
  /** The last page of objects is swept; what is left are the unfinished uploads, from `uploadPage`. */
  objectsDone?: boolean;
  uploadPage?: string;
  done: boolean;
}

const startOf = (storeId: string): SweepProgress => ({ result: { storeId, listed: 0, removed: 0 }, inPage: false, done: false });

/**
 * Sweep from where `at` stands until the store's last page or until `endAt`. The time is read after a
 * page and after a delete, never before the first of them, so every turn gets further.
 */
async function sweepTurn(
  ctx: FileStoreCtx, store: BlobStore, prefix: string, at: SweepProgress, endAt: number, opts: SweepOpts,
): Promise<void> {
  const { result } = at;
  if (!prefix) { result.error = 'no folder set, so the store is not swept'; at.done = true; return; }
  const now = opts.now ?? Date.now();
  const minAge = opts.minAgeMs ?? SWEEP_MIN_AGE_MS;
  if (at.objectsDone) return abortOldUploads(store, prefix, at, endAt, now, minAge);
  const ids = [...new Set([result.storeId, ...(opts.siblings ?? [])])];
  do {
    const page = await store.list(prefix, at.page);
    if (!at.inPage) result.listed += page.objects.length;
    at.inPage = true;
    const old = page.objects.filter(o => !o.lastModified || now - Date.parse(o.lastModified) >= minAge);
    const held = new Set(old.length ? await ctx.storage.storageFileBlobRefsIn(old.flatMap(o => ids.map(id => formatBlobRef(id, o.key)))) : []);
    for (const o of old) {
      if (ids.some(id => held.has(formatBlobRef(id, o.key)))) continue;
      await store.delete(o.key);
      result.removed++;
      if (Date.now() >= endAt) return;
    }
    at.inPage = false;
    at.page = page.next;
    at.objectsDone = !page.next;
  } while (!at.objectsDone && Date.now() < endAt);
  if (!at.objectsDone) return;
  if (!store.unfinishedUploads) at.done = true;
  else if (Date.now() < endAt) await abortOldUploads(store, prefix, at, endAt, now, minAge);
}

/**
 * Abort the uploads in pieces under `prefix` that are older than `minAge`: what a process that stopped in
 * the middle of one left, which the store's owner is billed for. No upload of the node runs that long
 * (blob-pieces.ts PIECES_MAX_MS), and one whose age is not told is left. A key that may not list or
 * abort uploads is no error of the sweep: the log says so, and the objects are swept as before.
 */
async function abortOldUploads(store: BlobStore, prefix: string, at: SweepProgress, endAt: number, now: number, minAge: number): Promise<void> {
  try {
    do {
      const page = await store.unfinishedUploads!(prefix, at.uploadPage);
      for (const u of page.uploads) {
        if (!(now - Date.parse(u.startedAt) >= minAge)) continue;
        await store.abortUpload!(u.key, u.id);
        at.result.aborted = (at.result.aborted ?? 0) + 1;
        if (Date.now() >= endAt) return;
      }
      at.uploadPage = page.next;
      at.done = !page.next;
    } while (!at.done && Date.now() < endAt);
  } catch (err) {
    logger.warn(`[file-store-sweep] ${at.result.storeId}: the uploads that never finished could not be looked through; their pieces are billed until the store's own rule removes them`, { error: err instanceof Error ? err.message : String(err) });
    at.done = true;
  }
}

/**
 * Remove the old objects under `prefix` that no row names, to the store's last page. `siblings` are the
 * store ids a row of the same bucket may name an object by; the store's own id is always one of them.
 */
export async function sweepStore(
  ctx: FileStoreCtx, storeId: string, store: BlobStore, prefix: string, opts: SweepOpts = {},
): Promise<SweepResult> {
  const at = startOf(storeId);
  await sweepTurn(ctx, store, prefix, at, Infinity, opts);
  return at.result;
}

/**
 * Every store this node knows: the environment's (each kind whose settings are complete), the named
 * node stores, and every store a person connected. `places` holds them all; `targets` only those whose
 * key opens here, the ones a sweep can list. A store whose key does not open still counts as a
 * sibling, so its objects are never taken by the sweep of another store of its bucket.
 */
async function allStores(ctx: FileStoreCtx): Promise<{ targets: SweepTarget[]; places: { storeId: string; place: string }[] }> {
  const targets: SweepTarget[] = [];
  const places: { storeId: string; place: string }[] = [];
  const add = (storeId: string, place: string, store: BlobStore | null, prefix: string) => {
    places.push({ storeId, place });
    if (store) targets.push({ storeId, store, prefix, place });
  };
  for (const kind of ['s3', 'azure'] as const) {
    const r = nodeStoreSpec(ctx.config, kind);
    if ('spec' in r) add(nodeStoreId(kind), placeKey(targetOfSpec(r.spec)), storeFor(r.spec, 'trusted'), r.prefix);
  }
  for (const entry of (await readNodeStores(ctx)).stores) {
    const spec = nodeEntrySpec(ctx.config, entry);
    add(nodeEntryStoreId(entry.name), placeKey(entry.target), spec && storeFor(spec, 'trusted'), entry.prefix);
  }
  for (const rec of await listOwnerStores(ctx)) {
    for (const entry of rec.stores) {
      const spec = ownerStoreSpec(ctx.config, rec.owner, entry);
      add(entry.storeId, placeKey(entry.target), spec && storeFor(spec, 'guarded', ctx.config), entry.prefix);
    }
  }
  return { targets, places };
}

/** Sweep every store in turns, each with the ids of the stores that share its bucket. */
export async function sweepFileStores(ctx: FileStoreCtx, opts: { now?: number; minAgeMs?: number } = {}): Promise<SweepResult[]> {
  const { targets, places } = await allStores(ctx);
  const byPlace = new Map<string, string[]>();
  for (const p of places) byPlace.set(p.place, [...(byPlace.get(p.place) ?? []), p.storeId]);
  const all = targets.map(t => {
    const at = startOf(t.storeId);
    return {
      at,
      get done() { return at.done; },
      set done(v: boolean) { at.done = v; },
      turn: (endAt: number) => sweepTurn(ctx, t.store, t.prefix, at, endAt, { ...opts, siblings: byPlace.get(t.place) }),
      failed: (message: string) => { at.result.error = message; },
    };
  });
  for (const { at } of await takeTurns(all, SWEEP_RUN_MS)) {
    at.result.error = `the listing was not at its end when the run stopped: ${at.result.listed} object(s) listed, ${at.result.removed} removed; the next run starts again`;
  }
  const results = all.map(s => s.at.result);
  for (const r of results) {
    if (r.error) logger.warn(`[file-store-sweep] ${r.storeId}: ${r.error}`);
    else if (r.removed > 0) logger.info(`[file-store-sweep] ${r.storeId}: removed ${r.removed} object(s) no file names, of ${r.listed} listed`);
    if (r.aborted) logger.info(`[file-store-sweep] ${r.storeId}: aborted ${r.aborted} upload(s) that were begun more than a day ago and never finished`);
  }
  return results;
}
