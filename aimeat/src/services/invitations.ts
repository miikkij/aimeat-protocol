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
 *   acceptNameInvitationAs/acceptNameInvitation/declineNameInvitation/addOrganismMember; cancelEmailInvitation().
 *   createEmailInvitation and its preview are in invitation/email.ts.
 * @usage const membership = await createNameInvitation(storage, config, { organism, inviterGhii, inviteeRaw, role, workspaces });
 *   await revokeDepartedMemberAccess(storage, config, { organism, departing });
 * @version-history
 *   2026-12-28 — A direct add is noted on the membership (`addedDirectly`; security review portion 85, D-1).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-26 — revokeDepartedMemberAccess withdraws the sends and payments of the departing member's agents
 *     that wait for a lead (team/departed-approvals.ts; security review portion 62).
 *   2026-12-26 — normalizeInviteeName reads the name with utils/login-identifier.ts readAccountName; the
 *     answers are unchanged (security review portion 76, coherence C9).
 *   2026-12-25 — A departing member's agents go off the agent list as it is stored at the write (security
 *     review portion 58, coherence C3).
 *   2026-12-25 — An invitation by name is stored only while the invited person's account stands (security
 *     review portion 58, C1).
 *   2026-12-25 — acceptNameInvitationAs: the person's agent with organism:write accepts a named invitation
 *     for them, and the owner's feed names it (security review, item E2.7).
 *   2026-12-23 — revokeDepartedMemberAccess tells the managers of a workspace whose workflow the departing member
 *     published that it has stopped (workflow/team-holder.ts; security review portion 40, F-37fd79ebfb).
 *   2026-12-23 — The sender's notice of a named accept is invitation/sender-notice.ts's.
 *   2026-12-22 — Security review portion 37. The named accept and the direct add seat the person through
 *     organism/join-by-invitation.ts, which refuses a blocked person and an invitation whose sender may no longer
 *     invite (F-7e7ef5d457); an accept, a withdrawal, a decline and an edit of one named invitation run
 *     one at a time, so a withdrawn one is not accepted (F-9ff56a7b23). The write of an emailed one's
 *     cancel is withdrawInvitation (invitation/use.ts), which a contact invitation's cancel uses too. An edit makes the editor the
 *     sender (updateEmailInvitation, updateNameInvitation). A named invitation and a direct add count
 *     against the account's invitation allowance (F-cd8bb6df68), and an inviter the person has blocked
 *     sends them no notice (F-edc6abb451). applyInvitationWorkspaceGrants and findWorkspaceEntry moved
 *     to invitation/grants.ts and are exported from here as before.
 *   2026-12-15 — createEmailInvitation, its types and inviteEmailLocale moved to invitation/email.ts
 *     (pure extraction), where its preview was added.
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
 *     services/record/pending-invitation.ts, which also matches a legacy row keyed by the full GHII. Such a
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
import { createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../storage/interface.js';
import type { InvitationRecord, InvitationWorkspaceGrant } from '../storage/repositories/invitation.repository.js';
import { notify } from './notify.js';
import { accountsNow } from './account/late-write.js';
import { emitChange } from './event-bus.js';
import { organismLink } from './notifications/links.js';
import { revokeWorkspaceRole } from './place/roles.js';
import { findPendingInvitation, membershipOwner } from './record/pending-invitation.js';
import { isOrganismOwner } from './place/owners.js';
import { inMemberListOrder } from './organism-record/member-list-lock.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { workspaceRegistrations } from './place/meta-read.js';
import { findMemberAccount } from './member-account/lookup.js';
import { takeInviteNameOnNode } from './account/limits.js';
import { blockedSenderAccount } from './contact-record/same-account.js';
import { findWorkspaceEntry } from './invitation/grants.js';
import { joinByInvitation } from './organism/join-by-invitation.js';
import { renewedBy, sentByName } from './invitation/standing.js';
import { tellInvitationSender } from './invitation/sender-notice.js';
import { withdrawInvitation } from './invitation/use.js';
import { tellHolderLeft } from './workflow/team-holder.js';
import { withdrawDepartedApprovals } from './team/departed-approvals.js';
import type { CallerContext } from './caller-context.js';
import { ownerActRefusal } from './permission/acts-for-owner.js';
import { recordAgentAct } from './agent-record/act-feed.js';
import { readAccountName } from '../utils/login-identifier.js';

export { applyInvitationWorkspaceGrants, findWorkspaceEntry } from './invitation/grants.js';

export const INVITE_DEFAULT_EXPIRY_DAYS = 7;
export const INVITE_MAX_EXPIRY_DAYS = 30;
export const INVITE_MAX_PENDING_PER_ORG = 50; // abuse cap on outstanding email invites per organism
export const INVITE_CODE_QUOTA_PER_MEMBER = 3; // per-inviter cap on provisioned-code keys; org creators/admins are exempt (unlimited)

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
  const { name, remoteNode } = readAccountName(raw, nodeId);
  return remoteNode ? null : name;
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

/* ══ EMAIL invitations ══
 * createEmailInvitation, its preview and inviteEmailLocale moved to invitation/email.ts on
 * 2026-12-15, when the preview would have taken this file past 800 lines. */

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

/**
 * The inverse of applyInvitationWorkspaceGrants (invitation/grants.ts): strip an organism's access from someone whose
 * membership has just ended, whether they left, were removed, or were banned.
 *
 * Deleting the membership row and pruning members[]/admins[] was never the whole of it, because two
 * things outlive that row and both of them ARE access:
 *
 *   1. `organism.agentGaiis`. Every membership gate in the organism code treats a GAII listed there as
 *      a member in its own right (services/workspace/operations/gate.ts memberRole, the nine workspace read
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
  // Off the list as it is stored now, never the list `organism` was read with: that dropped an agent
  // another member had attached meanwhile, and left one the leaver had attached meanwhile.
  const detachedAgents = (await storage.changeOrganismAgents(organism.id, { removeOfOwner: departing }))?.removed ?? [];

  // Which consent list to look in is decided by who CREATED each workspace, and the registry is what
  // says so — one registry record per creator, each listing the workspaces they made. revokeWorkspaceRole
  // is the same call the deny and revoke routes make, so what counts as a workspace-role grant stays
  // defined in exactly one place (services/place/roles.ts).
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
  // What their agents asked to send or pay waits for nobody here any more, and is not the members' to read.
  await withdrawDepartedApprovals(storage, organism.id, departing);
  // A workspace workflow this member published starts no run any more: its workspace's managers are told.
  // Best effort, because the member has left already and a notice that failed changes nothing of that.
  try {
    await tellHolderLeft({ storage, config }, organism.id, departing);
  } catch (err) {
    logger.warn('organism leave: the managers were not told of the workflows the member published', { organism: organism.id, error: String(err) });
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
    // account here (services/federation-accounts/account.ts). One who never signed in here has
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
  /** 'exempt' for the operator's install set, which names its own people (as CreateEmailInvitationInput). */
  sendLimit?: 'exempt';
}

const personGhii = (name: string, nodeId: string): string => (name.includes('@') ? name : `${name}@${nodeId}`);

/**
 * One turn of the account's allowance for people invited by name or added directly, for the account and
 * all its agents together. Its own count, wider than the emailed one: no mail goes out, and a whole team
 * is added at once. A named invitation and a direct add each put a notice into
 * another person's feed, and were counted nowhere (security review portion 37, F-cd8bb6df68). Taken after
 * every check that refuses, just before the write.
 */
async function takeInvitationTurn(config: AimeatConfig, input: NameInviteInput): Promise<void> {
  if (input.sendLimit === 'exempt') return;
  const turn = await takeInviteNameOnNode(personGhii(input.inviterGhii, config.nodeId));
  if (!turn.ok) throw new InvitationError(429, turn.code, turn.message);
}

/** Create a name invitation carrying role + workspace grants. Throws InvitationError. */
export async function createNameInvitation(
  storage: Storage, config: AimeatConfig, input: NameInviteInput,
): Promise<OrganismMembershipRecord> {
  const { invitee, existing } = await resolveInvitee(storage, config, input.organism.id, input.inviteeRaw);
  if (existing && existing.status === 'invited') throw new InvitationError(409, 'ALREADY_INVITED', 'That owner already has a pending invitation');
  const accounts = await accountsNow(storage, null, [invitee]);
  const role = normalizeOrgRole(input.role);
  const grants = normalizeWorkspaceGrants(input.workspaces);
  await assertWorkspacesExist(storage, input.organism.id, grants);
  await takeInvitationTurn(config, input);

  // The write decides on the row as it is now: two invitations of one person at once made two rows
  // on a store without the unique key, and a server error on one with it.
  const membership = await inMemberListOrder(storage, config, input.organism.id, async () => {
    const { existing: row } = await resolveInvitee(storage, config, input.organism.id, invitee);
    if (row?.status === 'invited') throw new InvitationError(409, 'ALREADY_INVITED', 'That owner already has a pending invitation');
    return accounts.write(() => storage.createMembership({
      id: uuidv4(), organismId: input.organism.id, ghii: invitee,
      role, status: 'invited', invitedBy: input.inviterGhii, joinedAt: new Date().toISOString(),
      invitedWorkspaces: grants.length ? grants : undefined,
    }));
  });
  emitChange('organisms');
  // A person who has blocked the inviter gets no notice from them; the inviter's answer is the same,
  // because a refusal would tell them of the block (security review portion 37, F-edc6abb451). The
  // invitation stands in the person's own list, where they may accept or decline it.
  if (await blockedSenderAccount(storage, `${invitee}@${config.nodeId}`, personGhii(input.inviterGhii, config.nodeId))) return membership;
  await notify(storage, `${invitee}@${config.nodeId}`, {
    type: 'organism_invitation', wordsBy: input.inviterGhii,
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
  return membership;
}

/** Edit a PENDING name invitation's role and/or workspace grants (rights stay editable before the
 *  invitee accepts — product decision 2026-07-16). `editorGhii`, the creator or admin who edits, becomes
 *  its sender: they decided what it gives, so it stands on their right from now on, also when the first
 *  sender may no longer invite (invitation/standing.ts). Throws InvitationError. */
export async function updateNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; editorGhii?: string; inviteeRaw: string; role?: unknown; workspaces?: unknown },
): Promise<OrganismMembershipRecord> {
  const updates: Partial<OrganismMembershipRecord> = {};
  if (input.role !== undefined) updates.role = normalizeOrgRole(input.role);
  const grants = input.workspaces !== undefined ? normalizeWorkspaceGrants(input.workspaces) : null;
  if (grants) updates.invitedWorkspaces = grants;
  const invitee = normalizeInviteeName(input.inviteeRaw, config.nodeId);
  // In the member-list order, on the row as it is now: an edit that landed after the accept changed
  // the role on the membership and not on the organism's lists.
  const out = await inMemberListOrder(storage, config, input.organism.id, async () => {
    const membership = invitee ? await findPendingInvitation(storage, input.organism.id, invitee) : null;
    if (!membership) throw new InvitationError(404, 'NO_INVITATION', 'No pending invitation for that owner');
    if (grants) await assertWorkspacesExist(storage, input.organism.id, grants);
    if (input.editorGhii) Object.assign(updates, { invitedBy: input.editorGhii, joinedAt: new Date().toISOString() });
    return (await storage.updateMembership(membership.id, updates)) ?? { ...membership, ...updates };
  });
  emitChange('organisms');
  return out;
}

/**
 * Edit a PENDING email invitation's role and/or workspace grants. The caller has authorized the editor
 * and each grant. The editor becomes its sender, as on updateNameInvitation. Throws InvitationError when
 * the invitation is missing, is a provisioned-code key (its grants were applied when it was made), or is
 * used, cancelled or being accepted at this moment.
 */
export async function updateEmailInvitation(
  storage: Storage,
  input: { organismId: string; invitationId: string; editorGhii: string; orgRole?: unknown; workspaces?: InvitationWorkspaceGrant[] },
): Promise<InvitationRecord> {
  const inv = await storage.getInvitation(input.invitationId);
  if (!inv || inv.organismId !== input.organismId || inv.type === 'code') {
    throw new InvitationError(404, 'NOT_FOUND', 'Invitation not found');
  }
  const updated = inv.status === 'pending' ? await storage.updateInvitationIf(inv.id, { status: 'pending' }, {
    ...(input.orgRole !== undefined ? { orgRole: normalizeOrgRole(input.orgRole) } : {}),
    ...(input.workspaces ? { workspaces: input.workspaces } : {}),
    ...renewedBy(input.editorGhii, inv),
  }) : null;
  if (!updated) throw new InvitationError(409, 'INVALID_STATE', `Invitation is already ${inv.status === 'pending' ? 'accepted or cancelled' : inv.status}`);
  emitChange('organisms');
  return updated;
}

/** Cancel a PENDING name invitation (creator/admin). Throws InvitationError when none exists. */
export async function cancelNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; cancellerGhii: string; inviteeRaw: string },
): Promise<void> {
  const invitee = normalizeInviteeName(input.inviteeRaw, config.nodeId);
  // Found and deleted in the member-list order, which the accept takes too: found before it, a
  // withdrawal deleted the membership the person had just accepted, and answered that the invitation
  // was withdrawn while the name stayed on the member list (security review portion 37, F-9ff56a7b23).
  const membership = await inMemberListOrder(storage, config, input.organism.id, async () => {
    const row = invitee ? await findPendingInvitation(storage, input.organism.id, invitee) : null;
    if (!row) throw new InvitationError(404, 'NO_INVITATION', 'No pending invitation for that owner');
    await storage.deleteMembership(row.id);
    return row;
  });
  emitChange('organisms');
  // The row may store the bare name or the full GHII; the person is the same either way.
  const target = `${membershipOwner(membership.ghii)}@${config.nodeId}`;
  // No notice from an account the person has blocked, as when the invitation was sent.
  // The withdrawal is done by now, so a failed read of the block sends the notice and is no error.
  const blocked = await blockedSenderAccount(storage, target, personGhii(input.cancellerGhii, config.nodeId)).catch((err: unknown) => {
    logger.warn('invitation withdrawal: the block could not be read, so the notice is sent', { error: String(err) });
    return false;
  });
  if (blocked) return;
  await notify(storage, target, {
    type: 'organism_invitation_cancelled', wordsBy: input.cancellerGhii,
    title: `Your invitation to "${input.organism.name}" was withdrawn`,
    link: '/v1/profile#organisms',
    i18n: { key: 'organism_invitation_cancelled', orgVars: { org: input.organism.id } },
  });
  emitChange('notifications', target);
}

/**
 * A caller accepts the invitation of its own account: POST /v1/organisms/:id/invitations/accept and
 * aimeat_organism_invitation_respond. The person does, and so does their agent holding
 * organism:write, at once and in the person's name: the PERSON becomes the member, and the agent
 * gets nothing of its own beside what the owner's membership opens. This replaces the rule of
 * 2026-10-15 for the owner's agents (Jouni, 2026-12-25). An app, an outside app and an agent an
 * operator service made are refused ACCESS_DENIED. The emailed link (routes/invite-accept.ts) stays
 * the person's: the link proves who reads the address it was sent to.
 *
 * The refusal is an InvitationError, and everything else is acceptNameInvitation's.
 */
export async function acceptNameInvitationAs(
  storage: Storage, config: AimeatConfig, caller: CallerContext,
  input: { organism: OrganismRecord; membership: OrganismMembershipRecord },
): Promise<{ role: string; workspaces: string[] }> {
  const refused = await ownerActRefusal({ storage, config }, caller, ['organism:write'], { what: 'Accepting an invitation to a shared space', code: 'ACCESS_DENIED' });
  if (refused) throw new InvitationError(refused.status, refused.code, refused.message);
  const out = await acceptNameInvitation(storage, config, { ...input, acceptedBy: caller.principal });
  await recordAgentAct({ storage, config }, caller, {
    act: 'organism_joined', what: input.organism.name, link: organismLink(input.organism.id), subject: input.organism.id,
  });
  return out;
}

/**
 * The invitee accepts. The seat, the role on both places it stands, the invite-time workspaces, the
 * join request the person had open and a team lead's ownership are joinByInvitation's, the ONE way an
 * invitation of either kind becomes a membership; this tells the inviter. It reads the invitation
 * again under the member-list lock: withdrawn meanwhile it is gone, renewed meanwhile it gives what it
 * says now. Shared by REST and MCP. Returns the role the person holds and the granted workspace ids.
 * Throws InvitationError when nothing waits, or when its sender may not give it now
 * (invitation/standing.ts): the invitation then stays as it is.
 */
export async function acceptNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organism: OrganismRecord; membership: OrganismMembershipRecord; acceptedBy?: string },
): Promise<{ role: string; workspaces: string[] }> {
  const { organism } = input;
  const invitee = input.membership.ghii;
  const joined = await joinByInvitation(storage, config, {
    organism, member: invitee, role: 'member', workspaces: [], onlyInvited: true,
    by: { owner: invitee, principal: input.acceptedBy ?? personGhii(invitee, config.nodeId) },
  });
  if (!joined.ok) throw new InvitationError(joined.status, joined.code, joined.message);
  const { membership } = joined;
  await tellInvitationSender(storage, config.nodeId, sentByName(membership), {
    type: 'organism_invitation_accepted',
    title: `${invitee} accepted your invitation to "${organism.name}"`,
    link: organismLink(organism.id),
    i18n: { key: 'organism_invitation_accepted', vars: { who: invitee }, orgVars: { org: organism.id } },
  });
  emitChange('organisms');
  return { role: membership.role, workspaces: joined.workspaces };
}

/**
 * The invitee declines: the membership row that WAS the invitation goes away. Throws InvitationError
 * when there is nothing pending. A roster still showing someone who declined is not a stale list, it
 * is a wrong answer about who has access, so this emits `organisms` like the accept path does.
 */
export async function declineNameInvitation(
  storage: Storage, config: AimeatConfig,
  input: { organismId: string; inviteeOwner: string },
): Promise<void> {
  // Under the lock the accept takes: a decline read before an accept deleted the new membership.
  await inMemberListOrder(storage, config, input.organismId, async () => {
    const membership = await storage.getMembership(input.organismId, input.inviteeOwner);
    if (!membership || membership.status !== 'invited') {
      throw new InvitationError(404, 'NO_INVITATION', 'You have no pending invitation to this organism');
    }
    await storage.deleteMembership(membership.id);
  });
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
  // The conditional write that decides between this and an accept at the same moment (F-9ff56a7b23).
  const updated = await withdrawInvitation(storage, inv.id);
  if (!updated) {
    const now = await storage.getInvitation(inv.id);
    throw new InvitationError(409, 'INVALID_STATE', `Invitation is already ${now?.status ?? 'removed'}`);
  }
  emitChange('organisms');
  return updated;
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
  const { invitee } = await resolveInvitee(storage, config, input.organism.id, input.inviteeRaw);
  const role = normalizeOrgRole(input.role);
  const grants = normalizeWorkspaceGrants(input.workspaces);
  await assertWorkspacesExist(storage, input.organism.id, grants);
  await takeInvitationTurn(config, input);

  // The admin decides the role and the workspaces here, in place of what an open invitation gave. The
  // seat notes that the person was not asked; an install set's own people carry no such note.
  const joined = await joinByInvitation(storage, config, {
    organism: input.organism, member: invitee, role, invitedBy: input.inviterGhii, workspaces: grants, replacesInvitation: true,
    addedDirectly: input.sendLimit !== 'exempt',
    by: { owner: input.inviterGhii, principal: personGhii(input.inviterGhii, config.nodeId) },
  });
  if (!joined.ok) {
    if (joined.code === 'BANNED') throw new InvitationError(409, 'BANNED', 'That owner is blocked — lift the block before inviting');
    throw new InvitationError(joined.status, joined.code, joined.message);
  }
  const { membership, workspaces: grantedWorkspaces } = joined;
  await notify(storage, `${invitee}@${config.nodeId}`, {
    type: 'organism_member_added', wordsBy: input.inviterGhii,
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
 * is read only for an active member of the organism (services/place/access.ts, gate 1), so a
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
