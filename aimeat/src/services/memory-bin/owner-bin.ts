/**
 * @file src/services/memory-bin/owner-bin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person can still restore: the records they and their agents deleted, one page at a
 *   time. GET /v1/memory/deleted answers one identity's bin whole; this is its `owner_scope` form, for
 *   the Memory page's Deleted list. It names whose record each one is, because the restore needs that
 *   (`?agent=`) when two of the identities deleted the same key.
 *
 *   It lists what a restore of the owner in person can reach (bin.ts locate): their own identity and
 *   their agents. A record whose window has closed is left out, although the hourly sweep has not
 *   removed it yet: a restore of it is refused.
 * @structure OwnerBinQuery · ownerBin(deps, reader, query)
 * @usage const { items, total } = await ownerBin({ storage, config }, req.auth!, { limit: 50, offset: 0 });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { BinnedMemoryRow } from '../../storage/repositories/memory-holder.repository.js';
import { readerFor } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { pastGraceWindow } from './bin.js';

/** How many of the newest deletes the list and its search reach. An older one still comes back by its key. */
const BIN_LIST_MAX = 20_000;

export interface OwnerBinQuery {
  /** Only keys that contain this text, in any case. */
  q?: string;
  /** Key prefixes to leave out. */
  exclude?: readonly string[];
  limit: number;
  offset: number;
}

/** One page of what `ghii` and the agents of `ownerName` deleted, newest first; `total` counts every match. */
export async function ownerBin(
  deps: { storage: Storage; config: AimeatConfig }, auth: Parameters<typeof readerFor>[1],
  who: { ghii: string; ownerName: string }, query: OwnerBinQuery,
): Promise<{ items: Array<BinnedMemoryRow & { ownerGaii: string }>; total: number }> {
  const agents = await loadOwnerAgents(deps.storage, who.ownerName);
  const rows = await deps.storage.listBinnedMemoryForOwners([who.ghii, ...agents.map(a => a.gaii)], { limit: BIN_LIST_MAX });
  const q = query.q?.trim().toLowerCase();
  const matching = rows.filter(r => !pastGraceWindow(r.deletedAt, deps.config.memoryDeleteGraceDays)
    && (!q || r.key.toLowerCase().includes(q))
    && !query.exclude?.some(p => r.key.startsWith(p)));
  const shown = await readerFor(deps, auth).show(matching, r => memoryTarget(r.ownerGaii, r.key));
  return { items: shown.slice(query.offset, query.offset + query.limit), total: shown.length };
}
