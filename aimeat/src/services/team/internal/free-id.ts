/**
 * @file src/services/team/internal/free-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The id of a record that a team act makes beside others: a sent work, a pasted answer, a changed
 *   answer to a unit, a withdrawn share, a matter whose record is withheld from the caller. The id is a digest
 *   of who does it and what, so a call that waited for an approval names the same record when it is made again
 *   after it (the approval is about that record). An id that another act has taken is left alone, and the next
 *   number is tried.
 * @structure freeId · recordStored
 * @usage const id = await freeId([caller.principal, words], d => `ho${d.slice(0, 18)}`, id => recordStored(storage, `${prefix}${id}`));
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial: moved out of handovers.ts newWorkId, and used by prompt.ts, proposals.ts,
 *     unit-acts.ts and share-decision.ts (security review portion 88).
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { valueDigest } from '../../place/manifest-change.js';

/** How many acts of the same words get a number; the one after them gets a random id. */
const MOST_ALIKE = 100;

/** The first id of `what` that is not `taken`. `named` makes the id from 40 hexadecimal characters. */
export async function freeId(what: unknown, named: (digest: string) => string, taken: (id: string) => Promise<boolean>): Promise<string> {
  for (let n = 0; n < MOST_ALIKE; n++) {
    const id = named(valueDigest([what, n]));
    if (!(await taken(id))) return id;
  }
  return named(randomBytes(20).toString('hex'));
}

/** Whether a record whose key begins so is stored, archived ones and other people's included. */
export const recordStored = async (storage: Storage, prefix: string): Promise<boolean> =>
  (await storage.listAllMemoryMeta({ prefix, limit: 1, archived: 'include' })).items.length > 0;
