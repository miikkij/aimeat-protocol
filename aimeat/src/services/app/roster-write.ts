/**
 * @file src/services/app/roster-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The member-roster writes that give or take access: setting the carry plan, approving
 *   somebody (or inviting them by email), and removing a member. Each one holds the who-may test,
 *   the validation, the refusals, the grant sync, the notification and the audit row its REST route
 *   held, and answers an AppOpOutcome. The routes (routes/app-members.ts) and the aimeat_app_manage
 *   MCP tool (mcp/app-manage.ts) both call these.
 * @structure setCarryPlan · setMember · removeRosterMember
 * @usage const out = await setMember(storage, config, caller, { owner, filename }, req.body);
 * @version-history
 *   2026-12-25 — appDeepLink is imported from ./deep-link.ts, where it moved; no change in behaviour.
 *   2026-12-25 — An approval and a removal that name a person of another node by their home GHII reach
 *     their member account here when they have one (rosterAccountOf; security review portion 55).
 *   2026-12-24 — An invitation by email is refused while the usage watch blocks the account's mail sending,
 *     for a person in their own session too (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-23 — A removal leaves an invitation that somebody pays for at that moment (security review portion 43).
 *   2026-12-17 — A removal ends the membership through member-end.ts endMembership, the one end the
 *     sweep and the refund call too, and cancels the app's open invitation to the removed account's
 *     verified address (remark 10). The carry plan is checked and written on one read of it, on that
 *     read's version, so a save made meanwhile is not written over (remark 8; security review portion 24).
 *   2026-12-15 — inviteEmailLocale is imported from invitation/email.ts, where it moved.
 *   v1.3.0 — 2026-11-27 — The carry plan takes `sale`, the roles the owner sells (member-sale-rules.ts
 *     checks it; the app's own token may not change it), and keeps the stored one when the request
 *     leaves it out. An invitation by email carries the term (`days`, `expiresAt`) to the membership it
 *     becomes; it was lost (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   v1.2.0 — 2026-11-05 — An invitation an agent or an app sends by email counts against the account's
 *     emailed-invitation allowance (account-limits.ts takeInviteEmailOnNode) before anything is written,
 *     as the organism invitation does; 429 RATE_LIMITED past it (codebase analysis 2026-11-03,
 *     decision 14a of 2026-11-05).
 *   v1.1.0 — 2026-11-01 — POST .../members takes `party`: an outside party of the app's owner joins the
 *     roster with a role and no grant (services/app-parties/owner.ts); removing one sends no notice (plan D4.1).
 *   v1.0.0 — 2026-10-05 — Moved out of the handlers of routes/app-members.ts by extraction;
 *     aimeat_app_manage calls the service in place of the route over loopback HTTP (secaudit 2026-10, M6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isOwnerInPerson } from '../../utils/gaii.js';
import { getMember, getMemberRow, accountOf, putCarryPlan, readCarryPlanVersion, normalizeAccess, normalizeSale, type AppCarryPlan } from '../app-members/members.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { saleRequestError, saleConflict } from './internal/member-sale-rules.js';
import { cancelSubscription } from '../../commerce/subscriptions.js';
import { membershipExt } from '../../commerce/membership-sale.js';
import { tokenOfThisApp } from '../app-record/record-keys.js';
import { appDeepLink } from '../app-record/deep-link.js';
import { approveMember, memberAddress, appStem } from './member-approve.js';
import { ROLE_RE, RESERVED_ROLES, roleShapeError, isManagerRole, sameSet } from '../app-rights/member-rules.js';
import { displayNamesOf } from './member-roster.js';
import { sendMemberNotice, noticeLang } from './member-notices.js';
import { listInvites, removeInvite, sendAppInvite, inviteView, MAX_OPEN_INVITES_PER_APP, INVITE_DAYS } from './member-invites.js';
import { endMembership } from './member-end.js';
import { resolveContactEmail, ContactsError } from '../contact/contacts.js';
import { inviteEmailHash, InvitationError } from '../invitations.js';
import { inviteEmailLocale } from '../invitation/email.js';
import { displayPrefsFor } from '../display-prefs.js';
import { resolveAppUrls } from '../app-address/urls.js';
import { rosterContext, rosterBucketOf, rosterAudit, type MembersCtx, type RosterCaller } from '../app-rights/roster-context.js';
import { MANAGER_ROLE_MSG, type AppRef } from './roster-ops.js';
import { done, refuse, type AppOpOutcome } from '../app-record/op-outcome.js';
import { setPartyMember } from '../app-parties/owner.js';
import { findMemberAccount } from '../member-account/lookup.js';
import { mailHeld, mailRefusalStatus, takeInviteEmailOnNode } from '../account/limits.js';
import { nodeContext } from '../node/context.js';
import type { AccountTurnTaken } from '../mail-gate.js';

const forbidden = (message: string) => refuse(403, 'FORBIDDEN', message);
const bad = (message: string, code = 'INVALID_INPUT') => refuse(400, code, message);

/**
 * The roster account of the person `principal` names. A person of another node who has a member
 * account here signs in as that account, so a row under their home GHII would never be theirs; the
 * organism invitation resolves the name the same way (services/invitations.ts). One without a member
 * account is a visitor and keeps the home GHII, which is what their session carries.
 */
async function rosterAccountOf(storage: Storage, principal: string): Promise<string> {
  const account = accountOf(principal);
  if (!account.includes('@') || account.startsWith('party:')) return account;
  const member = await findMemberAccount(storage, account);
  return member ? accountOf(member.ownerName) : account;
}

/**
 * PUT .../members/plan: what each role is CARRIED on. Owner only.
 * Declared once, applied on every approval after it. An approval that set a role and carried
 * nothing was the gap that made the panel's "approved" and the member's invoice disagree.
 *
 * The app's own token may set the plan (the kit's plan tab saves through it), but never ADD an
 * offering to a role: that gives away free access to what the owner sells, which an approval by
 * the same token may not do either. It may keep or drop the offerings a role already carries.
 */
export async function setCarryPlan(
  storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRef, body: unknown,
): Promise<AppOpOutcome> {
  // Every check and the write are made on one read of the plan, and the write holds only while the
  // plan is still that version; another save in between makes this one decide again on what it wrote
  // (security review portion 24, remark 8).
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const out = await saveCarryPlanOnce(storage, config, caller, ref, body);
    if (out) return out;
  }
  return refuse(409, 'CONFLICT', 'The plan changed under every attempt to save it. Read it again and save once more.');
}

/** One attempt of setCarryPlan: its answer, or null when another save of the plan came first. */
async function saveCarryPlanOnce(
  storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRef, body: unknown,
): Promise<AppOpOutcome | null> {
  const ctx = await rosterContext(storage, config, caller, ref.owner, ref.filename);
  if (!ctx.ok) return ctx;
  if (!ctx.isOwner) return forbidden('Only the app owner sets its carry plan');
  const { plan: stored, version } = await readCarryPlanVersion(storage, ctx.appId);
  const c = { ...ctx, plan: stored };
  const b = (body ?? {}) as {
    roles?: Record<string, unknown>; rosterVisibility?: string; access?: string;
    seats?: Record<string, unknown>; terms?: Record<string, unknown>; manageRoles?: unknown; sale?: unknown;
  };
  const ACCESS = ['members-free', 'free', 'members-only', 'open'];
  if (b.access !== undefined && !ACCESS.includes(String(b.access))) {
    return bad('access must be "members-free" (default: a member pays nothing, everybody else pays), '
      + '"free" (nobody pays at all) or "members-only" (nobody but a member gets in, even holding '
      + 'money, refused before any settlement). "open" is accepted as the old name for members-free.');
  }
  if (b.rosterVisibility !== undefined && b.rosterVisibility !== 'owner' && b.rosterVisibility !== 'members') {
    return bad('rosterVisibility must be "owner" (default) or "members".');
  }
  if (!b.roles || typeof b.roles !== 'object' || Array.isArray(b.roles)) {
    return bad('roles is required: an object of role name to the offering ids that role is carried on.');
  }
  const roles: Record<string, string[]> = {};
  for (const [role, ids] of Object.entries(b.roles)) {
    if (!Array.isArray(ids)) return bad(`roles.${role} must be an array of offering ids.`);
    roles[role] = ids.filter((x): x is string => typeof x === 'string');
  }
  if (tokenOfThisApp(caller, c.appId)) {
    const added = Object.entries(roles).flatMap(([role, ids]) => ids.filter(id => !(c.plan?.roles[role] ?? []).includes(id)));
    if (added.length) {
      return forbidden(`The app's own token may keep or drop the offerings a role is carried on, not add one (${added.slice(0, 5).join(', ')}): `
        + 'carrying an offering gives away free access to it. Add it from the owner\'s own session, or an agent of theirs holding commerce:sell.');
    }
    // Who pays and who manages are the owner's to change. `access: "free"` makes every call of the
    // owner's paid service free before any settlement (extension-access/paywall.ts), which is more than an
    // added offering gives away; manageRoles hands out the roster (secaudit 2026-10, APP-1).
    const changed = [
      b.access !== undefined && normalizeAccess(String(b.access)) !== (c.plan?.access ?? 'members-free') ? 'access' : null,
      b.manageRoles !== undefined && !sameSet(b.manageRoles as unknown[], c.plan?.manageRoles ?? []) ? 'manageRoles' : null,
      b.rosterVisibility !== undefined && b.rosterVisibility !== (c.plan?.rosterVisibility ?? 'owner') ? 'rosterVisibility' : null,
      // What a role costs is the owner's to set, like who pays (commerce/membership-sale.ts).
      b.sale !== undefined && JSON.stringify(normalizeSale(b.sale)) !== JSON.stringify(c.plan?.sale ?? {}) ? 'sale' : null,
    ].filter((x): x is string => !!x);
    if (changed.length) {
      return forbidden(`The app's own token may not change ${changed.join(', ')}: who pays and who manages the roster are the owner's to decide. `
        + 'Change it from the owner\'s own session, or an agent of theirs holding commerce:sell.');
    }
  }
  const seats: Record<string, number> = {};
  for (const [role, v] of Object.entries(b.seats || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return bad(`seats.${role} must be a non-negative number of seats.`);
    seats[role] = v;
  }
  const terms: Record<string, { days?: number; renewal?: 'manual' | 'self-serve' | 'none' }> = {};
  for (const [role, v] of Object.entries(b.terms || {})) {
    const t = v as { days?: unknown; renewal?: unknown };
    if (!t || typeof t !== 'object') return bad(`terms.${role} must be an object: { days, renewal }.`);
    if (t.days !== undefined && (typeof t.days !== 'number' || t.days <= 0)) {
      return bad(`terms.${role}.days must be a positive number of days, or absent for a membership that does not lapse.`);
    }
    if (t.renewal !== undefined && !['manual', 'self-serve', 'none'].includes(String(t.renewal))) {
      return bad(`terms.${role}.renewal must be "manual", "self-serve" or "none". Nothing here charges anybody; it says what is MEANT to happen when the term ends.`);
    }
    terms[role] = {
      ...(t.days !== undefined ? { days: t.days as number } : {}),
      ...(t.renewal !== undefined ? { renewal: t.renewal as 'manual' | 'self-serve' | 'none' } : {}),
    };
  }
  // The roles whose holders manage the roster. Validated like a role an approval names, because a
  // member is approved INTO one of them.
  if (b.manageRoles !== undefined && (!Array.isArray(b.manageRoles)
    || b.manageRoles.some(r => typeof r !== 'string' || !ROLE_RE.test(r) || RESERVED_ROLES.has(r.toLowerCase())))) {
    return bad('manageRoles must be a list of role names. Each starts with a letter and holds only letters, digits, ".", "_" or "-", '
      + 'at most 40 characters; "owner" is not a role.');
  }
  // The roles for sale. Absent keeps what the plan sells, so a save from an older panel does not take
  // the prices away.
  const sale = b.sale === undefined ? (c.plan?.sale ?? {}) : normalizeSale(b.sale);
  const saleError = saleRequestError(b.sale) ?? await saleConflict(storage, c.appId, sale, terms);
  if (saleError) return bad(saleError.message, saleError.code);
  const plan = await putCarryPlan(storage, {
    appId: c.appId, roles, seats, terms, setBy: c.callerAccount, sale,
    access: b.access as AppCarryPlan['access'] | 'open' | undefined,
    rosterVisibility: b.rosterVisibility === 'members' ? 'members' : 'owner',
    manageRoles: (b.manageRoles as string[] | undefined) ?? c.plan?.manageRoles ?? [],
  }, { basedOn: version });
  if (!plan) return null;
  await rosterAudit(storage, config, c, 'plan.changed', {
    account: null, access: plan.access, rosterVisibility: plan.rosterVisibility, manageRoles: plan.manageRoles.join(',') || null,
  });
  return done({
    plan,
    // Existing members are NOT re-synced here. Changing the plan under people who were approved on
    // the old one would move their access without anybody deciding to; re-approving them applies it.
    note: 'Applies to approvals from now on. Members approved before this keep what they were given until they are approved again.',
  });
}

/**
 * POST .../members with `email` for an address that belongs to no verified account: store an
 * invitation and email it. A person in their own session (the owner or a manager) reaches this after
 * the counted address lookup; an agent or an app (`inPerson` false) takes one emailed invitation from
 * its account's allowance here, before anything is written, when the node sends mail.
 */
async function invite(
  storage: Storage, config: AimeatConfig, c: MembersCtx,
  args: { email: string; role: string; note?: string; lang: string | undefined; inPerson: boolean;
    days?: number; expiresAt?: string | null },
): Promise<AppOpOutcome> {
  const open = await listInvites(storage, c.appId);
  const hash = inviteEmailHash(args.email);
  if (open.length >= MAX_OPEN_INVITES_PER_APP && !open.some(i => i.emailHash === hash)) {
    return refuse(429, 'TOO_MANY_INVITES',
      `This app has ${open.length} open invitations, the most one app may hold. Cancel some, or wait for them to expire after ${INVITE_DAYS} days.`);
  }
  // The mail is counted as every other emailed invitation is (services/invitations.ts): per account,
  // the owner and every agent and app acting for them together. No mail, nothing to count.
  let turn: AccountTurnTaken | undefined;
  const held = nodeContext().email?.enabled ? mailHeld(c.callerGaii) : null;
  if (held) return refuse(mailRefusalStatus(held), held.code, held.message);
  if (!args.inPerson && nodeContext().email?.enabled) {
    const taken = await takeInviteEmailOnNode(c.callerGaii);
    if (!taken.ok) return refuse(mailRefusalStatus(taken), taken.code, taken.message, taken.retryAfterSec === undefined ? undefined : { retry_after_sec: taken.retryAfterSec });
    turn = taken;
  }
  const urls = await resolveAppUrls(config, storage, [{ owner: c.owner, filename: c.filename }]);
  const { invite: inv, emailSent, acceptUrl } = await sendAppInvite(storage, config, {
    appId: c.appId, filename: c.filename, email: args.email, role: args.role, note: args.note, invitedBy: c.callerGaii,
    inviterName: (await displayNamesOf(storage, [c.callerAccount])).get(c.callerAccount) || c.callerAccount,
    appUrl: Object.values(urls)[0] ?? `${config.baseUrl}${appDeepLink(c.appId)}`, lang: noticeLang(args.lang), turn,
    term: { ...(args.days !== undefined ? { days: args.days } : {}), ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}) },
  });
  // The address, as the owner's and the managers' invitation list shows it: the history is read
  // by the same people, and an invitation has no account to name.
  await rosterAudit(storage, config, c, 'invite.sent', { account: null, to: args.role, invite: inv.id, email: inv.emailShown, emailSent });
  // The sign-up link goes back to the inviter only when no email left, so they can pass it on.
  // When the email left, the link exists only in the invited person's mailbox.
  return done({ invited: true, invite: inviteView(inv), emailSent, ...(emailSent ? {} : { acceptUrl }) }, 201);
}

/**
 * POST .../members: approve someone, or change their role. Owner and managers.
 * `exchange:grant` at the route and on the MCP action, because approveMember issues the same
 * exchange grants that POST /v1/exchange/grants issues: giving away free access to what the owner
 * sells is the operation, whichever endpoint it is reached through.
 */
export async function setMember(
  storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRef, body: unknown,
): Promise<AppOpOutcome> {
  const c = await rosterContext(storage, config, caller, ref.owner, ref.filename);
  if (!c.ok) return c;
  if (!c.canManage) return forbidden('Only the app owner, or a member who manages its roster, approves its members');
  const b = (body ?? {}) as Record<string, unknown>;
  // An outside party of the app's owner, by its identity (services/app-parties/owner.ts; plan D4.1).
  if (typeof b.party === 'string' && b.party) {
    if (b.account !== undefined || b.email !== undefined) return bad('Give party, account or email, one of them.');
    if (typeof b.role !== 'string' || !b.role.trim()) return bad('party and role are required');
    const out = await setPartyMember({ storage, config }, c, b.party, b.role.trim(), typeof b.note === 'string' ? b.note.slice(0, 400) : undefined);
    if (out.ok) await rosterAudit(storage, config, c, 'member.approved', { account: b.party, to: b.role.trim() });
    return out;
  }
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  let account = typeof b.account === 'string' ? await rosterAccountOf(storage, b.account) : '';
  const role = typeof b.role === 'string' && b.role.trim() ? b.role.trim() : '';
  if (email && account) return bad('Give account or email, not both.');
  if ((!account && !email) || !role) return bad('account (or email) and role are required');
  // Only the owner makes managers: a manager may not approve anybody INTO a managing role.
  if (!c.isOwner && isManagerRole(c.plan, role)) return forbidden(MANAGER_ROLE_MSG);
  const note = typeof b.note === 'string' ? b.note.slice(0, 400) : undefined;
  // The term, read before the email branch: an invitation carries it to the membership it becomes,
  // which lost it when the address had no account yet.
  let expiresAt: string | null | undefined;
  if (b.expiresAt !== undefined) {
    const t = b.expiresAt === null ? null : Date.parse(String(b.expiresAt));
    if (t !== null && !Number.isFinite(t)) {
      return bad('expiresAt must be a date such as 2026-12-31T00:00:00Z, or null for a membership that does not lapse.');
    }
    expiresAt = t === null ? null : new Date(t).toISOString();
  }
  const days = typeof b.days === 'number' && b.days > 0 ? Math.floor(b.days) : undefined;

  // By email: an exact match through the contacts lookup and its per-account limit. An address of
  // a VERIFIED account approves that account; any other address becomes an invitation.
  let found: { account: string; displayName: string | null } | null = null;
  if (email) {
    const shape = roleShapeError(role);
    if (shape) return bad(shape);
    let lang: string | undefined;
    try {
      lang = inviteEmailLocale(b.locale, null, (await displayPrefsFor(storage, c.callerGaii)).locale);
    } catch (e) {
      if (e instanceof InvitationError) return bad(e.message);
      throw e;
    }
    // Whether an address belongs to an account here is the contacts lookup's answer, and that
    // endpoint admits a person's own session or an agent holding messages:read, never an app's token
    // (POST /v1/contacts/resolve). Anybody else asking here (the app's own token, an agent, a
    // manager) gets an invitation whatever the address is, so the answer tells them nothing about
    // who has an account; the account holder accepts it from their mail (secaudit 2026-10, APP-3).
    if (!isOwnerInPerson(caller)) return invite(storage, config, c, { email, role, note, lang, inPerson: false, days, expiresAt });
    let hit: Awaited<ReturnType<typeof resolveContactEmail>>;
    try {
      hit = await resolveContactEmail(storage, c.callerGaii, email);
    } catch (e) {
      if (e instanceof ContactsError) return refuse(e.status, e.code, e.message, e.details);
      throw e;
    }
    const verified = hit.found ? (await storage.getGHII(hit.ghii))?.emailVerifiedAt : null;
    if (!hit.found || !verified) return invite(storage, config, c, { email, role, note, lang, inPerson: true, days, expiresAt });
    account = accountOf(hit.owner);
    found = { account, displayName: hit.display_name };
  }
  if (account === c.owner.toLowerCase()) {
    return bad('The owner already reaches everything; a row for them would only be one more thing to keep in step.', 'MEMBER_IS_OWNER');
  }
  const before = await getMember(storage, c.appId, account);
  // A manager does not change or renew somebody who holds a managing role.
  if (!c.isOwner && before && isManagerRole(c.plan, before.role)) return forbidden(MANAGER_ROLE_MSG);
  // The shape check is skipped for the role the person already holds, so a renewal of a row
  // written before the check existed still goes through.
  const shape = before && before.role === role ? null : roleShapeError(role);
  if (shape) return bad(shape);
  // A name nobody answers to would wait on the roster forever and look, on the owner's panel,
  // exactly like a member. An identity of another node is taken as given: this node cannot look it up.
  if (!found && !account.includes('@') && !(await storage.getGHIIByOwner(account))) {
    return refuse(404, 'NOT_FOUND', `No account named "${account}" on this node.`);
  }
  // Naming offerings gives away free access to what the owner sells, which is the exchange:grant
  // act itself. The app's own token and a manager approve by the declared plan only.
  const namesOfferings = Array.isArray(b.offerings) && c.isOwner && !tokenOfThisApp(caller, c.appId);
  const r = await approveMember(storage, config.nodeId, {
    appId: c.appId, owner: c.owner, filename: c.filename, account, role,
    level: typeof b.level === 'number' ? b.level : undefined, note,
    approvedBy: c.callerAccount, by: c.callerGaii, ownerGhii: await rosterBucketOf(storage, config, c.owner),
    offerings: namesOfferings ? (b.offerings as unknown[]).filter((x): x is string => typeof x === 'string') : undefined,
    days, expiresAt,
    ...(found ? { auditDetail: { via: 'email' } } : {}),
  });
  if (!r.ok) return refuse(r.status, r.code, r.message);
  return done({ member: r.member, created: r.created, access: r.access, ...(found ? { found } : {}) }, r.created ? 201 : 200);
}

/**
 * DELETE .../members/:account: remove a member. Owner and managers.
 * Same word as the approval, and for the same reason: this withdraws the grants, which is what
 * POST /v1/exchange/grants/revoke does and demands `exchange:grant` for.
 */
export async function removeRosterMember(
  storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRef, rawAccount: string,
): Promise<AppOpOutcome> {
  const c = await rosterContext(storage, config, caller, ref.owner, ref.filename);
  if (!c.ok) return c;
  if (!c.canManage) return forbidden('Only the app owner, or a member who manages its roster, removes its members');
  // A row kept under the name as given is removed by it, also when the person got a member account later.
  const given = accountOf(rawAccount);
  const account = await getMemberRow(storage, c.appId, given) ? given : await rosterAccountOf(storage, given);
  if (!c.isOwner && isManagerRole(c.plan, (await getMemberRow(storage, c.appId, account))?.role)) return forbidden(MANAGER_ROLE_MSG);
  // Taking the role away takes the access with it, every grant under the app whatever the row listed
  // (member-end.ts). Leaving the grants behind would mean a removed member keeps calling free and the
  // owner keeps paying for it.
  const ended = await endMembership(storage, config.nodeId, c.appId, account);
  if (!ended) return refuse(404, 'NOT_FOUND', 'No such member');
  const gone = ended.gone;
  // An open invitation addressed to the removed person would make them a member again from its link.
  await cancelInvitesTo(storage, c, account);
  // A membership the person bought stops renewing when the owner removes them: nothing charges a
  // card for a role its holder no longer has (commerce/membership-sale.ts).
  if (gone.paid?.via === 'checkout' && gone.paid.renews) {
    await cancelSubscription(storage, memberAddress(account, config.nodeId), membershipExt(c.appId), gone.role);
  }
  // An outside party has no account to notify (services/app-parties/).
  if (!account.startsWith('party:')) await sendMemberNotice(storage, memberAddress(account, config.nodeId), 'revoked', { app: appStem(c.filename), by: c.callerAccount }, { link: appDeepLink(c.appId) });
  await rosterAudit(storage, config, c, 'member.removed', { account, from: gone.role || null, to: null });
  return done({ removed: true, member: gone });
}

/**
 * Cancel the app's open invitation to the verified address of a removed account, as the account's
 * erasure does (member-erasure.ts). An invitation names an address, so the account's address hash is
 * the one tie. A paid invitation stays (a purchase is no roster act), and a manager leaves an
 * invitation into a managing role, as roster-ops.ts cancelInvite does (security review portion 24,
 * remark 10).
 */
async function cancelInvitesTo(storage: Storage, c: MembersCtx, account: string): Promise<void> {
  if (account.includes('@') || account.startsWith('party:')) return;
  const emailHash = (await storage.getGHIIByOwner(account))?.emailHash;
  if (!emailHash) return;
  await removeInvite(storage, c.appId, emailHash, open => !open.paid && (c.isOwner || !isManagerRole(c.plan, open.role)));
}
