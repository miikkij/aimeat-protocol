/**
 * @file src/services/metered/holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a contract the present holder's of its name? A contract names its buyer and its seller by
 *   account name. After an account erasure the name is free and another person can take it, and the slot of
 *   the erased one's contract is then theirs by name: they got its paid month (as buyer, and through the
 *   seller's side too), its spend, and its lines in the contract lists.
 *
 *   Two answers, and either is enough. The erasure marks what it ends (`endedByErasure`,
 *   services/entitlement/erasure.ts). And a contract made before the account that holds the name now was
 *   made is an earlier holder's, which also covers what was erased before that mark existed.
 * @structure heldSince(storage, identity) · isEarlierHolders(ent, since) · madeByEarlierHolder(storage, ent)
 * @usage if (await madeByEarlierHolder(storage, ent)) return null;
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, change-prover).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import type { MeteredEntitlement } from './internal/entitlement-types.js';

/** When the account `identity` acts for was made, in ms; 0 for one this node does not hold (another node's, an outside party). */
export async function heldSince(storage: Pick<Storage, 'getOwner'>, identity: string): Promise<number> {
  const name = localAccountOf(identity);
  const at = name ? (await storage.getOwner(name))?.createdAt : undefined;
  const ms = at ? new Date(at).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}

/** The contract was ended by an erasure, or made before `since`. */
export function isEarlierHolders(ent: Pick<MeteredEntitlement, 'createdAt' | 'endedByErasure'>, since: number): boolean {
  return ent.endedByErasure === true || new Date(ent.createdAt).getTime() < since;
}

/** True when the buyer or the seller of this contract is an earlier holder of the name. */
export async function madeByEarlierHolder(storage: Pick<Storage, 'getOwner'>, ent: MeteredEntitlement): Promise<boolean> {
  if (ent.endedByErasure) return true;
  return isEarlierHolders(ent, Math.max(await heldSince(storage, ent.consumerGaii), await heldSince(storage, ent.providerGhii)));
}
