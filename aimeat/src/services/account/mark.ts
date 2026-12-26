/**
 * @file src/services/account/mark.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which account stands behind an identity now, as a value a write can compare before and
 *   after it. An identity is a name, and an erasure releases the name: work that started for one
 *   account can write when that account is gone, or when somebody else holds the name.
 *
 *   The mark is when the account was made, and for a principal that acts for a person also when that
 *   principal was: the agent, or the ecosystem app's own connection. Two equal marks are the same account. Nothing here compares two clocks. An absent account has no mark (null), and
 *   isSameAccount never takes null as "the same". Read the mark FIRST, before the checks that let the
 *   caller act.
 *
 *   WHAT IS NOT A MISSING ACCOUNT, and so is a part of the mark and never null:
 *     - a profile deleted alone (DELETE /v1/ghii): the account and its agents go on working,
 *       and the owner record gives the mark;
 *     - a principal with no record of its own: an access token with chosen scopes acts as
 *       apptester-<id>#owner, and a connection of an ecosystem app is not always stored here;
 *     - a person of another node, signed in here: this node holds no account of theirs to erase.
 *
 *   Who uses it: the signing requests (services/docsign/internal/account-mark.ts, which adds the email parties)
 *   and the outbound mail (services/outbound/sender-account.ts).
 * @structure accountMark(storage, identity) → string | null; isSameAccount(storage, identity, mark) → boolean
 * @usage const mark = await accountMark(storage, ghii); … if (!await isSameAccount(storage, ghii, mark)) takeBack();
 * @version-history
 *   v1.1.0 — 2026-12-24 — An account without a profile, an access token's identity and a visitor
 *     from another node have a mark (security review portion 51, change-prover).
 *   v1.0.0 — 2026-12-24 — Moved from services/docsign/internal/account-mark.ts unchanged, for the outbound mail
 *     (security review portion 51, change-prover).
 */
import type { Storage } from '../../storage/interface.js';
import { isExternalPrincipal, isGEAI, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { isErasureReservation } from '../owner/erasure-reservation.js';

/** Which account stands behind `identity` now, or null when none does. */
export async function accountMark(storage: Storage, identity: string): Promise<string | null> {
  const name = localAccountOf(identity);
  if (!name) return identity.includes('@') ? 'another node' : null;
  const since = await accountSince(storage, identity, name);
  if (!since || !isExternalPrincipal(identity)) return since;
  // The absence of the principal's own record is part of the mark; one that is removed or made anew changes it.
  if (isGEAI(identity)) return `${since} eco ${(await storage.getEcosystemApp(identity))?.createdAt ?? 'none'}`;
  return `${since} agent ${(await storage.getAgent(identity))?.createdAt ?? 'none'}`;
}

/** When the account was made: its profile says it, and the owner record for an account that has none. An erasure removes both at once. */
async function accountSince(storage: Storage, identity: string, name: string): Promise<string | null> {
  const profile = await storage.getGHII(ownerGhiiOf(identity));
  if (profile) return profile.createdAt;
  // A name an erasure keeps reserved has an owner record and no account.
  const owner = await storage.getOwner(name);
  return owner && !isErasureReservation(owner) ? `no profile ${owner.createdAt}` : null;
}

/** Is the account behind `identity` the one `mark` was read from. False when there is none, now or then. */
export async function isSameAccount(storage: Storage, identity: string, mark: string | null): Promise<boolean> {
  return mark !== null && await accountMark(storage, identity) === mark;
}
