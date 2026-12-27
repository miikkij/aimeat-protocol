/**
 * @file src/commerce/membership-deliver.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid membership whose buyer is known by an email address only: a purchase made
 *   without an account (commerce/membership-guest.ts) and a sale on the owner's own Stripe
 *   (commerce/membership-stripe.ts). One function delivers both, so the two cannot drift apart.
 *
 *   An address that belongs to a VERIFIED account of this node makes that account a member at once,
 *   to the paid end. Any other address gets an app invitation that carries the paid term
 *   (services/app/member-invites.ts PaidInvite): the email's link makes an account that is a member
 *   at once, and a purchase that renews then gets its subscription for that account. A purchase is
 *   an invitation, so the link works in the registration modes open, invite and oauth; `closed`
 *   stays closed (decision-app-membership-sale-a-purchase-is-an-invitation-closed-regis).
 *
 *   ANYBODY CAN PAY FOR ANYBODY, so a purchase never takes anything from the person at the address:
 *   - who holds the same role with an end gains the paid period after it (joinPaidTerm), and keeps the
 *     card and the renewal they have;
 *   - who holds another role keeps it. The bought one waits as an invitation, by mail and as a
 *     notification, and takes effect when they accept it signed in;
 *   - who holds the role with no end, or has an open invitation to another role, can gain nothing: the
 *     purchase is refused, and the caller returns the payment or records it for the seller;
 *   - the same payment delivered again changes nothing.
 *
 *   THE MAIL counts against the owner's emailed-invitation allowance and the open invitations of the
 *   app, as every invitation the owner's agents send does. A mail that did not leave is owed: the
 *   invitation keeps `mailDue`, the seller is told, and mailDueInvitations sends it from the hourly
 *   membership job.
 *
 *   A later payment for the same address while the invitation is still open adds its period without
 *   mailing the address again.
 * @structure deliverPaidMembership · notGivenWords · recordPaidNotGiven · mailDueInvitations
 * @usage const out = await deliverPaidMembership(storage, config, { appId, role, email, paid });
 * @version-history
 *   2026-12-25 — appDeepLink is imported from services/app-record/deep-link.ts, where it moved; no change in behaviour.
 *   2026-12-23 — The membership and its subscription are one transaction, decided on what the person holds in
 *     it, and one whose answer was lost after the commit counts as given. A payment that meets an invitation
 *     being applied or refunded makes one of its own, and an owed mail goes only for one that is still there
 *     (security review portion 43).
 *   2026-12-22 — A purchase for an address takes nothing from its person, a second one adds its period, and
 *     the mail is counted and owed until it left (security review portion 34, F-eb40a40a3c, F-9400bcda65,
 *     F-a5ac4f0b14, F-ac1e8a182c, C8).
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { inviteEmailHash } from '../services/invitations.js';
import { getMember, getCarryPlan, accountOf, type AppMemberRecord } from '../services/app-members/members.js';
import { appDeepLink } from '../services/app-record/deep-link.js';
import { approveMember, appStem, memberAddress, takeRosterLock } from '../services/app/member-approve.js';
import {
  decideInvite, mailAppInvite, listInvites, removeInvite, joinPaid, joinPaidTerm, memberPaidOf,
  NS_INVITE, INVITE_PREFIX, INVITE_DAYS, MAX_OPEN_INVITES_PER_APP, type AppMemberInvite, type InviteMail, type PaidInvite,
} from '../services/app/member-invites.js';
import { listAppRecords } from '../services/app-record/record-keys.js';
import { UNCHANGED } from '../services/record-cas.js';
import { noticeLang, sendMemberNotice } from '../services/app/member-notices.js';
import { resolveAppUrls } from '../services/app-address/urls.js';
import { displayPrefsFor } from '../services/display-prefs.js';
import { takeInviteEmailOnNode } from '../services/account/limits.js';
import { deactivatedSince } from '../services/account/deactivated.js';
import { nodeContext } from '../services/node/context.js';
import { notify } from '../services/notify.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { logger } from '../utils/logger.js';
import { CommerceError } from './errors.js';
import type { CheckoutSessionRecord } from './types.js';
import { STRIPE_CHECKOUT_HANDLER_ID } from './stripe-checkout.js';
import { recordUndeliveredPayment } from './undelivered-payment.js';
import { startPaidMembership, holdMembership, notePaidMembership } from './membership-sale.js';
import { emitChange } from '../services/event-bus.js';
import { inSavepoint } from '../services/record/tolerant-step.js';

/** Why a paid purchase could not be given; the payment is the caller's to return or to record. */
export type NotGiven = 'MEMBER_WITHOUT_END' | 'OPEN_INVITATION' | 'TOO_MANY_INVITES' | 'SEATS_FULL' | 'NO_EMAIL';

export interface DeliverOutcome {
  outcome: 'member' | 'invited' | 'updated' | 'owner' | 'refused';
  emailSent?: boolean;
  detail?: string;
}

/** The verified account of this node behind an address hash, or null. */
async function verifiedAccount(storage: Storage, emailHash: string): Promise<string | null> {
  const ghii = await storage.getGHIIByEmailHash(emailHash);
  return ghii && ghii.emailVerifiedAt ? accountOf(ghii.ghii) : null;
}

/** A payment this term counts already. A Stripe subscription's period names its own end, so its events are all read. */
const paidAlready = (held: { charges?: string[] } | undefined, paid: PaidInvite): boolean =>
  !paid.stripeSubscription && !!held?.charges?.some(c => paid.charges.includes(c));

/**
 * Make the person behind `email` a member of `appId` as `role` for the time `paid` bought. Answers
 * `member` (a verified account), `invited` (an invitation was stored and mailed, or is mailed later),
 * `updated` (the open invitation took the new paid term), `owner` (the address is the app owner's own)
 * or `refused` with the reason in `detail` (NotGiven). Throws when a later try can succeed.
 */
export async function deliverPaidMembership(
  storage: Storage, config: AimeatConfig,
  a: {
    appId: string; role: string; email: string; paid: PaidInvite;
    /** The member whose membership this Stripe subscription renews: the period is theirs, whatever address Stripe names now. */
    account?: string;
  },
): Promise<DeliverOutcome> {
  const [owner = '', filename = ''] = a.appId.split('/');
  const ownerGhii = await resolveGhii(storage, owner, config);
  const hash = inviteEmailHash(a.email);
  const account = a.account ?? await verifiedAccount(storage, hash);
  if (account && account === owner.toLowerCase()) return { outcome: 'owner' };
  // One purchase for a person at a time: another one of the same moment adds to what this one wrote.
  const lock = await takeRosterLock(a.appId, account ? `member ${account}` : `address ${hash}`);
  if (!lock) throw new CommerceError('MEMBERSHIP_BUSY', 503, 'Another purchase of a membership of this app is being completed for this address. Try again in a moment.');
  let stored: DeliverOutcome | AppMemberInvite;
  try {
    stored = await giveOrInvite(storage, config, { ...a, owner, filename, ownerGhii, hash, account });
  } finally {
    await lock.release();
  }
  if ('outcome' in stored) return stored;
  // The invitation is stored, and that is the right: a mail that did not leave is owed, never refunded.
  const invite = stored;
  let emailSent = false;
  await afterGiven('the invitation of a purchase could not be mailed now', a.appId, async () => {
    emailSent = await mailNewInvite(storage, config, { invite, email: a.email, ownerGhii, account });
  });
  return { outcome: 'invited', emailSent };
}

/** One delivery, with what deliverPaidMembership found out about it. */
interface Delivery { appId: string; role: string; email: string; paid: PaidInvite; owner: string; filename: string; ownerGhii: string; hash: string; account: string | null }

/**
 * What a payment does for the account of `live`, which is its membership now or null: the role it is given and
 * the row that role continues; an outcome when there is nothing to write; or null when they hold another role,
 * which no payment takes from them.
 */
function joins(live: AppMemberRecord | null, a: Pick<Delivery, 'role' | 'paid'>): { role: string; held: AppMemberRecord | null } | DeliverOutcome | null {
  // The next period of the membership this Stripe subscription renews. The person keeps the role the
  // owner has given them since; a subscription moved to another price brings that price's role.
  const sameStripe = !!a.paid.stripeSubscription && live?.paid?.stripeSubscription === a.paid.stripeSubscription;
  const role = sameStripe && live!.role && live!.paid?.role === a.role ? live!.role : a.role;
  const held = live?.role && (live.role === role || sameStripe) ? live : null;
  if (!held && live?.role) return null;
  if (held && !held.expiresAt) return { outcome: 'refused', detail: 'MEMBER_WITHOUT_END' satisfies NotGiven };
  if (held && paidAlready(held.paid, a.paid)) return { outcome: 'member' };
  return { role, held };
}

/**
 * Give the paid period as `role`: the member's row, the free access and the subscription in one transaction,
 * decided on what the person holds inside it, so a renewal of the same moment keeps its period too. `changed`
 * when what they hold now calls for another answer than `role`: nothing is written, and the caller asks again.
 */
async function giveMembership(storage: Storage, config: AimeatConfig, a: Delivery & { account: string }, role: string): Promise<DeliverOutcome | 'changed'> {
  const { appId, owner, account, ownerGhii } = a;
  let changed = false;
  await notePaidMembership(storage, config, { appId, role, account, paid: a.paid });
  try {
    const r = await approveMember(storage, config.nodeId, {
      appId, owner, filename: a.filename, account, role,
      approvedBy: owner.toLowerCase(), by: ownerGhii, ownerGhii, notice: 'purchased',
      purchase: async () => {
        const into = joins(await holdMembership(storage, config.nodeId, { appId, role, account }), a);
        changed = !into || 'outcome' in into || into.role !== role;
        if (!into || 'outcome' in into || into.role !== role) throw new Error('the membership changed meanwhile');
        const paid = into.held ? { ...a.paid, ...joinPaidTerm(into.held, a.paid) } : a.paid;
        // The right does not wait for the renewal: a subscription that could not be written is reported.
        await afterGiven('the subscription record was not written, so this membership does not renew by itself', appId,
          () => inSavepoint(storage, () => startPaidMembership(storage, config, { appId, role, account, paid })));
        return { expiresAt: paid.until, paid: joinPaid(into.held?.paid, memberPaidOf(paid, a.role)) };
      },
      auditDetail: { via: 'purchase', ...(a.paid.purchase ? { purchase: a.paid.purchase } : {}), ...(a.paid.stripeSubscription ? { stripe: a.paid.stripeSubscription } : {}) },
    });
    if (!r.ok) {
      // Other approvals into the role are being made: this one can succeed in a moment.
      if (r.code === 'SEATS_BUSY') throw new CommerceError(r.code, 503, r.message);
      return { outcome: 'refused', detail: r.code };
    }
  } catch (err) {
    if (changed) return 'changed';
    // The connection can break after the commit and before its answer: a row that names the payment has it.
    const stored = await getMember(storage, appId, account).catch((unread: unknown) => {
      logger.warn('membership-deliver: whether a failed purchase was written could not be read', { appId, role, error: String(unread) });
      return null;
    });
    if (!stored || !paidAlready(stored.paid, a.paid)) throw err;
    logger.warn('membership-deliver: a purchase was written although its answer was lost; the member was not sent the notice', { appId, role, error: String(err) });
  }
  emitChange('commerce', memberAddress(account, config.nodeId));
  return { outcome: 'member' };
}

/** The part of a delivery that decides and writes: the membership, or the invitation the caller mails. */
async function giveOrInvite(storage: Storage, config: AimeatConfig, a: Delivery): Promise<DeliverOutcome | AppMemberInvite> {
  const { hash, account } = a;
  if (account) {
    for (let turn = 1; ; turn++) {
      const into = joins(await getMember(storage, a.appId, account), a);
      if (!into) break;
      if ('outcome' in into) return into;
      const given = await giveMembership(storage, config, { ...a, account }, into.role);
      if (given !== 'changed') return given;
      if (turn === 3) throw new CommerceError('MEMBERSHIP_BUSY', 503, 'The membership of this address is being changed. Try again in a moment.');
    }
  }

  if (!a.email) return { outcome: 'refused', detail: 'NO_EMAIL' satisfies NotGiven };
  // The bought role is not given now: nobody has verified the address here, or its account holds another role.
  const roleDays = (await getCarryPlan(storage, a.appId))?.terms?.[a.role]?.days;
  const full = (await listInvites(storage, a.appId)).length >= MAX_OPEN_INVITES_PER_APP;
  // Decided on the invitation as it is stored when it is written: it can be applied, refunded or cancelled at
  // this moment, and this payment then makes one of its own.
  let out: DeliverOutcome | null = null;
  const refused = (detail: NotGiven): typeof UNCHANGED => { out = { outcome: 'refused', detail }; return UNCHANGED; };
  const invite = await decideInvite(storage, { appId: a.appId, emailHash: hash }, prev => {
    out = null;
    const open = prev && Date.parse(prev.expiresAt) > Date.now() ? prev : null;
    if (!open) {
      if (full) return refused('TOO_MANY_INVITES');
      // Its mail is owed until it has left (mailAppInvite takes the mark off).
      return { emailShown: a.email, role: a.role, invitedBy: a.ownerGhii, paid: a.paid, mailDue: true };
    }
    const sameStripe = !!a.paid.stripeSubscription && open.paid?.stripeSubscription === a.paid.stripeSubscription;
    if (open.role !== a.role && !sameStripe) return refused('OPEN_INVITATION');
    // What the owner had invited them to stays theirs: the days of the role when the invitation named none.
    const days = open.paid || open.term ? undefined : roleDays;
    if (!open.paid && (open.term ? open.term.expiresAt === null : !days)) return refused('MEMBER_WITHOUT_END');
    out = { outcome: 'updated' };
    if (paidAlready(open.paid, a.paid)) return UNCHANGED;
    return {
      emailShown: open.emailShown, role: a.role, note: open.note, invitedBy: open.invitedBy,
      term: open.term ?? (days ? { days } : undefined), paid: open.paid ? joinInvites(open.paid, a.paid) : a.paid,
    };
  });
  return (out as DeliverOutcome | null) ?? invite!;
}

/** Mail a new paid invitation within the owner's allowance, and tell the people who are to know. Answers whether it left. */
async function mailNewInvite(
  storage: Storage, config: AimeatConfig, a: { invite: AppMemberInvite; email: string; ownerGhii: string; account: string | null },
): Promise<boolean> {
  const { invite } = a;
  const counted = nodeContext().email?.enabled ? await takeInviteEmailOnNode(a.ownerGhii) : null;
  const sent = counted && !counted.ok
    ? { emailSent: false, acceptUrl: null }
    : await mailAppInvite(storage, config, invite, { ...await inviteMail(storage, config, invite.appId, a.email), ...(counted ? { turn: counted } : {}) });
  const live = a.account && sent.acceptUrl ? await getMember(storage, invite.appId, a.account) : null;
  if (a.account && sent.acceptUrl) await tellWaitingRole(storage, config, invite, a.account, live?.role ?? '', sent.acceptUrl);
  if (!sent.emailSent) await tellSellerMailWaits(storage, a.ownerGhii, invite);
  return sent.emailSent;
}

/** A step after the right was given: its failure is written to the log and changes nothing the buyer got. */
async function afterGiven(what: string, appId: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (err) {
    logger.error(`membership-deliver: ${what}`, { appId, error: String(err) });
  }
}

/** An open paid invitation after one more payment: both periods, both payments, and the renewal it has. */
function joinInvites(open: PaidInvite, next: PaidInvite): PaidInvite {
  const term = joinPaidTerm({ expiresAt: open.until, paid: { ...memberPaidOf(open, '') } }, next);
  const charges = [...new Set([...open.charges, ...next.charges])].slice(-24);
  const sameStripe = !!next.stripeSubscription && next.stripeSubscription === open.stripeSubscription;
  // A renewal bought with a test card does not renew what a real payment continued.
  const keepsRenewal = open.renews && !sameStripe && !(open.testFrom && !next.testFrom);
  const base = { ...(keepsRenewal ? open : next) };
  delete base.testFrom;
  delete base.added;
  return { ...base, until: term.until, ...(term.testFrom ? { testFrom: term.testFrom } : {}), ...(term.added ? { added: term.added } : {}), charges };
}

/** Why a payment gave nothing, as the seller and the operator read it on the payment's record. */
const NOT_GIVEN: Record<string, string> = {
  MEMBER_WITHOUT_END: 'The buyer has this membership already and it has no end, so the payment could add nothing.',
  OPEN_INVITATION: 'The address has an open invitation to another role of the app.',
  TOO_MANY_INVITES: `The app has ${MAX_OPEN_INVITES_PER_APP} open invitations, which is the most one app can have.`,
  SEATS_FULL: 'Every seat of the role is taken.',
  OWNER: 'The address belongs to the owner of the app.',
  NO_EMAIL: 'The payment names no email address, so nobody can be made a member.',
};
/** The sentence of a refusal code (NotGiven, `OWNER`, `NO_EMAIL`), for a caller that answers the buyer. */
export const notGivenWords = (code: string): string => NOT_GIVEN[code] ?? `The membership could not be given (${code}).`;

/**
 * A payment the seller has and the buyer got nothing for, which this node cannot return itself: a sale on the
 * seller's own Stripe, or an invitation whose person holds the role with no end when they accept. Each payment
 * is recorded for the seller, who is told, as is the operator (undelivered-payment.ts); the seller's refund in
 * Stripe closes the record (membership-end.ts). A period that was free (a trial) is no payment.
 */
export async function recordPaidNotGiven(
  storage: Storage, config: AimeatConfig, a: { appId: string; role: string; paid: PaidInvite; buyer: string; code: string },
): Promise<void> {
  if (a.paid.amount === 0) return;
  const sellerGhii = await resolveGhii(storage, a.appId.split('/')[0] ?? '', config);
  // A Stripe sale names one payment by several references: the first is the one its refund names.
  const payments = a.paid.via === 'stripe' ? a.paid.charges.slice(0, 1) : a.paid.charges;
  for (const trackingCode of payments) {
    await recordUndeliveredPayment({ storage, config }, {
      session: {
        id: a.paid.via === 'stripe' || !a.paid.purchase ? `stripe.${trackingCode}` : a.paid.purchase,
        buyerGhii: a.buyer, sellerGhii, total: a.paid.amount ?? 0, currency: a.paid.currency ?? '',
        items: [{ title: `${appStem(a.appId.split('/')[1] ?? '')} · ${a.role}` }],
      } as unknown as CheckoutSessionRecord,
      trackingCode, rail: a.paid.keptPayment?.handler ?? STRIPE_CHECKOUT_HANDLER_ID,
      refund: { outcome: 'not_possible', detail: 'This server does not return a payment of this kind. The seller returns it in Stripe.' },
      reason: notGivenWords(a.code),
    });
  }
}

/** What an invitation's mail says besides the invitation: the owner's name, the app's address and their language. */
async function inviteMail(storage: Storage, config: AimeatConfig, appId: string, email: string): Promise<InviteMail> {
  const [owner = '', filename = ''] = appId.split('/');
  const ownerGhii = await resolveGhii(storage, owner, config);
  const urls = await resolveAppUrls(config, storage, [{ owner, filename }]);
  return {
    filename, email,
    inviterName: (await storage.getGHII(ownerGhii))?.displayName || owner,
    appUrl: Object.values(urls)[0] ?? `${config.baseUrl}/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}?mode=inline`,
    lang: noticeLang((await displayPrefsFor(storage, ownerGhii)).locale),
  };
}

/** The account at the address holds another role: they are told that a bought one waits for their yes. */
async function tellWaitingRole(storage: Storage, config: AimeatConfig, inv: AppMemberInvite, account: string, from: string, acceptUrl: string): Promise<void> {
  await sendMemberNotice(storage, memberAddress(account, config.nodeId), 'paid_invitation',
    { app: appStem(inv.appId.split('/')[1] ?? ''), role: inv.role, from, date: inv.paid?.until ?? inv.expiresAt },
    { link: acceptUrl.startsWith(config.baseUrl) ? acceptUrl.slice(config.baseUrl.length) : appDeepLink(inv.appId), dates: ['date'] });
}

/** The seller hears that a buyer's mail has not left, and what helps the buyer meanwhile. */
async function tellSellerMailWaits(storage: Storage, ownerGhii: string, inv: AppMemberInvite): Promise<void> {
  const app = appStem(inv.appId.split('/')[1] ?? '');
  await notify(storage, ownerGhii, {
    type: 'membership_mail_waits',
    title: `The mail to a buyer of ${app} has not left yet`,
    body: `The buyer at ${inv.emailShown} paid for the role ${inv.role}, and the invitation could not be mailed. This server tries again each hour. The invitation also works without the mail: when the buyer creates an account with that address and confirms it, they are a member.`,
    i18n: { key: 'membership_mail_waits', vars: { app, role: inv.role, email: inv.emailShown } },
    link: appDeepLink(inv.appId),
  });
}

/**
 * Mail the paid invitations whose mail has not left, each counted against its owner's allowance; an owner
 * whose allowance is used up is left for the next hour. An invitation that waits does not run out
 * meanwhile. Answers how many mails left. Never throws for one invitation.
 */
export async function mailDueInvitations(storage: Storage, config: AimeatConfig): Promise<number> {
  if (!nodeContext().email?.enabled) return 0;
  const { items } = await listAppRecords(storage, NS_INVITE, INVITE_PREFIX);
  const waits = new Set<string>();
  let n = 0;
  for (const row of items) {
    let inv = row.value as AppMemberInvite | null;
    if (!inv?.mailDue || !inv.paid || typeof inv.appId !== 'string') continue;
    const [owner = '', filename = ''] = inv.appId.split('/');
    try {
      const ownerGhii = await resolveGhii(storage, owner, config);
      if (waits.has(ownerGhii) || await deactivatedSince(storage, ownerGhii)) continue;
      if (!(await storage.getApp(ownerGhii, filename))) { await removeInvite(storage, inv.appId, inv.emailHash); continue; }
      const turn = await takeInviteEmailOnNode(ownerGhii);
      if (!turn.ok) { waits.add(ownerGhii); continue; }
      // As it is stored now: it may have been applied, refunded or cancelled since the list was read.
      const { id } = inv;
      let due = false;
      inv = await decideInvite(storage, inv, prev => {
        due = prev?.id === id && !!prev.mailDue && !!prev.paid;
        if (!due || Date.parse(prev!.expiresAt) - Date.now() >= (INVITE_DAYS - 1) * 86_400_000) return UNCHANGED;
        const { emailShown, role, note, invitedBy, term, paid } = prev!;
        return { emailShown, role, note, invitedBy, term, paid };
      });
      if (!inv || !due) continue;
      const sent = await mailAppInvite(storage, config, inv, { ...await inviteMail(storage, config, inv.appId, inv.emailShown), turn });
      if (!sent.emailSent) continue;
      n++;
      const account = await verifiedAccount(storage, inv.emailHash);
      const live = account ? await getMember(storage, inv.appId, account) : null;
      if (account && live?.role && live.role !== inv.role && sent.acceptUrl) await tellWaitingRole(storage, config, inv, account, live.role, sent.acceptUrl);
    } catch (err) {
      logger.warn('membership-deliver: the mail of a paid invitation was not sent, the next hour tries again', { appId: inv?.appId, error: String(err) });
    }
  }
  return n;
}
