/**
 * @file src/services/invitation/email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The email invitation to a person who has no account on this node yet: its language,
 *   its checks, the write of the invitation, the in-app notice to an address that already has an
 *   account, and the email. Shared by POST /v1/organisms/:id/invitations/email, the MCP tool
 *   aimeat_organism_invite_email, an install set that names its people, and a team's setup.
 *
 *   PREVIEW (previewEmailInvitation). The email goes to a real person outside the node, so a caller
 *   can first read what would be sent: to whom, with which organism role and workspaces, in which
 *   language, and the email's subject and text. The preview runs the same checks as the send and
 *   answers the same refusals, and it writes nothing, sends nothing, notifies nobody and takes no
 *   turn of the account's invitation allowance. The accept address does not exist before the send,
 *   so the text shows ACCEPT_LINK_PLACEHOLDER in its place.
 * @structure CreateEmailInvitationInput · inviteEmailLocale() · CreateEmailInvitationResult ·
 *   createEmailInvitation() · EmailInvitationPreview · previewEmailInvitation()
 * @usage const { invitation, acceptUrl, emailSent } = await createEmailInvitation(storage, config, input);
 *   const preview = await previewEmailInvitation(storage, config, input);
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-24 — An emailed invitation is refused while the usage watch blocks the inviter's mail sending,
 *     an install set's included (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-22 — Security review portion 37: the cap and the one per address hold for invitations sent at
 *     once and count only open ones (F-e6dba3cfc2); a person who blocked the inviter gets no notice and no
 *     mail (F-edc6abb451); the answer names no language the inviter did not choose (F-0595825264).
 *   2026-12-17 — The Google way is refused (400 SIGN_IN_NOT_OFFERED) on a node that offers no Google sign-in, so
 *     nobody receives an invitation the node cannot keep.
 *   2026-12-16 — An invitation may name the sign-in way (home, google, password), the home address and the outsider's days (federation phase D.1).
 *   v1.1.0 — 2026-12-15 — previewEmailInvitation(): what the email would be, writing and sending nothing.
 *   v1.0.0 — 2026-12-15 — Moved from invitations.ts (pure extraction); that file's history holds the
 *     earlier changes to createEmailInvitation.
 */
import { randomBytes } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord, GHIIRecord } from '../../storage/interface.js';
import type { InvitationRecord, InvitationWorkspaceGrant } from '../../storage/repositories/invitation.repository.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { nodeContext } from '../node/context.js';
import { formatForPerson } from '../display-prefs.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { LOCALES } from '../../i18n.js';
import { emailTemplateLang, inviteEmailHtml, inviteEmailSubject, type InviteEmailArgs } from '../email/templates.js';
import { mailHeld, mailRefusalStatus, takeInviteEmailOnNode } from '../account/limits.js';
import { sendMail, type ThirdPartyCount } from '../mail-gate.js';
import { googleSignInOffered } from '../sign-in/oidc-providers.js';
import { readTeamRecord, teamDisplayName } from '../team-record/record.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import {
  InvitationError, findWorkspaceEntry, hashInviteToken, inviteEmailHash, resolveInvitationReturnTarget,
  INVITE_DEFAULT_EXPIRY_DAYS, INVITE_MAX_EXPIRY_DAYS, INVITE_MAX_PENDING_PER_ORG,
} from '../invitations.js';

const DAY_MS = 86_400_000;

export interface CreateEmailInvitationInput {
  organism: OrganismRecord;
  inviterGhii: string; // bare owner name of the creator/admin
  email: string;
  /** 'exempt' for an invitation the node sends itself (an install set naming its people), which does
   *  not count against the inviter's allowance. */
  sendLimit?: 'exempt';
  orgRole: 'member' | 'admin';
  workspaces: InvitationWorkspaceGrant[]; // caller has authorized these (org creator/admin can grant any)
  message?: string | null;
  expiresInDays?: number;
  returnUrl?: string | null; // raw inviter-supplied return target (app slug or URL); allowlisted here
  /** The email's language as the inviter chose it (en | fi | es, or a tag such as fi-FI). Raw: validated here. */
  locale?: unknown;
  /**
   * How the person signs in to accept (federation phase D.1, decision P26): `home` (their account on
   * another node, as a member account here; `home` then names it), `google` or `password`. Left out:
   * any way this node offers.
   */
  signIn?: unknown;
  /** For signIn `home`: the person's address at home, such as alice@their-node. */
  home?: unknown;
  /** The days the person stays as an outsider; their account closes after them (account/external.ts). */
  externalDays?: unknown;
}

/** The sign-in ways an invitation may name (federation phase D.1). */
export const INVITE_SIGN_INS = ['home', 'google', 'password'] as const;

/**
 * The language an invitation email is written in. The inviter's explicit choice wins, because only
 * the inviter knows the person they are inviting. Then the recipient's own account, when the address
 * has one here. Then the inviter's own language: an address with no account has told us nothing, and
 * the person inviting them is the best guess the node has. English is the template's own fallback.
 * An explicit value the node has no template for is refused rather than dropped, so the caller never
 * believes a Finnish invitation went out when an English one did.
 */
export function inviteEmailLocale(
  explicit: unknown, recipientLocale: string | null | undefined, inviterLocale: string | null | undefined,
): string | undefined {
  if (explicit != null && explicit !== '') {
    const tag = typeof explicit === 'string' ? explicit.trim().slice(0, 2).toLowerCase() : '';
    if (!(LOCALES as readonly string[]).includes(tag)) {
      throw new InvitationError(400, 'INVALID_INPUT', `locale must be one of: ${LOCALES.join(', ')}`);
    }
    return tag;
  }
  return recipientLocale || inviterLocale || undefined;
}

export interface CreateEmailInvitationResult {
  invitation: InvitationRecord;
  rawToken: string;
  acceptUrl: string;
  emailSent: boolean;
  existingUser: boolean;
  /** The language chosen for the email (en | fi | es); without a choice the inviter's own, and `languageNote` then. */
  emailLocale: string;
  languageNote?: string;
}

/** Said with a language nobody chose, on the preview and on the send alike. */
const LANGUAGE_NOTE = 'Without locale, the email goes in the recipient\'s own language when the address already has an account here, else in this one.';
const languageNoteOf = (locale: unknown): string | undefined => (locale != null && locale !== '' ? undefined : LANGUAGE_NOTE);

/** What an email invitation will be, read and checked before anything is written. */
interface EmailInvitationPlan {
  cleanEmail: string;
  emailHash: string;
  inviterGhii: string;
  count: ThirdPartyCount;
  /** The recipient's account when the address has one here; never read for a preview. */
  existing: GHIIRecord | null;
  /** The language the mail is written in, and the one the inviter is told: they differ when the recipient has an account. */
  locale: string | undefined;
  toldLocale: string | undefined;
  inviterName: string;
  days: number;
  returnUrl: string | null;
  message: string | null;
  /** What the inviter decided about the person (federation phase D.1); goes into the record's meta. */
  outsider: { sign_in?: string; home_ghii?: string; external_days?: number } | null;
}

/** The sign-in way, the home address and the outsider's days of an invitation, checked; null when none is named. */
function outsiderOf(input: CreateEmailInvitationInput, config: AimeatConfig): EmailInvitationPlan['outsider'] {
  const nodeId = config.nodeId;
  const out: NonNullable<EmailInvitationPlan['outsider']> = {};
  if (input.signIn !== undefined && input.signIn !== null && input.signIn !== '') {
    if (!(INVITE_SIGN_INS as readonly unknown[]).includes(input.signIn)) throw new InvitationError(400, 'INVALID_INPUT', `sign_in is one of: ${INVITE_SIGN_INS.join(', ')}.`);
    out.sign_in = String(input.signIn);
  }
  if (out.sign_in === 'google' && !googleSignInOffered(config)) {
    throw new InvitationError(400, 'SIGN_IN_NOT_OFFERED', 'This node offers no Google sign-in. Invite with sign_in home (their own AIMEAT account) or password.');
  }
  if (out.sign_in === 'home') {
    const home = typeof input.home === 'string' ? input.home.trim().toLowerCase() : '';
    const at = home.lastIndexOf('@');
    if (at < 1 || home.includes('#') || home.length > 320 || home.slice(at + 1) === nodeId) {
      throw new InvitationError(400, 'INVALID_INPUT', 'sign_in home needs home: the person\'s address on their own node, such as alice@their-node.');
    }
    out.home_ghii = home;
  }
  if (input.externalDays !== undefined && input.externalDays !== null) {
    const d = Number(input.externalDays);
    if (!Number.isInteger(d) || d < 1 || d > 365) throw new InvitationError(400, 'INVALID_INPUT', 'external_days is a whole number of days, 1 to 365.');
    out.external_days = d;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The checks and reads both the send and the preview make, in the send's order. `send` takes a turn
 * of the account's allowance and reads the recipient's account (its language and date format); a
 * preview does neither, so previewing an address costs nothing and says nothing about the address.
 */
async function planEmailInvitation(
  storage: Storage, config: AimeatConfig, input: CreateEmailInvitationInput, mode: 'send' | 'preview',
): Promise<EmailInvitationPlan> {
  const cleanEmail = (input.email || '').trim().toLowerCase();
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new InvitationError(400, 'INVALID_INPUT', 'A valid "email" is required');
  }
  const emailHash = inviteEmailHash(cleanEmail);
  const inviterGhii = input.inviterGhii.includes('@') ? input.inviterGhii : `${input.inviterGhii}@${config.nodeId}`;

  // The account's invitation allowance, counted here so the REST route and the MCP tool share one
  // count for the owner and all their agents (services/account/limits.ts; secaudit 2026-10, C5).
  let count: ThirdPartyCount = { uncounted: 'The node\'s own work (sendLimit exempt): an install set inviting the people it names.', account: inviterGhii };
  const held = mode === 'send' ? mailHeld(inviterGhii) : null;
  if (held) throw new InvitationError(mailRefusalStatus(held), held.code, held.message);
  if (mode === 'send' && input.sendLimit !== 'exempt') {
    const turn = await takeInviteEmailOnNode(inviterGhii);
    if (!turn.ok) throw new InvitationError(mailRefusalStatus(turn), turn.code, turn.message);
    count = { turn };
  }

  // Read before anything is written: the language is validated here, so a refused locale leaves no
  // invitation behind. `existing` is the recipient's account when the address already has one.
  const existing = mode === 'send' ? await storage.getGHIIByEmailHash(emailHash) : null;
  const inviter = await storage.getGHII(inviterGhii);
  const locale = inviteEmailLocale(input.locale, existing?.locale, inviter?.locale);
  // The recipient knows the inviter by name, not by account name.
  const inviterName = inviter?.displayName || input.inviterGhii;

  // What the inviter is told about the language: their own choice, or their own language. The
  // recipient's language says that the address has an account here (security review portion 37, F-0595825264).
  const toldLocale = inviteEmailLocale(input.locale, null, inviter?.locale);

  await assertRoomForInvitation(storage, input.organism.id, emailHash);

  const days = Number.isFinite(Number(input.expiresInDays))
    ? Math.min(INVITE_MAX_EXPIRY_DAYS, Math.max(1, Math.floor(Number(input.expiresInDays))))
    : INVITE_DEFAULT_EXPIRY_DAYS;
  // Allowlist the return target now so an unsafe value is never persisted (re-validated at redirect).
  const returnUrl = input.returnUrl != null ? resolveInvitationReturnTarget(input.returnUrl, config) : null;
  const message = (input.message && input.message.trim()) ? input.message.trim().slice(0, 1000) : null;
  const outsider = outsiderOf(input, config);
  return { cleanEmail, emailHash, inviterGhii, count, existing, locale, toldLocale, inviterName, days, returnUrl, message, outsider };
}

/** The organism has room for one more open invitation, and the address has none. One that expired counts for neither. */
async function assertRoomForInvitation(storage: Storage, organismId: string, emailHash: string): Promise<void> {
  const now = new Date().toISOString();
  const open = (await storage.listInvitationsByOrganism(organismId, { status: 'pending' })).filter(p => p.expiresAt > now);
  if (open.length >= INVITE_MAX_PENDING_PER_ORG) {
    throw new InvitationError(429, 'TOO_MANY_INVITES', 'This organism has too many pending invitations — cancel some before sending more');
  }
  if (open.some(p => p.emailHash === emailHash)) {
    throw new InvitationError(409, 'ALREADY_INVITED', 'There is already a pending invitation for that email');
  }
}

/** The invitation email's arguments: the organism and each workspace by name, and an expiry a person reads. */
async function inviteMailArgs(
  storage: Storage, organism: OrganismRecord, plan: EmailInvitationPlan, acceptUrl: string,
  workspaces: InvitationWorkspaceGrant[], expiresAt: string,
): Promise<InviteEmailArgs> {
  const { existing } = plan;
  return {
    // A team is named in the email's language (services/team-record/record.ts); another organism by its name.
    orgName: teamDisplayName(await readTeamRecord(storage, organism.id), plan.locale, organism.name),
    inviterName: plan.inviterName,
    acceptUrl,
    // By name: the id (ws-...) means nothing to the person reading the email.
    workspaces: await Promise.all(workspaces.map(async g => ({
      ws: g.ws, role: g.role,
      name: (await findWorkspaceEntry(storage, organism.id, g.ws))?.name || undefined,
    }))),
    message: plan.message,
    // An expiry a person can read. `existing` is the whole record when the address already has an
    // account here, so their regional format costs nothing extra; an address with no account has
    // expressed no preference, and the ISO date is the honest answer for it.
    expiresLabel: existing
      ? formatForPerson(
        { locale: existing.locale ?? null, region: existing.region ?? null, timezone: existing.timezone ?? null },
        expiresAt, { dateStyle: 'long' },
      )
      : expiresAt.slice(0, 10),
  };
}

/**
 * Validate + persist an email invitation, ping an already-registered invitee in-app, and send the
 * invitation email (best-effort). Throws InvitationError on bad email / dedupe / cap violations.
 */
export async function createEmailInvitation(
  storage: Storage,
  config: AimeatConfig,
  input: CreateEmailInvitationInput,
): Promise<CreateEmailInvitationResult> {
  const plan = await planEmailInvitation(storage, config, input, 'send');
  const { cleanEmail, emailHash, count, existing, locale, inviterName, days, returnUrl } = plan;
  const id = input.organism.id;
  const now = Date.now();
  const rawToken = randomBytes(32).toString('hex');
  const invitation: InvitationRecord = {
    id: uuidv4(),
    tokenHash: hashInviteToken(rawToken),
    organismId: id,
    orgRole: input.orgRole,
    type: 'link',
    workspaces: input.workspaces,
    email: cleanEmail,
    emailHash,
    invitedBy: input.inviterGhii,
    provisionedOwner: null,
    message: plan.message,
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * DAY_MS).toISOString(),
    acceptedAt: null,
    acceptedBy: null,
    returnUrl,
    // The inviter's decisions about the person (federation phase D.1): read by the accept route.
    meta: plan.outsider ? { ...plan.outsider } : null,
  };
  // The room is asked again in the organism's order, right before the write: asked only before it, several
  // at once passed the cap together and one address got several invitations (security review portion 37, F-e6dba3cfc2).
  await inMemberListOrder(storage, config, id, async () => {
    await assertRoomForInvitation(storage, id, emailHash);
    await storage.createInvitation(invitation);
  });

  // The accept URL (same construction as the magic link) — the raw token lives ONLY here.
  const acceptUrl = `${config.baseUrl}/v1/invite?token=${rawToken}`;

  // If the email already maps to a registered user, also ping them in-app (email still sent below).
  // The notice links by the invitation's id, never the raw token: the bell is readable by every
  // principal of the account holding memory:read, and the raw token makes a new account on the
  // signed-out accept. An id opens the invitation only for the invited person signed in
  // (routes/invite-accept.ts; secaudit2026oct31w2, R-f-2026sec-07-d7).
  // A person who has blocked the inviter gets neither the notice nor the mail. The inviter's answer is
  // the one they always get, because a refusal would tell them of the block (security review portion 37,
  // F-edc6abb451); the invitation stands, and the person may still open its link.
  const blocked = !!existing && await blockedSenderAccount(storage, existing.ghii, plan.inviterGhii);
  if (existing && !blocked) {
    await notify(storage, existing.ghii, {
      type: 'organism_invitation', wordsBy: plan.inviterGhii,
      title: `${inviterName} invited you to join "${input.organism.name}"`,
      link: `/v1/invite?token=${invitation.id}`,
      i18n: { key: 'organism_invitation', vars: { who: inviterName }, orgVars: { org: input.organism.id } },
    });
    emitChange('notifications');
  }

  // Send the invitation email (best-effort; a disabled transport returns false).
  const emailSvc = nodeContext().email;
  let emailSent = blocked && !!emailSvc?.enabled;
  if (emailSvc?.enabled && !blocked) {
    const args = await inviteMailArgs(storage, input.organism, plan, acceptUrl, invitation.workspaces, invitation.expiresAt);
    emailSent = await sendMail(emailSvc, { kind: 'third-party', to: cleanEmail, count }, { form: 'invite', args, locale }) === 'sent';
  }

  emitChange('organisms');
  return { invitation, rawToken, acceptUrl, emailSent, existingUser: !!existing, emailLocale: emailTemplateLang(plan.toldLocale), languageNote: languageNoteOf(input.locale) };
}

/** Stands in the preview's email text where the send puts the accept address, which exists only then. */
export const ACCEPT_LINK_PLACEHOLDER = '<the accept link, made when the invitation is sent>';

/** What previewEmailInvitation answers: the invitation and its email, as the send would make them. */
export interface EmailInvitationPreview {
  to: string;
  organism: { id: string; name: string };
  org_role: 'member' | 'admin';
  workspaces: Array<{ ws: string; name?: string; role: string }>;
  message: string | null;
  expires_at: string;
  /** The return target the send would keep, or null. */
  return_url: string | null;
  /** The email's language when `locale` was given; otherwise the inviter's, see `language_note`. */
  email_locale: string;
  language_note?: string;
  /** False when this node sends no email: the send then answers the accept link to share by hand. */
  email_configured: boolean;
  email: { subject: string; text: string };
}

/**
 * What createEmailInvitation would send, with the same checks and refusals, writing and sending
 * nothing (the file header has the rule). Without an explicit locale the send writes in the
 * recipient's own language when the address has an account here; the preview does not read that,
 * so it shows the inviter's language and says so in `language_note`.
 */
export async function previewEmailInvitation(
  storage: Storage, config: AimeatConfig, input: CreateEmailInvitationInput,
): Promise<EmailInvitationPreview> {
  const plan = await planEmailInvitation(storage, config, input, 'preview');
  const expiresAt = new Date(Date.now() + plan.days * DAY_MS).toISOString();
  const args = await inviteMailArgs(storage, input.organism, plan, ACCEPT_LINK_PLACEHOLDER, input.workspaces, expiresAt);
  const note = languageNoteOf(input.locale);
  return {
    to: plan.cleanEmail,
    organism: { id: input.organism.id, name: input.organism.name },
    org_role: input.orgRole,
    workspaces: args.workspaces,
    message: plan.message,
    expires_at: expiresAt,
    return_url: plan.returnUrl,
    email_locale: emailTemplateLang(plan.locale),
    ...(note ? { language_note: note } : {}),
    email_configured: !!nodeContext().email?.enabled,
    email: { subject: inviteEmailSubject(args.orgName, plan.locale), text: inviteEmailHtml(args, plan.locale).text },
  };
}
