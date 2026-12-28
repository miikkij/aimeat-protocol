/**
 * @file src/commerce/subscriptions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A recurring payment: a reader subscribes to a creator or a studio for a period and
 *   reads all their paid episodes while it runs (Comicland v3 A-5, KAU-03).
 *
 *   THE PLAN belongs to an extension, because the extension knows its creators and studios: it writes
 *   `subscription.plans` in its own namespace (`ext:{name}`), which only it can write, as
 *   `{ plans: [{ id, title, amount, currency, period_days, beneficiaries? }] }` (amount in 6-decimal
 *   micro-units). The seller is the extension's owner, paid on their own payment setup, as for every
 *   priced action. `beneficiaries` names who shares the plan's revenue ({ ghii, weight, note }), the
 *   way an action's result names them; the seller's split on the coordinate (extension, `subscription`)
 *   decides how large the shared part is, so a plan can only redirect a share the seller committed.
 *
 *   A PURCHASE is a checkout line `{ kind: 'subscription', app: <extension>, tool: <plan id> }`, with
 *   `input.auto_renew` (default true). Completing it writes the buyer's record
 *   `commerce.subscription.{extension}.{plan}` (a service-owned key, so nobody but this file sets an
 *   end date) and extends `active_until` by one period from now or from the current end, whichever is
 *   later. With automatic renewal the card is kept at the payment provider on the seller's account.
 *
 *   RENEWAL is the node's job, not the payment provider's (the rule package renewals follow):
 *   runSubscriptionRenewals() charges the kept card three days before the end, once per period, and
 *   books the plan's beneficiaries. A plan whose price went up since the buyer agreed is charged only
 *   after the buyer allows the new price with one press. A failed charge tells the buyer once per period and is tried again
 *   each day; the subscription ends at its date by itself. Cancelling stops renewal and keeps the
 *   period that was paid for, also when the cancel lands while a daily run is in progress. A charge
 *   whose period could not be written is refunded, or, when the refund does not go through, kept for
 *   the seller as an undelivered payment and never charged again. Both sides are told of a renewal. An
 *   extension plan's renewal books the operator's fee as its first period does (Jouni, 2026-12-22).
 *
 *   A RENEWAL THAT CANNOT BE MADE NOW: it waits while the seller's or the buyer's account is deactivated
 *   and while only its owner opens the app that the membership is for or that the plan's extension serves
 *   (Jouni, 2026-12-28), and one the provider did not answer about is asked about again
 *   (commerce/renewal-charge.ts). The paid period runs to its own date meanwhile.
 *
 *   A TEST PAYMENT marks the time it adds (`test_from`), and that time gives no right while the seller
 *   takes real money (commerce/test-payment.ts; Jouni, 2026-12-22).
 *
 *   READING: an extension sees the caller's running subscriptions to it on `ctx.caller.subscriptions`
 *   (services/extension/invoke.ts); the buyer lists and cancels theirs on /v1/commerce/subscriptions.
 * @structure PLANS_KEY · SUBSCRIPTION_PREFIX · SubscriptionSource · registerSubscriptionSource ·
 *   readSubscription · updateSubscription · withCharge · runOf · withTerm · keptPaymentFor · readPlan ·
 *   subscriptionSellableResolver · activeSubscriptions · listSubscriptions · cancelSubscription ·
 *   runSubscriptionRenewals · renewalPossible · allowRaisedPrice
 * @version-history
 *   2026-12-28 — A renewal waits, and charges nothing, while only the app's owner opens the app (waitOf;
 *     security review portion 87).
 *   2026-12-28 — A line whose extension was read already sells that one's plan (sellable-resolvers.ts extensionOfLine).
 *   2026-12-27 — A plan of a closed account opens no new sale (consumer accounts phase 5).
 *   2026-12-26 — A renewal's income is written in the renewal's own transaction (security review portion U3).
 *   2026-12-26 — An extension's plan is neither sold nor renewed while the operator has extensions turned
 *     off, as with an extension its owner switched off (services/feature-switch/shipped.ts; U8).
 *   2026-12-25 — A renewal charged while the seller's account was erased gives no period and books nothing
 *     under the erased name: its charge goes back, or the operator is told.
 *   2026-12-25 — A plan is bought by every address of its extension (services/component-address/address.ts) and kept
 *     under the stored name.
 *   2026-12-23 — A renewal whose subscription ended while the card was being charged (the account was erased, or
 *     an earlier payment was refunded) gives no period and its charge goes back. A charge is noted before it is
 *     asked for (renewal-notes.ts): one a stopped process left behind is asked about after the period's end
 *     too, and goes back when the renewal does not come any more (security review portion 36).
 *   2026-12-23 — The fee and the shares of a renewal name their payment and say whether it was a test
 *     payment (security review portion 43, F-52cac75f0b). A purchase after a refund does not carry the
 *     refunded payments.
 *   2026-12-22 — A renewal books the seller's income (sale-income.ts).
 *   2026-12-22 — A renewal waits for a deactivated account and asks again about an unanswered charge, books the
 *     operator's fee, tells both sides, and reads every page; two purchases at once each add a period; a
 *     quantity above 1 is refused; a test payment is marked; a subscription belongs to the extension of the
 *     account that sold it; the plan of an app the operator hid is not sold (security review portion 34,
 *     F-902f326320, F-c64d9ed2c1, F-16fa8c1f54, F-f00197d594, F-d8e0a997ad, F-d1243c19fb, C1, C4, C10, C11).
 *   2026-12-17 — A plan bought on the checkout keeps its payment's reference in `charges`, as a renewal does,
 *     so a full refund of the purchase ends the subscription (commerce/membership-end.ts; secaudit portion
 *     28, coherence Q3).
 *   2026-11-27 — The plan comes from a SubscriptionSource: an extension's plan (as before) or, for a
 *     record of kind `membership`, a sold role of an app's member plan (commerce/membership-sale.ts).
 *     A renewal runs the source's `extended` in its transaction (the membership's end date moves with
 *     the period), takes no platform fee from a fee-free source, and keeps the payment references a
 *     refund names (`charges`) (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-11-10 — The three renewal notices open the wallet; they had no link (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-08 — The claim on a period reads the stored auto_renew and kept card, so a cancel stored
 *     after the daily run read its list is not charged; a renewal charged whose period write failed is
 *     refunded, or kept as an undelivered payment for the seller and the operator and marked so no
 *     later run charges it again (secaudit2026nov08b round 15, claimPeriod:cancelled-subscription-
 *     still-claimed, renewOne:charged-renewal-failed-write-unrecorded).
 *   2026-11-08 — A renewal claims its period on the record's version before the card is charged, so
 *     two renewals of one period at the same moment (two daily runs, or the buyer's allow of a raised
 *     price beside the daily run) charge and extend it once (secaudit2026nov08 round 14,
 *     subscriptions:renewal-deliver-not-bound-to-period).
 *   2026-11-04 — A renewal's write and its beneficiary booking commit in one transaction
 *     (commerce/settle-purchase.ts; codebase analysis 2026-11-03, item B2).
 *   v1.2.1 — 2026-10-27 — A plan whose period got shorter at an amount that does not fall with it is a
 *     higher price per day and waits for the buyer the same way; allowRaisedPrice checks and records
 *     the period the buyer was asked about (secaudit2026oct26).
 *   v1.2.0 — 2026-10-25 — A renewal whose plan price went up since the buyer agreed (or whose currency
 *     changed) is not charged: the buyer is asked with one press (subscription-price-ask.ts), and
 *     allowRaisedPrice() makes the new price the agreed one and renews at once. The same or a lower
 *     price renews as before (secaudit2026oct22, renewal-skips-agent-limit, the price part).
 *   v1.1.0 — 2026-10-25 — A renewal of a plan an agent bought (bought_by) is reserved against the
 *     agent's daily limit right before the charge and released when the charge fails; a refusal tells
 *     the owner once per period (secaudit2026oct22).
 *   v1.0.0 — 2026-10-18 — Initial (Comicland v3 A-5).
 */
import type { AimeatConfig } from '../config.js';
import type { AppRecord, ExtensionRecord, Storage } from '../storage/interface.js';
import { releaseAgentPurchase } from './agent-purchase-limit.js';
import {
  buyerAccountOf, chargeRenewal, closedAccountOf, renewalDue, tellSellerOfRenewal, unnotedClaim, type PendingRenewal, type RenewalClaim, type RenewalWait,
} from './renewal-charge.js';
import { dropRenewalNote, readRenewalNote } from './renewal-notes.js';
import { settleLeftRenewals, type LeftRenewalHooks } from './renewal-left-charges.js';
import { nextPaidPeriod, countedEnd, testPaymentsCount, TEST_PURCHASE, type PaidRun } from './test-payment.js';
import { isTestPayment, testRailRefusal } from './seller-money-mode.js';
import { noteSubscriptionCharge, buildChargeIndexOnce } from './charge-index.js';
import { agentSessionCaller } from '../services/caller-context.js';
import type { Sellable, SavedPayment, PaymentContext, PaymentHandler, CheckoutSessionRecord } from './types.js';
import { paymentAccounts } from './payment-accounts.js';
import { refundCollected, recordUndeliveredPayment, UNDELIVERED_PREFIX } from './undelivered-payment.js';
import { extensionOfLine, requireOneUnit, type SellableResolver } from './sellable-resolvers.js';
import { CommerceError } from './errors.js';
import { getPaymentHandler, listPaymentHandlers } from './payment-handlers.js';
import { integerMicros, percentFee, formatMoneyMajor } from './money.js';
import { resolveGatedAppRef } from '../services/extension-access/members-only.js';
import { appSaleRefused } from '../services/app-access/purchase-gate.js';
import { appIsOwnerOnly } from '../services/app-access/access.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { isSameAccount } from '../utils/same-account.js';
import { localAccountName } from '../utils/gaii.js';
import type { DynamicDesignation } from './beneficiary-split.js';
import { settlePurchase } from './settle-purchase.js';
import { takeBackEarlierRefund } from './sale-refund-books.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { notify, type NotifyInput } from '../services/notify.js';
import { emitChange } from '../services/event-bus.js';
import { logger } from '../utils/logger.js';
import { extensionOff } from '../services/feature-switch/shipped.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { contentWithheld } from '../storage/withheld.js';
import { priceRose, askBuyerForPrice, type SubscriptionPriceQuestion } from './subscription-price-ask.js';

/** Where a renewal notice leads: the wallet, with the purchases. No page lists subscriptions on their own. */
const SUBSCRIPTION_LINK = '/v1/profile?tab=wallet';

/** Where an extension keeps its plans, in its own namespace. */
export const PLANS_KEY = 'subscription.plans';
/** The buyer's records, one per (extension, plan). Service-owned (utils/reserved-keys.ts). */
export const SUBSCRIPTION_PREFIX = 'commerce.subscription.';
/** The split coordinate's action for every plan of one extension. */
export const SUBSCRIPTION_ACTION = 'subscription';

export interface SubscriptionPlan {
  id: string;
  title: string;
  amount: number;
  currency: string;
  period_days: number;
  beneficiaries?: Array<{ ghii: string; weight?: number; note?: string }>;
}

export interface SubscriptionRecord {
  /**
   * Which plan source this renews (SubscriptionSource). Absent: an extension's plan. `membership`: a
   * role of an app's member plan (commerce/membership-sale.ts), with `ext` = `app~<app key segment>`
   * and `plan` = the role.
   */
  kind?: 'membership';
  /** membership: the app (`owner/file.html`) and the role bought. */
  app?: string;
  role?: string;
  /** The payment references of the purchase and its renewals (newest last), which a refund names. */
  charges?: string[];
  /** When a refund ended it (commerce/membership-sale.ts endMembershipsByCharge). */
  refunded_at?: string;
  ext: string;
  plan: string;
  title: string;
  seller_ghii: string;
  buyer_ghii: string;
  amount: number;
  currency: string;
  period_days: number;
  started_at: string;
  active_until: string;
  /** What runs after this moment was paid with a test payment, and counts only while the seller takes test money (commerce/test-payment.ts). */
  test_from?: string;
  auto_renew: boolean;
  /** The agent that bought it, whose daily limit each renewal is held to; absent for a person. */
  bought_by?: string;
  /** When it did; `started_at` stays from the first purchase. Absent on one bought before 2026-12-23. */
  bought_at?: string;
  /** The card kept at the payment provider on the seller's account, and the handler that charges it. */
  kept_payment?: { handler: string } & SavedPayment;
  last_order?: string;
  last_failure?: { at: string; reason: string };
  /** The buyer was asked about a raised price for this period (commerce/subscription-price-ask.ts). */
  price_question?: SubscriptionPriceQuestion;
  /** The renewal charging this period now: its reference and when it claimed the period (claimPeriod). */
  renewing?: RenewalClaim;
  /**
   * A renewal that charged the card, could not record the period and could not return the charge
   * (chargedNotRecorded): no later run charges this reference again. The seller holds the
   * undelivered-payment record under the same reference.
   */
  unsettled_renewal?: { reference: string; tracking_code: string; at: string };
  /** The renewal waits (a deactivated account, an app only its owner opens), or the provider did not say whether it charged (renewal-charge.ts). */
  renewal_waits?: RenewalWait;
  pending_renewal?: PendingRenewal;
  updated_at: string;
}

const subKey = (ext: string, plan: string): string => `${SUBSCRIPTION_PREFIX}${ext}.${plan}`;

/**
 * Where a subscription's plan comes from, and what follows from a renewal or a cancel. The renewal,
 * the raised-price question, the failed charge and the charged-not-recorded refund are this file's
 * and the same for every source; a source answers what the plan is now and who sells it.
 */
export interface SubscriptionSource {
  /**
   * The plan as its seller offers it now, and the seller's account; null when it is no longer offered.
   * `ownerOnly`: only its owner opens the app the plan is for, so a renewal waits.
   */
  offer(storage: Storage, config: AimeatConfig, sub: SubscriptionRecord): Promise<OfferedPlan | null>;
  /** Storage calls only: runs in the renewal's transaction, after the period was extended. */
  extended?(storage: Storage, sub: SubscriptionRecord): Promise<void>;
  /** After a renewal that came when the paid period had ended already (a wait, an unanswered charge). */
  resumed?(storage: Storage, config: AimeatConfig, sub: SubscriptionRecord): Promise<void>;
  /** After the buyer's cancel was stored. */
  cancelled?(storage: Storage, sub: SubscriptionRecord): Promise<void>;
  /** No platform fee is taken out of the seller's net (an app's own membership). */
  feeFree?: boolean;
}

/** What a source answers about a plan (SubscriptionSource.offer). */
export interface OfferedPlan { plan: SubscriptionPlan; sellerOwner: string; ownerOnly: boolean }

/** The app the extension serves (services/extension-access/members-only.ts), as its name and its record; null when it serves none. */
async function appServedBy(storage: Storage, config: AimeatConfig, ext: ExtensionRecord): Promise<{ ref: string; app: AppRecord | null } | null> {
  const ref = await resolveGatedAppRef(storage, ext);
  if (!ref) return null;
  const [appOwner = '', filename = ''] = ref.split('/');
  return { ref, app: await storage.getApp(await resolveGhii(storage, appOwner, config), filename) };
}

/** An extension's plan, sold by the extension's installer (the source this file began with). */
const extensionSource: SubscriptionSource = {
  async offer(storage, config, sub) {
    const plan = await readPlan(storage, sub.ext, sub.plan);
    const ext = await storage.getExtension(sub.ext);
    if (ext && await extensionOff(storage, config, ext)) return null;
    // An extension of the same name that another account installed since is not what the buyer subscribed to.
    if (!plan || !ext || ext.status !== 'active' || !isSameAccount(ext.installedBy, sub.seller_ghii)) return null;
    return { plan, sellerOwner: ext.installedBy, ownerOnly: appIsOwnerOnly((await appServedBy(storage, config, ext))?.app) };
  },
};

// process-local: nothing breaks with a second process; every process registers the same sources at boot (server-bootstrap/commerce-rails.ts).
const sources = new Map<string, SubscriptionSource>();
/** Register the source of one record kind (commerce/membership-sale.ts registers `membership`). */
export function registerSubscriptionSource(kind: NonNullable<SubscriptionRecord['kind']>, source: SubscriptionSource): void {
  sources.set(kind, source);
}
const sourceOf = (sub: SubscriptionRecord): SubscriptionSource => (sub.kind ? sources.get(sub.kind) : undefined) ?? (sub.kind ? noSource : extensionSource);
/** A record whose source is not registered on this node renews nothing. */
const noSource: SubscriptionSource = { async offer() { return null; } };

/** The buyer's record of one (ext, plan), or null. */
export async function readSubscription(storage: Storage, ownerGhii: string, ext: string, plan: string): Promise<SubscriptionRecord | null> {
  return readRecord(storage, ownerGhii, ext, plan);
}
/** Change a buyer's record on its version; storage calls only. */
export async function updateSubscription(
  storage: Storage, ownerGhii: string, ext: string, plan: string,
  mutate: (cur: SubscriptionRecord | null) => SubscriptionRecord | typeof UNCHANGED,
): Promise<SubscriptionRecord | null> {
  return updateRecord(storage, ownerGhii, subKey(ext, plan), parseRecord, mutate, { tag: SUBSCRIPTION_ACTION });
}
/** Keep the newest payment references on a record, a bounded list. */
export const withCharge = (charges: string[] | undefined, ref: string): string[] => [...(charges ?? []).filter(c => c !== ref), ref].slice(-24);

/** A plan an extension published, checked for shape; null when it is not there or not usable. */
export async function readPlan(storage: Storage, ext: string, planId: string): Promise<SubscriptionPlan | null> {
  const value = (await storage.getMemory(`ext:${ext}`, PLANS_KEY))?.value as { plans?: unknown } | undefined;
  const plans = Array.isArray(value?.plans) ? value!.plans as Array<Record<string, unknown>> : [];
  const p = plans.find(x => x && x.id === planId);
  if (!p) return null;
  const amount = Number(p.amount);
  const period = Number(p.period_days);
  if (!Number.isInteger(amount) || amount <= 0 || !Number.isInteger(period) || period < 1 || period > 366 || typeof p.currency !== 'string') return null;
  return {
    id: planId, title: typeof p.title === 'string' && p.title ? p.title.slice(0, 200) : planId,
    amount, currency: p.currency.toUpperCase(), period_days: period,
    ...(Array.isArray(p.beneficiaries) ? { beneficiaries: p.beneficiaries as SubscriptionPlan['beneficiaries'] } : {}),
  };
}

async function readRecord(storage: Storage, ownerGhii: string, ext: string, plan: string): Promise<SubscriptionRecord | null> {
  return parseRecord((await storage.getMemory(ownerGhii, subKey(ext, plan)))?.value);
}

function parseRecord(value: unknown): SubscriptionRecord | null {
  const v = value as SubscriptionRecord | undefined;
  return v && typeof v.active_until === 'string' ? v : null;
}

/** A subscription's paid term (commerce/test-payment.ts), and the record with another one. */
export const runOf = (sub: SubscriptionRecord): PaidRun => ({ until: sub.active_until, ...(sub.test_from ? { testFrom: sub.test_from } : {}) });
export function withTerm(rec: SubscriptionRecord, term: PaidRun): SubscriptionRecord {
  const out = { ...rec, active_until: term.until };
  if (term.testFrom) out.test_from = term.testFrom; else delete out.test_from;
  return out;
}

/** The card a purchase leaves on the record: its own, else the one kept before; a test card is not kept past a real payment. */
export function keptPaymentFor(
  before: SubscriptionRecord | null, payment: { handler: string; saved?: SavedPayment } | undefined, test: boolean,
): SubscriptionRecord['kept_payment'] {
  if (payment?.saved) return { handler: payment.handler, ...payment.saved };
  return before?.test_from && !test ? undefined : before?.kept_payment;
}

/** The plan's payees, as the designations a split reads. */
function designationsOf(plan: { beneficiaries?: SubscriptionPlan['beneficiaries'] }): DynamicDesignation[] {
  return (plan.beneficiaries ?? [])
    .filter(b => b && typeof b.ghii === 'string' && b.ghii.includes('@'))
    .map(b => ({ ghii: b.ghii, weight: typeof b.weight === 'number' && b.weight > 0 ? b.weight : 1, ...(b.note ? { note: String(b.note).slice(0, 200) } : {}) }));
}

/** The checkout line kind `subscription`: one period of an extension's plan. */
export function subscriptionSellableResolver(): SellableResolver {
  return {
    kind: 'subscription',
    async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
      const asked = ref.app ?? '';
      const planId = ref.tool ?? ref.offer_id ?? '';
      if (!asked || !planId) throw new CommerceError('INVALID_ITEM', 400, 'subscription items need app: "<extension>" and tool: "<plan id>"');
      requireOneUnit(ref, 'A subscription is bought one period at a time.');
      const ext = await extensionOfLine(storage, ref, buyerOwner);
      if (!ext || ext.status !== 'active' || contentWithheld(ext.installedBy, 'extension', ext.name)) throw new CommerceError('EXT_NOT_FOUND', 404, `Extension "${asked}" is not installed/active`);
      const off = await extensionOff(storage, config, ext);
      if (off) throw new CommerceError(off.code, off.status, off.message, off.details);
      // The plan is read, and the subscription kept, under the stored name: what the extension's runs read.
      const extName = ext.name;
      // An app the operator hid, or one only its owner opens, opens no new sale, and the plan of the
      // extension that serves it is one (Jouni, 2026-12-22). A subscription that runs goes on and renews
      // after the operator's hiding, and its renewal waits while only the owner opens the app (waitOf).
      const served = await appServedBy(storage, config, ext);
      if (served && appSaleRefused(served.app)) throw new CommerceError('APP_NOT_FOUND', 404, `No app ${served.ref} on this node.`);
      const plan = await readPlan(storage, extName, planId);
      if (!plan) throw new CommerceError('PLAN_NOT_FOUND', 404, `"${extName}" offers no subscription "${planId}"`);
      const currency = ref.currency && ref.currency !== 'morsel' ? ref.currency : plan.currency;
      if (currency !== plan.currency) throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `This subscription is priced in ${plan.currency}, not ${currency}`);
      if (!listPaymentHandlers().some(h => h.currencies.includes(currency))) {
        throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `No payment handler on this node settles ${currency}`);
      }
      const sellerOwner = ext.installedBy;
      const sellerGhii = `${sellerOwner}@${config.nodeId}`;
      const psp = (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined;
      return {
        kind: 'subscription', agentGaii: extName, agentName: extName, offerId: planId,
        title: `${plan.title} (${plan.period_days} days)`, sellerOwner, sellerGhii,
        unitPrice: integerMicros(plan.amount), tollMorsels: 0, psp,
        async fulfill(ctx, { session, item, payment }) {
          const autoRenew = (item.input as { auto_renew?: unknown } | undefined)?.auto_renew !== false;
          const wrongRail = payment ? testRailRefusal(ctx.config, { handler: payment.handler, psp, liveOnly: true }) : null;
          if (wrongRail) throw wrongRail;
          const test = !!payment && isTestPayment(ctx.config, { handler: payment.handler, psp });
          const charge = payment?.trackingCode;
          if (charge) await noteSubscriptionCharge(ctx.storage, sellerGhii, charge, { buyer: session.buyerGhii, ext: extName, plan: planId });
          const now = Date.now();
          // Built from the record it is written over: two purchases at the same moment each add their period.
          const rec = (await updateSubscription(ctx.storage, session.buyerGhii, extName, planId, cur => {
            // The same payment delivered again adds nothing.
            if (cur && charge && !cur.refunded_at && cur.charges?.includes(charge)) return UNCHANGED;
            // What was sold by another account was for its extension of this name.
            const before = cur && isSameAccount(cur.seller_ghii, sellerGhii) ? cur : null;
            const kept = keptPaymentFor(before, payment, test);
            const paidBefore = before?.refunded_at ? undefined : before?.charges;
            return withTerm({
              ext: extName, plan: planId, title: plan.title, seller_ghii: sellerGhii, buyer_ghii: session.buyerGhii,
              amount: plan.amount, currency, period_days: plan.period_days,
              started_at: before?.started_at ?? new Date(now).toISOString(),
              active_until: '',
              auto_renew: autoRenew && !!payment?.saved,
              ...(session.buyerIdentity && session.buyerIdentity.includes('#') ? { bought_by: session.buyerIdentity, bought_at: new Date(now).toISOString() } : {}),
              ...(kept ? { kept_payment: kept } : {}),
              last_order: `checkout:${session.id}`,
              // The payment's reference, so a full refund of it ends the subscription (commerce/membership-end.ts). A
              // refunded record's payments bought nothing of this one: their refund reported again would end it.
              ...(charge ? { charges: withCharge(paidBefore, charge) } : paidBefore ? { charges: paidBefore } : {}),
              updated_at: new Date(now).toISOString(),
            }, nextPaidPeriod({ now, days: plan.period_days, runs: before ? [runOf(before)] : [], test }));
          }))!;
          emitChange('commerce', session.buyerGhii);
          const named = designationsOf(plan);
          return {
            result: {
              subscription: { ext: extName, plan: planId, active_until: rec.active_until, auto_renew: rec.auto_renew },
              ...(named.length ? { _revenue: { beneficiaries: named } } : {}),
            },
            sellerResult: { subscription: { ext: extName, plan: planId, active_until: rec.active_until } },
          };
        },
      };
    },
  };
}

/** How far a subscription reaches now: the part a test payment bought only while its seller takes test money. */
async function reachesTo(storage: Storage, sub: SubscriptionRecord): Promise<string> {
  return sub.test_from ? countedEnd(runOf(sub), await testPaymentsCount(storage, sub.seller_ghii)) : sub.active_until;
}

/**
 * The caller's running subscriptions to one extension, for ctx.caller.subscriptions. `seller` is the
 * account that installed it (a GHII or a bare name): a subscription sold by another account was for its
 * extension of this name, and pays nothing for this one.
 */
export async function activeSubscriptions(
  storage: Storage, ownerGhii: string, ext: string, now = Date.now(), seller?: string,
): Promise<Array<{ plan: string; active_until: string }>> {
  const rows = (await storage.listMemory(ownerGhii, { prefix: `${SUBSCRIPTION_PREFIX}${ext}.` }))
    .map(r => r.value as SubscriptionRecord)
    .filter(v => v && v.ext === ext && Date.parse(v.active_until) > now && (!seller || isSameAccount(v.seller_ghii, seller)));
  const out: Array<{ plan: string; active_until: string }> = [];
  for (const v of rows) {
    const until = await reachesTo(storage, v);
    if (Date.parse(until) > now) out.push({ plan: v.plan, active_until: until });
  }
  return out;
}

/** What the buyer is shown: every subscription of theirs, running or ended, without card ids. */
export async function listSubscriptions(storage: Storage, ownerGhii: string, now = Date.now()) {
  const rows = (await storage.listMemory(ownerGhii, { prefix: SUBSCRIPTION_PREFIX }))
    .map(r => r.value as SubscriptionRecord).filter(v => v && typeof v.active_until === 'string');
  return Promise.all(rows.map(async v => {
    const until = await reachesTo(storage, v);
    return {
      // A membership names the app and the role it was bought for (commerce/membership-sale.ts).
      ...(v.kind === 'membership' ? { kind: v.kind, app: v.app, role: v.role } : {}),
      ...(v.refunded_at ? { refunded_at: v.refunded_at } : {}),
      seller: v.seller_ghii,
      ext: v.ext, plan: v.plan, title: v.title, amount: v.amount, currency: v.currency, period_days: v.period_days,
      started_at: v.started_at, active_until: until, active: Date.parse(until) > now,
      auto_renew: v.auto_renew, ...(v.last_failure ? { last_failure: v.last_failure } : {}),
      // Bought with a test payment; `reason` when that is why it does not run (commerce/test-payment.ts).
      ...(v.test_from ? { test: true } : {}),
      ...(until !== v.active_until && Date.parse(v.active_until) > now && Date.parse(until) <= now ? { reason: TEST_PURCHASE } : {}),
      // Its renewal waits: an account is deactivated (whose, and since when), or only its owner opens the
      // app (`app`, and since when the renewal waits for it), or the provider has not said whether it
      // charged the card (commerce/renewal-charge.ts).
      ...(v.auto_renew && v.renewal_waits?.period === v.active_until ? { renewal_waits: { for: v.renewal_waits.who, since: v.renewal_waits.since } } : {}),
      ...(v.pending_renewal?.reference === renewalReference(v) ? { renewal_unknown: true } : {}),
      // A raised price this period's renewal asked the buyer about (subscription-price-ask.ts).
      ...(v.price_question && v.price_question.period === v.active_until ? { price_question: v.price_question } : {}),
    };
  }));
}

/** Stop the renewal; the period paid for runs to its end. Null when the buyer has no such subscription. */
export async function cancelSubscription(storage: Storage, ownerGhii: string, ext: string, plan: string) {
  const rec = await updateRecord(storage, ownerGhii, subKey(ext, plan), parseRecord,
    cur => cur ? { ...cur, auto_renew: false, updated_at: new Date().toISOString() } : UNCHANGED, { tag: SUBSCRIPTION_ACTION });
  if (!rec) return null;
  const after = sourceOf(rec).cancelled;
  if (after) await after(storage, rec).catch(err => logger.warn('subscriptions: the cancel was stored, its follow-up failed', { ext, plan, error: String(err) }));
  emitChange('commerce', ownerGhii);
  return { ext, plan, active_until: rec.active_until, auto_renew: false };
}

export interface SubscriptionRenewalOutcome { buyer: string; ext: string; plan: string; result: 'renewed' | 'failed' | 'skipped'; detail?: string }

/** Charge and extend every subscription whose renewal is due. Never throws. */
export async function runSubscriptionRenewals(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<SubscriptionRenewalOutcome[]> {
  const out: SubscriptionRenewalOutcome[] = [];
  const began = Date.now();
  await buildChargeIndexOnce(storage, SUBSCRIPTION_PREFIX)
    .catch(err => logger.warn('subscriptions: the payments of older subscriptions were not noted; the next run tries again', { error: String(err) }));
  // Every page: a read of the first 10 000 records left the subscriptions after them without a renewal.
  const { items } = await listAllMemoryPages(storage, { prefix: SUBSCRIPTION_PREFIX });
  for (const row of items) {
    const sub = row.value as SubscriptionRecord;
    if (!sub || !renewalPossible(sub, now)) continue;
    const reference = renewalReference(sub);
    const base = { buyer: sub.buyer_ghii, ext: sub.ext, plan: sub.plan };
    if (sub.last_order === reference) { out.push({ ...base, result: 'skipped', detail: 'already renewed for this period' }); continue; }
    try {
      out.push({ ...base, ...await renewOne(storage, config, sub, reference, now, now + Date.now() - began) });
    } catch (err) {
      logger.warn('subscriptions: one renewal failed, continuing', { ...base, error: String(err) });
      out.push({ ...base, result: 'failed', detail: String(err) });
    }
  }
  // A charge a stopped run left behind, whose renewal does not come any more, goes back to the buyer.
  await settleLeftRenewals({ storage, config }, 'subscription', leftRenewals(storage, config), now + Date.now() - began);
  return out;
}

/** What renewal-left-charges.ts asks this job about a charge that was left behind. */
const leftRenewals = (storage: Storage, config: AimeatConfig): LeftRenewalHooks => ({
  async stillDue(note, now) {
    const sub = await readRecord(storage, note.buyer_ghii, note.of.ext!, note.of.plan!);
    if (!sub || renewalReference(sub) !== note.reference || sub.last_order === note.reference || !renewalPossible(sub, now)) return false;
    // Nothing renews while the plan is not offered or the renewal waits, and the money does not wait for that.
    const offered = await sourceOf(sub).offer(storage, config, sub);
    return !!offered && !(await waitOf(storage, sub, offered, note.seller_ghii));
  },
  async given(note, trackingCode) {
    return !!(await readRecord(storage, note.buyer_ghii, note.of.ext!, note.of.plan!))?.charges?.includes(trackingCode);
  },
  async closed(note) {
    await updateSubscription(storage, note.buyer_ghii, note.of.ext!, note.of.plan!, cur => (cur
      && (cur.pending_renewal?.reference === note.reference || cur.renewing?.reference === note.reference) ? withoutClaim(withoutPending(cur)) : UNCHANGED));
  },
  notReturned: (note, reference) => notRecordedNotice(note.title, reference),
  link: () => SUBSCRIPTION_LINK,
});

/** The notice of a renewal that was charged, gave no period and could not be returned. */
const notRecordedNotice = (name: string, reference: string): NotifyInput => ({
  type: 'subscription_renewal_not_recorded',
  title: `The renewal of ${name} was charged and not saved`,
  body: 'Your card was charged, and the renewal could not be saved. The refund did not go through, so the money was not returned. '
    + `Contact the seller, or the people who run this node, and give them the reference ${reference}: the seller has a record of this payment. `
    + 'This period is not charged again.',
  i18n: { key: 'subscription_renewal_not_recorded', vars: { name, reference } },
  link: SUBSCRIPTION_LINK,
});

const renewalReference = (sub: SubscriptionRecord) => `subrenew:${sub.buyer_ghii}:${sub.ext}:${sub.plan}:${sub.active_until}`;

/** Whether the subscription renews and its renewal is to be made at `now` (renewal-charge.ts renewalDue). */
export function renewalPossible(sub: SubscriptionRecord, now: number): boolean {
  return sub.auto_renew === true && !!sub.kept_payment?.payment_method && renewalDue({
    until: Date.parse(sub.active_until), now, period: sub.active_until, reference: renewalReference(sub), wait: sub.renewal_waits, pending: sub.pending_renewal, claim: sub.renewing,
  });
}

/**
 * How long a renewal's claim on its period holds. A run whose process ended during the charge leaves
 * the claim behind; after this the period may be claimed again (the charge's reference keys it for
 * idempotency at a payment provider that supports it).
 */
const RENEWAL_CLAIM_HOLD_MS = 60 * 60_000;

/**
 * Claim the period `sub` was read in, for the renewal `reference`, before its card is charged
 * (secaudit2026nov08 round 14). Written on the record's version, and refused when the period was
 * renewed already, has moved on, or another renewal holds a live claim on it. Of two callers that read
 * the same period (two daily runs, or the buyer's allow beside the daily run), one claims and charges.
 *
 * The stored record decides whether the subscription still renews: the daily run reads its list once
 * at its start, so a cancel stored after that read answers 'off' here and nothing is charged
 * (secaudit2026nov08b round 15). A period whose earlier charge was kept and not recorded
 * (unsettled_renewal) is not claimed again. `again`: the claim of an earlier run on this same renewal, from
 * before charges were noted (renewal-charge.ts unnotedClaim), whose charge may have been made: the provider
 * is asked for it first.
 */
async function claimPeriod(
  storage: Storage, sub: SubscriptionRecord, reference: string, clock: number,
): Promise<{ answer: 'claimed' | 'off' | 'taken'; again: RenewalClaim | null }> {
  const out: { answer: 'claimed' | 'off' | 'taken'; again: RenewalClaim | null } = { answer: 'taken', again: null };
  await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => {
    out.answer = 'taken';
    out.again = unnotedClaim(cur?.renewing, reference);
    if (cur && (cur.auto_renew !== true || !cur.kept_payment?.payment_method)) { out.answer = 'off'; return UNCHANGED; }
    const held = cur?.renewing && clock - Date.parse(cur.renewing.at) < RENEWAL_CLAIM_HOLD_MS;
    const claimed = !!cur && cur.active_until === sub.active_until && cur.last_order !== reference && !held
      && cur.unsettled_renewal?.reference !== reference;
    if (!claimed) return UNCHANGED;
    out.answer = 'claimed';
    const at = new Date(clock).toISOString();
    return { ...cur!, renewing: { reference, at, noted: true as const }, updated_at: at };
  }, { tag: SUBSCRIPTION_ACTION });
  return out;
}

const without = (field: 'renewing' | 'pending_renewal' | 'renewal_waits') => (rec: SubscriptionRecord): SubscriptionRecord => {
  const out = { ...rec };
  delete out[field];
  return out;
};
/** What a renewal paid for ended while the card was being charged: the charge goes back and gives no period. */
class RenewalEndedError extends Error {}
/** The stored record a charged renewal extends. Throws when the account was erased, or its payment went back, meanwhile. */
function stillRenewing(cur: SubscriptionRecord | null): SubscriptionRecord {
  if (!cur) throw new RenewalEndedError('the subscription no longer exists');
  if (cur.refunded_at) throw new RenewalEndedError('an earlier payment was refunded, which ended the subscription');
  return cur;
}
/** The record without a renewal's claim on its period, without its unanswered charge, without its wait. */
const withoutClaim = without('renewing');
const withoutPending = without('pending_renewal');
const withoutWait = without('renewal_waits');

/**
 * The buyer allowed the raised price they were asked about (publish-requests/apply-subscription-
 * price.ts): it becomes the amount they agreed to, and the period renews now rather than at the next
 * daily run. Refused when the subscription, its period or the plan's price is no longer what was asked.
 */
export async function allowRaisedPrice(
  storage: Storage, config: AimeatConfig, buyerGhii: string,
  asked: { ext: string; plan: string; period: string; amount: number; currency: string; period_days?: number },
): Promise<{ ok: true; result: SubscriptionRenewalOutcome['result']; detail?: string } | { ok: false; reason: string }> {
  const sub = await readRecord(storage, buyerGhii, asked.ext, asked.plan);
  if (!sub || !sub.auto_renew) return { ok: false, reason: 'the subscription no longer renews' };
  if (sub.active_until !== asked.period) return { ok: false, reason: 'the subscription is in another period now' };
  const plan = (await sourceOf(sub).offer(storage, config, sub))?.plan ?? null;
  if (!plan || plan.amount !== asked.amount || plan.currency !== asked.currency
    || (asked.period_days !== undefined && plan.period_days !== asked.period_days)) return { ok: false, reason: 'the plan\'s price changed again since you were asked' };
  // A question that named the period makes that period the agreed one too (secaudit2026oct26).
  const agreedPeriod = asked.period_days !== undefined ? { period_days: plan.period_days } : {};
  const agreed = await updateRecord(storage, buyerGhii, subKey(asked.ext, asked.plan), parseRecord,
    cur => (cur ? { ...cur, amount: plan.amount, currency: plan.currency, ...agreedPeriod, updated_at: new Date().toISOString() } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
  if (!agreed) return { ok: false, reason: 'the subscription no longer renews' };
  if (Date.parse(agreed.active_until) <= Date.now() || agreed.last_order === renewalReference(agreed)) return { ok: true, result: 'skipped' };
  const out = await renewOne(storage, config, agreed, renewalReference(agreed));
  return { ok: true, ...out };
}

/**
 * What a renewal waits for, or null: a deactivated account (renewal-charge.ts), or the app the subscription
 * is for, while only its owner opens it. The wait for an app says since when this period's renewal waits.
 */
async function waitOf(
  storage: Storage, sub: SubscriptionRecord, offered: OfferedPlan, sellerGhii: string,
): Promise<Pick<RenewalWait, 'who' | 'since'> | null> {
  const closed = await closedAccountOf(storage, { buyer: sub.buyer_ghii, sellerGhii });
  if (closed || !offered.ownerOnly) return closed;
  const before = sub.renewal_waits?.period === sub.active_until && sub.renewal_waits.who === 'app' ? sub.renewal_waits.since : null;
  return { who: 'app', since: before ?? new Date().toISOString() };
}

/** `now` is when the run began, and `clock` the present moment, which a run of many renewals reaches later. */
async function renewOne(
  storage: Storage, config: AimeatConfig, sub: SubscriptionRecord, reference: string, now = Date.now(), clock = now,
): Promise<Pick<SubscriptionRenewalOutcome, 'result' | 'detail'>> {
  // The plan as the extension offers it now: a price it lowered applies from the next period, a price
  // it raised waits for the buyer's yes (subscription-price-ask.ts), and a plan it removed is not renewed.
  const source = sourceOf(sub);
  const offered = await source.offer(storage, config, sub);
  if (!offered) return { result: 'skipped', detail: 'the plan is no longer offered' };
  const { sellerOwner } = offered;
  // A charge the provider did not answer about, or whose process stopped, is asked for again as it was: its
  // amount and its period.
  const pending = sub.pending_renewal?.reference === reference ? sub.pending_renewal : null;
  const noted = await readRenewalNote(storage, 'subscription', reference);
  const asked = pending ?? noted;
  const plan: SubscriptionPlan = asked
    ? { ...offered.plan, amount: asked.amount, currency: asked.currency, period_days: asked.period_days } : offered.plan;
  const handler = getPaymentHandler(sub.kept_payment!.handler);
  if (!handler?.chargeSaved) return { result: 'skipped', detail: `handler ${sub.kept_payment!.handler} cannot charge a kept card` };
  const sellerGhii = `${sellerOwner}@${config.nodeId}`;
  // Nothing is sold for a deactivated seller, a deactivated buyer's card is not charged, and nobody pays for
  // an app they cannot open: the renewal waits, and the paid period runs to its own date (renewal-charge.ts).
  const wait = await waitOf(storage, sub, offered, sellerGhii);
  if (wait) {
    if (sub.renewal_waits?.period !== sub.active_until || sub.renewal_waits.who !== wait.who) {
      await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => (cur && cur.active_until === sub.active_until
        ? { ...cur, renewal_waits: { period: cur.active_until, ...wait, at: new Date().toISOString() }, updated_at: new Date().toISOString() } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
    }
    return { result: 'skipped', detail: wait.who === 'app' ? 'waits: only the app\'s owner opens the app' : `waits: the ${wait.who}'s account was deactivated on ${wait.since}` };
  }
  // A subscription bought with a test payment gives no right while the seller takes real money, so it is
  // not renewed either: the kept card is a test card.
  if (sub.test_from && !(await testPaymentsCount(storage, sellerGhii))) return { result: 'skipped', detail: 'it was bought with a test payment, and the seller takes real payments now' };
  if (!asked && priceRose(sub, plan)) {
    return askBuyerForPrice({ storage, config }, sub, plan, sellerGhii, async (q) => {
      await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord,
        cur => (cur ? { ...cur, price_question: q, updated_at: new Date().toISOString() } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
    });
  }
  // A charge for this period the seller holds as undelivered is not taken again, even when the mark on
  // the buyer's record could not be written (secaudit2026nov08b round 15).
  if (await storage.getMemory(sellerGhii, `${UNDELIVERED_PREFIX}${reference}`)) {
    return { result: 'skipped', detail: 'this period was charged and not recorded; the seller holds the payment' };
  }
  // The period is claimed before the charge: another renewal of the same period at the same moment
  // charges nothing (secaudit2026nov08 round 14).
  const account = await buyerAccountOf(storage, sub.buyer_ghii);
  const ctx: PaymentContext = { storage, config, accounts: await paymentAccounts(storage, [sellerGhii, sub.buyer_ghii]) };
  // The provider answers in its own time, and nothing is stored for an account that was erased meanwhile.
  const tell = async (n: NotifyInput): Promise<void> => {
    if (await account.gone()) return;
    await notify(storage, sub.buyer_ghii, n);
    emitChange('notifications', sub.buyer_ghii);
  };
  const { answer: claim, again } = await claimPeriod(storage, sub, reference, clock);
  if (claim === 'off') return { result: 'skipped', detail: 'renewal was turned off' };
  // A run that charged between the read of the note and this claim: the next run asks about its charge.
  if (claim !== 'claimed' || (!noted && await readRenewalNote(storage, 'subscription', reference))) {
    return { result: 'skipped', detail: 'already renewed, or being renewed, for this period' };
  }
  const seller = { ghii: sellerGhii, owner: sellerOwner, psp: (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined };
  // A plan an agent bought renews as that agent's purchase, held to the daily limit its owner set
  // (renewal-charge.ts; secaudit2026oct22).
  const paid = await chargeRenewal(ctx, {
    handler, reference, amount: plan.amount, currency: plan.currency, periodDays: plan.period_days, saved: sub.kept_payment!, seller, buyerGhii: sub.buyer_ghii,
    agent: sub.bought_by ? agentSessionCaller(sub.bought_by, '', [], config.nodeId, storage).auth : null, boughtAt: sub.bought_at ?? sub.started_at, pending, noted, again,
    about: { by: 'subscription', buyer_in_reference: sub.buyer_ghii, title: plan.title, of: { ext: sub.ext, plan: sub.plan } },
  });
  if (paid.outcome === 'unknown') {
    // Not known whether the card was charged: the subscription keeps what it has, and the next daily run
    // asks about the same charge. The claim ends, so that run is not kept out by it.
    await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => (cur
      ? { ...withoutClaim(cur), pending_renewal: paid.pending, updated_at: new Date().toISOString() } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
    if (!pending) {
      const date = sub.active_until.slice(0, 10);
      await tell({
        type: 'subscription_renewal_unknown',
        title: `It is not known yet whether ${plan.title} was renewed`,
        body: `The card payment provider did not say whether your card was charged for the renewal. This server asks about the same payment again each day, so the card is charged at most once. The period you have paid for runs until ${date}. You do not need to do anything.`,
        i18n: { key: 'subscription_renewal_unknown', vars: { name: plan.title, date } },
        link: SUBSCRIPTION_LINK,
      });
    }
    return { result: 'failed', detail: paid.reason };
  }
  if (paid.outcome === 'refused') {
    const { reason, overLimit } = paid;
    const told = sub.last_failure?.reason.startsWith(`[${sub.active_until}]`);
    // The claim ends with the failed charge, so the next daily run tries the period again.
    await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => (cur ? {
      ...withoutClaim(withoutPending(cur)), last_failure: { at: new Date().toISOString(), reason: `[${sub.active_until}] ${reason}` }, updated_at: new Date().toISOString(),
    } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
    if (!told) {
      const date = sub.active_until.slice(0, 10);
      await tell({
        type: 'subscription_renewal_failed',
        title: `The renewal of ${plan.title} did not go through`,
        body: overLimit
          ? `The agent that bought this subscription may not spend this today (${reason}). The card was not charged. The subscription ends on ${date} unless you renew it yourself or raise the agent's limit; this node tries again each day until then.`
          : `The card could not be charged (${reason}). The subscription ends on ${date} unless the payment goes through; this node tries again each day until then.`,
        i18n: { key: overLimit ? 'subscription_renewal_agent_limit' : 'subscription_renewal_failed', vars: { name: plan.title, date } },
        link: SUBSCRIPTION_LINK,
      });
    }
    return { result: 'failed', detail: reason };
  }
  const { trackingCode, countedFor } = paid;
  const test = isTestPayment(config, { handler: handler.id, psp: seller.psp });
  // The operator's fee on a renewal, booked as on the first period (Jouni, 2026-12-22); a renewal made
  // before that day is not booked afterwards. A source that takes no platform fee (an app's own
  // membership) leaves the seller the whole amount. The seller's net is shared with the plan's payees by
  // the seller's split, as at checkout. Both are booked in one transaction with the renewal write
  // (commerce/settle-purchase.ts), and a booking that fails never undoes the period the buyer paid for.
  const fee = source.feeFree ? 0 : percentFee(plan.amount, commerceFeePercent(config));
  let renewed: SubscriptionRecord | null | undefined;
  let earned: boolean;
  try {
    ({ delivered: renewed, earned } = await settlePurchase(storage, config, {
      from: 'paid',
      income: {
        sellerGhii, payment: trackingCode, amount: plan.amount, currency: plan.currency,
        what: `Renewal of ${plan.title} (${reference})`, counterparty: localAccountName(sub.buyer_ghii), test,
      },
      // While the seller's account stands: a charge made beside its erasure goes back (chargedNotRecorded).
      deliver: () => ctx.accounts!.write([sellerGhii], async () => {
        await noteSubscriptionCharge(storage, sellerGhii, trackingCode, { buyer: sub.buyer_ghii, ext: sub.ext, plan: sub.plan });
        const next = await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => {
          const base = stillRenewing(cur);
          return withTerm({
            ...withoutWait(withoutPending(withoutClaim(base))), amount: plan.amount, currency: plan.currency, period_days: plan.period_days, title: plan.title,
            seller_ghii: sellerGhii, charges: withCharge(base.charges, trackingCode), last_order: reference, updated_at: new Date().toISOString(),
          }, nextPaidPeriod({ now, days: plan.period_days, runs: [runOf(base)], test }));
        }, { tag: SUBSCRIPTION_ACTION });
        // The same transaction carries what follows from the new period (a membership's end date).
        if (next && source.extended) await source.extended(storage, next);
        await dropRenewalNote(storage, 'subscription', reference);
        return next;
      }),
      steps: [{
        books: [{ kind: 'fee', fee, currency: plan.currency, sellerGhii, buyerRef: sub.buyer_ghii, trackingCode, handler: handler.id, saleTotal: plan.amount, test }],
        tolerant: { message: 'subscriptions: the operator\'s fee on a renewal was not booked', context: { reference, fee, currency: plan.currency } },
      }, {
        books: [{
          kind: 'shares', sellerGhii, ext: sub.ext, action: SUBSCRIPTION_ACTION, net: plan.amount - fee, currency: plan.currency,
          designations: designationsOf(plan), trackingCode: `sub_${trackingCode}`, buyerRef: sub.buyer_ghii, reference,
          payment: trackingCode, saleTotal: plan.amount, test,
        }],
        tolerant: { message: 'subscriptions: the renewal\'s revenue split was not booked; the seller keeps the whole cut', context: { reference } },
      }],
    }));
  } catch (err) {
    return chargedNotRecorded(ctx, { sub, plan, reference, trackingCode, handler, seller, countedFor, account, tell }, err);
  }
  if (earned) emitChange('finance', sellerGhii);
  if (asked || again) await takeBackEarlierRefund({ storage, config }, { handler, seller, payment: trackingCode, amount: plan.amount });
  const nextUntil = renewed!.active_until;
  if (Date.parse(sub.active_until) <= now && source.resumed) {
    await source.resumed(storage, config, renewed!)
      .catch(err => logger.warn('subscriptions: a late renewal was made, what it resumes was not', { reference, error: String(err) }));
  }
  emitChange('commerce', sub.buyer_ghii);
  // A charge the buyer was not present for is told to both sides, once per renewal: what was taken and
  // how far it reaches, as an update service's renewal does (package-renewals.ts).
  const amount = `${formatMoneyMajor(plan.amount)} ${plan.currency}`;
  await tell({
    type: 'subscription_renewed',
    title: `${plan.title} was renewed`,
    body: `Your card was charged ${amount}, and ${plan.title} now runs until ${nextUntil.slice(0, 10)}. You can stop the renewal at any time: the period you have paid for stays.`,
    i18n: { key: 'subscription_renewed', vars: { name: plan.title, amount, date: nextUntil.slice(0, 10) } },
    link: SUBSCRIPTION_LINK,
  });
  tellSellerOfRenewal(storage, config, {
    sellerGhii, buyerGhii: sub.buyer_ghii, who: localAccountName(sub.buyer_ghii), reference, amount: plan.amount, currency: plan.currency, what: plan.title, test,
  });
  return { result: 'renewed', detail: nextUntil };
}

/**
 * The card was charged and the period could not be written (a storage fault, or the record changing
 * under every compare-and-set attempt). The charge is refunded through the payment method, as the
 * package renewal and a checkout do (secaudit2026nov08b round 15). A refund that went through frees
 * the period and gives the agent's daily count back, so the next daily run tries it again as after a
 * declined card. A refund that did not go through is kept for the seller and the operator
 * (undelivered-payment.ts) under the renewal's reference, and the period is marked so no later run
 * charges it again. The buyer is told either way. A subscription that ended while the card was being
 * charged (stillRenewing) has its charge returned the same way, and an account that was erased meanwhile
 * is named in no record and told nothing.
 */
async function chargedNotRecorded(
  ctx: PaymentContext,
  r: {
    sub: SubscriptionRecord; plan: SubscriptionPlan; reference: string; trackingCode: string; handler: PaymentHandler;
    seller: { ghii: string; owner: string; psp: unknown };
    /** The agent whose daily limit counts this charge today (renewal-charge.ts). */
    countedFor: Parameters<typeof releaseAgentPurchase>[2];
    account: Awaited<ReturnType<typeof buyerAccountOf>>;
    tell: (n: NotifyInput) => Promise<void>;
  },
  err: unknown,
): Promise<Pick<SubscriptionRenewalOutcome, 'result' | 'detail'>> {
  const { storage } = ctx;
  const ended = err instanceof RenewalEndedError;
  const { sub, plan, reference, trackingCode, handler, seller } = r;
  const reason = err instanceof Error ? err.message : String(err);
  const refund = await refundCollected(ctx, handler, { buyerGhii: sub.buyer_ghii, amount: plan.amount, trackingCode, seller });
  const returned = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
  if (returned) {
    await releaseAgentPurchase(storage, { buyerGhii: sub.buyer_ghii, currency: plan.currency, total: plan.amount }, r.countedFor)
      .catch(e => logger.warn('subscriptions: could not give back an agent\'s purchase count', { reference, error: String(e) }));
  } else {
    const buyer = await r.account.forBooks();
    await recordUndeliveredPayment(ctx, {
      session: {
        id: reference.replace(sub.buyer_ghii, buyer), buyerGhii: buyer, sellerGhii: seller.ghii, total: plan.amount, currency: plan.currency,
        items: [{ title: `Renewal of the subscription ${plan.title}` }],
      } as unknown as CheckoutSessionRecord,
      trackingCode, rail: handler.id, refund, reason: `The renewal was charged and its period could not be recorded: ${reason}`,
    });
  }
  logger.error('subscriptions: a renewal was charged and its period could not be recorded', {
    buyer: sub.buyer_ghii, ext: sub.ext, plan: sub.plan, reference, trackingCode, refund: refund.outcome, error: reason,
  });
  const at = new Date().toISOString();
  const said = returned ? 'the charge was refunded' : `the charge was not returned (${refund.outcome})`;
  try {
    await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => (cur ? {
      ...withoutClaim(withoutPending(cur)),
      last_failure: { at, reason: `[${sub.active_until}] The renewal was charged and could not be recorded; ${said}.` },
      ...(returned ? {} : { unsettled_renewal: { reference, tracking_code: trackingCode, at } }),
      updated_at: at,
    } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
  } catch (e) {
    // The seller's undelivered record (read before every claim) still keeps a later run from charging.
    logger.error('subscriptions: the renewal\'s failure could not be written on the subscription', { reference, error: String(e) });
  }
  await dropRenewalNote(storage, 'subscription', reference)
    .catch(e => logger.warn('subscriptions: the note of a settled renewal charge was not removed; a daily run removes it', { reference, error: String(e) }));
  const date = sub.active_until.slice(0, 10);
  await r.tell(returned && ended ? {
    type: 'subscription_renewal_refunded',
    title: `${plan.title} was not renewed`,
    body: 'The subscription ended while your card was being charged for its renewal, because an earlier payment was refunded. The charge was refunded too. You do not need to do anything.',
    i18n: { key: 'subscription_renewal_ended', vars: { name: plan.title } },
    link: SUBSCRIPTION_LINK,
  } : returned ? {
    type: 'subscription_renewal_refunded',
    title: `The renewal of ${plan.title} did not go through`,
    body: `Your card was charged, and the renewal could not be saved, so the charge was refunded. The subscription ends on ${date} unless a renewal goes through. The renewal is tried again each day until then.`,
    i18n: { key: 'subscription_renewal_refunded', vars: { name: plan.title, date } },
    link: SUBSCRIPTION_LINK,
  } : notRecordedNotice(plan.title, reference));
  return { result: 'failed', detail: `${reason}; ${said}` };
}
