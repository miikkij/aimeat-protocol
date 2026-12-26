/**
 * @file src/storage/memory-pages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read EVERY memory record under a cross-owner prefix, one page at a time.
 *
 *   A sum or a backup that reads `listAllMemory({ prefix, limit: N })` is true only while the prefix
 *   holds fewer than N rows, and nothing says so when it holds more: the window is cut in key order,
 *   so which rows fall out depends on their keys. The operator's platform-fee total, the money volume,
 *   a provider's obligations and a workspace export all read that way (QA audit S8-10, F06c-01). This
 *   helper reads page after page until one comes back short. Each page begins after the last row of the
 *   one before it (key, then owner), so a record written or deleted while the pages are read moves no
 *   other record out of the answer or into it twice, as a row offset did.
 *   deletedMemoryPages does the same for the deleted-memory bin.
 *
 *   A sweep that reads each record by itself needs only the keys, and must not hold every value at
 *   once: eachMemoryMetaPage gives the same pages without the values, one page at a time.
 *   memoryVersionPages reads every kept earlier version of one record; listMemoryHistory answers the newest 200.
 * @structure listAllMemoryPages · deletedMemoryPages · memoryVersionPages · eachMemoryMetaPage · MEMORY_PAGE_SIZE
 * @usage const fees = await listAllMemoryPages(storage, { prefix: 'commerce.platform-fee.' });
 *   for await (const page of deletedMemoryPages(storage, { prefix }, 100)) if (page.some(isIt)) return true;
 *   for await (const page of eachMemoryMetaPage(storage, { prefix: 'agent-goals.' })) { ... }
 * @version-history
 *   2026-12-27 — memoryVersionPages, for an erasure that changes every kept version (security review portion 80).
 *   2026-12-26 — eachMemoryMetaPage, the keys-only pages a sweep reads (security review portion 71,
 *     F-adeeedabc0: the goal sweep read only the first 5000 keys).
 *   2026-12-25 — deletedMemoryPages (security review portion 59, F-bc9dc1a667).
 *   2026-12-25 — Pages by the last row read instead of an offset (F-bc9dc1a667).
 *   2026-10-16 — Initial (QA audit S8-10, F06c-01).
 */
import type { MemoryRecord, Storage } from './interface.js';
import type { BinPosition, MemoryVersionRecord } from './repositories/memory.repository.js';

/** Rows per page. Large enough that a page costs one round trip, small enough to bound one answer. */
export const MEMORY_PAGE_SIZE = 1000;

type PagedOpts = Omit<NonNullable<Parameters<Storage['listAllMemory']>[0]>, 'limit' | 'offset' | 'after' | 'newestFirst'>;

/**
 * Every record matching `opts`, in key order, read in pages of `pageSize`. `ceiling` stops the read
 * after that many rows and reports it, for a caller that must not hold an unbounded set in memory;
 * without it the read goes to the end.
 */
export async function listAllMemoryPages(
  storage: Storage, opts: PagedOpts, pageSize = MEMORY_PAGE_SIZE, ceiling = Infinity,
): Promise<{ items: MemoryRecord[]; total: number; complete: boolean }> {
  const items: MemoryRecord[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const page = await storage.listAllMemory({ ...opts, limit: pageSize, ...(after ? { after } : {}) });
    items.push(...page.items);
    const last = page.items.at(-1);
    if (last) after = { key: last.key, ownerGaii: last.ownerGaii };
    if (page.items.length < pageSize) return { items, total: page.total, complete: true };
    if (items.length >= ceiling) return { items, total: page.total, complete: items.length >= page.total };
  }
}

/**
 * The records in the deleted-memory bin, page by page, last deleted first. Each page begins after the
 * last record of the one before it, so a restore, a purge or another delete between two pages leaves no
 * record out. `deletedUpTo` starts at that time and skips what was deleted later. Pages and not one list,
 * so a caller that looks for one record can stop.
 */
export async function* deletedMemoryPages(
  storage: Storage, opts: { prefix?: string; ownerPrefix?: string; deletedUpTo?: string }, pageSize: number,
): AsyncGenerator<MemoryRecord[]> {
  const { deletedUpTo, ...match } = opts;
  let after: BinPosition | undefined = deletedUpTo ? { deletedAt: deletedUpTo, ownerGaii: '', key: '' } : undefined;
  for (;;) {
    const { items } = await storage.listAllDeletedMemory({ ...match, limit: pageSize, ...(after ? { after } : {}) });
    if (items.length) yield items;
    const last = items.at(-1);
    if (!last?.deletedAt || items.length < pageSize) return;
    after = { deletedAt: last.deletedAt, ownerGaii: last.ownerGaii, key: last.key };
  }
}

/**
 * Every kept earlier version of one record, oldest first, `pageSize` at a time (at most 1000). It reads the
 * holder's versions from this key on (listMemoryHistoryOfOwner) and ends at the first one of another key.
 */
export async function* memoryVersionPages(storage: Storage, ownerGaii: string, key: string, pageSize: number): AsyncGenerator<MemoryVersionRecord[]> {
  for (let version = -1; ;) {
    const rows = await storage.listMemoryHistoryOfOwner(ownerGaii, { after: { key, version }, limit: pageSize });
    const mine = rows.filter(r => r.key === key);
    if (mine.length) yield mine;
    if (mine.length < pageSize) return;
    version = mine.at(-1)!.version;
  }
}

type MetaOpts = Omit<NonNullable<Parameters<Storage['listAllMemoryMeta']>[0]>, 'limit' | 'offset' | 'after' | 'newestFirst'>;
type MetaRow = Awaited<ReturnType<Storage['listAllMemoryMeta']>>['items'][number];

/**
 * Every row matching `opts` without its value, in key order, one page of `pageSize` at a time. Each
 * page begins after the last row of the one before it, as in listAllMemoryPages; the read ends with
 * the first short page.
 */
export async function* eachMemoryMetaPage(storage: Storage, opts: MetaOpts, pageSize = MEMORY_PAGE_SIZE): AsyncGenerator<MetaRow[]> {
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemoryMeta({ ...opts, limit: pageSize, ...(after ? { after } : {}) });
    if (items.length) yield items;
    const last = items.at(-1);
    if (!last || items.length < pageSize) return;
    after = { key: last.key, ownerGaii: last.ownerGaii };
  }
}
