/**
 * @file outbound.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository contract for the outbound door: recipient registry CRUD and
 *   the append-only send log with the counters the daily limit is enforced from.
 *   Same discipline as finance.repository.ts: no method applies authorization, and
 *   the send-log counter counts in SQL because it is a GATE.
 * @usage Storage interface composes this; providers implement in methods/outbound.ts.
 * @version-history
 *   2026-12-25 — linkOutboundContact takes an account hold (security review portion 59, F-e8f33f27eb).
 *   2026-12-24 — The three creates take an account hold: nothing is stored for an account erased meanwhile
 *     (../account-hold.ts; security review, items 51.4a and 51.4b).
 *   2026-12-24 — setOutboundOptOut lifts the recipient's own opt-out for the recipient (security review, item 37.1).
 *   2026-12-24 — deleteOutboundMessage and deleteOutboundRecordsOf, for rows written beside an account
 *     erasure. No migration (security review portion 51, change-prover).
 *   2026-12-22 — A contact write names only its columns, a removal keeps the opt-out and the bounce
 *     stop, and the daily limit counts by company id (security review portion 37, F-f3b36c806e, F-9d2e9651e2, F-84e4a6d553).
 *   v1.1.0 — 2026-08-17 — TARGET-063: findUnresolvedOutboundContactsByEmailHash, the promotion
 *     lookup. Deliberately its own method rather than a flag on OutboundContactQuery: the query
 *     type is what the /v1/outbound routes build from request input, and this one is cross-owner.
 *     A shape a route can reach is a shape a route can be made to leak.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2: outbound door.
 */
import type {
  OutboundContactRecord, OutboundContactQuery, OutboundContactCard, OptOutBy,
  OutboundMessageRecord, OutboundLogQuery,
} from '../../models/outbound-schemas.js';
import type { AccountHold } from '../account-hold.js';

export interface OutboundRepository {
  // A create that takes `hold` stores what the hold settles on, in the same transaction, and answers
  // false when it settled on nothing (../account-hold.ts). Without one the row is stored as it is.
  // ── Contacts ──────────────────────────────────────────────────────────────
  createOutboundContact(row: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<boolean>;
  getOutboundContact(id: string): Promise<OutboundContactRecord | undefined>;
  /** Dedupe lookup by the natural key (one entry per owner per address). */
  findOutboundContactByEmail(ownerGhii: string, email: string): Promise<OutboundContactRecord | undefined>;
  /** Public unsubscribe resolves the token, never an id. */
  findOutboundContactByToken(optOutToken: string): Promise<OutboundContactRecord | undefined>;
  /**
   * Promotion lookup: every contact across ALL owners that carries this email hash and has no
   * AIMEAT identity yet. Called only when someone has just PROVEN that address on this node, so
   * the hash is already known to the caller and nothing is disclosed by asking.
   * Server-internal — no route reaches this.
   */
  findUnresolvedOutboundContactsByEmailHash(emailHash: string): Promise<OutboundContactRecord[]>;
  listOutboundContacts(query: OutboundContactQuery): Promise<OutboundContactRecord[]>;
  countOutboundContacts(query: OutboundContactQuery): Promise<number>;

  // Every write names only the columns it changes. There is no whole-row update, because a row read
  // earlier would put back an opt-out or a bounce stop made since (security review portion 37).
  /** Write the named card fields. */
  updateOutboundContactCard(id: string, patch: Partial<OutboundContactCard>, at: string): Promise<void>;
  /** Link the contact to the account that proved the address. With `hold`, only while that account stands. */
  linkOutboundContact(id: string, ghii: string, at: string, hold?: AccountHold<string>): Promise<void>;
  /**
   * Set the opt-out, or lift it. A recipient's opt-out stays the recipient's when the sender sets one
   * too, and each side lifts only its own: the sender the one they made, the recipient (`by`) the one
   * from the unsubscribe link, one from before the maker was recorded included. The recipient's two
   * acts are stamped in unsubscribedAt and resubscribedAt. The sender's own opt-out under the
   * recipient's is kept in senderOptOutAt and is in force again when the recipient lifts theirs.
   * Lifting never touches the bounce stop.
   */
  setOutboundOptOut(id: string, change: { optedOut: true; by: OptOutBy } | { optedOut: false; by?: OptOutBy }, at: string): Promise<void>;
  /** Count one bounce; at `suppressAt` bounces the address is stopped. */
  countOutboundBounce(id: string, suppressAt: number, at: string): Promise<void>;
  /** Forget the bounces and the stop. */
  clearOutboundBounce(id: string, at: string): Promise<void>;
  /**
   * A mail to this contact is about to leave. From here on a removal keeps the row, because the mail
   * carries its unsubscribe link. False when the contact is no longer in the book: nothing may leave.
   */
  markOutboundContactMailed(id: string, at: string): Promise<boolean>;
  /**
   * Remove a contact from the book. When the address opted out or bounced, or a mail to it was tried,
   * also one that is on its way or that the mail server reported as failed after it may have delivered it (its unsubscribe link has to keep working), the row stays with an empty card and the marks, and
   * only the token lookup and reviveOutboundContact see it. Otherwise the row is deleted.
   */
  removeOutboundContact(id: string, emailHash: string, at: string): Promise<void>;
  /** Put a card on the row an earlier removal kept for this owner and address, if there is one. */
  reviveOutboundContact(row: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<OutboundContactRecord | undefined>;

  // ── Send log (append-only) ────────────────────────────────────────────────
  /** The row as it was stored, or null when `hold` settled on nothing. */
  createOutboundMessage(row: OutboundMessageRecord, hold?: AccountHold<OutboundMessageRecord>): Promise<OutboundMessageRecord | null>;
  listOutboundMessages(query: OutboundLogQuery): Promise<OutboundMessageRecord[]>;
  countOutboundMessages(query: OutboundLogQuery): Promise<number>;
  /**
   * The daily-limit gate: sent messages for one owner since an ISO timestamp.
   *
   * `companyId` narrows it to ONE company's sends. Omitted counts every send the owner made, which
   * is what the cap has always been for a send that names no company.
   */
  countOutboundMessagesSince(ownerGhii: string, sinceIso: string, companyId?: string): Promise<number>;

  // ── The end of an account ─────────────────────────────────────────────────
  // The log is append-only for every caller but these two: a row stored for an account whose erasure
  // did not see it, because it landed beside the erasure or after it.
  /** Take back one log row the caller has just stored. True when it was there. */
  deleteOutboundMessage(id: string): Promise<boolean>;
  /**
   * Delete the contacts, the removed ones that keep only their marks included, and the log rows of one
   * account's book that were created up to `writtenUpTo`. The number of rows deleted. The account
   * erasure deletes the whole book itself; this takes what was written beside it, after its commit.
   */
  deleteOutboundRecordsOf(ownerGhii: string, writtenUpTo: string): Promise<number>;
}
