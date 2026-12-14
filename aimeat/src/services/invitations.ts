/**
 * @file invitations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Framework-agnostic core for organism invitations, shared by the REST routes
 *   (src/routes/organisms/*) and the MCP tools (src/mcp/organisms.ts) so both entry points behave
 *   identically. Covers BOTH invitation kinds: (1) EMAIL invitations to people not yet on the node —
 *   mint a single-use, time-limited token, persist the invitation (hash only), notify an already-
 *   registered invitee in-app, send the email; the accept side (register + session) stays in the
 *   route. (2) NAME invitations + DIRECT ADDS of already-registered local owners — carry an org role
 *   and per-workspace grants chosen at invite time (membership row `role` + `invitedWorkspaces`),
 *   editable while pending, applied via applyInvitationWorkspaceGrants on accept (or immediately on
 *   a direct add).
 * @structure constants (expiry/cap); hashInviteToken/inviteEmailHash; InvitationError; invitePublic;
 *   normalizeOrgRole/normalizeInviteeName/normalizeWorkspaceGrants; findWorkspaceEntry;
 *   applyInvitationWorkspaceGrants + its inverse revokeDepartedMemberAccess;
 *   createNameInvitation/updateNameInvitation/cancelNameInvitation/
 *   acceptNameInvitation/declineNameInvitation/addOrganismMember; createEmailInvitation/
 *   cancelEmailInvitation().
 * @usage const { invitation, acceptUrl, emailSent } = await createEmailInvitation(storage, config, input);
 *   const membership = await createNameInvitation(storage, config, { organism, inviterGhii, inviteeRaw, role, workspaces });
 *   await revokeDepartedMemberAccess(storage, config, { organism, departing });
 * @version-history
 *   2026-12-14 — Accepting a named invitation and a direct add put the person's name onto the
 *     organism's member list as the list is now (storage addOrganismMemberName), not the list the
 *     caller read, so a member change made at the same moment is not lost.
 *   2026-12-13 — A name invitation by a home GHII of another node goes to that person's member account
 *     here (federation phase 2); one with no member account yet is refused with NO_MEMBER_ACCOUNT on a
 *     node that gives member accounts, and with the old 400 INVALID_INPUT on a node that does not.
 *   2026-12-11 — A departing member's access request is withdrawn on their own row, not on another
 *     account's copy of the request key.
 *   2026-11-15 — The accepted and member-added notices open the shared place (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-14 — notify() passes i18n so the notification is written in its recipient's language
 *     (notiftext.organism_invitation, organism_invitation_cancelled, organism_invitation_accepted,
 *     organism_member_added_<role>); the invitation email names a team in the email's language.
 *   2026-11-14 — acceptNameInvitation makes the accepter an owner when the invitation was sent to make
 *     a team lead (services/team/leads.ts promotePendingLead).
 *   2026-11-12 — addOrganismMember and acceptNameInvitation close the new member's open join
 *     requests (services/organism-join-requests/requests.ts closeJoinRequestsOnMembership), so a request
 *     answered by a direct add leaves the approvers' list and its notices lose their buttons.
 *   2026-11-09 — membershipAfterGrant: what a direct workspace-role grant does about the grantee's
 *     organism membership. A role granted to an account outside the organism opened nothing; the
 *     grant now sends that account the name invitation when the granter may invite, and says where
 *     the grantee stands.
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The emailed-invitation limit is counted in the node's storage (takeInviteEmailOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-04 — The invitation mail goes through mail-gate.ts sendMail with the account turn, or the install set's reason (codebase analysis 2026-11-03, item B3).
 *   2026-10-31 — The in-app notice of an email invitation links by the invitation's id, not the raw
 *     token (secaudit2026oct31w2 round 10, R-f-2026sec-07-d7).
 *   2026-10-27 — findWorkspaceEntry and the departure revoke read the registry copy that counts
 *     (workspace-meta-read.ts workspaceRegistrations), not the first copy in store order, so a copy a
 *     since-demoted admin wrote names no creator (secaudit2026oct26).
 *   2026-10-15 — NAMED_INVITE_ACCEPT_REFUSAL, the one sentence for an agent or app that tries to accept
 *     a named invitation (feature-list audit #57).
 *   2026-10-05 — createEmailInvitation counts the inviter's account allowance (takeInviteEmail), so
 *     the REST route and the MCP tool share one count; an install set's invitations are exempt
 *     (secaudit 2026-10, C5).
 *   2026-10-02 — cancelEmailInvitation refuses a provisioned-code key (404), which has its own cancel
 *     route: cancelled here, the key read cancelled while the account it provisioned stayed a member.
 *   2026-09-30 — The invitation email is written in the language the inviter asks for (`locale`),
 *     else the recipient's account language, else the inviter's own; before, an address with no
 *     account always got English although the Finnish and Spanish templates existed. It names the
 *     inviter by display name, as the in-app notice does, not by account name. Reported from
 *     an organisation node, 2026-09-29.
 *   2026-09-28 — The invitation email carries each workspace's name; it showed the id (ws-...).
 *   v1.8.1 — 2026-09-26 — A workspace creator's and a departing member's account names come from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.8.0 — 2026-08-25 — Withdraw and edit find a pending invitation through
 *     services/invitation-lookup.ts, which also matches a legacy row keyed by the full GHII. Such a
 *     row was listed as pending and refused as absent, and the VIP organism on prod held one since
 *     2026-07-11. The withdraw notice goes to the owner behind the row, not to name@node@node.
 *   v1.7.0 — 2026-08-15 — revokeDepartedMemberAccess() also withdraws the departing member's OPEN
 *     workspace access requests. A request outlives the membership it was made under, and the
 *     reviewer's panel read a request with no grant as pending, so an ejected member went on asking
 *     from outside the organism.
 *   v1.6.0 — 2026-08-11 — SECURITY (H-29): revokeDepartedMemberAccess(), the inverse of
 *     applyInvitationWorkspaceGrants — a removed, banned or departed member's agents are detached from
 *     the organism and their workspace-role consents revoked, neither of which the membership row's
 *     deletion touched.
 *   v1.5.0 — 2026-08-11 — declineNameInvitation() + cancelEmailInvitation(): the last two invitation
 *     writes that still existed twice, once in the REST route and once in the MCP tool (August 2026
 *     MCP audit step 8).
 *   v1.4.0 — 2026-07-18 — resolveInvitationReturnTarget(): allowlist an inviter-pinned post-accept
 *     redirect (node origin + app-origin subdomains only — open-redirect guard); createEmailInvitation
 *     stores the validated returnUrl so a link invitee can land back in the inviting app after accept.
 *   v1.3.0 — 2026-07-16 — Name-invite core: role + invitedWorkspaces at invite time, direct add
 *     (addOrganismMember), pending-invite update/cancel, shared grant application
 *     (applyInvitationWorkspaceGrants extracted from the email-accept + code-mint loops).
 *   v1.2.0 — 2026-07-10 — Add normalizeInviteeName(): shared trim/lowercase/@node-strip for name-invites
 *     (REST + MCP) so memberships + notifications land on the identity the invitee actually signs in as.
 *   v1.1.0 — 2026-07-05 — Add INVITE_CODE_QUOTA_PER_MEMBER + type/provisionedOwner on the record (provisioned-code keys live in routes/organisms.ts).
 *   v1.0.0 — 2026-07-04 — Initial (email invitations for unregistered users).
 */
import { randomBytes, createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../storage/interface.js';
import type { InvitationRecord, InvitationWorkspaceGrant } from '../storage/repositories/invitation.repository.js';
import { notify } from './notify.js';
import { emitChange } from './event-bus.js';
import { organismLink } from './notifications/links.js';
import { nodeContext } from './node/context.js';
import { formatForPerson } from './display-prefs.js';
import { grantWorkspaceRole, revokeWorkspaceRole } from './workspace/roles.js';
import { findPendingInvitation, membershipOwner } from './invitation-lookup.js';
import { isOrganismOwner } from './organism/ownership.js';
import { closeJoinRequestsOnMembership } from './organism-join-requests/requests.js';
import { localAccountName } from '../utils/gaii.js';
import { findWorkspaceRegistration, workspaceRegistrations } from './workspace/meta-read.js';
import { isValidEmail } from '../utils/email-validator.js';
import { LOCALES } from '../i18n.js';
import { emailTemplateLang } from './email/templates.js';
import { takeInviteEmailOnNode } from './account/limits.js';
import { sendMail, type ThirdPartyCount } from './mail-gate.js';
import { promotePendingLead } from './team/leads.js';
import { readTeamRecord, teamDisplayName } from './team/record.js';
import { findMemberAccount } from './federation/member-account/lookup.js';

export const INVITE_DEFAULT_EXPIRY_DAYS = 7;
export const INVITE_MAX_EXPIRY_DAYS = 30;
export const INVITE_MAX_PENDING_PER_ORG = 50; // abuse cap on outstanding email invites per organism
export const INVITE_CODE_QUOTA_PER_MEMBER = 3; // per-inviter cap on provisioned-code keys; org creators/admins are exempt (unlimited)
const DAY_MS = 86_400_000;

/** SHA-256 of the raw invite token — only the hash is stored; the raw token lives only in the link. */
export function hashInviteToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}
/** SHA-256 of a normalized email — matches GHII.emailHash hashing (existing-user detection). */
export function inviteEmailHash(email: string): string {
  return createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
}

/**
 * Resolve + ALLOWLIST an inviter-supplied return target for the post-accept redirect. Accepts either
 * a full URL or a bare app slug ("experience-center" → https://experience-center.<appHost>). Returns
 * the normalized absolute URL ONLY when its host is the node's own origin or an app-origin host/
 * subdomain (`apps.<apex>` / `*.apps.<apex>`, plus `*.apps.localhost` on a localhost node). Returns
 * null for anything else. This is the open-redirect guard: an accept page is auth-adjacent (it sets a
 * session cookie), so an arbitrary attacker URL must never be reflected. Enforced at BOTH mint time
 * (store only a safe value) and redirect time (re-validate the stored value — the security-critical
 * check, in case the allowlist changed after mint). Plaintext http is rejected off-localhost.
 */
export function resolveInvitationReturnTarget(raw: unknown, config: AimeatConfig): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;

  let candidate = s;
  if (/^[a-z0-9][a-z0-9-]{0,62}$/i.test(s)) {
    // Bare app slug → the app's subdomain of the app-origin host (needs a configured app host).
    if (!config.appHost) return null;
    candidate = `https://${s.toLowerCase()}.${config.appHost}`;
  } else if (!/^https?:\/\//i.test(s)) {
    // A host (or host/path) without a scheme — assume https so URL() can parse it.
    candidate = `https://${s}`;
  }

  let url: URL;
  // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
  try { url = new URL(candidate); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const host = url.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host.endsWith('.localhost');
  if (url.protocol === 'http:' && !isLocalHost) return null; // no plaintext redirect off localhost

  // 1) The node's own origin (baseUrl host).
  let nodeHost = '';
  // eslint-disable-next-line aimeat/no-silent-catch -- host-less baseUrl
  try { nodeHost = new URL(config.baseUrl).hostname.toLowerCase(); } catch { /* host-less baseUrl */ }
  if (nodeHost && host === nodeHost) return url.toString();

  // 2) The app-origin host + any per-app subdomain (apps.<apex> / *.apps.<apex>).
  const appHost = (config.appHost || '').toLowerCase();
  if (appHost && (host === appHost || host.endsWith(`.${appHost}`))) return url.toString();

  // 3) Local-dev convenience: *.apps.localhost when the node itself runs on localhost.
  const nodeIsLocal = nodeHost === 'localhost' || nodeHost.endsWith('.localhost');
  if (nodeIsLocal && (host === 'apps.localhost' || host.endsWith('.apps.localhost'))) return url.toString();

  return null;
}

/** A validation/precondition failure the caller maps to its own error shape (HTTP envelope / MCP text). */
export class InvitationError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'InvitationError';
  }
}

/** Safe public projection of an invitation (never leaks the token hash). */
export function invitePublic(inv: InvitationRecord) {
  return {
    id: inv.id,
    email: inv.email,
    organism_id: inv.organismId,
    org_role: inv.orgRole,
    type: inv.type,
    provisioned_owner: inv.provisionedOwner,
    workspaces: inv.workspaces,
    status: inv.status,
    invited_by: inv.invitedBy,
    message: inv.message,
    created_at: inv.createdAt,
    expires_at: inv.expiresAt,
    accepted_at: inv.acceptedAt,
  };
}

export function normalizeOrgRole(role: unknown): 'member' | 'admin' {
  return role === 'admin' ? 'admin' : 'member';
}

/**
 * Normalize a name-invite invitee the same way registration normalizes usernames (ghii.ts): trim,
 * lowercase, and accept the full local GHII form by stripping a matching `@node-id` suffix.
 * Membership rows and notifications are keyed by the bare lowercase owner name — an unnormalized
 * invitee ("Alice", "alice ") would be written under an identity nobody authenticates as and the
 * invitation would be permanently invisible to the invitee. Returns null for a remote identity
 * (`someone@other-node`), which name-invites don't support.
 */
export function normalizeInviteeName(raw: string, nodeId: string): string | null {
  let name = raw.trim().toLowerCase();
  const atIdx = name.indexOf('@');
  if (atIdx !== -1) {
    if (name.substring(atIdx + 1) !== nodeId) return null;
    name = name.substring(0, atIdx);
  }
  return name;
}

/** Normalize a raw workspaces input into de-duplicated { ws, role } grants. */
export function normalizeWorkspaceGrants(raw: unknown): InvitationWorkspaceGrant[] {
  const out: InvitationWorkspaceGrant[] = [];
  if (!Array.isArray(raw)) return out;
  for (const w of raw) {
    const ws = typeof (w as { ws?: unknown })?.ws === 'string'
      ? (w as { ws: string }).ws
      : (typeof w === 'string' ? w : '');
    if (!ws) continue;
    const role: 'viewer' | 'contributor' = (w as { role?: unknown })?.role === 'contributor' ? 'contributor' : 'viewer';
    if (!out.some(g => g.ws === ws)) out.push({ ws, role });
  }
  return out;
}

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
}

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
  /** The language the email was written in (en | fi | es). */
  emailLocale: string;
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
  const cleanEmail = (input.email || '').trim().toLowerCase();
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new InvitationError(400, 'INVALID_INPUT', 'A valid "email" is required');
  }
  const id = input.organism.id;
  const emailHash = inviteEmailHash(cleanEmail);

  // The account's invitation allowance, counted here so the REST route and the MCP tool share one
  // count for the owner and all their agents (services/account/limits.ts; secaudit 2026-10, C5).
  let count: ThirdPartyCount = { uncounted: 'The node\'s own work (sendLimit exempt): an install set inviting the people it names.' };
  if (input.sendLimit !== 'exempt') {
    const turn = await takeInviteEmailOnNode(input.inviterGhii.includes('@') ? input.inviterGhii : `${input.inviterGhii}@${config.nodeId}`);
    if (!turn.ok) throw new InvitationError(429, turn.code, turn.message);
    count = { turn };
  }

  // Read before anything is written: the language is validated here, so a refused locale leaves no
  // invitation behind. `existing` is the recipient's account when the address already has one.
  const existing = await storage.getGHIIByEmailHash(emailHash);
  const inviter = await storage.getGHII(input.inviterGhii.includes('@') ? input.inviterGhii : `${input.inviterGhii}@${config.nodeId}`);
  const locale = inviteEmailLocale(input.locale, existing?.locale, inviter?.locale);
  // The recipient knows the inviter by name, not by account name.
  const inviterName = inviter?.displayName || input.inviterGhii;

  const pending = await storage.listInvitationsByOrganism(id, { status: 'pending' });
  if (pending.length >= INVITE_MAX_PENDING_PER_ORG) {
    throw new InvitationError(429, 'TOO_MANY_INVITES', 'This organism has too many pending invitations — cancel some before sending more');
  }
  if (pending.some(p => p.emailHash === emailHash)) {
    throw new InvitationError(409, 'ALREADY_INVITED', 'There is already a pending invitation for that email');
  }

  const days = Number.isFinite(Number(input.expiresInDays))
    ? Math.min(INVITE_MAX_EXPIRY_DAYS, Math.max(1, Math.floor(Number(input.expiresInDays))))
    : INVITE_DEFAULT_EXPIRY_DAYS;
  const now = Date.now();
  const rawToken = randomBytes(32).toString('hex');
  // Allowlist the return target now so an unsafe value is never persisted (re-validated at redirect).
  const returnUrl = input.returnUrl != null ? resolveInvitationReturnTarget(input.returnUrl, config) : null;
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
    message: (input.message && input.message.trim()) ? input.message.trim().slice(0, 1000) : null,
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * DAY_MS).toISOString(),
    acceptedAt: null,
    acceptedBy: null,
    returnUrl,
    meta: null,
  };
  await storage.createInvitation(invitation);

  // The accept URL (same construction as the magic link) — the raw token lives ONLY here.
  const acceptUrl = `${config.baseUrl}/v1/invite?token=${rawToken}`;

  // If the email already maps to a registered user, also ping them in-app (email still sent below).
  // The notice links by the invitation's id, never the raw token: the bell is readable by every
  // principal of the account holding memory:read, and the raw token makes a new account on the
  // signed-out accept. An id opens the invitation only for the invited person signed in
  // (routes/invite-accept.ts; secaudit2026oct31w2, R-f-2026sec-07-d7).
  if (existing) {
    await notify(storage, existing.ghii, {
      type: 'organism_invitation',
      title: `${inviterName} invited you to join "${input.organism.name}"`,
      link: `/v1/invite?token=${invitation.id}`,
      i18n: { key: 'organism_invitation', vars: { who: inviterName }, orgVars: { org: input.organism.id } },
    });
    emitChange('notifications');
  }

  // Send the invitation email (best-effort; a disabled transport returns false).
  const emailSvc = nodeContext().email;
  let emailSent = false;
  if (emailSvc?.enabled) {
    // A team is named in the email's language (services/team/record.ts); another organism by its name.
    const orgName = teamDisplayName(await readTeamRecord(storage, input.organism.id), locale, input.organism.name);
    emailSent = await sendMail(emailSvc, { kind: 'third-party', to: cleanEmail, count }, { form: 'invite', args: {
      orgName,
      inviterName,
      acceptUrl,
      // By name: the id (ws-...) means nothing to the person reading the email.
      workspaces: await Promise.all(invitation.workspaces.map(async g => ({
        ws: g.ws, role: g.role,
        name: (await findWorkspaceEntry(storage, input.organism.id, g.ws))?.name || undefined,
      }))),
      message: invitation.message,
      // An expiry a person can read. `existing` is the whole record when the address already has an
      // account here, so their regional format costs nothing extra; an address with no account has
      // expressed no preference, and the ISO date is the honest answer for it.
      expiresLabel: existing
        ? formatForPerson(
          { locale: existing.locale ?? null, region: existing.region ?? null, timezone: existing.timezone ?? null },
          invitation.expiresAt, { dateStyle: 'long' },
        )
        : invitation.expiresAt.slice(0, 10),
    }, locale }) === 'sent';
  }

  emitChange('organisms');
  return { invitation, rawToken, acceptUrl, emailSent, existingUser: !!existing, emailLocale: emailTemplateLang(locale) };
}

/* ══ NODE-level invitation — the agent door (12-ai-rekisteroi.md) ══
 *
 * Moved to invitations-agent-door.ts on 2026-09-12, when this file crossed 800 lines. It is the
 * same record, the same token and the same accept endpoint as an organism invitation, so the
 * minting helpers above are what it imports; only the door differs. */

/* ══ Name invitations + direct adds — already-registered LOCAL owners ══
 * The membership row IS the invitation (status 'invited'); `role` + `invitedWorkspaces` carry the
 * access chosen at invite time so the invitee lands with the right rights the moment they accept.
 * A direct add skips the accept round-trip entirely (product decision 2026-07-16): the member is
 * active immediately, grants applied, and they are notified (they can always leave). */

/** Find a workspace's registry entry across every member's registry copy (one key per creator).
 *  Standalone twin of services/organism/gate.ts findWsEntry, kept as it was written when that
 *  helper lived in a route file. */
export async function findWorkspaceEntry(
  storage: Storage, orgId: string, ws: string,
): Promise<{ id: string; name?: string; createdBy?: string; ownerGaii: string } | null> {
  // The registry copy that counts (workspace-meta-read.ts), not the first in store order (secaudit2026oct26).
  const reg = await findWorkspaceRegistration(storage, orgId, ws, { archived: 'exclude' });
  return reg ? { ...reg.entry, ownerGaii: reg.record.ownerGaii } : null;
}

/** The bare owner behind a memory record's owner identity (`agent#owner@node` / `owner@node` → `owner`). */
function bareOwnerOf(gaii: string): string {
  return localAccountName(gaii);
}

/**
 * Apply a set of invite-time workspace grants to a grantee: resolve each workspace's creator (= the
 * consent owner) and grant the role with source 'invite'. Skips a deleted workspace and the case
 * where the grantee IS the creator. The ONE code path behind email-invite accept, code-invite mint,
 * name-invite accept, and direct add. Returns the workspace ids actually granted.
 */
export async function applyInvitationWorkspaceGrants(
  storage: Storage,
  config: AimeatConfig,
  args: { orgId: string; grants: InvitationWorkspaceGrant[]; grantee: string; invitedBy: string },
): Promise<string[]> {
  const granted: string[] = [];
  for (const g of args.grants) {
    const entry = await findWorkspaceEntry(storage, args.orgId, g.ws);
    if (!entry) continue; // workspace deleted since the invite — skip
    const createdBy = entry.createdBy ?? bareOwnerOf(entry.ownerGaii);
    if (createdBy === args.grantee) continue; // the creator already has full access
    await grantWorkspaceRole(storage, config, {
      creatorGhii: `${createdBy}@${config.nodeId}`, orgId: args.orgId, ws: g.ws,
      grantee: args.grantee, role: g.role, source: 'invite', grantedBy: args.invitedBy,
    });
    granted.push(g.ws);
  }
  return granted;
}

/**
 * The inverse of {@link applyInvitationWorkspaceGrants}: strip an organism's access from someone whose
 * membership has just ended, whether they left, were removed, or were banned.
 *
 * Deleting the membership row and pruning members[]/admins[] was never the whole of it, because two
 * things outlive that row and both of them ARE access:
 *
 *   1. `organism.agentGaiis`. Every membership gate in the organism code treats a GAII listed there as
 *      a member in its own right (services/organism/gate.ts memberRole, the nine workspace read
 *      gates, the MCP workspace tools), so an ejected person kept the whole organism through their own
 *      agent's token while the roster showed them gone.
 *   2. The workspace-role consents granted to them. Those are owned by each workspace's CREATOR and
 *      keyed to the departing owner, so nothing about ending their membership reaches them — they
 *      would keep serving cross-owner reads of workspace content indefinitely.
 *
 * A workspace the departing person created themselves is skipped: those grants are theirs, on their
 * own content, and revoking them would be this function deciding what someone may do with their own
 * data. Call it after the membership write, from every door that ends a membership. Returns what it
 * removed, so a caller can log or report it.
 */
/**
 * Mark a departing member's OPEN access request on one workspace as withdrawn. The record lives in
 * the requester's own namespace, so this is a server-side write that keeps the owner: the status is
 * the node's answer about organism plumbing, not something the requester said about themselves. No
 * request is the ordinary case, and it is a no-op.
 */
async function withdrawAccessRequest(storage: Storage, orgId: string, ws: string, departing: string): Promise<void> {
  const key = `organism.${orgId}.w.${ws}.access.request.${departing}`;
  const { items } = await storage.listAllMemory({ prefix: key, limit: 20 });
  // The departing member's own row, not another account's copy of the key.
  const rec = items.find(r => r.key === key && localAccountName(r.ownerGaii) === departing);
  if (!rec) return;
  const status = (rec.value as { status?: string } | null)?.status;
  if (status === 'denied' || status === 'withdrawn') return;
  const now = new Date().toISOString();
  await storage.setMemory({
    ...rec,
    value: { ...(rec.value as Record<string, unknown>), status: 'withdrawn', decidedAt: now },
    updatedAt: now,
  });
}

export async function revokeDepartedMemberAccess(
  storage: Storage,
  config: AimeatConfig,
  args: { organism: OrganismRecord; departing: string },
): Promise<{ detachedAgents: string[]; revokedWorkspaces: string[] }> {
  const { organism, departing } = args;

  // Agents are listed by full GAII (`claude#alice@node`); the owner segment ties one to a person.
  const detachedAgents = organism.agentGaiis.filter(g => localAccountName(g) === departing);
  if (detachedAgents.length) {
    await storage.updateOrganism(organism.id, {
      agentGaiis: organism.agentGaiis.filter(g => !detachedAgents.includes(g)),
      updatedAt: new Date().toISOString(),
    });
  }

  // Which consent list to look in is decided by who CREATED each workspace, and the registry is what
  // says so — one registry record per creator, each listing the workspaces they made. revokeWorkspaceRole
  // is the same call the deny and revoke routes make, so what counts as a workspace-role grant stays
  // defined in exactly one place (services/workspace/roles.ts).
  // Each workspace once, under the registry copy that counts (workspace-meta-read.ts), the same copy
  // the grant was made under (secaudit2026oct26).
  const revokedWorkspaces: string[] = [];
  for (const [wsId, reg] of await workspaceRegistrations(storage, organism.id, { archived: 'exclude' })) {
    const createdBy = reg.creator;
    if (createdBy === departing) continue;
    const revoked = await revokeWorkspaceRole(storage, config, {
      creatorGhii: `${createdBy}@${config.nodeId}`, orgId: organism.id, ws: wsId, grantee: departing,
    });
    if (revoked > 0) revokedWorkspaces.push(wsId);
    // An OPEN request outlives the membership it was made under, and the reviewer's panel reads a
    // request with no grant as pending — so an ejected member kept asking from beyond the roster.
    // Closing the membership closes the question.
    await withdrawAccessRequest(storage, organism.id, wsId, departing);
  }

  if (detachedAgents.length || revokedWorkspaces.length) emitChange('organisms');
  return { detachedAgents, revokedWorkspaces };
}

/** Validate that every grant's workspace exists (invite/update time — an org creator/admin may grant
 *  any existing workspace, so existence is the only per-grant precondition). */
async function assertWorkspacesExist(storage: Storage, orgId: string, grants: InvitationWorkspaceGrant[]): Promise<void> {
  for (const g of grants) {
    if (!(await findWorkspaceEntry(storage, orgId, g.ws))) {
      throw new InvitationError(404, 'WORKSPACE_NOT_FOUND', `Workspace "${g.ws}" not found in this organism`);
    }
  }
}

/** Normalize + validate a name-invite / direct-add target. Throws InvitationError on a remote name,
 *  an unknown owner, or a conflicting membership state. Returns the bare owner name + any existing
 *  membership row (for the caller to upgrade/replace where that is legal). */
async function resolveInvitee(
  storage: Storage, config: AimeatConfig, organismId: string, inviteeRaw: string,
): Promise<{ invitee: string; existing: OrganismMembershipRecord | null }> {
  // Organism members are HUMANS (owners). A GAII/GEAI would fall through to a confusing
  // OWNER_NOT_FOUND ("No owner named agent#owner") — name the real problem instead.
  if (inviteeRaw.includes('#') || inviteeRaw.trim().startsWith('eco:')) {
    throw new InvitationError(400, 'INVALID_INPUT', 'Agents and apps cannot be organism members — invite their owner instead (agents inherit the membership)');
  }
  let invitee = normalizeInviteeName(inviteeRaw, config.nodeId);
  if (!invitee) {
    // A person of another node is invited by their home GHII: the invitation goes to their member
    // account here (services/federation/member-account/account.ts). One who never signed in here has
    // none yet, and the answer says how they get one.
    const account = await findMemberAccount(storage, inviteeRaw.trim().toLowerCase());
    // A node that gives no member accounts answers as it always did: a person of another node is
    // not a name it can invite.
    if (!account && !config.federationMemberAccounts) {
      throw new InvitationError(400, 'INVALID_INPUT', 'Invitee belongs to another node — name-invites work for local owners only');
    }
    if (!account) {
      throw new InvitationError(404, 'NO_MEMBER_ACCOUNT', `${inviteeRaw.trim()} has no account on this node yet. They get one by signing in here once through their own AIMEAT, when this node takes member accounts from theirs; invite them after that.`);
    }
    invitee = account.ownerName;
  }
  if (!(await storage.getOwner(invitee))) throw new InvitationError(404, 'OWNER_NOT_FOUND', `No owner named "${invitee}" on this node`);
  const existing = await storage.getMembership(organismId, invitee);
  if (existing && existing.status === 'active') throw new InvitationError(409, 'ALREADY_MEMBER', 'That owner is already a member');
  if (existing && existing.status === 'banned') throw new InvitationError(409, 'BANNED', 'That owner is blocked — lift the block before inviting');
  return { invitee, existing };
}

export interface NameInviteInput {
  organism: OrganismRecord;
  inviterGhii: string;            // bare owner name of the creator/admin (caller has authorized)
  inviteeRaw: string;
  role?: unknown;                 // normalized via normalizeOrgRole
  workspaces?: unknown;           // normalized via normalizeWorkspaceGrants
}

/** Create a name invitation carrying role + workspace grants. Throws InvitationError. */
export async function createNameInvitation(
  storage: Storage, config: AimeatConfig, input: NameInviteInput,
): Promise<OrganismMembershipRecord> {
  const { invitee, existing } = await resolveInvitee(storage, config, input.organism.id, input.inviteeRaw);
  if (existing && existing.status === 'invited') throw new InvitationError(409, 'ALREADY_INVITED', 'That owner already has a pending invitation');
  const role = normalizeOrgRole(input.role);
  const grants = normalizeWorkspaceGrants(input.workspaces);
  await assertWorkspacesExist(storage, input.organism.id, grants);

  const now = new Date().toISOString();
  const membership = await storage.createMembership({
    id: uuidv4(), organismId: input.organism.id, ghii: invitee,
    role, status: 'invited', invitedBy: input.inviterGhii, joinedAt: now,
    invitedWorkspaces: grants.length ? grants : undefined,
  });
  await notify(storage, `${invitee}@${config.nodeId}`, {
    type: 'organism_invitation',
    title: `${input.inviterGhii} invited you to join "${input.organism.name}"`,
    link: '/v1/profile#organisms',
    // Accept/Decline post the invitee's own invitation endpoints (no body; keyed by org id + caller).
    actions: [
      { id: 'accept', label: 'Accept', kind: 'api', method: 'POST', endpoint: `/v1/organisms/${input.organism.id}/invitations/accept`, style: 'primary' },
      { id: 'decline', label: 'Decline', kind: 'api', method: 'POST', endpoint: `/v1/organisms/${input.organism.id}/invitations/decline`, style: 'default', confirm: true },
    ],
    i18n: { key: 'organism_invitation', vars: { who: input.inviterGhii }, orgVars: { org: input.organism.id } },
  });
  emitChange('notifications', `${invitee}@${config.nodeId}`);
  emitChange('organisms');
  return membership;
}

/** Edit a PENDING name invitation's role and/or workspace grants (rights stay editable before the
 *  invitee accepts — product decision 2026-07-16). Throws InvitationError. */
export async function updateNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; inviteeRaw: string; role?: unknown; workspaces?: unknown },
): Promise<OrganismMembershipRecord> {
  const invitee = normalizeInviteeName(input.inviteeRaw, config.nodeId);
  const membership = invitee ? await findPendingInvitation(storage, input.organism.id, invitee) : null;
  if (!membership) {
    throw new InvitationError(404, 'NO_INVITATION', 'No pending invitation for that owner');
  }
  const updates: Partial<OrganismMembershipRecord> = {};
  if (input.role !== undefined) updates.role = normalizeOrgRole(input.role);
  if (input.workspaces !== undefined) {
    const grants = normalizeWorkspaceGrants(input.workspaces);
    await assertWorkspacesExist(storage, input.organism.id, grants);
    updates.invitedWorkspaces = grants;
  }
  const updated = await storage.updateMembership(membership.id, updates);
  emitChange('organisms');
  return updated ?? { ...membership, ...updates };
}

/** Cancel a PENDING name invitation (creator/admin). Throws InvitationError when none exists. */
export async function cancelNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; cancellerGhii: string; inviteeRaw: string },
): Promise<void> {
  const invitee = normalizeInviteeName(input.inviteeRaw, config.nodeId);
  const membership = invitee ? await findPendingInvitation(storage, input.organism.id, invitee) : null;
  if (!membership) {
    throw new InvitationError(404, 'NO_INVITATION', 'No pending invitation for that owner');
  }
  await storage.deleteMembership(membership.id);
  // The row may store the bare name or the full GHII; the person is the same either way.
  const target = `${membershipOwner(membership.ghii)}@${config.nodeId}`;
  await notify(storage, target, {
    type: 'organism_invitation_cancelled',
    title: `Your invitation to "${input.organism.name}" was withdrawn`,
    link: '/v1/profile#organisms',
    i18n: { key: 'organism_invitation_cancelled', orgVars: { org: input.organism.id } },
  });
  emitChange('notifications', target);
  emitChange('organisms');
}

/**
 * What a caller that is not the person in person is told when it tries to accept a named
 * invitation, on POST /v1/organisms/:id/invitations/accept and aimeat_organism_invitation_respond.
 * The same rule as the emailed link (routes/invite-accept.ts): joining an organism is the account
 * holder's own decision (feature-list audit #57).
 */
export const NAMED_INVITE_ACCEPT_REFUSAL =
  'Joining a shared space is the account holder\'s own decision, so an assistant or an app cannot accept the invitation. '
  + 'Tell the person: they accept it themselves, signed in, from their notifications or the organism\'s page. You may decline it for them.';

/**
 * The invitee accepts: activate the membership, sync the organism roster arrays (admins too when the
 * invite carried role 'admin'), apply the invite-time workspace grants, clear them off the row, and
 * tell the inviter. The ONE accept path shared by REST and MCP. Returns the granted workspace ids.
 */
export async function acceptNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; membership: OrganismMembershipRecord },
): Promise<string[]> {
  const { organism, membership } = input;
  const invitee = membership.ghii;
  const now = new Date().toISOString();
  await storage.updateMembership(membership.id, { status: 'active', joinedAt: now, invitedWorkspaces: [] });
  // One name onto the lists as they are now: written from the organism the caller read, a member
  // removed meanwhile came back onto the list (organism.repository.ts addOrganismMemberName).
  await storage.addOrganismMemberName(organism.id, invitee, { admin: membership.role === 'admin' });
  const granted = await applyInvitationWorkspaceGrants(storage, config, {
    orgId: organism.id, grants: membership.invitedWorkspaces ?? [],
    grantee: invitee, invitedBy: membership.invitedBy ?? invitee,
  });
  // A join request the invitee had open is decided by the invitation they accepted.
  await closeJoinRequestsOnMembership({ storage, config }, organism, invitee,
    { owner: invitee, principal: invitee.includes('@') ? invitee : `${invitee}@${config.nodeId}` });
  // A team lead's invitation makes its accepter an owner of the team.
  await promotePendingLead(storage, config, organism.id, invitee, `name:${membership.id}`);
  if (membership.invitedBy) {
    await notify(storage, `${membership.invitedBy}@${config.nodeId}`, {
      type: 'organism_invitation_accepted',
      title: `${invitee} accepted your invitation to "${organism.name}"`,
      link: organismLink(organism.id),
      i18n: { key: 'organism_invitation_accepted', vars: { who: invitee }, orgVars: { org: organism.id } },
    });
    emitChange('notifications');
  }
  emitChange('organisms');
  return granted;
}

/**
 * The invitee declines: the membership row that WAS the invitation goes away. Throws InvitationError
 * when there is nothing pending. A roster still showing someone who declined is not a stale list, it
 * is a wrong answer about who has access, so this emits `organisms` like the accept path does.
 */
export async function declineNameInvitation(
  storage: Storage,
  input: { organismId: string; inviteeOwner: string },
): Promise<void> {
  const membership = await storage.getMembership(input.organismId, input.inviteeOwner);
  if (!membership || membership.status !== 'invited') {
    throw new InvitationError(404, 'NO_INVITATION', 'You have no pending invitation to this organism');
  }
  await storage.deleteMembership(membership.id);
  emitChange('organisms');
}

/**
 * Cancel a PENDING email invitation (creator/admin; the caller has already authorized). The record
 * is kept and flipped to `cancelled` rather than deleted, so the token stays known-dead and an
 * accept attempt with the old link resolves to a cancelled invitation instead of an unknown one.
 * Throws InvitationError when the invitation is missing, belongs to another organism, or has
 * already been used or cancelled.
 */
export async function cancelEmailInvitation(
  storage: Storage,
  input: { organismId: string; invitationId: string },
): Promise<InvitationRecord> {
  const inv = await storage.getInvitation(input.invitationId);
  // A provisioned-code key has its own cancel, which also deletes the account it provisioned.
  // Cancelled here, the key read cancelled and the account stayed, member of the organism.
  if (!inv || inv.organismId !== input.organismId || inv.type === 'code') {
    throw new InvitationError(404, 'NOT_FOUND', 'Invitation not found');
  }
  if (inv.status !== 'pending') {
    throw new InvitationError(409, 'INVALID_STATE', `Invitation is already ${inv.status}`);
  }
  const updated = await storage.updateInvitation(input.invitationId, { status: 'cancelled' });
  emitChange('organisms');
  return updated ?? { ...inv, status: 'cancelled' };
}

/**
 * DIRECT ADD — a creator/admin adds an existing local owner as an ACTIVE member with role +
 * workspace grants applied immediately, no accept round-trip (product decision 2026-07-16: the
 * notification + the ability to leave replace the consent step). A pending name-invite for the same
 * owner is upgraded in place. Throws InvitationError. Returns the membership + granted workspaces.
 */
export async function addOrganismMember(
  storage: Storage, config: AimeatConfig, input: NameInviteInput,
): Promise<{ membership: OrganismMembershipRecord; grantedWorkspaces: string[] }> {
  const { invitee, existing } = await resolveInvitee(storage, config, input.organism.id, input.inviteeRaw);
  const role = normalizeOrgRole(input.role);
  const grants = normalizeWorkspaceGrants(input.workspaces);
  await assertWorkspacesExist(storage, input.organism.id, grants);

  const now = new Date().toISOString();
  let membership: OrganismMembershipRecord;
  if (existing) { // status 'invited' or legacy 'pending' — upgrade in place
    membership = (await storage.updateMembership(existing.id, { status: 'active', role, joinedAt: now, invitedWorkspaces: [] }))
      ?? { ...existing, status: 'active', role, joinedAt: now };
  } else {
    membership = await storage.createMembership({
      id: uuidv4(), organismId: input.organism.id, ghii: invitee,
      role, status: 'active', invitedBy: input.inviterGhii, joinedAt: now,
    });
  }
  await storage.addOrganismMemberName(input.organism.id, invitee, { admin: role === 'admin' });
  const grantedWorkspaces = await applyInvitationWorkspaceGrants(storage, config, {
    orgId: input.organism.id, grants, grantee: invitee, invitedBy: input.inviterGhii,
  });
  // The person had asked to join (or asked for access to an app here): that request is decided now.
  await closeJoinRequestsOnMembership({ storage, config }, input.organism, invitee,
    { owner: input.inviterGhii, principal: input.inviterGhii.includes('@') ? input.inviterGhii : `${input.inviterGhii}@${config.nodeId}` });
  await notify(storage, `${invitee}@${config.nodeId}`, {
    type: 'organism_member_added',
    title: `${input.inviterGhii} added you to "${input.organism.name}" as ${role}`,
    link: organismLink(input.organism.id),
    i18n: { key: `organism_member_added_${role}`, vars: { who: input.inviterGhii }, orgVars: { org: input.organism.id } },
  });
  emitChange('notifications', `${invitee}@${config.nodeId}`);
  emitChange('organisms');
  return { membership, grantedWorkspaces };
}

/**
 * Where a grantee stands in the organism after a direct workspace-role grant.
 * - `organism_member` true: the role works now; `invitation` is null.
 * - `invitation: 'sent'`: this call invited them; the role works once they accept.
 * - `invitation: 'pending'`: an invitation was already waiting for their answer.
 * - `invitation: 'needs_admin'`: the granter may not invite; an organism owner or admin must.
 * - `invitation: 'refused'`: the invitation could not be made; `invitation_refusal` is its code
 *   (OWNER_NOT_FOUND, BANNED, INVALID_INPUT for an account of another node).
 */
export interface GrantMembership {
  organism_member: boolean;
  invitation: 'sent' | 'pending' | 'needs_admin' | 'refused' | null;
  invitation_refusal?: string;
}

/**
 * What a direct workspace-role grant does about the grantee's ORGANISM membership. A workspace role
 * is read only for an active member of the organism (services/workspace/access.ts, gate 1), so a
 * role granted to an account outside it opened nothing: the grant answered 200, the person was told
 * they were added, and every read answered "Not an active member of this organism". Both grant
 * endpoints (POST /v1/organisms/:id/workspace-access/grant and the MCP tool
 * aimeat_workspace_member_grant) call this after the grant. For a grantee who is not a member it
 * sends the name invitation, carrying the granted roles, when the granter is an organism owner or
 * admin: the rule of POST /v1/organisms/:id/invitations. Nobody becomes a member without accepting.
 */
export async function membershipAfterGrant(
  storage: Storage, config: AimeatConfig,
  input: { orgId: string; grantee: string; granter: string; grants: InvitationWorkspaceGrant[] },
): Promise<GrantMembership> {
  const owner = localAccountName(input.grantee);
  const existing = await storage.getMembership(input.orgId, owner);
  if (existing?.status === 'active') return { organism_member: true, invitation: null };
  if (existing?.status === 'invited') return { organism_member: false, invitation: 'pending' };
  const organism = await storage.getOrganism(input.orgId);
  if (!organism) return { organism_member: false, invitation: 'refused', invitation_refusal: 'NOT_FOUND' };
  if (!isOrganismOwner(organism, input.granter) && !organism.admins.includes(input.granter)) {
    return { organism_member: false, invitation: 'needs_admin' };
  }
  try {
    await createNameInvitation(storage, config, {
      organism, inviterGhii: input.granter, inviteeRaw: owner, role: 'member', workspaces: input.grants,
    });
    return { organism_member: false, invitation: 'sent' };
  } catch (e) {
    if (e instanceof InvitationError) return { organism_member: false, invitation: 'refused', invitation_refusal: e.code };
    throw e;
  }
}
