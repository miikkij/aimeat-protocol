/**
 * @file src/services/contact/block.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Blocking a sender by name, with or without an earlier contact. A block is compared with
 *   the sender's full address, so the name the person wrote is made a full address here, and a name that
 *   is nobody's address is refused: a row under any other text blocks no message.
 * @structure MAX_BLOCKED_CONTACTS · blockContact(deps, ownerGhii, asked)
 * @usage const r = await blockContact({ storage, config }, ghii, 'bob');   // blocks bob@this-node
 * @version-history
 *   v1.0.2 — 2026-12-29 — A block stores nothing for an account erased meanwhile (security review portion 92).
 *   v1.0.1 — 2026-12-26 — An unlisted agent hidden from the caller answers as one that does not exist.
 *   v1.0.0 — 2026-12-22 — Moved out of routes/messages.ts, with the address check and the limit
 *     (security review portion 32, F-0b28f73b62).
 */
import type { AimeatConfig } from '../../config.js';
import type { ContactConsentRecord, Storage } from '../../storage/interface.js';
import { isAddressableRecipient } from '../../utils/messaging.js';
import { accountsNow } from '../account/late-write.js';
import { agentAddressHidden } from '../known/agent.js';
import { localIdentityExists, missingIdentityReason, nodePartRefusal } from '../account-name/local-identity.js';

/** Blocked senders of one account. The mailbox reads the account's contacts whole, so their number has an end. */
export const MAX_BLOCKED_CONTACTS = 5000;

export type BlockResult =
  | { ok: true; contact: ContactConsentRecord }
  | { ok: false; status: 400 | 404 | 409; code: 'INVALID_INPUT' | 'RECIPIENT_NOT_FOUND' | 'TOO_MANY_BLOCKED'; message: string };

/**
 * Block `asked` for `ownerGhii`: an address, or a bare account name of this node. A sender the account
 * already has a contact row for is always blocked, also when their account is gone or the limit is full.
 * The row is stored only while the person's own account stands; throws AccountGoneError (410) when it was
 * erased meanwhile, so that the next holder of the name starts with no block.
 */
export async function blockContact(deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, asked: string): Promise<BlockResult> {
  const { storage, config } = deps;
  const own = await accountsNow(storage, ownerGhii);
  const name = asked.trim();
  const contactId = name && !name.includes('@') ? `${name}@${config.nodeId}` : name;
  if (!(await storage.getContact(ownerGhii, contactId))) {
    const refusal = isAddressableRecipient(contactId)
      ? await nodePartRefusal(storage, config, contactId)
      : 'Name who to block: a person (name@node), an agent (agent#name@node) or an app (eco:app#name@node).';
    if (refusal) return { ok: false, status: 400, code: 'INVALID_INPUT', message: refusal };
    if (await localIdentityExists(storage, config, contactId) === false || await agentAddressHidden(storage, config, contactId, { principal: ownerGhii })) {
      return { ok: false, status: 404, code: 'RECIPIENT_NOT_FOUND', message: `${missingIdentityReason(contactId)} Nobody was blocked.` };
    }
    if ((await storage.listContacts(ownerGhii, { state: 'blocked' })).length >= MAX_BLOCKED_CONTACTS) {
      return {
        ok: false, status: 409, code: 'TOO_MANY_BLOCKED',
        message: `This account has blocked ${MAX_BLOCKED_CONTACTS} senders, the most it may. Accept one that no longer needs a block, then block this one.`,
      };
    }
  }
  return { ok: true, contact: await own.write(() => storage.setContactState(ownerGhii, contactId, 'blocked')) };
}
