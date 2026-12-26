/**
 * @file src/services/federation/member-account/lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a member account is found and named: by the person's home GHII, under the
 *   external-identity provider `federation`, with a local name `fx-<hash>` that names nobody
 *   (account.ts says why). Kept apart from account.ts, which makes and closes accounts, so a
 *   service that only looks one up (invitations.ts, the notice handler, the Owners list) imports no
 *   account lifecycle and closes no import cycle.
 * @structure FEDERATION_PROVIDER · FEDERATION_SINCE_KEY · FEDERATION_FORMER_KEY · sameTime() · memberAccountName() · memberAccountNames() ·
 *   findMemberAccount() · homeOfMemberAccount()
 * @usage
 *   const account = await findMemberAccount(storage, 'alice@home-node');
 * @version-history
 *   2026-12-26 — memberAccountNames(): every name a member account may get, in one place. With account names protected each
 *     deletion retires one, and after four the same person got no account.
 *   2026-12-24 — HOME_BOOKKEEPING_KEYS: the keys that sign nobody in, for the sign-in policy (security review portion 53).
 *   2026-12-23 — sameTime moved here from account.ts, which re-exports it: the notice handler asks it without the lifecycle
 *     (security review portion 46).
 *   2026-12-16 — homeOfMemberAccount moved here from forward-home.ts, which re-exports it: a reader of the home no longer imports the copy outbox (import cycles, federation phase C).
 *   v1.1.0 — 2026-12-14 — PERSON_PROVIDER and findMemberAccountByPerson: a member account is found by the
 *     person's persistent identifier (federation phase 4, 4.1).
 *   v1.0.0 — 2026-12-13 — Extracted from account.ts (import cycles through provisioning and lifecycle).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { GHIIRecord } from '../../../storage/types/identity.js';

/** The external-identity provider a member account is found by. */
export const FEDERATION_PROVIDER = 'federation';
/**
 * The externalIdentities key that holds when the person's home account was made. Evidence only: no
 * sign-in looks an account up by it (like `scimadopted:` in services/sso/adoption-notice.ts).
 */
export const FEDERATION_SINCE_KEY = 'federation_since';
/** The key a closed member account keeps its former home GHII under, once a newcomer took the name. */
export const FEDERATION_FORMER_KEY = 'federation_former';

/** Do two times name the same moment? Null when either cannot be read. A forwarded call asks it too (member-act/act.ts). */
export function sameTime(a: string | undefined, b: string | undefined): boolean | null {
  const x = Date.parse(a ?? '');
  const y = Date.parse(b ?? '');
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return x === y;
}

/**
 * The local name of the member account for `homeGhii`: `fx-` and the start of the hash of the home
 * GHII in base 36, a valid owner name that names nobody. `extra` lengthens it on the rare clash.
 */
export function memberAccountName(homeGhii: string, extra = 0): string {
  const hash = BigInt('0x' + createHash('sha256').update(homeGhii).digest('hex')).toString(36);
  return `fx-${hash.slice(0, 10 + extra)}`;
}

/** The names a member account for `homeGhii` may have, in the order they are tried. */
export function memberAccountNames(homeGhii: string): string[] {
  return Array.from({ length: 32 }, (_, extra) => memberAccountName(homeGhii, extra));
}

/**
 * The external-identity provider the persistent identifier is kept under (federation phase 4): the
 * member account is found by it first, so it follows the person to a new address or home.
 */
export const PERSON_PROVIDER = 'person';
/** Every home address a member account was vouched for under, oldest first, comma-separated. */
export const FEDERATION_ADDRESSES_KEY = 'federation_addresses';

/**
 * The externalIdentities keys this node keeps about a person's homes and identifier. None of them signs
 * anybody in: FEDERATION_PROVIDER does, through the home it names, as long as the account has one.
 */
export const HOME_BOOKKEEPING_KEYS: readonly string[] = [PERSON_PROVIDER, FEDERATION_SINCE_KEY, FEDERATION_FORMER_KEY, FEDERATION_ADDRESSES_KEY];

/** The member account of the person with persistent identifier `personId`, or null. */
export async function findMemberAccountByPerson(storage: Pick<Storage, 'getGHIIByExternalId'>, personId: string): Promise<GHIIRecord | null> {
  return storage.getGHIIByExternalId(PERSON_PROVIDER, personId);
}

/** The member account of `homeGhii`, or null. */
export async function findMemberAccount(storage: Pick<Storage, 'getGHIIByExternalId'>, homeGhii: string): Promise<GHIIRecord | null> {
  return storage.getGHIIByExternalId(FEDERATION_PROVIDER, homeGhii);
}

/** The home GHII of `ghii` when it is a member account of this server; null for anyone else. */
export async function homeOfMemberAccount(storage: Pick<Storage, 'getGHII'>, ghii: string): Promise<string | null> {
  if (ghii.includes('#')) return null;
  const rec = await storage.getGHII(ghii);
  const home = rec?.externalIdentities?.[FEDERATION_PROVIDER];
  return typeof home === 'string' && home.includes('@') ? home : null;
}
