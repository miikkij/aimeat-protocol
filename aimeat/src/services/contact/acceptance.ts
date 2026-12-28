/**
 * @file src/services/contact/acceptance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Has the recipient already accepted this sender without a contact row that says so, and
 *   what is the state of a first contact? One answer for a direct message, a message from another node,
 *   a broadcast from another node and an addition to a group. Each of them listed the reasons itself,
 *   and a reason added to one of them (a co-member of a closed organism) did not reach the others.
 *
 *   The reasons, in the order they are asked:
 *     - own_account:     the sender and the recipient are one account;
 *     - accepted_agent:  the recipient accepted an agent of the sender's account (same-account.ts);
 *     - colleague:       both are people of a node whose members see each other (services/contact/colleagues.ts);
 *     - closed_organism: both are members of an organism nobody joins on their own (shared-organism.ts).
 *   The last two need a local membership, so they answer no for a sender on another node.
 *
 *   What stays with the caller: the block (blockedSenderAccount in same-account.ts, asked first), and
 *   the reasons only that caller knows (an operator's announcement, a reply in a known thread, the node
 *   that answers this node's support).
 * @structure AcceptedReason · acceptedAlready(deps, mailboxGhii, senderGhii) · settleFirstContact(deps, input)
 * @usage
 *   const why = await acceptedAlready({ storage, config }, deliveryGhii, senderGhii);   // null: no
 *   const state = await settleFirstContact({ storage, config }, { mailboxGhii, senderGhii, messageId, marks });   // null: the mailbox is gone
 * @version-history
 *   2026-12-28 — `limited`: with the message limits on for the sender, an organism the sender added the
 *     recipient to directly is no reason (security review portion 85, D-1).
 *   2026-12-28 — settleFirstContact takes `unstored`: the contact says that its first message is not in the
 *     mailbox yet (security review portion 85, D-4).
 *   2026-12-24 — settleFirstContact takes the marks of both accounts: nothing is stored for a mailbox
 *     erased meanwhile, and a sender erased meanwhile is not accepted (security review, item 51.4a).
 *   2026-12-22 — A block made while a first contact is settled is not written over (settleContactState;
 *     security review portion 37, F-244f9e874c).
 *   v1.0.0 — 2026-12-22 — Moved out of message/send.ts (security review portion 32, C4).
 */
import type { AimeatConfig } from '../../config.js';
import type { ContactConsentRecord, Storage } from '../../storage/interface.js';
import { isSameOwner } from '../../utils/gaii.js';
import { holdOn } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { areColleagues } from './colleagues.js';
import { acceptedSameAccount } from '../contact-record/same-account.js';
import { shareClosedOrganism } from './internal/shared-organism.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'membersSeeEachOther' | 'nodeId'> };

export type AcceptedReason = 'own_account' | 'accepted_agent' | 'colleague' | 'closed_organism';

/**
 * Why `mailboxGhii` counts as having accepted `senderGhii` already, or null when it does not. `limited`:
 * the message limits hold for this sender (message/account-limits.ts, which imports this file, so the
 * caller asks it). Then a membership the sender made by a direct add is no reason.
 */
export async function acceptedAlready(deps: Deps, mailboxGhii: string, senderGhii: string, { limited = false } = {}): Promise<AcceptedReason | null> {
  const { storage, config } = deps;
  if (isSameOwner(senderGhii, mailboxGhii)) return 'own_account';
  if (await acceptedSameAccount(storage, mailboxGhii, senderGhii)) return 'accepted_agent';
  if (await areColleagues(storage, config, mailboxGhii, senderGhii)) return 'colleague';
  if (await shareClosedOrganism(storage, mailboxGhii, senderGhii, limited)) return 'closed_organism';
  return null;
}

/**
 * The state of the contact when a message from `senderGhii` arrives in `mailboxGhii`, written when it
 * changes. With no contact yet: accepted when a reason above or the caller's own (`callerAccepts`)
 * holds, and otherwise pending, with this message as its request. A request that waits moves to
 * accepted when a reason above has become true since. A block and an accepted contact stay as they are,
 * also when they were made after this function read the contact: the write asks the stored row, and the
 * state it answers is the one the caller acts on.
 *
 * `marks` names the two accounts the message was sent between (services/account/mark.ts), read when the
 * send started (without them, at the start of this call). An account can be erased since: nothing is
 * stored for a mailbox that is gone (null), and a sender who is gone is not accepted, because the
 * acceptance would be the next holder's of the name.
 */
export async function settleFirstContact(deps: Deps, input: {
  mailboxGhii: string;
  senderGhii: string;
  messageId: string;
  marks?: { mailbox: string | null; sender: string | null };
  callerAccepts?: () => boolean | Promise<boolean>;
  /** The message takes its place before it is stored; the caller notes the store (message/account-limits.ts). */
  unstored?: boolean;
  /** The message limits hold for this sender (acceptedAlready). */
  limited?: boolean;
}): Promise<ContactConsentRecord['state'] | null> {
  const { mailboxGhii, senderGhii, messageId, limited } = input;
  const { storage } = deps;
  const marks = input.marks ?? { mailbox: await accountMark(storage, mailboxGhii), sender: await accountMark(storage, senderGhii) };
  const contact = await storage.getContact(mailboxGhii, senderGhii);
  if (contact && contact.state !== 'pending') return contact.state;
  const stands = holdOn<'accepted' | 'pending'>([mailboxGhii, senderGhii], async state => {
    if (await accountMark(storage, mailboxGhii) !== marks.mailbox) return null;
    return state === 'accepted' && await accountMark(storage, senderGhii) !== marks.sender ? 'pending' : state;
  });
  const settle = async (state: 'accepted' | 'pending', firstMessageId?: string) =>
    (await storage.settleContactState(mailboxGhii, senderGhii, state, firstMessageId, firstMessageId && input.unstored ? 'claimed' : undefined, stands))?.state ?? null;
  if (contact) {
    if (!(await acceptedAlready(deps, mailboxGhii, senderGhii, { limited }))) return contact.state;
    return settle('accepted');
  }
  const accepted = !!(await input.callerAccepts?.()) || !!(await acceptedAlready(deps, mailboxGhii, senderGhii, { limited }));
  return settle(accepted ? 'accepted' : 'pending', messageId);
}
