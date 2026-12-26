/**
 * @file src/services/app-space/internal/write-lock.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One transaction for what a write of an app space counts and what it then writes: the
 *   bytes and keys of the space, the rows of a row space, the rows a person wrote in the last minute
 *   and whose row an id already is. Two writes at one moment each read the state from before either,
 *   so both passed a limit only one fits under, and one person's row took another person's words.
 *
 *   THE LOCK IS THE SHARED CEILING'S, not the app's: the owner's app spaces together, or the
 *   organism's for an app bound to one (./quota.ts sharedAppSpaceUsage). An app is in exactly one of
 *   them, so the lock covers the app's own limits too.
 *
 *   NOTHING SLOW INSIDE. On SQLite the transaction holds every other writer of the node, so a caller
 *   reads its input, and moves bytes to an object store, outside it.
 * @structure withSpaceWriteLock(storage, app, fn)
 * @usage const out = await withSpaceWriteLock(storage, app, async () => { count; refuse or write });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-4dedf8a1b9, F-448cf789ee).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';

export function withSpaceWriteLock<T>(
  storage: Pick<Storage, 'transaction' | 'lockAppSpaceWrites'>, app: Pick<AppIdentityRow, 'ownerGhii' | 'organismId'>, fn: () => Promise<T>,
): Promise<T> {
  return storage.transaction(async () => {
    await storage.lockAppSpaceWrites(app.organismId ? `organism:${app.organismId}` : `owner:${app.ownerGhii}`);
    return fn();
  });
}
