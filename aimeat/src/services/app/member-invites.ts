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
 *   listInvites · listOwnerPaidInvites · changePaidInvite · findInvite · putInvite · decideInvite · removeInvite ·
 *   sendAppInvite · mailAppInvite · inviteView · memberPaidOf · joinPaid · joinPaidTerm · withoutPayment ·
 *   applyAppInvitesForVerifiedEmail
 * @usage await applyAppInvitesForVerifiedEmail(storage, config.nodeId, emailHash, ghii);
 * @version-history
 *   2026-12-24 — The mail names the inviter's account, for the block of mail sending (security review, item 49.4; Jouni, 2026-12-24).
 *   v1.7.0 — 2026-12-22 — The sender's account is asked too, by the one rule of invitation/standing.ts
 *     (appInviterStanding): gone, or the name registered again since, deletes the invitation; deactivated,
 *     it waits (security review portion 37, coherence C1).
 *   2026-12-23 — An invitation becomes a membership in one transaction with its own end (a paid one with its
 *     renewal too), one at a time for a person: it never adds its time twice, a renewal of the same moment
 *     keeps its period, and a payment that reaches the invitation meanwhile is kept. An invitation is written
 *     and removed as it is stored then (decideInvite, removeInvite `onlyIf`; security review portion 43).
 *   2026-12-22 — A paid invitation takes nothing from a member: the same role gains the paid time, another
 *     role waits for the person's own yes (`accepted`), and one that can give nothing is told to the seller
 *     (setPaidMembershipUnused). Its mail is owed until it has left (`mailDue`) and is counted as every
 *     emailed invitation (`uncounted` is gone). `testFrom` marks what a test payment bought (security review
 *     portion 34, F-eb40a40a3c, F-9400bcda65, F-a5ac4f0b14, F-ac1e8a182c, C4, C8).
 *   v1.6.0 — 2026-12-17 — An invitation is applied only while its sender may still give its role: the
 *     app's owner, or a member whose live role manages the roster; one whose sender lost that role is
 *     deleted (security review portion 24, F-a55cc6ddbc).
 *   v1.5.0 — 2026-11-27 — An invitation carries the term the inviter gave (`term`: days or an end date)
 *     to the membership it becomes; it was lost. A paid invitation (`paid`, from a membership bought
 *     without an account or sold on the owner's own Stripe) becomes a membership to the paid end and
 *     starts its renewal through setPaidMembershipRenewal (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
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
import { randomInt, randomUUID } from 'node:crypto';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { listAppRecords, listAppRecordsOfAuthor, readAppRecord } from '../app-record/record-keys.js';
import { slugOf, sameApp, accountOf, updateAppRecord, getCarryPlan, getMember, holdMemberRow, type AddedTime, type AppMemberRecord, type MemberPaid } from '../app-members/members.js';
import { canManageRoster, isManagerRole } from '../app-rights/member-rules.js';
import { approveMember, appStem, takeRosterLock } from './member-approve.js';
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
import { UNCHANGED, CAS_ATTEMPTS } from '../record-cas.js';
import { inSavepoint } from '../record/tolerant-step.js';
import { emitChange } from '../event-bus.js';
import { nextPaidPeriod, testPaymentsCount } from '../../commerce/test-payment.js';

/** Platform-owned and private, like the roster. Never an `ext:` namespace. */
export const NS_INVITE = 'app-member-invite';
export const INVITE_PREFIX = 'appmeminv.';
/** How long an invitation and its sign-up link stay open. The developer's choice of 2026-10-01: a
 *  week is enough, and an inviter whose invitation lapsed sends it again. */
export const INVITE_DAYS = 7;
const DAY_MS = 86_400_000;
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
  /** The mail of a paid invitation has not left yet: the hourly job sends it (commerce/membership-deliver.ts). */
  mailDue?: true;
}

/** A paid term an invitation carries to the account that accepts it. */
export interface PaidInvite {
  via: 'checkout' | 'stripe';
  until: string;
  /** What runs after this moment was paid with a test payment (commerce/test-payment.ts). */
  testFrom?: string;
  renews: boolean;
  amount?: number;
  currency?: string;
  periodDays?: number;
  /** The card kept on the seller's payment provider for the renewals, and the handler that charges it. */
  keptPayment?: { handler: string; customer?: string; payment_method?: string };
  stripeSubscription?: string;
  charges: string[];
  /** Payments that added their time to the first one's (members.ts MemberPaid.added). */
  added?: AddedTime[];
  /** The purchase it came from, for the audit row. */
  purchase?: string;
}

type PaidStarter = (storage: Storage, nodeId: string, args: { appId: string; role: string; account: string; paid: PaidInvite }) => Promise<void>;
/**
 * What a paid invitation that becomes a membership asks of the subscription side (commerce/membership-sale.ts;
 * registered at boot, so this file imports no commerce code).
 */
interface PaidRenewal {
  /** Note the payments for a later refund. Before the transaction. */
  note: PaidStarter;
  /** Read the account's membership, and hold it with its subscription for the open transaction. */
  hold: (storage: Storage, nodeId: string, a: { appId: string; role: string; account: string }) => Promise<AppMemberRecord | null>;
  /** Write the subscription that renews it for the new account. In the transaction. */
  start: PaidStarter;
}
const NO_RENEWAL: PaidRenewal = {
  note: async () => undefined,
  hold: async (storage, _nodeId, a) => { await holdMemberRow(storage, a.appId, a.account); return getMember(storage, a.appId, a.account); },
  start: async () => undefined,
};
// process-local: nothing breaks with a second process; every process sets the same functions at boot (server-bootstrap/commerce-rails.ts).
let paidRenewal: PaidRenewal = NO_RENEWAL;
export function setPaidMembershipRenewal(r: PaidRenewal | null): void { paidRenewal = r ?? NO_RENEWAL; }
// process-local: nothing breaks with a second process; every process sets the same function at boot (server-bootstrap/commerce-rails.ts).
let paidUnused: PaidStarter | null = null;
/** What runs when the account of a paid invitation holds the role with no end already, so the payment gives nothing. */
export function setPaidMembershipUnused(fn: PaidStarter | null): void { paidUnused = fn; }

const isOpen = (inv: AppMemberInvite, now = Date.now()) => Date.parse(inv.expiresAt) > now;

/** The open invitations of one app, newest first. */
export async function listInvites(storage: Storage, appId: string): Promise<AppMemberInvite[]> {
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX, appId);
  return items
    .map(r => r.value as AppMemberInvite)
    .filter(v => v && sameApp(v.appId, appId) && isOpen(v))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** The open invitations that carry a paid term, of every app of one owner. */
export async function listOwnerPaidInvites(storage: Storage, owner: string): Promise<AppMemberInvite[]> {
  const { items } = await listAppRecordsOfAuthor(storage, NS_INVITE, INVITE_PREFIX, owner);
  return items.map(r => r.value as AppMemberInvite).filter(v => v?.paid && isOpen(v));
}

/**
 * Change the paid term of a stored invitation on its version, and nothing else of it. `change` answers the
 * new term, or null when the paid term goes: the invitation goes with it, unless the owner had invited the
 * address themselves before somebody paid (then it stays, for the time that was theirs). Answers whether
 * there was one to change.
 */
export async function changePaidInvite(
  storage: Storage, inv: Pick<AppMemberInvite, 'appId' | 'emailHash'>, change: (paid: PaidInvite) => PaidInvite | null | typeof UNCHANGED,
): Promise<boolean> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    let done = false;
    let gone = false;
    await updateAppRecord<AppMemberInvite>(storage, NS_INVITE, inviteKey(inv.appId, inv.emailHash), inv.appId, cur => {
      done = false;
      gone = false;
      const next = cur?.paid ? change(cur.paid) : UNCHANGED;
      if (!cur || next === UNCHANGED) return UNCHANGED;
      done = true;
      if (next) return { ...cur, paid: next };
      if (!cur.term) { gone = true; return UNCHANGED; }
      const own = { ...cur };
      delete own.paid;
      delete own.mailDue;
      return own;
    }, { tags: ['app-member'] });
    // Removed only while the change still leaves nothing: a payment of the same moment is asked about again.
    if (!gone) return done;
    const end = await removeInvite(storage, inv.appId, inv.emailHash, cur => !cur.term && !!cur.paid && change(cur.paid) === null);
    if (end !== 'kept') return end === 'removed';
  }
  throw new Error(`the invitation to ${inv.appId} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** One invitation of the app by its id, open or not, or null. */
export async function findInvite(storage: Storage, appId: string, id: string): Promise<AppMemberInvite | null> {
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX, appId);
  const hit = items.map(r => r.value as AppMemberInvite).find(v => v && sameApp(v.appId, appId) && v.id === id);
  return hit ?? null;
}

/** What an invitation is written from. */
interface InviteInput {
  emailShown: string; role: string; note?: string; invitedBy: string;
  term?: AppMemberInvite['term']; paid?: PaidInvite; mailDue?: boolean;
}

/**
 * Store an invitation, or renew the one already open for the same address (new role, note and
 * expiry; the id stays, so a link the inviter kept still names it).
 */
export async function putInvite(storage: Storage, input: InviteInput & { appId: string; emailHash: string }): Promise<AppMemberInvite> {
  return (await decideInvite(storage, input, () => input))!;
}

/**
 * putInvite for a caller whose answer depends on the invitation that is there. `decide` gets it as it is
 * stored (null when there is none, or it was applied, refunded or cancelled meanwhile), and is asked again when
 * it changed before the write; UNCHANGED writes nothing. Answers the stored invitation, or null.
 */
export async function decideInvite(
  storage: Storage, at: { appId: string; emailHash: string }, decide: (prev: AppMemberInvite | null) => InviteInput | typeof UNCHANGED,
): Promise<AppMemberInvite | null> {
  const key = inviteKey(at.appId, at.emailHash);
  // On the record's version: two invitations of one address at the same moment answer one id, the
  // one the stored record keeps and the emailed link names.
  return updateAppRecord<AppMemberInvite>(storage, NS_INVITE, key, at.appId, (prev) => {
    const input = decide(prev);
    if (input === UNCHANGED) return UNCHANGED;
    const now = new Date();
    // A paid term is not lost when the owner sends the same address an ordinary invitation to the same role.
    const paid = input.paid ?? (prev?.role === input.role ? prev.paid : undefined);
    return {
      id: prev?.id ?? `inv_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      appId: at.appId,
      emailHash: at.emailHash,
      emailShown: input.emailShown.trim().slice(0, 254),
      role: input.role,
      note: (input.note ?? '').slice(0, 400),
      invitedBy: input.invitedBy,
      at: now.toISOString(),
      expiresAt: new Date(now.getTime() + (paid ? paidInviteDays(paid.until) : INVITE_DAYS) * 86_400_000).toISOString(),
      ...(input.term && Object.keys(input.term).length ? { term: input.term } : {}),
      ...(paid ? { paid } : {}),
      // A mail a purchase owes is not forgotten when the invitation is written again before it left.
      ...(input.mailDue || (prev?.mailDue && input.paid) ? { mailDue: true as const } : {}),
    };
    // An invitation made after another one was applied or removed is not that one, for a write based on it.
  }, { tags: ['app-member'], firstVersion: randomInt(1, 1_000_000_000) });
}

/**
 * Delete the invitation of one address to one app, while `onlyIf` holds for it as it is stored: a payment may
 * reach it after the caller read it. Answers `removed`, `kept` (`onlyIf` said no) or `absent`.
 */
export async function removeInvite(
  storage: Storage, appId: string, emailHash: string, onlyIf: (cur: AppMemberInvite) => boolean = () => true,
): Promise<'removed' | 'kept' | 'absent'> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const row = await readAppRecord(storage, NS_INVITE, inviteKey(appId, emailHash), appId);
    if (!row) return 'absent';
    const inv = row.value as AppMemberInvite;
    if (!onlyIf(inv)) return 'kept';
    if (!(await storage.deleteMemoryIfVersion(NS_INVITE, row.key, row.version))) continue;
    // The emailed sign-up link stops with the invitation, and with no other one of the address.
    await cancelAppInviteLinks(storage, appId, emailHash, inv.id);
    return 'removed';
  }
  throw new Error(`the invitation to ${appId} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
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
    term?: AppMemberInvite['term'];
  },
): Promise<{ invite: AppMemberInvite; emailSent: boolean; acceptUrl: string | null }> {
  const invite = await putInvite(storage, {
    appId: input.appId, emailHash: inviteEmailHash(input.email), emailShown: input.email,
    role: input.role, note: input.note, invitedBy: input.invitedBy, term: input.term,
  });
  return { invite, ...await mailAppInvite(storage, config, invite, input) };
}

/** How many days a paid invitation stays open: as long as the period it paid for, at least the usual week. */
const paidInviteDays = (until: string): number => Math.max(INVITE_DAYS, Math.ceil((Date.parse(until) - Date.now()) / 86_400_000));

/** What the mail of a stored invitation needs besides the invitation. */
export interface InviteMail { filename: string; email: string; inviterName: string; appUrl: string; lang: NoticeLang; turn?: AccountTurnTaken }

/** Mint the sign-up link of a stored invitation and mail it. Best-effort: `emailSent` says whether the mail left. */
export async function mailAppInvite(
  storage: Storage, config: AimeatConfig, invite: AppMemberInvite, input: InviteMail,
): Promise<{ emailSent: boolean; acceptUrl: string | null }> {
  // The sign-up link (services/app/invite-link.ts). Without it the email still links to the app and
  // the invitation still applies on a confirmed address, as before the link existed.
  let acceptUrl: string | null = null;
  try {
    acceptUrl = await mintAppInviteLink(storage, config, {
      appId: invite.appId, appInviteId: invite.id, app: appStem(input.filename), email: input.email,
      role: invite.role, note: invite.note || undefined, invitedBy: invite.invitedBy, appUrl: input.appUrl, expiresAt: invite.expiresAt,
    });
  } catch (err) {
    logger.warn('app-member-invites: the sign-up link was not made, the email links to the app', { error: String(err) });
  }
  let emailSent = false;
  const mail = nodeContext().email;
  if (mail?.enabled) {
    const { subject, html, text } = appMemberInviteEmail(input.lang, {
      inviter: input.inviterName, app: appStem(input.filename), role: invite.role, appUrl: input.appUrl, acceptUrl,
      // An ISO date: the address has no account here, so nothing says how its reader writes dates.
      date: invite.expiresAt.slice(0, 10),
    });
    try {
      emailSent = await sendMail(mail, {
        kind: 'third-party', to: input.email.trim(),
        // An agent, an app and a sale carry the account's emailed-invitation turn (app-roster-write.ts,
        // commerce/membership-deliver.ts); a person in their own session was counted by the contacts
        // lookup (takeEmailLookup) instead.
        count: input.turn
          ? { turn: input.turn }
          : { uncounted: 'A person in their own session: counted as an address lookup (takeEmailLookup) by app-roster-write.ts, and at most MAX_OPEN_INVITES_PER_APP open per app.', account: invite.invitedBy },
      }, { form: 'html', subject, html, text }) === 'sent';
    } catch (err) {
      logger.warn('app-member-invites: the invitation email failed, the invitation stands', { error: String(err) });
    }
  }
  if (emailSent && invite.mailDue) {
    await updateAppRecord<AppMemberInvite>(storage, NS_INVITE, inviteKey(invite.appId, invite.emailHash), invite.appId, cur => {
      if (!cur?.mailDue || cur.id !== invite.id) return UNCHANGED;
      const sent = { ...cur };
      delete sent.mailDue;
      return sent;
    }, { tags: ['app-member'] });
  }
  return { emailSent, acceptUrl };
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
export function memberPaidOf(p: PaidInvite, role: string): MemberPaid {
  return {
    via: p.via, until: p.until, renews: p.renews, at: new Date().toISOString(), charges: p.charges.slice(-24), role,
    ...(p.testFrom ? { testFrom: p.testFrom } : {}),
    ...(p.added?.length ? { added: p.added } : {}),
    ...(p.stripeSubscription ? { stripeSubscription: p.stripeSubscription } : {}),
  };
}

/**
 * One membership's paid term after another payment for it: both payments stay on it, for a refund, and
 * what renewed it before goes on renewing it. `next` carries the new end.
 */
export function joinPaid(held: MemberPaid | undefined, next: MemberPaid): MemberPaid {
  if (!held) return next;
  const charges = [...new Set([...(held.charges ?? []), ...(next.charges ?? [])])].slice(-24);
  if (!held.renews || (next.stripeSubscription && next.stripeSubscription === held.stripeSubscription)) return { ...next, charges };
  return { ...next, via: held.via, renews: true, charges, ...(held.stripeSubscription ? { stripeSubscription: held.stripeSubscription } : {}) };
}

/**
 * The end of a membership of `held` after the period `paid` is added to it. A period that a Stripe
 * subscription fixed keeps its own end, or the later one held; any other adds what is left of it. `added`
 * says how many days each payment added, so that a refund of one takes those days and no others
 * (withoutPayment); the next period of the same Stripe subscription is the membership's own.
 */
export function joinPaidTerm(
  held: { expiresAt: string | null; paid?: MemberPaid }, paid: Pick<PaidInvite, 'until' | 'testFrom' | 'stripeSubscription' | 'charges' | 'added'>, now = Date.now(),
): { until: string; testFrom?: string; added?: AddedTime[] } {
  const run = { until: held.expiresAt ?? paid.until, ...(held.paid?.testFrom ? { testFrom: held.paid.testFrom } : {}) };
  const next = paid.stripeSubscription
    ? { now, days: 0, runs: [run], until: paid.until, test: !!paid.testFrom }
    : { now, days: Math.max(0, Date.parse(paid.until) - now) / DAY_MS, runs: [run], test: !!paid.testFrom };
  const term = nextPaidPeriod(next);
  if (paid.stripeSubscription && paid.stripeSubscription === held.paid?.stripeSubscription) return { until: term.until, testFrom: term.testFrom, added: undefined };
  const joined = paid.added ?? [];
  const refs = paid.charges.filter(c => !joined.some(a => a.refs.includes(c)));
  const days = (Date.parse(term.until) - Math.max(now, Date.parse(run.until))) / DAY_MS - joined.reduce((n, a) => n + a.days, 0);
  const added = [...(held.paid?.added ?? []), ...joined, ...(refs.length && days > 0 ? [{ refs, days }] : [])];
  return { until: term.until, testFrom: term.testFrom, added: added.length ? added.slice(-24) : undefined };
}

/**
 * A paid term after a payment went back (`refs`: the references the refund names). A payment that added
 * time to a term which was there already takes its days with it and nothing else. Any other one paid for
 * the term itself, so the term and its renewal end, and what other payments added runs from now. Null when
 * nothing is left.
 */
export function withoutPayment<P extends { charges?: string[]; added?: AddedTime[]; renews: boolean; testFrom?: string; stripeSubscription?: string }>(
  held: { expiresAt: string; paid: P }, refs: ReadonlySet<string>, now = Date.now(),
): { expiresAt: string; paid: P; ownPayment: boolean } | null {
  const { paid } = held;
  const hit = paid.added?.find(a => a.refs.some(r => refs.has(r)));
  const rest = (paid.added ?? []).filter(a => a !== hit);
  const end = Date.parse(held.expiresAt);
  const until = hit ? end - hit.days * DAY_MS : Math.min(end, now + rest.reduce((n, a) => n + a.days, 0) * DAY_MS);
  if (!(until > now)) return null;
  const expiresAt = new Date(until).toISOString();
  const kept = hit ? (paid.charges ?? []).filter(c => !refs.has(c) && !hit.refs.includes(c)) : rest.flatMap(a => a.refs);
  const next: P = { ...paid, until: expiresAt, charges: kept, renews: hit ? paid.renews : false };
  if (rest.length) next.added = rest; else delete next.added;
  if (!hit) delete next.stripeSubscription;
  if (next.testFrom && Date.parse(next.testFrom) >= until) delete next.testFrom;
  return { expiresAt, paid: next, ownPayment: !hit };
}

/** A paid term as it counts now: its test part only while the seller takes test money. */
async function paidAsItCounts(storage: Storage, paid: PaidInvite, sellerGhii: string): Promise<PaidInvite> {
  if (!paid.testFrom || await testPaymentsCount(storage, sellerGhii)) return paid;
  const { testFrom, ...real } = paid;
  return { ...real, until: testFrom < paid.until ? testFrom : paid.until };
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
  /** The app whose invitation the person accepted themselves, signed in: a bought role takes the place of the one they hold. */
  accepted?: { appId: string },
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
    const forApp = { nodeId, account, accepted: accepted?.appId === inv.appId };
    // One at a time for a person, as the purchases take it (commerce/membership-sale.ts, membership-deliver.ts):
    // a person who is no member yet has no row that a transaction could hold. An unpaid invitation too: somebody
    // may pay for the address while it is applied, and applied twice it would give its days twice.
    const lock = await takeRosterLock(inv.appId, `member ${account}`);
    if (!lock) {
      logger.warn('app-member-invites: an invitation could not be applied yet, it stays open', { appId: inv.appId, code: 'MEMBERSHIP_BUSY' });
      continue;
    }
    try {
      for (let turn = 1; turn <= 3; turn++) {
        // As it is stored under the lock: another run may have applied it, and a refund may have shortened it.
        const now = await storage.getMemory(NS_INVITE, row.key);
        const said = now ? await applyInvite(storage, now, forApp) : 'left';
        if (said === 'made') made++;
        if (said !== 'changed') break;
      }
    } finally {
      await lock.release();
    }
  }
  if (made) logger.info('app-member-invites: invitations became memberships', { ghii, made });
  return made;
}

/**
 * Apply one stored invitation for `account`. Answers `made`, `left` when it gave nothing (it was deleted, or it
 * stays open), or `changed` when it or the membership was changed meanwhile: nothing is written then, and the
 * caller reads it again.
 */
async function applyInvite(storage: Storage, row: MemoryRecord, a: { nodeId: string; account: string; accepted: boolean }): Promise<'made' | 'left' | 'changed'> {
  const { nodeId, account } = a;
  const inv = row.value as AppMemberInvite;
  const slash = inv.appId.indexOf('/');
  const owner = slash > 0 ? inv.appId.slice(0, slash) : '';
  const filename = slash > 0 ? inv.appId.slice(slash + 1) : '';
  // Only the invitation that was read: one that a payment or its sender changed since then is read again.
  const taken = () => storage.deleteMemoryIfVersion(NS_INVITE, row.key, row.version);
  const drop = async () => (await taken() ? 'left' as const : 'changed' as const);
  if (!isOpen(inv) || !owner || accountOf(owner) === account) return drop();
  const ownerGhii = await resolveGhii(storage, owner, { nodeId });
  if (!(await storage.getApp(ownerGhii, filename))) return drop();
  // The inviter's right is asked when the invitation is used, not only when it was sent: a manager
  // whose managing role the owner took away has no invitation left that still makes members
  // (security review portion 24, F-a55cc6ddbc). A paid invitation is a purchase, not a roster act.
  const standing = await appInviterStanding(storage, inv);
  // A sender whose account is deactivated: the invitation waits for it (invitation/standing.ts).
  if (standing !== 'ok') return standing === 'ended' ? drop() : 'left';
  // What a test payment bought counts only while the app's owner takes test money (commerce/test-payment.ts).
  const bought = inv.paid ? await paidAsItCounts(storage, inv.paid, ownerGhii) : undefined;
  if (bought && inv.paid?.testFrom && !bought.testFrom && Date.parse(bought.until) <= Date.now()) return drop();
  // The term the invitation carries: a paid end, else the inviter's date or days, else the role's own.
  let paidLive = bought && Date.parse(bought.until) > Date.now() ? bought : undefined;
  // Somebody paid for a membership of an account that is a member already: that purchase takes nothing
  // away. The same role gains what is left of the paid time; another role is taken only by the person's
  // own yes (the invitation's link, opened signed in), and until then both stay as they are. A
  // membership with no end cannot gain anything, so the seller hears that the payment is unused.
  const live = inv.paid ? await getMember(storage, inv.appId, account) : null;
  if (live?.role) {
    if (live.role !== inv.role) {
      if (!a.accepted) return 'left';
    } else if (!live.expiresAt) {
      if (!(await taken())) return 'changed';
      if (paidUnused && bought) {
        await paidUnused(storage, nodeId, { appId: inv.appId, role: inv.role, account, paid: bought })
          .catch(err => logger.error('app-member-invites: an unused paid invitation was not recorded for the seller', { appId: inv.appId, error: String(err) }));
      }
      return 'left';
    }
  } else if (paidLive && inv.term?.expiresAt === null) {
    // The owner gave the address a membership with no end after the purchase: theirs is the longer one.
    paidLive = undefined;
  } else if (paidLive && inv.term) {
    // The owner had invited the address before somebody paid for it: the paid time comes after theirs.
    const own = inv.term.expiresAt ? Date.parse(inv.term.expiresAt) : inv.term.days ? Date.now() + inv.term.days * 86_400_000 : NaN;
    if (Number.isFinite(own) && own > Date.now()) {
      paidLive = { ...paidLive, ...joinPaidTerm({ expiresAt: new Date(own).toISOString() }, paidLive) };
    }
  }
  const term = paidLive;
  const theirs = { appId: inv.appId, role: inv.role, account };
  if (term) await paidRenewal.note(storage, nodeId, { ...theirs, paid: term });
  let changed = false;
  const result = await approveMember(storage, nodeId, {
    appId: inv.appId, owner, filename, account, role: inv.role, note: inv.note || undefined,
    approvedBy: localAccountName(inv.invitedBy).toLowerCase(), by: inv.invitedBy, ownerGhii,
    ...(term
      ? {
          // The bought time, the renewal and the end of the invitation are one transaction, on what the person holds in it.
          purchase: async () => {
            // The invitation first, as an account's erasure takes them (member-erasure.ts): the two wait for each other.
            changed = !(await taken());
            const now = changed ? null : await paidRenewal.hold(storage, nodeId, theirs);
            const held = now?.role === inv.role ? now : null;
            changed ||= held ? !held.expiresAt : (now?.role ?? '') !== (live?.role ?? '');
            if (changed) throw new Error('the invitation or the membership changed meanwhile');
            const paid = held ? { ...term, ...joinPaidTerm(held, term) } : term;
            // A paid membership that renews gets its subscription now that it has an account to charge for.
            await inSavepoint(storage, () => paidRenewal.start(storage, nodeId, { ...theirs, paid }))
              .catch(err => logger.error('app-member-invites: a paid membership started without its renewal', { appId: inv.appId, error: String(err) }));
            return { expiresAt: paid.until, paid: joinPaid(held?.paid, memberPaidOf(paid, inv.role)) };
          },
        }
      : {
          ...(inv.term?.expiresAt !== undefined ? { expiresAt: inv.term.expiresAt } : {}), ...(inv.term?.days ? { days: inv.term.days } : {}),
          within: async () => {
            changed = !(await taken());
            if (changed) throw new Error('the invitation changed meanwhile');
          },
        }),
    auditDetail: { via: inv.paid ? 'purchase' : 'invite', invite: inv.id, ...(inv.paid?.purchase ? { purchase: inv.paid.purchase } : {}) },
  }).catch((err: unknown) => {
    if (changed) return null;
    throw err;
  });
  if (!result) return 'changed';
  if (!result.ok) {
    logger.warn('app-member-invites: an invitation could not be applied yet, it stays open', { appId: inv.appId, code: result.code });
    return 'left';
  }
  if (term) emitChange('commerce', `${account}@${nodeId}`);
  return 'made';
}
