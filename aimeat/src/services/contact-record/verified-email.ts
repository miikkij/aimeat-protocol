/**
 * @file verified-email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account a verified address belongs to, and the link of saved people to the account
 *     that has proven their address.
 * @structure promoteContactsForVerifiedEmail · ResolveOwnerByEmailResult · resolveOwnerByVerifiedEmail
 * @usage import { promoteContactsForVerifiedEmail } from '../contact-record/verified-email.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from contact/contacts.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { inviteEmailHash } from '../invitations.js';
import { whileAccountsStand } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isValidEmail } from '../../utils/email-validator.js';

/**
 * Link every saved person carrying this address to the identity that has just PROVEN it.
 *
 * Called from the three places a verified email binding is established, and from nowhere else:
 * routes/ghii/web-verify.ts (the code is confirmed), routes/ghii/recovery.ts (recovery proves the
 * address) and services/owner/provisioning.ts (an account created with an already-proven one).
 *
 * The merge is ADDITIVE and one-way. Nothing the owner wrote is discarded — the projection keeps
 * showing their own name beside the profile name — and nothing about consent moves: if the owner
 * had blocked that identity, it stays blocked, because a stranger registering an address must not
 * be able to talk their way past a block by owning the mailbox.
 *
 * Best-effort by design: this runs on a path a person is waiting on, and a contact that fails to
 * link is a cosmetic loss, while a verification that fails to complete is an account nobody can
 * get into. Callers log and continue.
 *
 * @param madeAt when the account that proved the address was made (its profile's createdAt), as the
 *   caller read it before the binding. Without it the account is read here.
 */
export async function promoteContactsForVerifiedEmail(
  storage: Storage, emailHash: string, ghii: string, madeAt?: string,
): Promise<number> {
  if (!emailHash || !ghii) return 0;
  const mark = madeAt ?? await accountMark(storage, ghii);
  const pending = await storage.findUnresolvedOutboundContactsByEmailHash(emailHash);
  let linked = 0;
  for (const rec of pending) {
    // The owner's own address book never holds the owner: they reach everything anyway, and a
    // self-row would show up in every picker as somebody to grant access to.
    if (rec.ownerGhii === ghii) continue;
    // Only the link is written: an unsubscribe made after the read above stays (F-b298e16a4a). And only while
    // the account that proved the address stands: a link kept after its erasure names the next holder of the name.
    await storage.linkOutboundContact(rec.id, ghii, new Date().toISOString(), whileAccountsStand<string>(storage, [{ identity: ghii, mark }]));
    linked++;
    emitChange('messages', rec.ownerGhii);
  }
  if (linked > 0) logger.info('Contacts promoted to a verified identity', { ghii, linked });
  return linked;
}

export type ResolveOwnerByEmailResult =
  | { ok: true; ownerName: string; ghii: string }
  | { ok: false; code: 'INVALID_EMAIL' | 'NO_ACCOUNT' | 'AMBIGUOUS'; message: string };

/**
 * Resolve an account's VERIFIED email → its local owner handle, case-insensitively (same
 * privacy-preserving hash as resolveContactEmail, gated to `emailVerifiedAt`). Used where a user may
 * name their account by email instead of handle (e.g. the connector's device-auth `--owner`). The
 * email only SELECTS the target account; it is never an authentication factor.
 *
 * Enforcement is layered: a partial-unique index on `emailHash` makes >1 verified match impossible at
 * the DB, but we still read the full set and ASSERT it (log + AMBIGUOUS) rather than silently pick one,
 * so any drift is surfaced loudly. Unverified email bindings never resolve.
 */
export async function resolveOwnerByVerifiedEmail(storage: Storage, email: string): Promise<ResolveOwnerByEmailResult> {
  const clean = (email || '').trim().toLowerCase();
  if (!clean || !isValidEmail(clean)) {
    return { ok: false, code: 'INVALID_EMAIL', message: `"${email}" is not a valid email address.` };
  }
  const verified = (await storage.getGHIIsByEmailHash(inviteEmailHash(clean))).filter(m => !!m.emailVerifiedAt);
  if (verified.length === 0) {
    return { ok: false, code: 'NO_ACCOUNT', message: 'No account on this server has that email as a verified address.' };
  }
  if (verified.length > 1) {
    // Should be impossible under the one-verified-email-per-account-per-node invariant (DB-enforced).
    logger.error('Email→owner resolution is ambiguous: >1 account shares a verified email hash', {
      matches: verified.map(m => m.ghii),
    });
    return { ok: false, code: 'AMBIGUOUS', message: 'That email maps to more than one account — contact the operator.' };
  }
  const rec = verified[0];
  return { ok: true, ownerName: rec.ownerName ?? localAccountName(rec.ghii), ghii: rec.ghii };
}
