/**
 * @file src/services/app/member-invites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invitations to an app's roster for an email address that has no verified account on
 *   this node yet. The owner (or a member who manages the roster) approves by email; when the address
 *   belongs to nobody here, POST /v1/apps/:owner/:filename/members stores one of these and emails the
 *   address. When a person later verifies that address (signup, the verify-email code, recovery, or
 *   an account provisioned with a proven address), every open invitation for it becomes a membership
 *   through the same approval the route runs (services/app/member-approve.ts).
 *
 *   STORAGE. One private record per app and address, under the platform namespace
 *   `app-member-invite`, key `appmeminv.<app segment>.<sha256 of the lowercased address>`, the same
 *   hash the node keeps for a verified address (inviteEmailHash), so the verify step finds the
 *   invitations by the hash it already holds. The address itself is kept as the inviter typed it
 *   (`emailShown`) for the owner's and the managers' list, and is never shown to anybody else.
 *
 *   COST. Applying invitations reads the namespace once per verified address. The namespace holds
 *   at most MAX_OPEN_INVITES_PER_APP open invitations per app, each lives 7 days, and an expired
 *   one met on that read is deleted, so the read does not grow with the age of the node.
 *
 *   THE LINK. Each invitation also holds a sign-up link (services/app/invite-link.ts): the email
 *   opens the invitation page with the address filled in, and the account made there is a member at
 *   once. Sending again replaces the link; cancelling stops it.
 * @structure NS_INVITE · inviteKey · AppMemberInvite · INVITE_DAYS · MAX_OPEN_INVITES_PER_APP ·
 *   listInvites · findInvite · putInvite · removeInvite · sendAppInvite · inviteView ·
 *   applyAppInvitesForVerifiedEmail
 * @usage await applyAppInvitesForVerifiedEmail(storage, config.nodeId, emailHash, ghii);
 * @version-history
 *   v1.7.0 — 2026-12-22 — The sender's account is asked too, by the one rule of invitation/standing.ts
 *     (appInviterStanding): gone, or the name registered again since, deletes the invitation; deactivated,
 *     it waits (security review portion 37, coherence C1).
 *   v1.6.0 — 2026-12-17 — An invitation is applied only while its sender may still give its role: the
 *     app's owner, or a member whose live role manages the roster; one whose sender lost that role is
 *     deleted (security review portion 24, F-a55cc6ddbc).
 *   v1.5.0 — 2026-11-27 — An invitation carries the term the inviter gave (`term`: days or an end date)
 *     to the membership it becomes; it was lost. A paid invitation (`paid`, from a membership bought
 *     without an account or sold on the owner's own Stripe) becomes a membership to the paid end and
 *     starts its renewal through setPaidMembershipStarter (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   v1.4.0 — 2026-11-05 — sendAppInvite takes `turn`: the emailed-invitation turn the caller took for
 *     an agent or an app, which the mail carries as its count (codebase analysis 2026-11-03,
 *     decision 14a of 2026-11-05).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.3.1 — 2026-11-04 — The invitation mail goes through mail-gate.ts sendMail as a third-party mail
 *     (codebase analysis 2026-11-03, item B3).
 *   v1.3.0 — 2026-10-18 — putInvite writes on the record's version (app-members.ts updateAppRecord).
 *   v1.2.0 — 2026-10-05 — applyAppInvitesForVerifiedEmail takes `only`: the one app whose invitation
 *     link a new account accepted, before its address is verified (secaudit 2026-10, APP-2).
 *   v1.1.0 — 2026-10-01 — The invitation carries a sign-up link and lives 7 days (was 30); a cancel
 *     stops the link too. sendAppInvite takes the config and answers the link.
 *   v1.0.0 — 2026-10-01 — Initial (IAM round 2, A2).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { listAppRecords, readAppRecord } from './record-keys.js';
import { slugOf, sameApp, accountOf, updateAppRecord, getCarryPlan, getMember, type MemberPaid } from './members.js';
import { canManageRoster, isManagerRole } from './member-rules.js';
import { approveMember, appStem } from './member-approve.js';
import { appMemberInviteEmail, type NoticeLang } from './member-notices.js';
import { inviteEmailHash } from '../invitations.js';
import { inviterStanding, type InviterStanding } from '../invitation/standing.js';
import { nodeContext } from '../node/context.js';
import { sendMail, type AccountTurnTaken } from '../mail-gate.js';
import { mintAppInviteLink, cancelAppInviteLinks } from './invite-link.js';
import type { AimeatConfig } from '../../config.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

/** Platform-owned and private, like the roster. Never an `ext:` namespace. */
export const NS_INVITE = 'app-member-invite';
export const INVITE_PREFIX = 'appmeminv.';
/** How long an invitation and its sign-up link stay open. The developer's choice of 2026-10-01: a
 *  week is enough, and an inviter whose invitation lapsed sends it again. */
export const INVITE_DAYS = 7;
/** How many open invitations one app may hold, so the roster cannot be used to mail a list. */
export const MAX_OPEN_INVITES_PER_APP = 200;

export const inviteKey = (appId: string, emailHash: string) => `${INVITE_PREFIX}${slugOf(appId)}.${emailHash}`;

/** One open invitation of one address to one app. */
export interface AppMemberInvite {
  id: string;
  appId: string;
  /** sha256 of the lowercased, trimmed address (inviteEmailHash). */
  emailHash: string;
  /** The address as the inviter typed it. Shown to the owner and the managers only. */
  emailShown: string;
  role: string;
  note: string;
  /** The principal that sent it (a GHII or an agent's GAII). */
  invitedBy: string;
  at: string;
  expiresAt: string;
  /** The membership's term, as the inviter gave it: days from the acceptance, or an end date (null: no end). */
  term?: { days?: number; expiresAt?: string | null };
  /**
   * The invitation was paid for (commerce/membership-guest.ts, commerce/membership-stripe.ts): the
   * membership it becomes runs to the paid end, and a kept card renews it. Never set by a roster request.
   */
  paid?: PaidInvite;
}

/** A paid term an invitation carries to the account that accepts it. */
export interface PaidInvite {
  via: 'checkout' | 'stripe';
  until: string;
  renews: boolean;
  amount?: number;
  currency?: string;
  periodDays?: number;
  /** The card kept on the seller's payment provider for the renewals, and the handler that charges it. */
  keptPayment?: { handler: string; customer?: string; payment_method?: string };
  stripeSubscription?: string;
  charges: string[];
  /** The purchase it came from, for the audit row. */
  purchase?: string;
}

/**
 * What runs when a paid invitation became a membership: the subscription that renews it is written
 * for the new account (commerce/membership-sale.ts registers it at boot, so this file imports no
 * commerce code).
 */
type PaidStarter = (storage: Storage, nodeId: string, args: { appId: string; role: string; account: string; paid: PaidInvite }) => Promise<void>;
// process-local: nothing breaks with a second process; every process sets the same starter at boot (server-bootstrap/commerce-rails.ts).
let paidStarter: PaidStarter | null = null;
export function setPaidMembershipStarter(fn: PaidStarter | null): void { paidStarter = fn; }

const isOpen = (inv: AppMemberInvite, now = Date.now()) => Date.parse(inv.expiresAt) > now;

/** The open invitations of one app, newest first. */
export async function listInvites(storage: Storage, appId: string): Promise<AppMemberInvite[]> {
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX, appId);
  return items
    .map(r => r.value as AppMemberInvite)
    .filter(v => v && sameApp(v.appId, appId) && isOpen(v))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** One invitation of the app by its id, open or not, or null. */
export async function findInvite(storage: Storage, appId: string, id: string): Promise<AppMemberInvite | null> {
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX, appId);
  const hit = items.map(r => r.value as AppMemberInvite).find(v => v && sameApp(v.appId, appId) && v.id === id);
  return hit ?? null;
}

/**
 * Store an invitation, or renew the one already open for the same address (new role, note and
 * expiry; the id stays, so a link the inviter kept still names it).
 */
export async function putInvite(
  storage: Storage,
  input: { appId: string; emailHash: string; emailShown: string; role: string; note?: string; invitedBy: string;
    term?: AppMemberInvite['term']; paid?: PaidInvite; validDays?: number },
): Promise<AppMemberInvite> {
  const key = inviteKey(input.appId, input.emailHash);
  // On the record's version: two invitations of one address at the same moment answer one id, the
  // one the stored record keeps and the emailed link names.
  const stored = await updateAppRecord<AppMemberInvite>(storage, NS_INVITE, key, input.appId, (prev) => {
    const now = new Date();
    return {
      id: prev?.id ?? `inv_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      appId: input.appId,
      emailHash: input.emailHash,
      emailShown: input.emailShown.trim().slice(0, 254),
      role: input.role,
      note: (input.note ?? '').slice(0, 400),
      invitedBy: input.invitedBy,
      at: now.toISOString(),
      expiresAt: new Date(now.getTime() + (input.validDays ?? INVITE_DAYS) * 86_400_000).toISOString(),
      ...(input.term && Object.keys(input.term).length ? { term: input.term } : {}),
      // A paid term is not lost when the owner sends the same address an ordinary invitation to the same role.
      ...(input.paid ? { paid: input.paid } : prev?.paid && prev.role === input.role ? { paid: prev.paid } : {}),
    };
  }, { tags: ['app-member'] });
  return stored!;
}

/** Delete the invitation of one address to one app. */
export async function removeInvite(storage: Storage, appId: string, emailHash: string): Promise<void> {
  await readAppRecord(storage, NS_INVITE, inviteKey(appId, emailHash), appId);
  await storage.deleteMemory(NS_INVITE, inviteKey(appId, emailHash));
  // The emailed sign-up link stops with the invitation.
  await cancelAppInviteLinks(storage, appId, emailHash);
}

/**
 * Store the invitation and email the address. The address must already have been looked up and
 * found to belong to no verified account (resolveContactEmail, which also counts the lookup). The
 * email is best-effort: `emailSent` says whether it left, and the invitation is applied on the
 * address's verification either way.
 *
 * @param input.lang the email's language (en, fi or es)
 * @param input.appUrl the address a person opens the app at (routes/apps/helpers.ts resolveAppUrls)
 * @param input.inviterName who invites, as the recipient should read it (their display name)
 * @param input.turn the account's emailed-invitation turn, taken for an agent or an app
 *   (app-roster-write.ts); absent for a person in their own session, counted by the address lookup
 */
export async function sendAppInvite(
  storage: Storage,
  config: AimeatConfig,
  input: {
    appId: string; filename: string; email: string; role: string; note?: string; invitedBy: string;
    inviterName: string; appUrl: string; lang: NoticeLang; turn?: AccountTurnTaken;
    term?: AppMemberInvite['term']; paid?: PaidInvite;
    /** Why a mail no person in their own session sent is not counted (a paid invitation: the payment is the ask). */
    uncounted?: string;
  },
): Promise<{ invite: AppMemberInvite; emailSent: boolean; acceptUrl: string | null }> {
  const invite = await putInvite(storage, {
    appId: input.appId, emailHash: inviteEmailHash(input.email), emailShown: input.email,
    role: input.role, note: input.note, invitedBy: input.invitedBy, term: input.term, paid: input.paid,
    // A paid invitation stays open as long as the period it paid for, at least the usual week.
    ...(input.paid ? { validDays: Math.max(INVITE_DAYS, Math.ceil((Date.parse(input.paid.until) - Date.now()) / 86_400_000)) } : {}),
  });
  // The sign-up link (services/app/invite-link.ts). Without it the email still links to the app and
  // the invitation still applies on a confirmed address, as before the link existed.
  let acceptUrl: string | null = null;
  try {
    acceptUrl = await mintAppInviteLink(storage, config, {
      appId: input.appId, appInviteId: invite.id, app: appStem(input.filename), email: input.email,
      role: input.role, note: input.note, invitedBy: input.invitedBy, appUrl: input.appUrl, expiresAt: invite.expiresAt,
    });
  } catch (err) {
    logger.warn('app-member-invites: the sign-up link was not made, the email links to the app', { error: String(err) });
  }
  let emailSent = false;
  const mail = nodeContext().email;
  if (mail?.enabled) {
    const { subject, html, text } = appMemberInviteEmail(input.lang, {
      inviter: input.inviterName, app: appStem(input.filename), role: input.role, appUrl: input.appUrl, acceptUrl,
      // An ISO date: the address has no account here, so nothing says how its reader writes dates.
      date: invite.expiresAt.slice(0, 10),
    });
    try {
      emailSent = await sendMail(mail, {
        kind: 'third-party', to: input.email.trim(),
        // An agent or an app carries the account's emailed-invitation turn (app-roster-write.ts); a
        // person in their own session was counted by the contacts lookup (takeEmailLookup) instead.
        count: input.turn
          ? { turn: input.turn }
          : { uncounted: input.uncounted ?? 'A person in their own session: counted as an address lookup (takeEmailLookup) by app-roster-write.ts, and at most MAX_OPEN_INVITES_PER_APP open per app.' },
      }, { form: 'html', subject, html, text }) === 'sent';
    } catch (err) {
      logger.warn('app-member-invites: the invitation email failed, the invitation stands', { error: String(err) });
    }
  }
  return { invite, emailSent, acceptUrl };
}

/** The invitation as the owner's and the managers' list shows it: without the address hash or a kept card. */
export function inviteView(inv: AppMemberInvite): Omit<AppMemberInvite, 'emailHash' | 'paid'> & { paidUntil?: string } {
  return {
    id: inv.id, appId: inv.appId, emailShown: inv.emailShown, role: inv.role, note: inv.note,
    invitedBy: inv.invitedBy, at: inv.at, expiresAt: inv.expiresAt,
    ...(inv.term ? { term: inv.term } : {}),
    ...(inv.paid ? { paidUntil: inv.paid.until } : {}),
  };
}

/** The member row's paid term, from the paid term an invitation carried. */
export function memberPaidOf(p: PaidInvite): MemberPaid {
  return {
    via: p.via, until: p.until, renews: p.renews, at: new Date().toISOString(), charges: p.charges.slice(-24),
    ...(p.stripeSubscription ? { stripeSubscription: p.stripeSubscription } : {}),
  };
}

/**
 * Whether the account that sent `inv` may still give its role: the app's owner (any principal of the
 * owner's account) always; anyone else while their live row holds a managing role and the role is not
 * a managing one (roster-write.ts setMember asks the same when the invitation is sent). Before that, the
 * account itself, as for every invitation (invitation/standing.ts): 'waits' while it is deactivated. A paid
 * invitation is a purchase, not a roster act, so nobody's right is asked for it.
 */
export async function appInviterStanding(storage: Storage, inv: AppMemberInvite): Promise<InviterStanding> {
  if (inv.paid) return 'ok';
  const inviter = accountOf(inv.invitedBy);
  const account = await inviterStanding(storage, { invitedBy: inviter, at: inv.at }, null);
  if (account === 'ended' || inviter === accountOf(inv.appId.slice(0, inv.appId.indexOf('/')))) return account;
  const [plan, row] = await Promise.all([getCarryPlan(storage, inv.appId), getMember(storage, inv.appId, inviter)]);
  return canManageRoster(plan, false, row) && !isManagerRole(plan, inv.role) ? account : 'ended';
}

/**
 * Turn every open invitation of a just-verified address into a membership. Called where a verified
 * address binding is made (routes/ghii/web-verify.ts, routes/ghii/recovery.ts,
 * services/owner/provisioning.ts), beside promoteContactsForVerifiedEmail, and best-effort in the same
 * way: the caller logs a failure and the verification still completes.
 *
 * An invitation whose app is gone, which names the app's own owner, which has expired, or whose sender
 * is gone or no longer manages the roster is deleted. One whose sender's account is deactivated stays open.
 * One the approval refuses (every seat taken) stays open and is tried again at the next verification
 * of the same address. Returns how many memberships were made.
 */
export async function applyAppInvitesForVerifiedEmail(
  storage: Storage, nodeId: string, emailHash: string, ghii: string,
  /** Only the invitation to this app: what one accepted invitation link proves, before the address is verified. */
  only?: { appId: string },
): Promise<number> {
  if (!emailHash || !ghii) return 0;
  const account = accountOf(ghii);
  if (!account) return 0;
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX);
  let made = 0;
  for (const row of items) {
    const inv = row.value as AppMemberInvite | null;
    if (!inv || inv.emailHash !== emailHash || !row.key.endsWith(`.${emailHash}`)) continue;
    if (only && inv.appId !== only.appId) continue;
    const slash = inv.appId.indexOf('/');
    const owner = slash > 0 ? inv.appId.slice(0, slash) : '';
    const filename = slash > 0 ? inv.appId.slice(slash + 1) : '';
    const drop = () => storage.deleteMemory(NS_INVITE, row.key);
    if (!isOpen(inv) || !owner || accountOf(owner) === account) { await drop(); continue; }
    const ownerGhii = await resolveGhii(storage, owner, { nodeId });
    if (!(await storage.getApp(ownerGhii, filename))) { await drop(); continue; }
    // The inviter's right is asked when the invitation is used, not only when it was sent: a manager
    // whose managing role the owner took away has no invitation left that still makes members
    // (security review portion 24, F-a55cc6ddbc). A paid invitation is a purchase, not a roster act.
    const standing = await appInviterStanding(storage, inv);
    if (standing !== 'ok') { if (standing === 'ended') await drop(); continue; }
    // The term the invitation carries: a paid end, else the inviter's date or days, else the role's own.
    const paidLive = inv.paid && Date.parse(inv.paid.until) > Date.now() ? inv.paid : undefined;
    const result = await approveMember(storage, nodeId, {
      appId: inv.appId, owner, filename, account, role: inv.role, note: inv.note || undefined,
      approvedBy: localAccountName(inv.invitedBy).toLowerCase(), by: inv.invitedBy, ownerGhii,
      ...(paidLive
        ? { expiresAt: paidLive.until, paid: memberPaidOf(paidLive) }
        : { ...(inv.term?.expiresAt !== undefined ? { expiresAt: inv.term.expiresAt } : {}), ...(inv.term?.days ? { days: inv.term.days } : {}) }),
      auditDetail: { via: inv.paid ? 'purchase' : 'invite', invite: inv.id, ...(inv.paid?.purchase ? { purchase: inv.paid.purchase } : {}) },
    });
    if (!result.ok) {
      logger.warn('app-member-invites: an invitation could not be applied yet, it stays open', { appId: inv.appId, code: result.code });
      continue;
    }
    await drop();
    made++;
    // A paid membership that renews gets its subscription now that it has an account to charge for.
    if (paidLive && paidStarter) {
      await paidStarter(storage, nodeId, { appId: inv.appId, role: inv.role, account, paid: paidLive })
        .catch(err => logger.error('app-member-invites: a paid membership started without its renewal', { appId: inv.appId, error: String(err) }));
    }
  }
  if (made) logger.info('app-member-invites: invitations became memberships', { ghii, made });
  return made;
}
