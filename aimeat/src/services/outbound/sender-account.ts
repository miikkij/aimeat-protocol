/**
 * @file src/services/outbound/sender-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The accounts one outbound write is made for, and whether they are still the same
 *   accounts when it is stored. A mail takes seconds, and an account can be erased meanwhile: a contact
 *   or a send-log row stored after the erasure stayed under the freed name, and the next person to
 *   register the name read it.
 *
 *   TWO ACCOUNTS CAN STAND BEHIND ONE SEND: the sender, who asked for it, and the owner of the book the
 *   recipient and the log row belong to (a company's owner, when a member sends as the company). What
 *   each erasure leaves is what the account erasure itself leaves
 *   (storage/erased-account-records.ts):
 *     - the BOOK's owner erased: the log row goes, sent or not;
 *     - the SENDER erased: their copy of an inbox message and the two acceptances it made go, and the AI
 *       provenance record of the message stays without their name; the log row in somebody else's book
 *       stays as it is.
 *   A mail that already left cannot be recalled; only the rows are taken back.
 *
 *   AN ACCOUNT THAT IS ABSENT AT THE START. ensureContact refuses it when its caller read the account
 *   first (requireSenderAccount) and passed the mark on, which every caller in src/ does. sendOutbound
 *   needs no mark from its caller: the contact it is given is looked up after the mark is read, and a
 *   contact of an erased account is gone with it.
 * @structure ACCOUNT_GONE · accountGone() · requireSenderAccount(storage, ghii) · sendAccounts(storage, sender) →
 *   { openBook, requireBoth, senderSame, bookSame } · takeBackSenderRows(storage, sender, rows)
 * @usage const account = await requireSenderAccount(storage, ownerGhii); … await ensureContact(storage, ownerGhii, card, account);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 51, change-prover: a contact and a log row
 *     stored after the erasure of the account).
 */
import type { Storage } from '../../storage/interface.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { accountMark } from '../account/mark.js';
import { isErasureReservation } from '../owner/erasure-pending.js';
import { localAccountName } from '../../utils/gaii.js';
import { OutboundError } from './outbound-error.js';

/** The code of the refusal, for a caller that maps it to an error of its own. */
export const ACCOUNT_GONE = 'ACCOUNT_GONE';

export const accountGone = (): OutboundError => new OutboundError(ACCOUNT_GONE, 410,
  'The account this was started for no longer exists on this node, so nothing was saved for it.');

/** The mark of the account a contact or a mail is made for, read before anything is looked up for it. Refuses when there is none. */
export async function requireSenderAccount(storage: Storage, ownerGhii: string): Promise<string> {
  const mark = await accountMark(storage, ownerGhii);
  if (mark === null) throw accountGone();
  return mark;
}

export interface SendAccounts {
  /** Name the owner of the book. Called before the recipient is looked up, so the recipient proves which account the book is. */
  openBook(bookOwner: string): Promise<void>;
  /** Refuse when either account is not the one the send started for. */
  requireBoth(): Promise<void>;
  senderSame(): Promise<boolean>;
  bookSame(): Promise<boolean>;
}

/** The sender's account, read now, for a send that starts here. */
export async function sendAccounts(storage: Storage, sender: string): Promise<SendAccounts> {
  const senderMark = await accountMark(storage, sender);
  let book = { ghii: sender, mark: senderMark };
  const senderSame = async () => await accountMark(storage, sender) === senderMark;
  const bookSame = async () => await accountMark(storage, book.ghii) === book.mark;
  return {
    async openBook(bookOwner) {
      if (bookOwner !== sender) book = { ghii: bookOwner, mark: await accountMark(storage, bookOwner) };
    },
    async requireBoth() {
      if (!await senderSame() || (book.ghii !== sender && !await bookSame())) throw accountGone();
    },
    senderSame, bookSame,
  };
}

/**
 * What a send stored under the sender's own identity, taken back the way the erasure of the sender
 * leaves it: their copy of an inbox message, their acceptance of the recipient and the recipient's of
 * them go, and a provenance record loses the name. Whoever holds the name by now keeps what is theirs.
 */
export async function takeBackSenderRows(
  storage: Storage, sender: string, rows: { inbox: { messageId: string; recipient: string } | null; provenanceIds: string[] },
): Promise<void> {
  const name = localAccountName(sender);
  if (rows.inbox) {
    await storage.deleteDirectMessage(rows.inbox.messageId, sender);
    const holderSince = async (): Promise<string | null> => {
      const holder = await storage.getOwner(name);
      return holder && !isErasureReservation(holder) ? holder.createdAt : null;
    };
    const accepted = await storage.getContact(sender, rows.inbox.recipient);
    const since = await holderSince();
    if (accepted && (!since || Date.parse(accepted.createdAt) <= Date.parse(since))) await storage.deleteContact(sender, rows.inbox.recipient);
    await storage.eraseNamedPlaces(name, sender, holderSince);
  }
  if (rows.provenanceIds.length) {
    await storage.pseudonymiseAiProvenance(name, [sender], erasedPartyPseudonym(), { ids: rows.provenanceIds });
  }
}
