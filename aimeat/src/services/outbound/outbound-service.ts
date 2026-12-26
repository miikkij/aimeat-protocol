/**
 * @file src/services/outbound/outbound-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outbound door's policy chain — the ONE path through which the node
 *   sends a customer-facing message. Order of the gates, each one structural:
 *
 *   1. recipient is a SAVED contact (id, never a free address) — the anti-spam device
 *   2. suppressed address (3 bounces) rejects everything
 *   3. opt-out rejects marketing; transactional/invoice still deliver (a customer
 *      cannot opt out of their own invoice)
 *   4. per-owner rolling 24 h daily limit (config.outboundDailyLimit)
 *   5. channel selection: a recipient with an AIMEAT identity gets the inbox+push
 *      channel FIRST and email only as fallback; marketing email carries the
 *      unsubscribe link (auto-appended, token-based, no auth needed to opt out)
 *   6. every attempt — sent, failed, suppressed, skipped — lands in the append-only
 *      send log (the GDPR-answerable record)
 *   7. only a send that went out is returned; every other outcome throws OutboundError,
 *      and one that wrote a log row names that row in `details`
 *
 *   Invoice sends attach the PDF + Finvoice XML and flip the invoice's deliveryStatus.
 *
 * @structure OutboundError · SendAttemptDetails · sendFailedError · ensureContact ·
 *   recordBounce/optOut · sendOutbound
 * @usage const result = await sendOutbound(config, storage, ownerGhii, {...});
 * @version-history
 *   2026-12-26 — The reply address is checked here, so the MCP tool refuses one that is no email address as
 *     POST /v1/outbound/send does (security review portion 76, coherence C7).
 *   2026-12-26 — The row of a sent mail and the return of its daily place are one step, so a mail the
 *     allowance has room for is not refused beside it (daily-limit.ts settle).
 *   2026-12-25 — A card is stored without its link when the account it resolved to is erased meanwhile
 *     (security review portion 59, F-e8f33f27eb).
 *   2026-12-24 — A contact, a log row and a provenance record are stored only for the account they were
 *     started for, asked in the write itself, and nothing is taken back by name afterwards; a sender erased
 *     meanwhile is a pseudonym in the company's log (security review, items 51.3, 51.4a and 51.4b).
 *   2026-12-24 — setOptOut lets the recipient take back their own unsubscribe (security review, item 37.1).
 *   2026-12-24 — A send of an account whose mail sending the usage watch blocks is refused with
 *     ACTION_BLOCKED (403) before anything else, whichever feature asked for it (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-23 — A mailed credit note names the invoice it corrects and asks for no payment; a mail does not
 *     overwrite what the e-invoice operator says of the invoice (security review portion 44: C6, F-226c341a0b).
 *   2026-12-23 — A mail that carried an invoice writes the invoice's delivery status alone, and a refusal of
 *     the company or of the invoice is an OutboundError with its own code (security review portion 43).
 *   2026-12-24 — A send and a contact ask for the account again after they are stored: a contact, a log
 *     row and the sender's own copies written after an account erasure are taken back, and nothing leaves
 *     for an account that is gone (sender-account.ts; security review portion 51, change-prover).
 *   v1.24.1 — 2026-12-23 — An invoice sent with no text of its own gets the words of the invoice's mail, in the
 *     invoice's language; it was Finnish for every seller.
 *   2026-12-23 — The invoice mail's ready words write the due date as Finnish does (22.12.2026).
 *   2026-12-23 — The place in the shared sender's ceiling is taken before that mark, so a mail the ceiling
 *     refuses leaves nothing on the contact.
 *   2026-12-23 — A send marks its contact before the mail leaves, so a contact removed meanwhile keeps the
 *     unsubscribe link of that mail, and one removed before it gets no mail (security review portion 37, change-prover).
 *   2026-12-22 — Security review portion 37. The unsubscribe and the bounce stop belong to the address in the
 *     owner's book and outlive the contact; the sender lifts only the opt-out they set; each write names
 *     its columns (F-f3b36c806e, F-7c897d908f, F-92d77d46cd, F-5c0bfa907d, F-9d2e9651e2). A send takes its
 *     daily place first, a company counts by its id, and the shared sender has a ceiling per account
 *     (daily-limit.ts; F-db2cc5bd75, F-84e4a6d553). The delivery mark writes its own field only
 *     (F-cb5c614375), and a company's own mail server gets the caller's reply_to (C7). The error and
 *     the invoice attachment moved to outbound-error.ts and invoice-attachment.ts. The tracking image
 *     address carries a code for its subject (F-80ac8a1145).
 *   2026-12-17 — Every logged attempt, a refused daily limit and a bounce are signalled to the usage
 *     watch, with no subject, body or address (services/usage-watch/watch.ts; kind 6).
 *   2026-12-06 — An invoice's PDF travels under the name a download of it gets (finance/invoice-pdf.ts
 *     invoiceSaveName), not "lasku-<n>.pdf".
 *   2026-11-15 — sendOutbound asks the team approval gate before the send turn (services/team/action-gate.ts, T7).
 *   2026-11-04 — The mail service is read from nodeContext() (services/node-context.ts; codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The send allowance is counted in the node's storage (takeMailSendOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-04 — The node transport sends through mail-gate.ts sendMail with the account turn (codebase analysis 2026-11-03, item B3).
 *   2026-10-16 — A campaign email carries the sender footer from the owner's (or the company's)
 *     outbound.sender record, a lead image, the send's locale, and on marketing the List-Unsubscribe
 *     and List-Unsubscribe-Post headers; an unusable lead image is refused as INVALID_IMAGE.
 *   2026-10-16 — sendOutbound takes the contact by any id an address-book surface hands out: the
 *     record id, `mail:<record id>` (aimeat_contact_add, aimeat_contact_list) or the identity a person
 *     was linked to (resolveOwnContact). The send looked up the bare record id only, so the id the
 *     aimeat_mail_send description points to was refused on every surface (QA audit F12b-01).
 *   2026-10-15 — SendInput.mailboxHolder: an agent sending through a mailbox of its own names it; the
 *     book stays the owner's (feature-list audit 129).
 *   2026-10-08 — sendOutbound stamps the message with a provenance record (Mint-3 for an agent),
 *     held until the send goes out, and attaches a caller-named record only when it is the sender's
 *     own; the X-AI-Disclosure-Record header names that record and nothing else (aiprov D9).
 *   2026-10-05 — sendOutbound counts the account's send allowance itself (takeMailSend), so every
 *     surface shares one count per owner (secaudit 2026-10, C5).
 *   2026-09-28 — SendInput.principal: the company check knows which agent is sending.
 *   v1.6.1 — 2026-09-26 — openPixelUrl takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.6.0 — 2026-09-24 — The inbox channel's message does not count against the account's message
 *     limit (services/message-send-limit.ts): this door has its own per-sender limit, and one send
 *     here must not cost the sender twice.
 *   v1.5.0 — 2026-09-15 — A contact whose address is the sender's own takes the email channel, not
 *     the inbox. A campaign test to your own address answered 500 (duplicate key on DirectMessage)
 *     and sent nothing; an inbox copy to yourself would not have shown the email anyway.
 *   v1.4.0 — 2026-09-13 — A send that did not go out THROWS OutboundError SEND_FAILED (502 when the
 *     channel refused or failed it, 503 when the node had nothing to send through) after it is
 *     logged, with the send-log id and the reason in `details`. It used to come back as a result with
 *     status 'failed', and each door had to remember to read that field; the REST route did not
 *     and answered 200. Suppression and opt-out name their logged row in `details` the same way.
 *     Decided by the developer on 2026-09-13.
 *   v1.3.0 — 2026-08-23 — Every send log says WHICH COMPANY sent it, and the daily cap counts per
 *     company when one is named (TARGET-072). `company_id` reached the SMTP identity and stopped
 *     there, so an owner with two companies had one sending reputation, one allowance and no way
 *     to answer "what did this company send" — while their invoices carried an organism id all
 *     along. The company is resolved before the FIRST gate, so a refused send is recorded with the
 *     company on it too: the rows saying why something did not go out are the ones an owner reads
 *     when a company's sending looks wrong.
 *   v1.2.0 — 2026-08-17 — TARGET-063. ensureContact stamps `emailHash` (so a person who verifies
 *     this address later can be found) and accepts the address-book fields links/relation. The
 *     identity lookup now calls storage.getGHIIByEmailHash directly instead of going through
 *     services/contacts.ts: the address book has to be able to CREATE a contact, and an edge in
 *     both directions between those two modules is an import cycle.
 *   v1.1.0 — 2026-08-07 — A company's own SMTP sender is resolved BEFORE the email-enabled
 *     guard, so a company that brings its own server is not blocked by the node's being off.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import { randomUUID, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { OptOutBy, OutboundContactRecord, OutboundContactLink, OutboundKind, OutboundMessageRecord, OutboundStatus, OutboundChannel } from '../../models/outbound-schemas.js';
import type { EmailAttachment } from '../email.js';
import { nodeContext } from '../node/context.js';
import { inviteEmailHash } from '../invitations.js';
import { sendDirectMessage } from '../message/send.js';
import { emitChange } from '../../services/event-bus.js';
import { OutboundError, loggedRefusal, sendFailedError } from './outbound-error.js';
import { accountGone, sendAccounts, type SendAccounts } from './sender-account.js';
import { accountMark, isSameAccount } from '../account/mark.js';
import { holdOn, whileAccountStands } from '../account/late-write.js';
import { attachInvoice } from './invoice-attachment.js';
import { dailyPlaces, sharedSenderCeiling, type DailyPlaces } from './internal/daily-limit.js';
import { invoiceMailed } from '../finance/invoice-service.js';
import { FinanceError } from '../finance/errors.js';
import { CompanyError } from '../company/company-service.js';
import { resolveCompanySender, sendAsCompany } from '../company/company-smtp.js';
import { buildOutboundProviders } from '../connections/providers.js';
import { requireEncryptionKey } from '../connections/credential.js';
import type { ConnectContext } from '../connections/oauth.js';
import {
  resolveMailboxSender, sendThroughMailbox, type MailboxSender,
} from '../connections/send-mail.js';
import { resolveSendingCompany } from './company-sender-access.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { localAccountName } from '../../utils/gaii.js';
import { MAIL_PREFIX } from '../local-identity.js';
import { getStream } from '../signals/signal-service.js';
import { SUBJECT_CODE_PARAM, normalSubject, subjectCode } from '../signals/subject-code.js';
import { renderCampaignEmail, listUnsubscribeHeaders } from './internal/campaign-email.js';
import { safeHttpsUrl } from './internal/campaign-markup.js';
import { loadSenderIdentity } from './sender-identity.js';
import { resolveTheme, isThemeId, themeKey } from './email-theme.js';
import { disclosureHeaders, isDeclared, type AiDisclosure } from './ai-disclosure.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai/provenance.js';
import type { AiProvenanceRecordRow } from '../../storage/interface.js';
import { mailHeld, mailRefusalStatus, takeMailSendOnNode } from '../account/limits.js';
import { sendMail } from '../mail-gate.js';
import { teamAgentGate } from '../team/action-gate.js';
import { watchSignal } from '../usage-watch/watch.js';

export { OutboundError, sendFailedError, type SendAttemptDetails } from './outbound-error.js';

const SUPPRESS_AFTER_BOUNCES = 3;

export interface ContactInput {
  name: string;
  email: string;
  tags?: string[];
  notes?: string | null;
  /** Address-book only: where else this person is. Ignored by every send path. */
  links?: OutboundContactLink[];
  /** Address-book only: the owner's own word for the relationship. */
  relation?: string | null;
}

/** A contact is a card, not a document. An unbounded field on a row a granted app can write is a
 *  storage hole, so the caps live here rather than in whichever caller happened to think of them. */
const MAX_LINKS = 12;
const MAX_LINK_LABEL = 60;
const MAX_LINK_URL = 500;
const MAX_RELATION = 40;

/** Keep only links that are actually addressable, and cap what a caller can store. */
function normalizeLinks(raw: OutboundContactLink[] | undefined): OutboundContactLink[] {
  if (!Array.isArray(raw)) return [];
  const out: OutboundContactLink[] = [];
  for (const l of raw) {
    if (!l || typeof l.url !== 'string') continue;
    const url = l.url.trim();
    // http(s) only. A contact link is rendered as an anchor on every surface that shows the
    // address book, so javascript: and data: would be an XSS vector on all of them at once.
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({
      label: (typeof l.label === 'string' && l.label.trim() ? l.label.trim() : url).slice(0, MAX_LINK_LABEL),
      url: url.slice(0, MAX_LINK_URL),
    });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

/** Trim the owner's own word for a relationship, or drop it. */
function normalizeRelation(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  return String(raw).trim().slice(0, MAX_RELATION) || null;
}

/**
 * Creates or returns the owner's contact for an email (one entry per owner per address). `account` is the
 * owner's mark, read by the caller before it looked anything up for the owner (sender-account.ts): a
 * contact is never kept for an account that was erased meanwhile, whoever holds the name by then.
 */
export async function ensureContact(storage: Storage, ownerGhii: string, input: ContactInput, account?: string): Promise<OutboundContactRecord> {
  const now = await accountMark(storage, ownerGhii);
  if (account !== undefined && now !== account) throw accountGone();
  const contact = await contactFor(storage, ownerGhii, input, now);
  // Erased since the write: its row went with the account, and what stands under the name by now is
  // the next holder's.
  if (await accountMark(storage, ownerGhii) !== now) throw accountGone();
  return contact;
}

/** The contact of ensureContact. A card is written only while the account is the one `mark` was read from. */
async function contactFor(storage: Storage, ownerGhii: string, input: ContactInput, mark: string | null): Promise<OutboundContactRecord> {
  const email = (input.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) throw new OutboundError('INVALID_EMAIL', 400, 'A valid email is required');
  if (!input.name || typeof input.name !== 'string' || input.name.trim().length < 1) {
    throw new OutboundError('INVALID_CONTACT', 400, 'name is required');
  }
  const existing = await storage.findOutboundContactByEmail(ownerGhii, email);
  if (existing) return existing;

  // Does this address belong to a registered AIMEAT identity here? Same privacy-preserving hash
  // the invite flow and /v1/contacts/resolve use, and it is STORED on the row so the reverse
  // question ("has anyone just proven this address") can be asked later without the address
  // itself sitting anywhere that could be scanned.
  const emailHash = inviteEmailHash(email);
  const identity = await storage.getGHIIByEmailHash(emailHash);
  // Only a PROVEN address resolves. An account that merely claimed one must not start receiving
  // another person's mail in its AIMEAT inbox.
  const ghii = identity?.emailVerifiedAt ? identity.ghii : null;

  const now = new Date().toISOString();
  const record: OutboundContactRecord = {
    id: randomUUID(), ownerGhii,
    name: input.name.trim().slice(0, 140), email, emailHash,
    ghii, tags: (input.tags ?? []).slice(0, 20),
    links: normalizeLinks(input.links),
    relation: normalizeRelation(input.relation),
    optedOut: false, optOutAt: null, optOutBy: null,
    optOutToken: randomBytes(24).toString('base64url'),
    bounceCount: 0, suppressedAt: null,
    notes: input.notes ?? null,
    createdAt: now, updatedAt: now,
  };
  // An unsubscribe and a bounce stop belong to the address in this owner's book, so an address that
  // was removed and is saved again gets them back with its old unsubscribe token (security review
  // portion 37, F-f3b36c806e).
  const own = whileAccountStands<OutboundContactRecord>(storage, ownerGhii, mark);
  // The address resolved to an account above. When that account is erased before the card is stored, the card is
  // stored without the link: a link kept after the erasure would name the next holder of the name.
  const stands = !identity || !ghii ? own : holdOn<OutboundContactRecord>([ownerGhii, ghii], async row => {
    const settled = await own.settle(row);
    return !settled || await isSameAccount(storage, ghii, identity.createdAt) ? settled : { ...settled, ghii: null };
  });
  const kept = await storage.reviveOutboundContact(record, stands);
  if (kept) return kept;
  let stored: boolean;
  try {
    stored = await storage.createOutboundContact(record, stands);
  } catch (e) {
    // Two saves of one address at the same moment: the unique index lets one in, and both get that row.
    const other = await storage.findOutboundContactByEmail(ownerGhii, email);
    if (other) return other;
    throw e;
  }
  if (!stored) throw accountGone();
  return ghii ? storedContact(storage, record) : record;
}

/**
 * Take a contact out of the owner's book, the one way every surface removes one. What the ADDRESS
 * asked for outlives the card: the opt-out, the bounce stop and the unsubscribe links already sent
 * (storage removeOutboundContact), kept by the hash of the address and deleted with the account.
 */
export async function removeOutboundContact(storage: Storage, contact: OutboundContactRecord): Promise<void> {
  await storage.removeOutboundContact(contact.id, contact.emailHash || inviteEmailHash(contact.email), new Date().toISOString());
}

/**
 * Update the address-book half of a contact: what the OWNER knows about this person.
 *
 * The send half (opt-out, bounce count, suppression) is deliberately unreachable from here. That
 * state belongs to the recipient, not to the owner's note about them, and a card edit that could
 * clear an opt-out would turn "fix a typo in a name" into a way to resume mailing someone who
 * asked you to stop.
 */
export async function updateContactCard(
  storage: Storage, contact: OutboundContactRecord,
  patch: { name?: string; notes?: string | null; tags?: string[]; links?: OutboundContactLink[]; relation?: string | null },
): Promise<OutboundContactRecord> {
  await storage.updateOutboundContactCard(contact.id, {
    ...(patch.name && patch.name.trim() ? { name: patch.name.trim().slice(0, 140) } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes ?? null } : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags.slice(0, 20) } : {}),
    ...(patch.links !== undefined ? { links: normalizeLinks(patch.links) } : {}),
    ...(patch.relation !== undefined ? { relation: normalizeRelation(patch.relation) } : {}),
  }, new Date().toISOString());
  return storedContact(storage, contact);
}

/** The contact as it is stored now, after a write of some of its columns; the one read earlier when it is gone. */
async function storedContact(storage: Storage, contact: OutboundContactRecord): Promise<OutboundContactRecord> {
  return (await storage.getOutboundContact(contact.id)) ?? contact;
}

/** Owner asserts ownership; absent and not-yours answer identically (404). */
export async function requireOwnContact(storage: Storage, ownerGhii: string, id: string): Promise<OutboundContactRecord> {
  const contact = await storage.getOutboundContact(id);
  if (!contact || contact.ownerGhii !== ownerGhii) throw new OutboundError('NOT_FOUND', 404, 'Contact not found');
  return contact;
}

/** The most rows of one address book searched for a contact linked to an identity. */
const LINKED_CONTACT_SCAN = 2000;

/**
 * The contact a send names, by any id an address-book surface hands out: the record id, the
 * `mail:<record id>` that aimeat_contact_add and aimeat_contact_list return for a person, or the
 * identity (GHII) they return once that person proved the address here. Absent and not-yours answer
 * identically (404), as requireOwnContact does.
 */
export async function resolveOwnContact(storage: Storage, ownerGhii: string, ref: string): Promise<OutboundContactRecord> {
  const mailId = ref.startsWith(MAIL_PREFIX) ? ref.slice(MAIL_PREFIX.length) : null;
  const byId = await storage.getOutboundContact(mailId ?? ref);
  if (byId && byId.ownerGhii === ownerGhii) return byId;
  if (!mailId && ref.includes('@')) {
    const linked = (await storage.listOutboundContacts({ ownerGhii, limit: LINKED_CONTACT_SCAN })).find(c => c.ghii === ref);
    if (linked) return linked;
  }
  throw new OutboundError('NOT_FOUND', 404, 'Contact not found');
}

/** Records a bounce; the third one suppresses the address until the owner clears it. */
export async function recordBounce(storage: Storage, contact: OutboundContactRecord): Promise<OutboundContactRecord> {
  await storage.countOutboundBounce(contact.id, SUPPRESS_AFTER_BOUNCES, new Date().toISOString());
  // A bounce is a message that did not arrive: the usage watch counts it with the refused sends.
  watchSignal({ name: 'mail_refused', actor: contact.ownerGhii, owner: contact.ownerGhii, target: contact.id, code: 'bounce', entry: 'mail', outcome: 'refused' });
  return storedContact(storage, contact);
}

/** The owner clears the bounces and the stop; the opt-out is not touched. */
export async function clearBounces(storage: Storage, contact: OutboundContactRecord): Promise<OutboundContactRecord> {
  await storage.clearOutboundBounce(contact.id, new Date().toISOString());
  return storedContact(storage, contact);
}

/**
 * The unsubscribe link ('recipient') or the owner's switch ('sender'). The sender lifts the mark they
 * set themselves. The recipient's unsubscribe is their decision, so the sender's switch does not lift
 * it (security review portion 37, F-f3b36c806e); an opt-out from before the node recorded who made it
 * counts as the recipient's, because the link is where nearly every one of them comes from.
 *
 * The recipient lifts their own unsubscribe with the same link (security review, item 37.1). A mark the
 * sender set, and the stop after bounces, stay: neither is the recipient's decision.
 */
export async function setOptOut(
  storage: Storage, contact: OutboundContactRecord, optedOut: boolean, by: OptOutBy = 'recipient',
): Promise<OutboundContactRecord> {
  await storage.setOutboundOptOut(contact.id, { optedOut, by }, new Date().toISOString());
  const now = await storedContact(storage, contact);
  if (!optedOut && now.optedOut && by === 'sender') {
    throw new OutboundError('OPTED_OUT_BY_RECIPIENT', 409,
      'The recipient unsubscribed, so marketing to this address stays off until they ask for it themselves. '
      + 'They can take it back with the unsubscribe link in a mail you sent them. '
      + 'Order confirmations, invoices and other transactional mail still go out.');
  }
  return now;
}

/**
 * The tracking image URL for one send, or null.
 *
 * Two refusals rather than one, and both matter: the sender must NAME a stream (nobody is measured
 * by default) and must OWN it (a stream id is a public string, so trusting the request would let
 * one account write counts into another's campaign report from a message that account never sent).
 */
async function openPixelUrl(
  config: AimeatConfig, storage: Storage, ownerGhii: string, input: SendInput,
): Promise<string | null> {
  if (!input.signalStreamId || !input.signalSubject) return null;
  const stream = await getStream(storage, ownerGhii, input.signalStreamId);
  if (!stream || !stream.enabled) return null;
  const owner = localAccountName(ownerGhii);
  const subject = normalSubject(input.signalSubject);
  // The code keeps this recipient's place in the report when the month record is full (F-80ac8a1145).
  const code = await subjectCode(ownerGhii, stream.streamId, subject);
  return `${config.baseUrl}/v1/signals/${encodeURIComponent(owner)}/${encodeURIComponent(stream.streamId)}/px.svg`
    + `?e=open&c=email&s=${encodeURIComponent(subject)}${code ? `&${SUBJECT_CODE_PARAM}=${code}` : ''}`;
}

export interface SendInput {
  /** Who is sending, when it is not the owner in person (an agent's GAII); an organism's company checks it. */
  principal?: string;
  /** Whose connection `connectionId` is, when it is not the owner's: an agent's own mailbox
   *  (services/connections/access.ts mailboxHolderFor). Absent means the owner's. */
  mailboxHolder?: string;
  contactId: string;
  kind: OutboundKind;
  subject?: string;
  /** Message body (plain text; rendered into the standard email layout). */
  body?: string;
  /** Owner memory record id under `outbound.template.` holding { subject, body }. */
  templateId?: string;
  /** {{var}} substitutions applied to the template subject/body. */
  variables?: Record<string, string>;
  /** Attach this invoice (PDF + Finvoice XML) and mark its delivery state. */
  invoiceId?: string;
  /** Files the node's own services attach (a quote's PDF). Never taken from a request body. */
  attachments?: EmailAttachment[];
  /**
   * What the message LOOKS like: a built-in id (clean, space, warm, paper) or one of the owner's
   * own, stored under the memory key `outbound.theme.{id}`. The owner's is preferred where both
   * exist, so a business can name its house style whatever it likes.
   *
   * An id that matches nothing is the default rather than an error. Decoration does not refuse a
   * send — see services/outbound/email-theme.ts.
   */
  theme?: string;
  /** Reply-To for the email channel (the business's own address). */
  replyTo?: string;
  /** Display name on the email From header (envelope address stays the node's). */
  fromName?: string;
  /**
   * Send AS this registered company: when the company has its own SMTP identity the mail
   * leaves through ITS server, from ITS domain. Without one, the node's shared sender is
   * used — a fallback, not a failure.
   */
  companyId?: string;
  /**
   * Send THROUGH this connected mailbox: the message leaves the caller's own Gmail or Outlook, from
   * their own address, and lands in their own Sent Items.
   *
   * IT MUST BE THE CALLER'S OWN CONNECTION, checked against the connection store rather than taken
   * from the request. Sending in somebody else's name is the exact harm this could otherwise cause,
   * and a connection id is guessable enough that "the caller said so" is not an answer.
   *
   * It wins over a company's SMTP and over the node's shared sender. That order is the point: a
   * message a person sends is theirs, and it should look like it in the recipient's inbox and in
   * their own Sent folder.
   */
  connectionId?: string;
  /**
   * Send as this verified alias of that mailbox rather than as its own address.
   *
   * Checked against what the provider says the mailbox may send as, never taken on trust. An
   * unverified From header is a From header the caller chose, and the whole point of sending
   * through somebody's own mailbox is that the address really is theirs.
   */
  fromAlias?: string;
  /**
   * Optionally say, in a header, that a machine wrote this.
   *
   * OPTIONAL BECAUSE NOTHING HERE OBLIGES IT. Article 50(4) covers text published to inform the
   * PUBLIC on matters of PUBLIC INTEREST, and exempts even that when a person has reviewed it and
   * holds editorial responsibility — which is what pressing send is. A sentence added to
   * somebody's sales mail that the law does not ask for is a product decision nobody made.
   *
   * A HEADER BECAUSE THE AUDIENCE IS MACHINES. Nobody reading their inbox follows a link to a
   * hash; the value of the mark is that a filter, an archive or the recipient's own tooling can
   * see it. It goes on ALL THREE send paths, because a disclosure that appeared only when
   * somebody happened to use their own mailbox would make the ones without it look human.
   *
   * A caller that declares it CANNOT then suppress it: there is no parameter for that.
   */
  aiDisclosure?: AiDisclosure;
  /**
   * Buttons the message carries, as DATA rather than as markup.
   *
   * The body is escaped on its way into the layout, deliberately, so a caller cannot put an anchor
   * or an image into a message this node sends in its owner's name. That is the right default and
   * it also made a link impossible, which is what a campaign is mostly made of. So the caller names
   * the label and the address and the SERVER builds the anchor. Only http(s) survives: a
   * `javascript:` or `data:` address in a mail somebody's customer opens is not a link.
   */
  links?: Array<{ label: string; url: string }>;
  /**
   * Count opens of this message into this signal stream, against this opaque recipient token.
   *
   * The stream must already exist and belong to the sender. The token is the SENDER's own: this
   * node stores it and never learns the person behind it, which is what keeps "who opened it"
   * answerable by the sender and by nobody else.
   */
  signalStreamId?: string;
  signalSubject?: string;
  /** The language of the layout's own words (unsubscribe, footer): fi (default), en or es. */
  locale?: string;
  /** One picture across the top of the card: an https address and the alt text, both required. */
  image?: { url: string; alt: string };
}

/** A send that went out. Every other outcome is thrown, so there is no other status to return. */
export interface SendResult {
  log: OutboundMessageRecord;
  channel: OutboundChannel;
  status: 'sent';
  /** The provenance record the message carries, when the node holds one (aiprov D9). */
  aiProvenanceId?: string;
}

function substitute(text: string, variables: Record<string, string>): string {
  // Own names only: a placeholder such as {{constructor}} is text the caller gave no value for.
  return text.replace(/\{\{(\w+)\}\}/g, (m, key: string) => (Object.hasOwn(variables, key) ? variables[key]! : m));
}

async function loadTemplate(storage: Storage, ownerGhii: string, templateId: string): Promise<{ subject: string; body: string }> {
  const rec = await storage.getMemory(ownerGhii, `outbound.template.${templateId}`);
  const value = rec?.value as { subject?: unknown; body?: unknown } | undefined;
  if (!value || typeof value.subject !== 'string' || typeof value.body !== 'string') {
    throw new OutboundError('TEMPLATE_NOT_FOUND', 404, `Template "${templateId}" not found (memory key outbound.template.${templateId} with { subject, body })`);
  }
  return { subject: value.subject, body: value.body };
}

/**
 * The owner's OWN theme under this id, or nothing.
 *
 * Looked up BEFORE the built-ins, so a business can call its house style 'clean' and get its own.
 * Unlike loadTemplate this never throws: a template that is missing means the message has no text
 * and there is nothing to send, while a theme that is missing means the message has the default
 * look. One is an empty envelope; the other is a different shade of grey.
 */
async function loadOwnTheme(storage: Storage, ownerGhii: string, id: string | undefined): Promise<unknown> {
  if (!isThemeId(id)) return undefined;
  const rec = await storage.getMemory(ownerGhii, themeKey(id));
  return rec?.value ?? undefined;
}

/**
 * The caller's own mailbox, if they named one, with the context the transport needs.
 *
 * A refusal from here is THROWN rather than logged and swallowed: naming a mailbox you may not use,
 * or one that was connected for reading only, is a mistake in the request, and the caller needs the
 * sentence that names the fix before anything is written.
 */
async function resolveMailbox(
  config: AimeatConfig, storage: Storage, callerGhii: string, connectionId: string, alias?: string,
): Promise<{ sender: MailboxSender; ctx: ConnectContext }> {
  const key = requireEncryptionKey(config);
  if (!key) {
    throw new OutboundError('NO_ENCRYPTION_KEY', 503,
      'This server is not set up to keep secrets safely yet, so it cannot open a connected mailbox. Whoever runs it can switch that on.');
  }
  const ctx: ConnectContext = { config, storage, providers: buildOutboundProviders(config), key };
  const sender = await resolveMailboxSender(ctx, callerGhii, connectionId, alias);
  if ('code' in sender) throw new OutboundError(sender.code, sender.status, sender.message);
  return { sender, ctx };
}

/**
 * The send. Every attempt that reaches a gate with a recipient is logged; only a send that went out
 * is returned. A refusal or a failure throws OutboundError, and one that wrote a row names it. The refusal
 * of the company (its mail settings) or of the invoice (its file cannot be made) is one too, with its own
 * code: both come before a mail server is asked.
 */
export async function sendOutbound(config: AimeatConfig, storage: Storage, ownerGhii: string, input: SendInput): Promise<SendResult> {
  const places = dailyPlaces(config, storage);
  try {
    return await sendWithin(places, config, storage, ownerGhii, input);
  } catch (e) {
    throw e instanceof CompanyError || e instanceof FinanceError ? new OutboundError(e.code, e.statusCode, e.message) : e;
  } finally {
    // After the log row: from then on the row counts, or nothing went out (daily-limit.ts).
    await places.giveBack();
  }
}

async function sendWithin(places: DailyPlaces, config: AimeatConfig, storage: Storage, ownerGhii: string, input: SendInput): Promise<SendResult> {
  // A block of mail sending (usage watch), first: a held send asks no lead for approval and writes no row.
  const held = mailHeld(input.principal ?? ownerGhii) ?? mailHeld(ownerGhii);
  if (held) throw new OutboundError(held.code, mailRefusalStatus(held), held.message);
  // Whose send this is, before anything is looked up for them (sender-account.ts).
  const accounts = await sendAccounts(storage, ownerGhii);
  // A lead image the caller named but that cannot be shown is a mistake in the request, refused before anything is counted or logged.
  if (input.image && !(safeHttpsUrl(input.image.url) && input.image.alt?.trim())) {
    throw new OutboundError('INVALID_IMAGE', 400, 'The lead image needs an https address and alt text (image_url and image_alt).');
  }
  // Here for every surface: a reply address that is no address loses the recipient's answer.
  if (input.replyTo && !isValidEmail(input.replyTo)) {
    throw new OutboundError('INVALID_INPUT', 400, 'reply_to must be one email address, for example alice@example.com. Nothing was sent.');
  }
  // The account's send allowance, here rather than on a route, so POST /v1/outbound/send, the MCP
  // tool aimeat_mail_send and a contact message draw on one count for the owner and all their agents
  // (services/account/limits.ts; secaudit 2026-10, C5). Asked before anything is written.
  // A mail sent by an agent that works for a team waits for a lead first (services/team/action-gate.ts,
  // T7): the principal decides, so a person's own send is never held, and a held one takes no turn.
  if (input.principal) {
    const teamHeld = await teamAgentGate({ storage, config }, input.principal, 'send',
      { contact: input.contactId, kind: input.kind, subject: input.subject ?? '', body: input.body ?? '', template: input.templateId ?? '', invoice: input.invoiceId ?? '' },
      `send an email to contact ${input.contactId}`);
    if (teamHeld) throw new OutboundError(teamHeld.code, teamHeld.status, teamHeld.message);
  }
  const turn = await takeMailSendOnNode(input.principal ?? ownerGhii);
  if (!turn.ok) throw new OutboundError(turn.code, mailRefusalStatus(turn), turn.message);

  // WHICH COMPANY IS SPEAKING, resolved before anything else, because it decides WHOSE BOOK this
  // send belongs to and every gate below reads that book.
  //
  // `company_id` reached the sender identity and stopped there, so a refused send — a suppression,
  // an opt-out, a full allowance — was recorded with no company on it at all. The rows that say
  // why something did NOT go out are the ones an owner reads when a company's sending looks wrong.
  //
  // An unauthorised company is refused HERE rather than silently ignored. It used to contribute no
  // scope and fall through to the shared sender, which meant a caller could believe they had sent
  // as a company they may not speak for. Naming something you are not allowed to name is an error.
  const sender = input.companyId
    ? await resolveSendingCompany(storage, ownerGhii, input.companyId, input.principal ?? ownerGhii)
    : null;
  if (input.companyId && !sender) {
    throw new OutboundError('NOT_FOUND', 404, 'Company not found');
  }
  const organismId = sender ? sender.company.organismId : null;
  const companyId = sender ? sender.company.id : null;

  // WHICH MAILBOX IS SPEAKING, resolved here for the same reason the company is: before the first
  // gate, so a refused send is logged with the sender it would have used, and so a caller naming a
  // mailbox they may not use is told immediately rather than after the message was almost sent.
  //
  // `ownerGhii` is the CALLER — the identity that pressed send — which is what a connection belongs
  // to. It is deliberately not `bookOwner`: the book may be the company's, but the mailbox is the
  // person's, and those are the two halves this feature exists to keep apart.
  const mailbox = input.connectionId
    ? await resolveMailbox(config, storage, input.mailboxHolder ?? ownerGhii, input.connectionId, input.fromAlias)
    : null;

  // THE BOOK. Recipients, opt-outs, suppression, the daily allowance and the log all belong to the
  // company once one is named, not to whoever pressed send. Without this a person who unsubscribed
  // from one member's campaign is mailed by the next member, who has no way of knowing — a promise
  // broken by two people who each believed they were keeping it.
  const bookOwner = sender ? sender.bookOwner : ownerGhii;
  await accounts.openBook(bookOwner);

  // Any id an address-book surface hands out: record id, `mail:<id>`, or the linked identity.
  const contact = await resolveOwnContact(storage, bookOwner, input.contactId);

  // Gate 2: suppression beats everything.
  if (contact.suppressedAt) {
    const log = await writeLog(storage, accounts, bookOwner, contact.id, 'email', input.kind, input.subject ?? '(suppressed)', input.templateId ?? null, 'suppressed', `Address suppressed after ${contact.bounceCount} bounces`, input.invoiceId ?? null, organismId, companyId, ownerGhii);
    throw loggedRefusal('SUPPRESSED', 422, 'Recipient address is suppressed (bounces); clear it on the contact first', log);
  }

  // Gate 3: opt-out blocks marketing only.
  if (contact.optedOut && input.kind === 'marketing') {
    const log = await writeLog(storage, accounts, bookOwner, contact.id, 'email', input.kind, input.subject ?? '(opted out)', input.templateId ?? null, 'skipped', 'Recipient has opted out of marketing', input.invoiceId ?? null, organismId, companyId, ownerGhii);
    throw loggedRefusal('OPTED_OUT', 422, 'Recipient has opted out of marketing messages', log);
  }

  // Gate 4: rolling 24 h daily limit, PER COMPANY when the send names one.
  //
  // One allowance shared by two companies means one busy company silences the other, and the
  // person who is silenced has no way to see why: the number they are counted against is somebody
  // else's sending. A send that names no company keeps counting against the owner-wide total,
  // which is what every account had before and still has.
  if (!await places.take(bookOwner, companyId)) {
    watchSignal({ name: 'mail_refused', actor: ownerGhii, owner: bookOwner, target: contact.id, code: 'daily_limit', entry: 'mail', outcome: 'refused' });
    throw new OutboundError('DAILY_LIMIT', 429, `Outbound daily limit reached (${config.outboundDailyLimit}/24h)`);
  }

  // Compose.
  let subject: string;
  let body: string;
  if (input.templateId) {
    const tpl = await loadTemplate(storage, bookOwner, input.templateId);
    const vars = input.variables ?? {};
    subject = substitute(tpl.subject, vars);
    body = substitute(tpl.body, vars);
  } else {
    subject = input.subject ?? '';
    body = input.body ?? '';
  }

  // Invoice attachment path.
  const attachments: EmailAttachment[] = [...(input.attachments ?? [])];
  let invoiceId: string | null = null;
  if (input.invoiceId) {
    // Whether the caller may read an invoice is asked where the session is (mayAttachInvoice).
    const invoice = await attachInvoice(storage, ownerGhii, input.invoiceId, contact.name);
    invoiceId = invoice.invoiceId;
    attachments.push(...invoice.attachments);
    if (!subject) subject = invoice.subject;
    if (!body) body = invoice.body;
  }

  if (!subject.trim() || !body.trim()) {
    throw new OutboundError('INVALID_MESSAGE', 400, 'subject and body are required (directly, via template_id, or implied by invoice_id)');
  }

  // aiprov D9. The message is stamped like every other write: an agent that sends is recorded as
  // model-written, a person sending in person is not stamped. A record id the caller names is
  // attached only when it is the sender's own (resolveAttachableProvenanceId inside
  // provenanceForWrite); it used to be copied into the header unchecked, so a caller could point a
  // message at somebody else's record. Minted HELD and stored only when the send goes out, so a
  // refused or failed send leaves no record. The hash covers the subject and the body as composed.
  const heldProvenance: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = await provenanceForWrite(storage, {
    principal: input.principal ?? ownerGhii,
    content: `${subject}\n\n${body}`,
    declaredId: input.aiDisclosure?.provenanceId,
    pipeline: 'outbound.send',
    surface: { visibility: 'private', humanAudience: true },
    labelPolicy: config.aiLabelPublic,
    nodeId: config.nodeId,
    baseUrl: config.baseUrl,
    enabled: config.aiProvenance,
    held: heldProvenance,
  });
  // The header names a record only when it is the sender's own: the one attached, or the one minted
  // above. A level stays the caller's to declare; nothing is added when the caller declared none.
  const aiDisclosure: AiDisclosure | undefined = input.aiDisclosure && isDeclared(input.aiDisclosure)
    ? { level: input.aiDisclosure.level, ...(aiProvenanceId ? { provenanceId: aiProvenanceId } : {}) }
    : input.aiDisclosure;

  // Gate 5: channel selection — AIMEAT inbox first when the recipient has an identity here.
  let channel: OutboundChannel;
  let status: OutboundStatus;
  let error: string | null = null;
  // Set exactly where the node finds it has nothing to send through. It is what tells 503 from 502
  // (see sendFailedError), and it is a flag rather than a comparison against the reason string so
  // that renaming a code cannot move a failure from one status to the other without anyone noticing.
  let noTransport = false;

  // A contact that is the sender's OWN address gets the email. The person is looking at their own
  // campaign as a recipient sees it, and a copy in their own AIMEAT inbox shows them nothing of that.
  // Until 2026-09-15 this took the inbox channel and failed with a 500 on the message's primary key.
  if (contact.ghii && contact.ghii !== ownerGhii) {
    channel = 'inbox';
    const noteLine = attachments.length > 0
      ? `\n\n(${attachments.map((a) => a.filename).join(', ')}: voit ladata liitteet lähettäjän palvelusta)`
      : '';
    // Nothing leaves for an account that is gone.
    await accounts.requireBoth();
    const result = await sendDirectMessage({ config, storage, peers: new Map() }, {
      // The AIMEAT inbox channel carries the CALLER, never the company's owner. This message is
      // genuinely from the person who sent it, and stamping somebody else's identity on it would
      // be impersonation inside the recipient's own inbox.
      senderGhii: ownerGhii,
      senderAccount: accounts.senderMark,
      recipientGhii: contact.ghii,
      body: `**${subject}**\n\n${body}${noteLine}`,
      subject,
      skipContactGate: false,   // first contact lands in requests — the recipient still decides
      // POST /v1/outbound/send has its own per-sender limit (routes/outbound.ts), so this send is
      // counted there and not a second time against the account's message limit.
      sendLimit: 'exempt',
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    });
    status = result.ok ? 'sent' : 'failed';
    if (!result.ok) error = result.code;
  } else {
    channel = 'email';
    const emailSvc = nodeContext().email;
    // A company with its own SMTP does not need the node's shared transport configured:
    // "the node cannot send" and "this company cannot send" are different facts.
    const companySender = sender
      ? await resolveCompanySender(config, storage, sender.company)
      : null;
    // A caller's own mailbox needs neither the node's transport nor a company server: "the node
    // cannot send", "this company cannot send" and "this person cannot send" are three facts, and
    // conflating them refuses a send that would have worked.
    if (!mailbox && !companySender && !emailSvc?.enabled) {
      status = 'failed';
      error = 'EMAIL_DISABLED';
      noTransport = true;
    } else {
      const unsubscribeUrl = `${config.baseUrl}/v1/outbound/unsubscribe?token=${contact.optOutToken}`;
      // The two halves are built by services/outbound/internal/email-body.ts, which is pure and therefore
      // testable: the escaping and the scheme check are the parts that must not drift, and they
      // get their own unit test rather than being reachable only through a configured SMTP server.
      // The counter belongs to whoever set it up, which is the caller: they created the stream
      // under their own identity and their campaign report reads it back. Sharing the book does
      // not mean sharing the measurement.
      const trackingUrl = await openPixelUrl(config, storage, ownerGhii, input);
      // A theme the caller NAMED is looked up under their own memory before the built-ins, so an
      // owner can call their house style 'clean' if they want to. An id that matches nothing is the
      // default rather than a refusal — see email-theme.ts on why decoration never fails a send.
      const theme = resolveTheme(input.theme, await loadOwnTheme(storage, ownerGhii, input.theme));
      // The footer's sender: the company's record when a company speaks, else the caller's own (sender-identity.ts).
      const { sender: senderIdentity } = await loadSenderIdentity(storage, ownerGhii, sender);
      const { html, text } = renderCampaignEmail({
        subject, body, kind: input.kind, unsubscribeUrl, theme, sender: senderIdentity,
        ...(input.links ? { links: input.links } : {}),
        ...(input.fromName ? { brand: input.fromName } : {}),
        ...(trackingUrl ? { trackingUrl } : {}),
        ...(input.locale ? { locale: input.locale } : {}),
        ...(input.image ? { image: input.image } : {}),
      });
      // One place, three paths. Empty when nothing was declared, and then nothing is added. A
      // marketing message adds the RFC 2369 / 8058 unsubscribe pair (Graph drops it, see send-mail.ts).
      const extraHeaders = {
        ...disclosureHeaders(aiDisclosure, config),
        ...(input.kind === 'marketing' ? listUnsubscribeHeaders(unsubscribeUrl) : {}),
      };
      // The node's shared sender has a ceiling per account, asked before the contact is marked.
      if (!mailbox && !companySender && !await places.takeShared(bookOwner)) {
        watchSignal({ name: 'mail_refused', actor: ownerGhii, owner: bookOwner, target: contact.id, code: 'daily_limit', entry: 'mail', outcome: 'refused' });
        throw new OutboundError('DAILY_LIMIT', 429,
          `This account has sent ${sharedSenderCeiling(config)} messages from this server's shared address in 24 hours, the most one account may, over all its companies. `
          + 'Send from a connected mailbox (connection_id) or from a company with its own mail server, which this limit does not count, or send again when the 24 hours are over.');
      }
      // Nothing leaves for an account that is gone.
      await accounts.requireBoth();
      // From here a removal of the contact keeps the token of the link in this mail. The mark stays when
      // the send fails: a mail server can report a failure after it delivered the message, and then the
      // link is in somebody's inbox. A contact removed while the message was composed gets nothing.
      if (!await storage.markOutboundContactMailed(contact.id, new Date().toISOString())) {
        throw new OutboundError('NOT_FOUND', 404, 'Contact not found');
      }
      // THE ORDER IS THE FEATURE. The caller's own mailbox first, then the company's server, then
      // the node's shared sender. A message a person sends is theirs, and it should look like it in
      // the recipient's inbox and in their own Sent folder; a company's server is the next best
      // thing; the node's shared address is the fallback, not the destination.
      if (mailbox) {
        const res = await sendThroughMailbox(
          mailbox.ctx, mailbox.sender,
          {
            to: contact.email, subject, html, text,
            ...(input.replyTo ? { replyTo: input.replyTo } : {}),
            ...(input.fromName ? { fromName: input.fromName } : {}),
            ...(attachments.length ? { attachments } : {}),
            ...(Object.keys(extraHeaders).length ? { headers: extraHeaders } : {}),
          },
        );
        status = res.ok ? 'sent' : 'failed';
        if (!res.ok) error = res.error ?? 'MAILBOX_SEND_FAILED';
      } else if (companySender) {
        const res = await sendAsCompany(companySender, contact.email, subject, html, text, attachments, extraHeaders, input.replyTo);
        status = res.ok ? 'sent' : 'failed';
        if (!res.ok) error = res.error;
      } else if (emailSvc?.enabled) {
        const ok = await sendMail(emailSvc, { kind: 'third-party', to: contact.email, count: { turn } }, { form: 'attachments', subject, html, text, attachments, opts: {
          replyTo: input.replyTo, fromName: input.fromName,
          ...(Object.keys(extraHeaders).length ? { headers: extraHeaders } : {}),
        } }) === 'sent';
        status = ok ? 'sent' : 'failed';
        if (ok) places.sharedWentOut();
        else error = 'SMTP_SEND_FAILED';
      } else {
        status = 'failed';
        error = 'EMAIL_DISABLED';
        noTransport = true;
      }
    }
  }

  // The record of what went out, stored only for a message that did.
  if (status === 'sent') await storeHeldProvenance(storage, heldProvenance, accounts.statement());

  // Invoice delivery state follows the actual outcome, and nothing else of the invoice does: it may have
  // been paid while the mail was on its way.
  if (invoiceId && status === 'sent') await invoiceMailed(storage, invoiceId);

  // THE BOOK, NOT THE CALLER — and this line said `ownerGhii` until 2026-08-26, which meant a
  // SUCCESSFUL send by a colleague of the company's owner was filed under the colleague while every
  // refusal, the daily-allowance count and the log read were filed under the company. The per-company
  // allowance therefore counted a book that only ever received refusals and never bound at all, and
  // "what has this company sent" answered with the owner's own sends and nobody else's. WHO pressed
  // send is `sentBy`, which is what that value was actually being used for.
  const writeRow = () => writeLog(storage, accounts, bookOwner, contact.id, channel, input.kind, subject, input.templateId ?? null, status, error, invoiceId, organismId, companyId, ownerGhii);
  const log = status === 'sent' ? await places.settle(bookOwner, writeRow) : await writeRow();
  emitChange('outbound', bookOwner);
  // The caller's own surfaces are watching too when the book is somebody else's, and an event that
  // reached only the book would leave the person who pressed send looking at a stale screen.
  if (bookOwner !== ownerGhii) emitChange('outbound', ownerGhii);
  // LOGGED AND ANNOUNCED FIRST, THEN REFUSED. The row and the change event are what an owner reads
  // when a send looks wrong, so a failure reaches both before it becomes an error for the caller.
  if (status !== 'sent') throw sendFailedError(log, noTransport);
  return { log, channel, status, ...(aiProvenanceId ? { aiProvenanceId } : {}) };
}

/**
 * One row in the append-only send log.
 *
 * `ownerGhii` here is the BOOK — the company's owner once a company is named — and `sentBy` is the
 * PERSON. Both are required, and `sentBy` deliberately has no default: it was added on 2026-08-26
 * and a defaulted parameter is how one of five call sites keeps writing null forever.
 *
 * A book whose account is gone, or belongs to somebody else by now, gets no row (sender-account.ts
 * logRow). A message that left is still answered as sent; an attempt that did not is refused with
 * ACCOUNT_GONE, because there is no row to name. A sender whose account is gone is named by a pseudonym.
 */
async function writeLog(
  storage: Storage, accounts: SendAccounts, ownerGhii: string, contactId: string, channel: OutboundChannel,
  kind: OutboundKind, subject: string, templateId: string | null,
  status: OutboundStatus, error: string | null, invoiceId: string | null,
  organismId: string | null, companyId: string | null, sentBy: string | null,
): Promise<OutboundMessageRecord> {
  const log: OutboundMessageRecord = {
    id: randomUUID(), ownerGhii, organismId, companyId, sentBy, contactId, channel, kind,
    subject: subject.slice(0, 300), templateId, status, error, invoiceId,
    createdAt: new Date().toISOString(),
  };
  const stored = await storage.createOutboundMessage(log, accounts.logRow());
  if (!stored) {
    if (status !== 'sent') throw accountGone();
    return log;
  }
  // Nobody is left to count the act for.
  if (stored.sentBy !== sentBy) return stored;
  // Every attempt is an act the usage watch counts per account (kind 6 of the brief: the node used to
  // send spam or phishing): a message sent, or one that failed, bounced or was refused. No subject,
  // body or address goes to it, only that a message of this account went or did not.
  watchSignal({
    name: status === 'sent' ? 'mail_sent' : 'mail_refused', actor: sentBy ?? ownerGhii, owner: ownerGhii,
    target: contactId, code: status, entry: 'mail', outcome: status === 'sent' ? 'ok' : 'refused',
  });
  return log;
}
