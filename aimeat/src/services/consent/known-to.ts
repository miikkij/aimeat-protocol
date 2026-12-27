/**
 * @file src/services/consent/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a consent exists. To everybody else its id answers exactly as an id
 *   that names no consent, on the read, the receipt, the revoke and the MCP resource (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right: the consent is filed under the caller's account (an agent of
 *   the account included), it names the caller's account or an organism the caller stands on the rolls
 *   of as its recipient, it is a role grant of such an organism, or the caller acts for the node's
 *   operator account. A known caller meets the refusals of the read and the revoke as before.
 *   A recipient that names nobody ("*", a domain, a node) makes nobody known.
 * @structure knowsConsent(storage, consent, principal, auth?) → boolean
 * @usage
 *   if (!(await knowsConsent(storage, consent, caller.principal, caller.auth))) return { status: 'missing' };
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { ConsentRecord, Storage } from '../../storage/interface.js';
import { isSameOwner, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';
import { isAnOrganismNamespace } from '../place/own-namespace.js';
import { organismOfRecipient } from './internal/organism-member.js';

/** The account a recipient names: `ghii:<ghii>`, a GAII, a GHII, or the holder of `party:<owner>/<name>@<node>`. */
function accountOfRecipient(recipient: string): string | null {
  const party = /^party:([^/]+)\/[^@]+@(.+)$/.exec(recipient);
  if (party) return `${party[1]}@${party[2]}`;
  const identity = recipient.startsWith('ghii:') ? recipient.slice('ghii:'.length) : recipient;
  return /^[^*:\s]+@[^@]+$/.test(identity) ? identity : null;
}

/** May `principal` (a GHII, a GAII or a GEAI) know that the consent exists? `auth` is asked for the operator only. */
export async function knowsConsent(
  storage: Storage, consent: Pick<ConsentRecord, 'ownerGaii' | 'recipient' | 'dataPattern'>, principal: string,
  auth?: OperatorAuth | null,
): Promise<boolean> {
  const ofPlace = isAnOrganismNamespace(consent.ownerGaii);
  if (!ofPlace && isSameOwner(consent.ownerGaii, principal)) return true;
  const named = accountOfRecipient(consent.recipient);
  if (named && isSameOwner(named, principal)) return true;
  const account = localAccountName(ownerGhiiOf(principal));
  const place = ofPlace ? /^organism\.([^.*]+)\./.exec(consent.dataPattern)?.[1] : null;
  for (const organismId of [organismOfRecipient(consent.recipient), place]) {
    if (organismId && await storage.getMembership(organismId, account)) return true;
  }
  return actsForOperatorAccount(storage, auth, { principal, owner: account });
}
