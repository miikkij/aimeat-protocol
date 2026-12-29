/**
 * @file src/services/memory/count-newest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The newest change beside a memory count: GET /v1/memory?count=true&newest=true answers
 *   `newest_updated_at` with `count`. The count alone moves when a key is added or removed, never when
 *   a record is written again in place, so a reader that compares counts (aimeat-live's keyPrefix gate)
 *   missed every in-place update; count and newest together are a signature that moves on both.
 *   Without `newest=true` the answer is `{ count }`, as it always was.
 *
 *   newestOf() reads the rows a list path already holds, after its filters, so it says nothing about a
 *   row that path left out. newestUnder() is the cheap path's: one max(updatedAt) over the same rows
 *   countMemory counts, for the caller's own identity or the owner's whole identity set.
 * @structure newestOf(rows) · newestUnder(storage, nodeId, who, opts)
 * @usage import { newestOf, newestUnder } from '../../services/memory/count-newest.js';
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (appdev pitfall realtime/live-keyprefix-misses-in-place-updates).
 */
import type { Storage } from '../../storage/interface.js';
import { resolveOwnerIdentities } from '../owner-scope/owner-identity.js';

/**
 * The newest `updatedAt` among rows, as ISO 8601, or null when there is none.
 * @param rows  the rows a listing kept, each with its updatedAt
 */
export function newestOf(rows: ReadonlyArray<{ updatedAt?: Date | string | null }>): string | null {
  let best = -Infinity;
  for (const r of rows) {
    const at = r.updatedAt ? new Date(r.updatedAt).getTime() : NaN;
    if (at > best) best = at;
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

/**
 * The newest `updatedAt` among the rows the cheap count counts: the owner's whole identity set when
 * `ownerScopeOf` names the owner, else the one identity `gaii`.
 */
export async function newestUnder(
  storage: Storage, nodeId: string,
  who: { ownerScopeOf: string | null; gaii: string },
  opts: { prefix?: string; visibility?: string },
): Promise<string | null> {
  const identities = who.ownerScopeOf ? await resolveOwnerIdentities(storage, nodeId, who.ownerScopeOf) : [who.gaii];
  return storage.newestMemoryChange(identities, opts);
}
