/**
 * @file src/commerce/membership-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Selling a role of an app's member plan: the checkout line kind `membership`, and the
 *   subscription source that renews it.
 *
 *   THE PRICE is the app owner's: the carry plan's `sale[role]` (services/app-members/members.ts RoleSale), with
 *   the period in `terms[role].days`. The seller is the app's owner, paid on their own payment setup,
 *   as every priced line is.
 *
 *   A PURCHASE is a checkout line `{ kind: 'membership', app: 'owner/file.html', tool: <role> }`, with
 *   `input.auto_renew` (default true; a one-time role never renews). Completing it writes the buyer's
 *   subscription record (commerce/subscriptions.ts, ext `app~<app key segment>`, plan = the role) and
 *   approves the buyer into the role through the roster's own approval (services/app/member-approve.ts:
 *   the seat cap, the carry plan's grants, the notice, the audit row) with the end date the record
 *   holds. A purchase made while a term of the same role runs continues from its end. The buyer never
 *   names a date: both come from the record this file writes. A role held with no end cannot be bought:
 *   a paid period would only shorten it.
 *
 *   A TEST PAYMENT marks the time it adds, and that time gives no right while the seller takes real
 *   money (commerce/test-payment.ts; Jouni, 2026-12-22).
 *
 *   RENEWAL, CANCEL, A FAILED CHARGE AND A RAISED PRICE are commerce/subscriptions.ts's, the same as for
 *   an extension's plan: this file is the `membership` source it reads. A renewal moves the member's
 *   end date in the same transaction as the period, so the two are one date. A cancel marks the
 *   membership as not renewing; the paid period runs to its end, and the clock ends the membership.
 *
 *   NO PLATFORM FEE: a person selling a membership of their own app to a person is not traffic between
 *   agents (the operator's line of 2026-11-23), so the line says `platformFee: false` and the renewal's
 *   source is fee-free.
 * @structure MEMBERSHIP_EXT_PREFIX · membershipExt · appIdOfMembershipExt · readSoldRole ·
 *   grantPaidMembership · holdMembership · seatRefusal · membershipSellableResolver · membershipSource · renewalStillComes ·
 *   startPaidMembership · notePaidMembership
 * @usage
 *   registerSellableResolver(membershipSellableResolver());
 *   registerSubscriptionSource('membership', membershipSource);
 * @version-history
 *   2026-12-28 — A membership's renewal waits while only the app's owner opens it (SoldRole.ownerOnly; Jouni,
 *     2026-12-28; security review portion 87).
 *   2026-12-23 — A purchase after a refund does not carry the refunded payments; a purchase is one
 *     transaction, so one that fails leaves what the person held before it, and one whose answer was lost
 *     after the commit is not given back (security review portion 43).
 *   2026-12-22 — A purchase by somebody else adds its time and changes nothing the person has; a role held with
 *     no end is not sold and not renewed; a test payment is marked; a paid open invitation holds its seat
 *     (security review portion 34, F-eb40a40a3c, F-9400bcda65, C4, C7, C8).
 *   2026-12-16 — An app the operator hid sells no new membership: readSoldRole answers APP_NOT_FOUND to
 *     the checkout line and the purchase without an account; the renewal (membershipSource.offer) and
 *     the completion of a guest purchase opened before the hide read it with `madeSale` and go on
 *     (security review portion 22, C2, F-8caf6a103a).
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Sellable, SavedPayment } from './types.js';
import { requireOneUnit, type SellableResolver } from './sellable-resolvers.js';
import { CommerceError } from './errors.js';
import { listPaymentHandlers } from './payment-handlers.js';
import { integerMicros } from './money.js';
import { nextPaidPeriod, type PaidRun } from './test-payment.js';
import { isTestPayment, testRailRefusal } from './seller-money-mode.js';
import { noteSubscriptionCharge } from './charge-index.js';
import { PENDING_DAYS } from './renewal-charge.js';
import {
  updateSubscription, readSubscription, withCharge, withTerm, runOf, keptPaymentFor, renewalPossible,
  type SubscriptionRecord, type SubscriptionPlan, type SubscriptionSource,
} from './subscriptions.js';
import {
  getCarryPlan, getMember, getMemberRow, seatsTaken, accountOf, updateMemberRow, holdMemberRow, type AppMemberRecord, type MemberPaid, type RoleSale,
} from '../services/app-members/members.js';
import { approveMember, memberAddress, takeRosterLock } from '../services/app/member-approve.js';
import { listInvites, joinPaid, type PaidInvite } from '../services/app/member-invites.js';
import { syncGrantsForMember } from '../services/app/grant-sync.js';
import { appKeySegment } from '../services/app-record/record-keys.js';
import { appDisplayName, resolveOwnerAppRef } from '../services/app-record/app-ref.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { emitChange } from '../services/event-bus.js';
import { UNCHANGED } from '../services/record-cas.js';
import { logger } from '../utils/logger.js';
import { appSaleRefused } from '../services/app-access/purchase-gate.js';
import { appIsOwnerOnly } from '../services/app-access/access.js';

const OWNER_RE = /^[A-Za-z0-9_-]{1,60}$/;
const FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

/** The subscription record's `ext` for a membership of an app. `~` is in no extension name. */
export const MEMBERSHIP_EXT_PREFIX = 'app~';
export const membershipExt = (appId: string): string => `${MEMBERSHIP_EXT_PREFIX}${appKeySegment(appId)}`;

/** The app (`owner/file.html`) a membership record's `ext` names, or null for another ext. */
export function appIdOfMembershipExt(ext: string): string | null {
  const m = /^app~v2-([0-9a-f]+)$/.exec(ext);
  if (!m) return null;
  const id = Buffer.from(m[1]!, 'hex').toString('utf8');
  return id.includes('/') ? id : null;
}

/** A role the owner sells on this node's checkout, read whole. */
export interface SoldRole {
  appId: string; owner: string; filename: string; role: string;
  sale: RoleSale & { amount: number; currency: string };
  days: number;
  /** The role as a subscription plan: what the renewal charges and extends by. */
  plan: SubscriptionPlan;
  sellerGhii: string;
  /** Only the app's owner opens it now: a renewal waits (read with `madeSale`; nothing new is sold then). */
  ownerOnly: boolean;
}

/**
 * The role `role` of the app `appRef` (`owner/file.html`, or `owner/file`) as its owner sells it now,
 * or the refusal: 404 APP_NOT_FOUND, 404 ROLE_NOT_FOR_SALE (no price on this node's checkout, or no period).
 * An app the operator hid, and one only its owner opens, answers APP_NOT_FOUND to a new sale
 * (services/app-access/purchase-gate.ts appSaleRefused); `opts.madeSale` reads it for a sale already made:
 * the completion of a purchase opened before that, and the renewal of a membership, which goes on for an
 * app the operator hid and waits while `ownerOnly` (Jouni, 2026-12-28).
 */
export async function readSoldRole(
  storage: Storage, config: AimeatConfig, appRef: string, role: string, opts: { madeSale?: boolean } = {},
): Promise<SoldRole> {
  const resolved = await resolveOwnerAppRef(storage, String(appRef ?? ''));
  const slash = resolved.indexOf('/');
  const owner = slash > 0 ? resolved.slice(0, slash) : '';
  const filename = slash > 0 ? resolved.slice(slash + 1) : '';
  if (!OWNER_RE.test(owner) || !FILENAME_RE.test(filename)) {
    throw new CommerceError('INVALID_ITEM', 400, 'membership items need app: "<owner>/<app file>" and tool: "<role>"');
  }
  const ownerGhii = await resolveGhii(storage, owner, config);
  const app = await storage.getApp(ownerGhii, filename);
  if (!app || (!opts.madeSale && appSaleRefused(app))) throw new CommerceError('APP_NOT_FOUND', 404, `No app ${owner}/${filename} on this node.`);
  const appId = `${owner}/${filename}`;
  const plan = await getCarryPlan(storage, appId);
  const sale = plan?.sale?.[role];
  const days = plan?.terms?.[role]?.days;
  if (!sale || typeof sale.amount !== 'number' || !sale.currency || !(typeof days === 'number' && days > 0)) {
    throw new CommerceError('ROLE_NOT_FOR_SALE', 404, `${appDisplayName(filename)} does not sell the role "${role}" on this node.`);
  }
  const title = `${appDisplayName(filename)} · ${role}`;
  return {
    appId, owner, filename, role, days, sellerGhii: ownerGhii, ownerOnly: appIsOwnerOnly(app),
    sale: { ...sale, amount: sale.amount, currency: sale.currency },
    plan: { id: role, title, amount: sale.amount, currency: sale.currency, period_days: days },
  };
}

/** What grantPaidMembership was given. */
export interface PaidMembershipArgs {
  sold: SoldRole;
  buyerGhii: string;
  /** The principal that bought (a person's GHII, or an agent's GAII the renewals are held to). */
  buyerIdentity?: string;
  autoRenew: boolean;
  keptPayment?: { handler: string } & SavedPayment;
  /** The payment reference a refund will name. */
  charge?: string;
  /** Where it was bought: `checkout:<id>`, `guest:<id>`. */
  order: string;
  /** The payment was a test payment (seller-money-mode.ts isTestPayment). */
  test?: boolean;
}

/** The refusal of a role the buyer holds with no end: a paid period would only shorten it. */
const roleWithoutEnd = (role: string): CommerceError =>
  new CommerceError('ROLE_HELD', 409, `You hold the role ${role} already and it has no end, so there is nothing to buy.`);

/**
 * Write the buyer's subscription record and approve them into the role until its end. The approval's refusal
 * (every seat taken) comes before anything is written and is answered, so the checkout refunds.
 */
export async function grantPaidMembership(storage: Storage, config: AimeatConfig, a: PaidMembershipArgs): Promise<GrantOutcome> {
  // One purchase for a person at a time: another one of the same moment reads the end this one wrote.
  const lock = await takeRosterLock(a.sold.appId, `member ${accountOf(a.buyerGhii)}`);
  if (!lock) return { ok: false, status: 503, code: 'MEMBERSHIP_BUSY', message: 'Another purchase of a membership of this app is being completed for you. Try again in a moment.' };
  try {
    return await grantLocked(storage, config, a);
  } finally {
    await lock.release();
  }
}

type GrantOutcome = { ok: true; until: string; autoRenew: boolean } | { ok: false; status: number; code: string; message: string };

async function grantLocked(storage: Storage, config: AimeatConfig, a: PaidMembershipArgs): Promise<GrantOutcome> {
  const { sold } = a;
  const account = accountOf(a.buyerGhii);
  const ext = membershipExt(sold.appId);
  if (a.charge) await noteSubscriptionCharge(storage, sold.sellerGhii, a.charge, { buyer: a.buyerGhii, ext, plan: sold.role });
  let rec: SubscriptionRecord | null = null;
  // The subscription, the row and the free access are one transaction. The checkout gives the payment of a
  // refused or failed purchase back, so what the buyer held before it stays exactly as it was.
  try {
    const approved = await approveMember(storage, config.nodeId, {
      appId: sold.appId, owner: sold.owner, filename: sold.filename, account, role: sold.role,
      approvedBy: sold.owner.toLowerCase(), by: a.buyerIdentity || a.buyerGhii, ownerGhii: sold.sellerGhii, notice: 'purchased',
      purchase: async () => {
        const bought = await writePurchase(storage, config.nodeId, a, account, ext);
        rec = bought.rec;
        return { expiresAt: bought.rec.active_until, paid: bought.paid };
      },
      auditDetail: { via: 'purchase', order: a.order },
    });
    if (!approved.ok) return { ok: false, status: approved.status, code: approved.code, message: approved.message };
  } catch (err) {
    // The connection can break after the commit and before its answer. A stored record that names this payment
    // says that the purchase was written, and then nothing is given back.
    const stored = a.charge ? await readSubscription(storage, a.buyerGhii, ext, sold.role).catch((unread: unknown) => {
      logger.warn('membership-sale: whether a failed purchase was written could not be read', { app: sold.appId, role: sold.role, error: String(unread) });
      return null;
    }) : null;
    if (!stored || stored.refunded_at || !stored.charges?.includes(a.charge!)) throw err;
    logger.warn('membership-sale: a purchase was written although its answer was lost; the buyer was not sent the notice', { app: sold.appId, role: sold.role, error: String(err) });
    rec = stored;
  }
  emitChange('commerce', a.buyerGhii);
  return { ok: true, until: rec!.active_until, autoRenew: rec!.auto_renew };
}

/**
 * What the buyer holds of the app now, held for the open transaction: the subscription first and then the row,
 * in the order a renewal writes them, so two of them never wait for each other. Storage calls only.
 */
export async function holdMembership(storage: Storage, nodeId: string, a: { appId: string; role: string; account: string }): Promise<AppMemberRecord | null> {
  await updateSubscription(storage, memberAddress(a.account, nodeId), membershipExt(a.appId), a.role, cur => (cur ? { ...cur } : UNCHANGED));
  await holdMemberRow(storage, a.appId, a.account);
  return getMember(storage, a.appId, a.account);
}

/** Write the bought period on the buyer's subscription, and answer it with the paid term the member's row gets. */
async function writePurchase(storage: Storage, nodeId: string, a: PaidMembershipArgs, account: string, ext: string): Promise<{ rec: SubscriptionRecord; paid: MemberPaid }> {
  const { sold } = a;
  const now = Date.now();
  const at = new Date(now).toISOString();
  const test = a.test === true;
  const member = await holdMembership(storage, nodeId, { appId: sold.appId, role: sold.role, account });
  const held = member && member.role === sold.role ? member : null;
  if (held && !held.expiresAt) throw roleWithoutEnd(sold.role);
  let before: SubscriptionRecord | null = null;
  let wrote = false;
  const rec = (await updateSubscription(storage, a.buyerGhii, ext, sold.role, (cur) => {
    before = cur;
    const running = cur && !cur.refunded_at ? cur : null;
    // The same payment delivered again adds nothing.
    wrote = !(running && a.charge && running.charges?.includes(a.charge));
    if (!wrote) return { ...running!, updated_at: at };
    const kept = keptPaymentFor(running, a.keptPayment ? { handler: a.keptPayment.handler, saved: a.keptPayment } : undefined, test);
    // A term of the same role that still runs is continued from its end, whichever wrote it.
    return withTerm({
      kind: 'membership', app: sold.appId, role: sold.role,
      ext, plan: sold.role, title: sold.plan.title, seller_ghii: sold.sellerGhii, buyer_ghii: a.buyerGhii,
      amount: sold.sale.amount, currency: sold.sale.currency, period_days: sold.days,
      started_at: running ? running.started_at : at,
      active_until: '', auto_renew: a.autoRenew && !!kept,
      ...(a.buyerIdentity && a.buyerIdentity.includes('#') ? { bought_by: a.buyerIdentity, bought_at: at } : {}),
      ...(kept ? { kept_payment: kept } : {}),
      last_order: a.order,
      // A refunded record's payments bought nothing of this one: their refund reported again would end it.
      charges: a.charge ? withCharge(running?.charges, a.charge) : (running?.charges ?? []),
      updated_at: at,
    }, nextPaidPeriod({ now, days: sold.days, test, runs: [...(running ? [runOf(running)] : []), ...(held ? [rowRun(held)] : [])] }));
  }))!;
  const until = rec.active_until;
  // The first payment of the buyer's own on a term somebody else gave or paid for adds its days to it, so a
  // refund of it takes those days only (member-invites.ts withoutPayment).
  const prior = before as SubscriptionRecord | null;
  const onOthers = !!held && !!a.charge && (!prior || !!prior.refunded_at);
  const added = [
    ...(held?.paid?.added ?? []),
    ...(onOthers && wrote ? [{ refs: [a.charge!], days: (Date.parse(until) - Date.parse(held!.expiresAt!)) / 86_400_000 }] : []),
  ].slice(-24);
  const paid: MemberPaid = {
    via: 'checkout', until, renews: rec.auto_renew, at, role: sold.role,
    charges: [...new Set([...(held?.paid?.charges ?? []), ...(rec.charges ?? [])])].slice(-24),
    ...(added.length ? { added } : {}),
    ...(rec.test_from ? { testFrom: rec.test_from } : {}),
  };
  // A subscription on the owner's own Stripe goes on renewing the membership it renewed before.
  return { rec, paid: held?.paid?.stripeSubscription ? joinPaid(held.paid, paid) : paid };
}

/** A member row's paid term (commerce/test-payment.ts). */
const rowRun = (m: Pick<AppMemberRecord, 'expiresAt' | 'paid'>): PaidRun =>
  ({ until: m.expiresAt ?? '', ...(m.paid?.testFrom ? { testFrom: m.paid.testFrom } : {}) });

/**
 * The refusal of one more buyer of a role with a seat count, before anything is collected: the seats that
 * are taken and the open invitations somebody paid for, which take theirs when they are accepted.
 */
export async function seatRefusal(storage: Storage, sold: SoldRole): Promise<CommerceError | null> {
  const cap = (await getCarryPlan(storage, sold.appId))?.seats?.[sold.role];
  if (typeof cap !== 'number') return null;
  const paidInvites = (await listInvites(storage, sold.appId)).filter(i => i.paid && i.role === sold.role).length;
  if ((await seatsTaken(storage, sold.appId, sold.role)) + paidInvites < cap) return null;
  return new CommerceError('SEATS_FULL', 409, `Every "${sold.role}" seat of ${appDisplayName(sold.filename)} is taken.`);
}

/** The refusals a buyer meets before anything is collected: the owner, a role held with no end, a full role, another paid role. */
async function buyerRefusal(storage: Storage, sold: SoldRole, buyerAccount: string): Promise<CommerceError | null> {
  if (buyerAccount === sold.owner.toLowerCase()) {
    return new CommerceError('MEMBER_IS_OWNER', 409, 'You own this app, so you reach everything in it already.');
  }
  const live = await getMember(storage, sold.appId, buyerAccount);
  if (live && live.role !== sold.role && live.paid?.renews) {
    return new CommerceError('ROLE_HELD', 409, `You hold a renewing membership as ${live.role}. Cancel its renewal first, then buy ${sold.role}.`);
  }
  if (live && live.role === sold.role) return live.expiresAt ? null : roleWithoutEnd(sold.role);
  return seatRefusal(storage, sold);
}

/** The checkout line kind `membership`: one period of a role the app's owner sells. */
export function membershipSellableResolver(): SellableResolver {
  return {
    kind: 'membership',
    async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
      const role = ref.tool ?? ref.offer_id ?? '';
      if (!ref.app || !role) throw new CommerceError('INVALID_ITEM', 400, 'membership items need app: "<owner>/<app file>" and tool: "<role>"');
      requireOneUnit(ref, 'A membership is bought one period at a time.');
      const sold = await readSoldRole(storage, config, ref.app, role);
      const currency = ref.currency && ref.currency.toLowerCase() !== 'morsel' ? ref.currency.toUpperCase() : sold.sale.currency;
      if (currency !== sold.sale.currency) throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `This membership is priced in ${sold.sale.currency}, not ${currency}`);
      if (!listPaymentHandlers().some(h => h.currencies.includes(currency))) {
        throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `No payment handler on this node settles ${currency}`);
      }
      const refused = await buyerRefusal(storage, sold, accountOf(buyerOwner));
      if (refused) throw refused;
      const psp = (await storage.getMemory(sold.sellerGhii, 'commerce.psp'))?.value ?? undefined;
      return {
        kind: 'membership', agentGaii: sold.appId, agentName: sold.filename, offerId: role,
        title: `${sold.plan.title} (${sold.days} days)`, sellerOwner: sold.owner, sellerGhii: sold.sellerGhii,
        unitPrice: integerMicros(sold.sale.amount), tollMorsels: 0, psp,
        platformFee: false,
        async fulfill(ctx, { session, item, payment }) {
          const asked = (item.input as { auto_renew?: unknown } | undefined)?.auto_renew;
          const wrongRail = payment ? testRailRefusal(ctx.config, { handler: payment.handler, psp, liveOnly: true }) : null;
          if (wrongRail) throw wrongRail;
          const out = await grantPaidMembership(ctx.storage, ctx.config, {
            test: !!payment && isTestPayment(ctx.config, { handler: payment.handler, psp }),
            sold, buyerGhii: session.buyerGhii, buyerIdentity: session.buyerIdentity,
            autoRenew: sold.sale.renews && asked !== false,
            ...(payment?.saved ? { keptPayment: { handler: payment.handler, ...payment.saved } } : {}),
            ...(payment?.trackingCode ? { charge: payment.trackingCode } : {}),
            order: `checkout:${session.id}`,
          });
          if (!out.ok) throw new CommerceError(out.code, out.status, out.message);
          const membership = { app: sold.appId, role, until: out.until, auto_renew: out.autoRenew };
          return { result: { membership }, sellerResult: { membership } };
        },
      };
    },
  };
}

/** The subscription source of kind `membership` (commerce/subscriptions.ts). */
export const membershipSource: SubscriptionSource = {
  feeFree: true,
  async offer(storage, config, sub) {
    if (!sub.app || !sub.role || sub.refunded_at) return null;
    // A member the owner removed, or whose role changed, is not charged for the role any more.
    const row = await getMemberRow(storage, sub.app, sub.buyer_ghii);
    if (!row || row.role !== sub.role) return null;
    // Nor one the owner has given the role with no end since: a paid period would shorten it.
    if (!row.expiresAt) return null;
    try {
      // A renewal is a sale already made: it goes on after an operator hid the app, and waits while only
      // the app's owner opens it.
      const sold = await readSoldRole(storage, config, sub.app, sub.role, { madeSale: true });
      return { plan: sold.plan, sellerOwner: sold.owner, ownerOnly: sold.ownerOnly };
    } catch (err) {
      // The role is no longer sold, or the app is gone: nothing to renew. Anything else is a fault.
      if (err instanceof CommerceError && (err.code === 'ROLE_NOT_FOR_SALE' || err.code === 'APP_NOT_FOUND')) return null;
      throw err;
    }
  },
  async extended(storage, sub) {
    await updateMemberRow(storage, sub.app!, sub.buyer_ghii, cur => {
      // A membership the owner has given no end meanwhile keeps none.
      if (!cur || cur.role !== sub.role || !cur.expiresAt) return UNCHANGED;
      const at = new Date().toISOString();
      // An end the owner has set later than this period stays the member's.
      const until = Date.parse(cur.expiresAt) > Date.parse(sub.active_until) ? cur.expiresAt : sub.active_until;
      const paid: MemberPaid = {
        ...(cur.paid ?? {}), via: cur.paid?.via ?? 'checkout', until, renews: sub.auto_renew, at, role: sub.role,
        charges: [...new Set([...(cur.paid?.charges ?? []), ...(sub.charges ?? [])])].slice(-24),
      };
      if (sub.test_from) paid.testFrom = sub.test_from; else delete paid.testFrom;
      // A renewal comes at the end of what was paid before, so what other payments added is used by now.
      delete paid.added;
      return { ...cur, expiresAt: until, updatedAt: at, paid };
    });
  },
  async resumed(storage, config, sub) {
    // The free access that came with the role was taken back while the membership waited (member-sweep.ts).
    const owner = sub.app!.split('/')[0] ?? '';
    await storage.transaction(async () => {
      await holdMemberRow(storage, sub.app!, sub.buyer_ghii);
      const row = await getMember(storage, sub.app!, sub.buyer_ghii);
      if (!row || row.role !== sub.role) return;
      await syncGrantsForMember(storage, {
        providerOwner: owner.toLowerCase(), providerGhii: `${owner}@${config.nodeId}`, consumer: sub.buyer_ghii,
        appId: sub.app!, role: row.role, offeringIds: row.offerings, note: 'membership renewed',
      });
    });
  },
  async cancelled(storage, sub) {
    // A subscription on the owner's own Stripe is stopped there, and goes on renewing until then.
    await updateMemberRow(storage, sub.app!, sub.buyer_ghii, cur => (cur?.paid && cur.role === sub.role && !cur.paid.stripeSubscription
      ? { ...cur, paid: { ...cur.paid, renews: false }, updatedAt: new Date().toISOString() } : UNCHANGED));
  },
};

/**
 * Whether the bought membership of `row` still has a renewal coming after its end: it waited for a
 * deactivated account, or the payment provider has not said whether it charged (renewal-charge.ts), or a
 * subscription on the owner's own Stripe renews it, whose invoice is paid some time after the period ended.
 * Its row stays then (services/app/member-sweep.ts), and its access and free grants stop with the period.
 */
export async function renewalStillComes(storage: Storage, config: AimeatConfig, row: AppMemberRecord, now = Date.now()): Promise<boolean> {
  if (!row.role || row.paid?.renews !== true) return false;
  if (row.paid.stripeSubscription) return !!row.expiresAt && now - Date.parse(row.expiresAt) <= PENDING_DAYS * 86_400_000;
  const sub = await readSubscription(storage, memberAddress(row.owner, config.nodeId), membershipExt(row.appId), row.role);
  return !!sub && renewalPossible(sub, now);
}

/**
 * A paid invitation became a membership (services/app/member-invites.ts): a purchase made without an
 * account that renews gets its subscription record for the new account, so the kept card renews it.
 * The membership itself is already approved to the paid end.
 *
 * A payment for somebody who has a running subscription to the role moves that record's end and is noted
 * on it, and changes nothing else: it goes on renewing with the card and at the price its owner agreed to.
 * Only a subscription that does not renew, or renews with a test card what a real payment continued, takes
 * the renewal of the new payment.
 *
 * Storage calls only: it runs in the transaction that gives the membership, after holdMembership, so a
 * renewal of the same moment adds its period to what this one wrote.
 */
export async function startPaidMembership(
  storage: Storage, config: AimeatConfig, args: { appId: string; role: string; account: string; paid: PaidInvite },
): Promise<void> {
  const { paid } = args;
  const buyerGhii = `${args.account}@${config.nodeId}`;
  const sellerGhii = await resolveGhii(storage, args.appId.split('/')[0] ?? '', config);
  const ext = membershipExt(args.appId);
  const card = paid.via === 'checkout' && paid.keptPayment && typeof paid.amount === 'number' && paid.currency && paid.periodDays
    ? { amount: paid.amount, currency: paid.currency, period_days: paid.periodDays, kept_payment: paid.keptPayment } : null;
  const at = new Date().toISOString();
  const order = `guest:${paid.purchase ?? paid.charges[0] ?? ''}`;
  await updateSubscription(storage, buyerGhii, ext, args.role, (cur) => {
    // One whose renewal still comes is running too: that renewal then continues from the new end.
    const running = cur && !cur.refunded_at && (Date.parse(cur.active_until) > Date.now() || renewalPossible(cur, Date.now())) ? cur : null;
    if (!running && !card) return UNCHANGED;
    const charges = [...new Set([...(running?.charges ?? []), ...paid.charges])].slice(-24);
    // `paid` carries the end of everything the person holds; a renewal written meanwhile reaches further.
    const term = running && Date.parse(running.active_until) > Date.parse(paid.until)
      ? runOf(running) : { until: paid.until, ...(paid.testFrom ? { testFrom: paid.testFrom } : {}) };
    const keeps = !!running && ((running.auto_renew && !(running.test_from && !paid.testFrom)) || !card);
    if (keeps) return withTerm({ ...running, charges, last_order: order, updated_at: at }, term);
    return withTerm({
      kind: 'membership', app: args.appId, role: args.role, ext, plan: args.role,
      title: `${appDisplayName(args.appId.split('/')[1] ?? '')} · ${args.role}`,
      seller_ghii: sellerGhii, buyer_ghii: buyerGhii,
      ...card!, started_at: running?.started_at ?? at, active_until: '', auto_renew: paid.renews,
      last_order: order, charges, updated_at: at,
    }, term);
  });
}

/**
 * Note the payments of a paid term for a later refund (commerce/charge-index.ts), before the transaction that
 * gives the membership: a renewal writes its note before the subscription, so a note written while the
 * subscription is held could wait for the renewal that waits for it. Nothing when no subscription will name them.
 */
export async function notePaidMembership(
  storage: Storage, config: AimeatConfig, args: { appId: string; role: string; account: string; paid: PaidInvite },
): Promise<void> {
  const buyer = `${args.account}@${config.nodeId}`;
  const ext = membershipExt(args.appId);
  if (!args.paid.keptPayment && !(await readSubscription(storage, buyer, ext, args.role))) return;
  const sellerGhii = await resolveGhii(storage, args.appId.split('/')[0] ?? '', config);
  for (const c of args.paid.charges) await noteSubscriptionCharge(storage, sellerGhii, c, { buyer, ext, plan: args.role });
}
