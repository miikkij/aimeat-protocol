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
 *     - the BOOK's owner erased: no log row, sent or not;
 *     - the SENDER erased: no copy of an inbox message and no acceptance under their name, and the AI
 *       provenance record of the message and the log row in somebody else's book name a pseudonym.
 *   Every one of these writes asks for the accounts in the write itself (services/account/late-write.ts),
 *   so nothing is stored first and taken back afterwards by a name somebody else may hold by then. A mail
 *   that already left cannot be recalled.
 *
 *   AN ACCOUNT THAT IS ABSENT AT THE START. ensureContact refuses it when its caller read the account
 *   first (requireSenderAccount) and passed the mark on, which every caller in src/ does. sendOutbound
 *   needs no mark from its caller: the contact it is given is looked up after the mark is read, and a
 *   contact of an erased account is gone with it.
 * @structure ACCOUNT_GONE · accountGone() · requireSenderAccount(storage, ghii) · sendAccounts(storage, sender) →
 *   { senderMark, openBook, requireBoth, logRow, statement }
 * @usage const account = await requireSenderAccount(storage, ownerGhii); … await ensureContact(storage, ownerGhii, card, account);
 * @version-history
 *   v1.1.0 — 2026-12-24 — The log row and the provenance record are stored under a condition (logRow,
 *     statement), and takeBackSenderRows is gone: it deleted a contact by the name alone (security
 *     review, items 51.3, 51.4a and 51.4b).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 51, change-prover: a contact and a log row
 *     stored after the erasure of the account).
 */
import type { AiProvenanceRecordRow, Storage } from '../../storage/interface.js';
import type { AccountHold } from '../../storage/account-hold.js';
import type { OutboundMessageRecord } from '../../models/outbound-schemas.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { holdOn } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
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
  /** The sender's account when the send started, for a write that is made elsewhere for them. */
  senderMark: string | null;
  /** Name the owner of the book. Called before the recipient is looked up, so the recipient proves which account the book is. */
  openBook(bookOwner: string): Promise<void>;
  /** Refuse when either account is not the one the send started for. */
  requireBoth(): Promise<void>;
  /** The log row's condition: none for a book whose account is gone, and a pseudonym for a sender whose account is. */
  logRow(): AccountHold<OutboundMessageRecord>;
  /** The provenance record's condition: it stays for the recipient, without a sender whose account is gone. */
  statement(): AccountHold<AiProvenanceRecordRow>;
}

/** The sender's account, read now, for a send that starts here. */
export async function sendAccounts(storage: Storage, sender: string): Promise<SendAccounts> {
  const senderMark = await accountMark(storage, sender);
  let book = { ghii: sender, mark: senderMark };
  const senderSame = async () => await accountMark(storage, sender) === senderMark;
  const bookSame = async () => await accountMark(storage, book.ghii) === book.mark;
  return {
    senderMark,
    async openBook(bookOwner) {
      if (bookOwner !== sender) book = { ghii: bookOwner, mark: await accountMark(storage, bookOwner) };
    },
    async requireBoth() {
      if (!await senderSame() || (book.ghii !== sender && !await bookSame())) throw accountGone();
    },
    logRow: () => holdOn([book.ghii, sender], async row => {
      if (!await bookSame()) return null;
      return book.ghii === sender || await senderSame() ? row : { ...row, sentBy: erasedPartyPseudonym() };
    }),
    statement: () => holdOn([sender], async row => {
      if (await senderSame()) return row;
      const pseudonym = erasedPartyPseudonym();
      return { ...row, ownerGhii: pseudonym, principal: pseudonym };
    }),
  };
}
