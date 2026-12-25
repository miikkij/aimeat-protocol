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
 * @structure listAllMemoryPages · MEMORY_PAGE_SIZE
 * @usage const fees = await listAllMemoryPages(storage, { prefix: 'commerce.platform-fee.' });
 * @version-history
 *   2026-12-25 — Pages by the last row read instead of an offset (F-bc9dc1a667).
 *   2026-10-16 — Initial (QA audit S8-10, F06c-01).
 */
import type { MemoryRecord, Storage } from './interface.js';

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
