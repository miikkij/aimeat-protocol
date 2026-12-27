/**
 * @file src/services/owner/code-key-lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account a code key belongs to, found from the key alone. A code key is an account
 *   whose password is the code until its first sign-in (routes/organisms/workspace-access.ts,
 *   services/owner/key-credentials.ts). Its holder signs in in the node's own window by typing only the key
 *   (POST /v1/ghii/login with `key`), so an app never handles it (decision-a-code-key-signs-in-in-the-
 *   node-s-own-window, 2026-12-21).
 *
 *   HOW IT IS FOUND. The key's invitation (type 'code') keeps, in its `tokenHash`, an HMAC-SHA256 of the
 *   key under the node's data key; a code invitation's token was otherwise a random value nobody used,
 *   and the invitation accept route refuses type 'code' (routes/invite-accept.ts TOKEN_TYPES). The hash
 *   is keyed so that a copy of the database does not let anyone test guesses of a short code faster than
 *   against its password hash. Every data key of the ring is tried, so a key rotation does not lose a
 *   key; a node with no data key uses SHA-256 under the node id. The account still signs in only with
 *   the key as its password, which the sign-in route checks as it checks any password.
 *
 *   A key made before 2026-12-21 has no such hash and is not found this way; its holder signs in with
 *   the username and the key as before.
 * @structure KEY_ALONE_MIN_LENGTH · codeSignsInAlone · codeKeyTokenHash · findCodeKeyInvitation
 * @usage
 *   invitation.tokenHash = codeKeyTokenHash(config, code);           // at mint
 *   const inv = await findCodeKeyInvitation(storage, config, key);   // at sign-in
 *
 *   TWO KEYS, ONE CODE. The minter chooses the code, so another owner's key can carry the same one.
 *   The lookup then finds two accounts and answers none, so the key alone never signs anyone in to an
 *   account that is not theirs (change-prover run of 2026-12-21).
 *
 *   ONLY A LONG CODE SIGNS IN ALONE. Without the username a guess may hit any pending key on the node,
 *   and the minter chooses the code, so a short one such as a word and a year is easy to guess. A code
 *   of KEY_ALONE_MIN_LENGTH characters or more gets the keyed hash; a shorter one gets a random token
 *   hash, nothing finds it from the code, and its holder signs in with the username and the code. The
 *   key mail then names the username (decision of 2026-12-21, recorded on Lifecycle Central).
 * @version-history
 *   v1.1.0 — 2026-12-21 — KEY_ALONE_MIN_LENGTH and codeSignsInAlone: a code under 20 characters is not
 *     found from the code alone.
 *   v1.0.0 — 2026-12-21 — Initial (wish-sdk-in-app-password-form-moves-to-the-signin-popup).
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { getEncryptionKey } from '../encryption.js';
import { otherRingKeys } from '../secret/vault.js';

type LookupConfig = Pick<AimeatConfig, 'nodeId'> & Parameters<typeof getEncryptionKey>[0];

function keyedHash(key: Buffer | null, nodeId: string, code: string): string {
  const value = `code-key:${code.trim()}`;
  return key
    ? createHmac('sha256', key).update(value).digest('hex')
    : createHash('sha256').update(`${nodeId}:${value}`).digest('hex');
}

/** The shortest code that signs in without the username. */
export const KEY_ALONE_MIN_LENGTH = 20;

/** Whether `code` signs in alone, in the node's own window, or only with the username. */
export function codeSignsInAlone(code: string): boolean {
  return code.trim().length >= KEY_ALONE_MIN_LENGTH;
}

/**
 * The hash a new code key's invitation keeps in `tokenHash`: the keyed hash under the current data key
 * for a code that signs in alone, otherwise a random value that nothing finds from the code.
 */
export function codeKeyTokenHash(config: LookupConfig, code: string): string {
  if (!codeSignsInAlone(code)) return createHash('sha256').update(randomBytes(32)).digest('hex');
  return keyedHash(getEncryptionKey(config), config.nodeId, code);
}

/**
 * The pending code invitation `key` belongs to, or null. Only a pending invitation that made an
 * account counts: after the first sign-in the key is no longer the password. The minter chooses the
 * code, so two pending keys can share one: the key alone then names no single account and answers
 * null, and each holder signs in with the username and the code as before.
 */
export async function findCodeKeyInvitation(storage: Storage, config: LookupConfig, key: string): Promise<InvitationRecord | null> {
  const code = key.trim();
  if (!codeSignsInAlone(code)) return null;
  const current = getEncryptionKey(config);
  const candidates = [current, ...otherRingKeys(current)];
  if (current) candidates.push(null);   // a key made while the node had no data key yet
  const found = new Map<string, InvitationRecord>();
  for (const k of candidates) {
    for (const inv of await storage.listInvitationsByHash(keyedHash(k, config.nodeId, code), 2)) {
      if (inv.type === 'code' && inv.status === 'pending' && inv.provisionedOwner) found.set(inv.id, inv);
    }
    if (found.size > 1) return null;
  }
  const [only] = found.values();
  return only ?? null;
}
