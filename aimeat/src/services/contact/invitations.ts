/**
 * @file src/services/contact/invitations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invitation from one person to another to join this AIMEAT, with no organism
 *   behind it. The Contacts page writes down a person who has no account here; this is the door
 *   that brings them in. It is the same record and the same accept flow as an organism's email
 *   invitation (type 'link', a hashed single-use token, /v1/invite?token=), with organismId null,
 *   which the accept route already treats as "an account and nothing more" because the agent door
 *   needed exactly that. The email is written in the inviter's name and carries their message.
 *   Build note 2026-07-16 left "invite without organism" open; this closes it.
 * @structure ContactInvitationError · createContactInvitation · pendingContactInvitation · cancelContactInvitation
 * @usage const { invitation, acceptUrl, emailSent } = await createContactInvitation(storage, config, { inviterName, email, message });
 * @version-history
 *   2026-12-24 — An invitation is refused while the usage watch blocks the inviter's mail sending
 *     (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-23 — One person's invitations are checked and written one at a time, so requests that arrive
 *     together stay inside both limits (security review portion 37, change-prover).
 *   2026-12-22 — cancelContactInvitation: the sender withdraws their own open invitation, by its id or
 *     by its address, and the refusals name it. One person sends one address at most
 *     CONTACT_INVITE_MAX_PER_ADDRESS_DAY invitations a day, because a cancelled one no longer stops the
 *     next. The limit of open ones counts the invitations with no organism only (security review
 *     portion 37, C10; Jouni, 2026-12-22).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.1.1 — 2026-11-04 — The invitation mail goes through mail-gate.ts sendMail as a third-party mail
 *     bounded by the address-lookup count (codebase analysis 2026-11-03, item B3).
 *   v1.1.0 — 2026-09-26 — An invitation counts as an address lookup against the inviter's account
 *     (takeEmailLookup), before the address is read, on every door; a refusal is 429 RATE_LIMITED
 *     with retry_after_sec (secaudit 2026-09, A5-2).
 *   v1.0.0 — 2026-08-30 — Initial (design canvas "AIMEAT Kontaktien sivu", direction A).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { hashInviteToken, inviteEmailHash, INVITE_DEFAULT_EXPIRY_DAYS } from '../invitations.js';
import { withdrawInvitation } from '../invitation/use.js';
import { nodeContext } from '../node/context.js';
import { mailHeld, mailRefusalStatus } from '../account/limits.js';
import { sendMail } from '../mail-gate.js';
import { contactInviteEmail } from '../email/templates.js';
import { takeEmailLookup } from '../email/lookup-limit.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { RunLock } from '../workflow/engine-lock.js';

/** How many invitations with no organism one person may have open at once. */
export const CONTACT_INVITE_MAX_PENDING_PER_INVITER = 50;
/**
 * How many invitations one person may send one address in 24 hours. An open one stops the next, but a
 * cancelled one does not, so without this one address could get a mail for every cancel. A person who
 * corrects the message or sends a lost mail again needs two or three.
 */
export const CONTACT_INVITE_MAX_PER_ADDRESS_DAY = 5;
const DAY_MS = 86_400_000;

const locks = new WeakMap<Storage, RunLock>();

/** Run `fn` while no other invitation of this person is checked or written, in any process of the node. */
function inInviterOrder<T>(storage: Storage, config: AimeatConfig, inviterName: string, fn: () => Promise<T>): Promise<T> {
  let lock = locks.get(storage);
  if (!lock) {
    lock = new RunLock(storage, config);
    locks.set(storage, lock);
  }
  return lock.run(`contact-invite.${inviterName}`, fn);
}

/** A refusal the caller maps to its own error shape (HTTP envelope / MCP text). */
export class ContactInvitationError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: { retry_after_sec?: number }) {
    super(message);
    this.name = 'ContactInvitationError';
  }
}

export interface ContactInvitationInput {
  /** Bare owner name of the inviter. */
  inviterName: string;
  email: string;
  message?: string | null;
  locale?: string;
}

export interface ContactInvitationResult {
  invitation: InvitationRecord;
  rawToken: string;
  acceptUrl: string;
  emailSent: boolean;
}

/** An invitation this person sent to somebody with no organism behind it: one this file made. */
const isOwn = (i: InvitationRecord, inviterName: string): boolean =>
  i.organismId === null && i.type === 'link' && i.meta?.kind === 'contact' && i.invitedBy === inviterName;

const isOpen = (i: InvitationRecord): boolean => i.status === 'pending' && new Date(i.expiresAt).getTime() > Date.now();

/** Every invitation this person sent to this address, the open one first and then the newest. */
async function ownInvitationsTo(storage: Storage, inviterName: string, email: string): Promise<InvitationRecord[]> {
  const clean = (email || '').trim().toLowerCase();
  if (!isValidEmail(clean)) return [];
  const rows = await storage.listInvitationsByEmailHash(inviteEmailHash(clean), { type: 'link' });
  return rows.filter(i => isOwn(i, inviterName))
    .sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.createdAt.localeCompare(a.createdAt));
}

/** The inviter's own live invitation to this address, if one is open: pending, not expired, no
 *  organism, sent by them. What the address-book row reports as "invitation sent". */
export async function pendingContactInvitation(
  storage: Storage, inviterName: string, email: string,
): Promise<InvitationRecord | null> {
  const [first] = await ownInvitationsTo(storage, inviterName, email);
  return first && isOpen(first) ? first : null;
}

/**
 * Withdraw an invitation this person sent, named by its id or by the address it went to. Its link then
 * opens nothing (404, as for every cancelled invitation), its place in the limit is free, and the
 * address can be invited again. An invitation of somebody else, or one to an organism, is answered as not found; one
 * that was used, cancelled or has ended is refused and stays as it is.
 */
export async function cancelContactInvitation(
  storage: Storage, inviterName: string, which: { invitationId?: string; email?: string },
): Promise<InvitationRecord> {
  const id = which.invitationId?.trim();
  const email = which.email?.trim();
  if (!id && !email) {
    throw new ContactInvitationError(400, 'INVALID_INPUT', 'Name the invitation by "invitation_id" or by the "email" address it was sent to');
  }
  const found = id ? await storage.getInvitation(id) : (await ownInvitationsTo(storage, inviterName, email!))[0];
  if (!found || !isOwn(found, inviterName)) {
    throw new ContactInvitationError(404, 'NOT_FOUND', 'You have no such invitation: aimeat_contact_list with include "invites" shows the open ones of the people you saved');
  }
  const cancelled = await withdrawInvitation(storage, found.id);
  if (cancelled) return cancelled;
  const now = await storage.getInvitation(found.id);
  throw new ContactInvitationError(409, 'INVALID_STATE', now?.status === 'accepted'
    ? 'The invitation was accepted already, so it cannot be cancelled'
    : `The invitation is not open: it is ${now?.status ?? 'removed'}`);
}

/**
 * Mint and send a person-to-person invitation to join this AIMEAT.
 *
 * Refuses before it writes: a malformed address, an account that has used its address lookups, an
 * address that already has a verified account here (that person is added as a contact, not
 * invited), an invitation of the inviter's own that is still open to the same address, and an
 * inviter with too many open invitations. The email is best-effort; the accept URL comes back so the
 * inviter can hand it over when mail is off.
 */
export async function createContactInvitation(
  storage: Storage, config: AimeatConfig, input: ContactInvitationInput,
): Promise<ContactInvitationResult> {
  const cleanEmail = (input.email || '').trim().toLowerCase();
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new ContactInvitationError(400, 'INVALID_INPUT', 'Give a valid email address to send the invitation to');
  }
  const emailHash = inviteEmailHash(cleanEmail);
  const inviterGhii = `${input.inviterName}@${config.nodeId}`;

  // The invitation is a mail, so a block of the account's mail sending refuses it before the address is read.
  const held = nodeContext().email?.enabled ? mailHeld(inviterGhii) : null;
  if (held) throw new ContactInvitationError(mailRefusalStatus(held), held.code, held.message);

  // AN INVITATION IS AN ADDRESS LOOKUP. Its answer says whether the address has an account here
  // (ALREADY_HERE), so it draws on the account's lookups (services/email/lookup-limit.ts) before the
  // address is read, as the resolve door and a save by email do. The REST door and
  // aimeat_contact_invite both come here, so both count (secaudit 2026-09, A5-2).
  const turn = takeEmailLookup(inviterGhii);
  if (!turn.ok) throw new ContactInvitationError(429, turn.code, turn.message, { retry_after_sec: turn.retryAfterSec });

  const existing = await storage.getGHIIByEmailHash(emailHash);
  if (existing?.emailVerifiedAt) {
    if (existing.ghii === inviterGhii) throw new ContactInvitationError(400, 'INVALID_INPUT', 'That address is your own account');
    throw new ContactInvitationError(409, 'ALREADY_HERE', 'That address already has an account here: add them as a contact instead');
  }
  const { invitation, rawToken } = await inInviterOrder(storage, config, input.inviterName,
    () => recordInvitation(storage, input, cleanEmail, emailHash));
  const { message } = invitation;

  const acceptUrl = `${config.baseUrl}/v1/invite?token=${rawToken}`;
  const inviter = await storage.getGHII(inviterGhii);
  const inviterName = inviter?.displayName || input.inviterName;

  const emailSvc = nodeContext().email;
  let emailSent = false;
  if (emailSvc?.enabled) {
    const { subject, html, text } = contactInviteEmail({
      inviterName, acceptUrl, message,
      // Deliberately NOT formatForPerson, and the refusal above is the reason: this door answers
      // ALREADY_HERE to any address with a verified account, so by the time a message is built the
      // recipient provably has no account here and therefore no stored preference. The ISO date is
      // the one form that is unambiguous to a reader we know nothing about.
      expiresLabel: invitation.expiresAt.slice(0, 10),
    }, input.locale);
    emailSent = await sendMail(emailSvc, {
      kind: 'third-party', to: cleanEmail,
      count: { uncounted: 'Counted as an address lookup (takeEmailLookup) before the address is read, and at most CONTACT_INVITE_MAX_PENDING_PER_INVITER open at once.', account: inviterGhii },
    }, { form: 'html', subject, html, text }) === 'sent';
  }
  return { invitation, rawToken, acceptUrl, emailSent };
}

/** The two limits and the one open invitation, then the row. Called in the inviter's order. */
async function recordInvitation(
  storage: Storage, input: ContactInvitationInput, cleanEmail: string, emailHash: string,
): Promise<{ invitation: InvitationRecord; rawToken: string }> {
  const sent = await ownInvitationsTo(storage, input.inviterName, cleanEmail);
  if (sent[0] && isOpen(sent[0])) {
    throw new ContactInvitationError(409, 'ALREADY_INVITED',
      'You already have an open invitation to that address: wait for it to be answered or to expire, or cancel it (aimeat_contact_invite_cancel, POST /v1/contacts/invite/cancel) and send a new one');
  }
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString();
  if (sent.filter(i => i.createdAt > dayAgo).length >= CONTACT_INVITE_MAX_PER_ADDRESS_DAY) {
    throw new ContactInvitationError(429, 'ADDRESS_INVITE_LIMIT',
      `You sent that address ${CONTACT_INVITE_MAX_PER_ADDRESS_DAY} invitations in 24 hours, the most one person may send to one address. Invite them again tomorrow`);
  }
  // Invitations to an organism have a limit and a cancel of their own, so they take no place here.
  const open = await storage.countInvitationsByInviter(input.inviterName, { organismId: null, type: 'link', statuses: ['pending'] });
  if (open >= CONTACT_INVITE_MAX_PENDING_PER_INVITER) {
    throw new ContactInvitationError(429, 'TOO_MANY_INVITES',
      `You have ${open} open invitations to people outside this node, and ${CONTACT_INVITE_MAX_PENDING_PER_INVITER} is the most one person may have. `
      + 'A place opens when you cancel one you no longer need (aimeat_contact_invite_cancel, POST /v1/contacts/invite/cancel), '
      + `when somebody accepts, or when an invitation ends ${INVITE_DEFAULT_EXPIRY_DAYS} days after it was sent.`);
  }

  const now = Date.now();
  const rawToken = randomBytes(32).toString('hex');
  const message = typeof input.message === 'string' && input.message.trim() ? input.message.trim().slice(0, 1000) : null;
  const invitation: InvitationRecord = {
    id: randomUUID(),
    tokenHash: hashInviteToken(rawToken),
    organismId: null,
    orgRole: 'member',
    type: 'link',
    workspaces: [],
    email: cleanEmail,
    emailHash,
    invitedBy: input.inviterName,
    provisionedOwner: null,
    message,
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + INVITE_DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString(),
    acceptedAt: null,
    acceptedBy: null,
    returnUrl: null,
    // Says which door minted it. The accept page shows a node-level invitation's meta as "what
    // caused this email"; here that is a person, named in invited_by, and nothing else.
    meta: { kind: 'contact' },
  };
  await storage.createInvitation(invitation);
  return { invitation, rawToken };
}
