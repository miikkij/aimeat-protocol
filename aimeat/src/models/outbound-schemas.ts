/**
 * @file outbound-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Record types for the outbound messaging door: the recipient registry
 *   (outbound contacts) and the append-only send log. The registry is the structural
 *   anti-spam device — /v1/outbound/send takes a contact id, never a free address, so
 *   every recipient is a deliberately saved entry with its own opt-out and bounce state.
 *
 *   Distinct from /v1/contacts (ContactConsentRecord), which is GHII↔GHII messaging
 *   consent between AIMEAT identities. An outbound contact is a customer/lead with an
 *   EMAIL, who may or may not have an AIMEAT identity — when they do (resolved via the
 *   privacy-preserving email hash), delivery prefers their AIMEAT inbox+push and email
 *   becomes the fallback.
 *
 * @structure OutboundContactRecord · OutboundContactLink · OutboundMessageRecord (send log) · query types
 * @usage import type { OutboundContactRecord, ... } from '../models/outbound-schemas.js';
 * @version-history
 *   2026-12-24 — unsubscribedAt and resubscribedAt, the recipient's two acts (security review, item 37.1).
 *   2026-12-22 — optOutBy, who made the opt-out, OutboundContactCard, and companyId on the send log
 *     (security review portion 37, F-f3b36c806e, F-84e4a6d553).
 *   2026-12-23 — OutboundLogQuery.invoiceId: which sends carried this invoice (payment reminders).
 *   v1.2.0 — 2026-08-30 — OutboundLogQuery.organismId: the send log answers "what did this
 *     company send" with the same organism scoping the finance queries use.
 *   v1.1.0 — 2026-08-17 — TARGET-063. The record is now also the ADDRESS-BOOK entry for a person
 *     the node does not have: `emailHash` (the join key promotion uses — same hash as
 *     GHIIRecord.emailHash, so a person who registers later is found without storing a second
 *     copy of the address anywhere it could be enumerated), `links` (where else this person is)
 *     and `relation` (the owner's own word for the relationship). Send semantics are untouched.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2: outbound door.
 */

/** Somewhere else this person can be found. `label` is the owner's own word for the place. */
export interface OutboundContactLink {
  label: string;
  url: string;
}

/**
 * A saved recipient AND the address-book entry for a person who may have no AIMEAT identity.
 *
 * Two readings of the same row, deliberately one record rather than two: the sending fields
 * (opt-out, bounce, suppression) are meaningless for a person nobody ever mails, and stay empty;
 * the address-book fields (links, relation, notes) are meaningless to the send path, and it
 * ignores them. A second table would have meant the same person under two names.
 *
 * Opt-out blocks marketing sends (transactional and invoice sends still go through — a customer
 * cannot opt out of their own invoice). Three bounces suppress the address entirely until the
 * owner clears it.
 */
export interface OutboundContactRecord {
  id: string;
  ownerGhii: string;
  name: string;
  email: string;
  /**
   * SHA-256 of the lower-cased, trimmed address — the same hash `GHIIRecord.emailHash` carries
   * (services/invitations.ts inviteEmailHash). It exists so promotion can ask "did anyone just
   * verify this address" with a value the node already holds, instead of scanning addresses.
   * Server-internal: no route accepts it as input and no response returns it.
   */
  emailHash: string;
  /** Resolved AIMEAT identity (GHII) when the email belongs to a registered user here. */
  ghii: string | null;
  tags: string[];
  /** Where else this person is (LinkedIn, a site, a profile). The owner's own knowledge. */
  links: OutboundContactLink[];
  /** The owner's own word for the relationship. Free text, no vocabulary imposed. */
  relation: string | null;
  optedOut: boolean;
  optOutAt: string | null;
  /** Who made the opt-out. Null when there is none, and on one made before 2026-12-22, which counts
   *  as the recipient's: until then the node did not record who made it. */
  optOutBy: OptOutBy | null;
  /** When the recipient last unsubscribed. It stays after they take it back, so the sender's record shows
   *  both acts. Null when they never did, and for an opt-out from before 2026-12-24 that still stands. */
  unsubscribedAt?: string | null;
  /** When the recipient last took their unsubscribe back with the link of the mail. */
  resubscribedAt?: string | null;
  /** When the sender set an opt-out of their own, while the recipient's is the one in force. It is in
   *  force again when the recipient takes theirs back. */
  senderOptOutAt?: string | null;
  /** Unguessable token for the public unsubscribe link. */
  optOutToken: string;
  bounceCount: number;
  /** Set at the third bounce; a suppressed address rejects every send. */
  suppressedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 'recipient': the unsubscribe link in a mail. 'sender': the owner's own switch on the contact. */
export type OptOutBy = 'recipient' | 'sender';

/** The card half of a contact: what the owner knows about the person. A write names only what changes. */
export type OutboundContactCard = Pick<OutboundContactRecord, 'name' | 'notes' | 'tags' | 'links' | 'relation'>;

export type OutboundChannel = 'inbox' | 'email';

/**
 * Message intent. 'marketing' requires the opt-out link and is blocked by opt-out;
 * 'transactional' and 'invoice' are operational messages the relationship itself implies.
 */
export type OutboundKind = 'transactional' | 'marketing' | 'invoice';

export type OutboundStatus = 'sent' | 'failed' | 'suppressed' | 'skipped';

/** One row of the append-only send log (the GDPR-answerable record of what left the node). */
export interface OutboundMessageRecord {
  id: string;
  ownerGhii: string;
  /**
   * WHICH COMPANY SENT IT, as the organism its books live under — the same key the finance records
   * use, so one company's sending and one company's invoicing agree about what a company is.
   *
   * The send door has taken a `company_id` since it was written, and it reached the SMTP identity
   * and stopped there: the log recorded who the OWNER was and nothing about which of their
   * companies had spoken. So an owner with two companies had one sending reputation, one daily
   * cap, and no way to answer "what did this company send". Null for an owner who has never split
   * their companies, which is every send made before 2026-08-23.
   */
  organismId: string | null;
  /** The company the message was sent as, by its id. The daily limit counts by it, because the
   *  organism a company names is a field its owner can change. Null for a send that names no company
   *  and for everything sent before 2026-12-22. */
  companyId: string | null;
  /**
   * WHO PRESSED SEND, as an exact principal (GHII / GAII / GEAI).
   *
   * `ownerGhii` above is the BOOK this send belongs to — the company's owner once a company is
   * named — which is right for opt-outs, suppression and the allowance, and is not a person. So
   * until this column existed, a team of three sending from one shared registry produced a log in
   * which every row looked identical and "what have I sent" had no answer, not even to the person
   * asking about themselves.
   *
   * It matters more now that a message can leave through the sender's OWN mailbox: the recipient
   * sees one person's address, and the log has to agree with the recipient's inbox.
   *
   * Null for everything sent before 2026-08-26, and for a send with no authenticated caller.
   */
  sentBy: string | null;
  contactId: string;
  channel: OutboundChannel;
  kind: OutboundKind;
  subject: string;
  /** Memory-record template id when a template was used. */
  templateId: string | null;
  status: OutboundStatus;
  error: string | null;
  invoiceId: string | null;
  createdAt: string;
}

export interface OutboundContactQuery {
  ownerGhii: string;
  optedOut?: boolean;
  suppressed?: boolean;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface OutboundLogQuery {
  ownerGhii: string;
  contactId?: string;
  kind?: OutboundKind;
  status?: OutboundStatus;
  /**
   * WHO pressed send. This is what makes "what have I sent" answerable inside a shared book: the
   * book belongs to the company, and without this filter a colleague reading it sees the team's
   * whole sending with no way to find their own.
   */
  sentBy?: string;
  /**
   * WHICH COMPANY's sends, as the organism its books live under. The routes resolve a company id
   * to this with resolveCompanyScope — the same scoping the finance queries use, so the send log
   * and the invoices agree about what a company is. The 'no-books' sentinel an organism-less
   * company resolves to matches nothing, deliberately.
   */
  organismId?: string;
  /** The sends that carried this invoice (its delivery, its reminders). */
  invoiceId?: string;
  limit?: number;
  offset?: number;
}
