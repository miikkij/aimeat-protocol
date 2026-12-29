/**
 * @file src/services/contact/accept.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Accepting a contact: a first-contact request, or somebody the person had blocked. An
 *   acceptance lets every later message of that name through, so it is stored only for an account that is
 *   there: a name whose account was erased can be registered again by somebody else. A request also names
 *   the account that wrote it, so a request older than the account that holds the name now is not accepted
 *   for the new holder, who asks for themselves with their first message.
 *
 *   An identity of another node is accepted as before: this node cannot ask whether it exists.
 * @structure acceptContact(deps, ownerGhii, contactId) · GONE(contactId)
 * @usage const r = await acceptContact({ storage, config }, ghii, 'bob@node-id');
 * @version-history
 *   v1.0.1 — 2026-12-29 — Ending a block stores nothing for an account erased meanwhile (security review portion 92).
 *   v1.0.0 — 2026-12-25 — Moved out of routes/messages.ts, with the check that the account exists
 *     (security review, item E2).
 */
import type { AimeatConfig } from '../../config.js';
import type { ContactConsentRecord, Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { conversationIdFor } from '../../utils/messaging.js';
import { accountsNow, whileAccountsStand } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { localIdentityExists } from '../account-name/local-identity.js';

export type AcceptResult =
  | { ok: true; contact: ContactConsentRecord }
  | { ok: false; status: 404; code: 'NOT_FOUND' | 'CONTACT_NOT_FOUND'; message: string };

const GONE = (contactId: string): AcceptResult => ({
  ok: false, status: 404, code: 'CONTACT_NOT_FOUND',
  message: `"${contactId}" no longer exists on this server, so nobody was accepted. If somebody takes the name later, their first message asks you again.`,
});

/** When the account behind a local identity was made; null for one that is not on this node. */
async function accountMadeAt(storage: Storage, identity: string): Promise<string | null> {
  const name = localAccountOf(identity);
  return name ? (await storage.getOwner(name))?.createdAt ?? null : null;
}

/**
 * Was the request written by an earlier holder of the name? The request row keeps the time of its first
 * message, so a request older than the account counts as the account's own once the account has written too.
 */
async function askedByEarlierHolder(storage: Storage, held: ContactConsentRecord): Promise<boolean> {
  const madeAt = await accountMadeAt(storage, held.contactId);
  if (!madeAt || Date.parse(held.updatedAt) >= Date.parse(madeAt)) return false;
  const { messages } = await storage.listConversation(held.ownerGhii, conversationIdFor(held.ownerGhii, held.contactId), { page: 1, perPage: 20 });
  return !messages.some(m => m.direction === 'inbound' && Date.parse(m.createdAt) >= Date.parse(madeAt));
}

/**
 * Accept `contactId` for `ownerGhii`. A block of that contact ends with it. The two writes about a block
 * are made only while the person's own account stands: an erasure has removed the row, and a new one would
 * be the next holder's. Throws AccountGoneError (410) then.
 */
export async function acceptContact(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, contactId: string,
): Promise<AcceptResult> {
  const { storage, config } = deps;
  // Who the two are, read first: the write asks for the same accounts again.
  const parties = await Promise.all([ownerGhii, contactId].map(async identity => ({ identity, mark: await accountMark(storage, identity) })));
  const own = await accountsNow(storage, ownerGhii);
  const held = await storage.getContact(ownerGhii, contactId);
  if (!held) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such contact request' };
  if (await localIdentityExists(storage, config, contactId) === false) return GONE(contactId);
  if (held.state === 'pending' && await askedByEarlierHolder(storage, held)) return GONE(contactId);
  // settleContactState never writes over a block, and this act is the one that ends it.
  if (held.state === 'blocked') await own.write(() => storage.setContactState(ownerGhii, contactId, 'pending'));
  const contact = await storage.settleContactState(ownerGhii, contactId, 'accepted', undefined, undefined, whileAccountsStand(storage, parties));
  if (contact) return { ok: true, contact };
  if (held.state === 'blocked') await own.write(() => storage.setContactState(ownerGhii, contactId, 'blocked'));
  return GONE(contactId);
}
