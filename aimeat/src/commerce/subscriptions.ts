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
 *   the seller as an undelivered payment and never charged again.
 *
 *   READING: an extension sees the caller's running subscriptions to it on `ctx.caller.subscriptions`
 *   (services/extension/invoke.ts); the buyer lists and cancels theirs on /v1/commerce/subscriptions.
 * @structure PLANS_KEY · SUBSCRIPTION_PREFIX · SubscriptionSource · registerSubscriptionSource ·
 *   readSubscription · writeSubscription · updateSubscription · withCharge · readPlan · subscriptionSellableResolver ·
 *   activeSubscriptions · listSubscriptions · cancelSubscription · runSubscriptionRenewals
 * @version-history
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
import type { Storage } from '../storage/interface.js';
import { reserveAgentPurchase, releaseAgentPurchase } from './agent-purchase-limit.js';
import { agentSessionCaller } from '../services/caller-context.js';
import type { Sellable, SavedPayment, PaymentHandler, CheckoutSessionRecord } from './types.js';
import { refundCollected, recordUndeliveredPayment, UNDELIVERED_PREFIX } from './undelivered-payment.js';
import type { SellableResolver } from './sellable-resolvers.js';
import { CommerceError } from './errors.js';
import { getPaymentHandler, listPaymentHandlers } from './payment-handlers.js';
import { integerMicros, percentFee } from './money.js';
import type { DynamicDesignation } from './beneficiary-split.js';
import { settlePurchase } from './settle-purchase.js';
import { commerceFeePercent } from '../services/marketplace-fee.js';
import { notify } from '../services/notify.js';
import { emitChange } from '../services/event-bus.js';
import { logger } from '../utils/logger.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { priceRose, askBuyerForPrice, type SubscriptionPriceQuestion } from './subscription-price-ask.js';

/** Where a renewal notice leads: the wallet, with the purchases. No page lists subscriptions on their own. */
const SUBSCRIPTION_LINK = '/v1/profile?tab=wallet';

/** Where an extension keeps its plans, in its own namespace. */
export const PLANS_KEY = 'subscription.plans';
/** The buyer's records, one per (extension, plan). Service-owned (utils/reserved-keys.ts). */
export const SUBSCRIPTION_PREFIX = 'commerce.subscription.';
/** The split coordinate's action for every plan of one extension. */
export const SUBSCRIPTION_ACTION = 'subscription';
/** How many days before the end a kept card is charged. */
const RENEW_DAYS_BEFORE = 3;
const DAY_MS = 86_400_000;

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
  auto_renew: boolean;
  /** The agent that bought it, whose daily limit each renewal is held to; absent for a person. */
  bought_by?: string;
  /** The card kept at the payment provider on the seller's account, and the handler that charges it. */
  kept_payment?: { handler: string } & SavedPayment;
  last_order?: string;
  last_failure?: { at: string; reason: string };
  /** The buyer was asked about a raised price for this period (commerce/subscription-price-ask.ts). */
  price_question?: SubscriptionPriceQuestion;
  /** The renewal charging this period now: its reference and when it claimed the period (claimPeriod). */
  renewing?: { reference: string; at: string };
  /**
   * A renewal that charged the card, could not record the period and could not return the charge
   * (chargedNotRecorded): no later run charges this reference again. The seller holds the
   * undelivered-payment record under the same reference.
   */
  unsettled_renewal?: { reference: string; tracking_code: string; at: string };
  updated_at: string;
}

const subKey = (ext: string, plan: string): string => `${SUBSCRIPTION_PREFIX}${ext}.${plan}`;
/** The buyer's record key of one (ext, plan); exported for the membership source. */
export const subscriptionKey = subKey;

/**
 * Where a subscription's plan comes from, and what follows from a renewal or a cancel. The renewal,
 * the raised-price question, the failed charge and the charged-not-recorded refund are this file's
 * and the same for every source; a source answers what the plan is now and who sells it.
 */
export interface SubscriptionSource {
  /** The plan as its seller offers it now, and the seller's account; null when it is no longer offered. */
  offer(storage: Storage, config: AimeatConfig, sub: SubscriptionRecord): Promise<{ plan: SubscriptionPlan; sellerOwner: string } | null>;
  /** Storage calls only: runs in the renewal's transaction, after the period was extended. */
  extended?(storage: Storage, sub: SubscriptionRecord): Promise<void>;
  /** After the buyer's cancel was stored. */
  cancelled?(storage: Storage, sub: SubscriptionRecord): Promise<void>;
  /** No platform fee is taken out of the seller's net (an app's own membership). */
  feeFree?: boolean;
}

/** An extension's plan, sold by the extension's installer (the source this file began with). */
const extensionSource: SubscriptionSource = {
  async offer(storage, _config, sub) {
    const plan = await readPlan(storage, sub.ext, sub.plan);
    const ext = await storage.getExtension(sub.ext);
    return plan && ext && ext.status === 'active' ? { plan, sellerOwner: ext.installedBy } : null;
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
/** Write a buyer's record whole (the purchase that makes it). */
export async function writeSubscription(storage: Storage, rec: SubscriptionRecord): Promise<void> {
  await putRecord(storage, rec);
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

async function putRecord(storage: Storage, rec: SubscriptionRecord): Promise<void> {
  const key = subKey(rec.ext, rec.plan);
  const existing = await storage.getMemory(rec.buyer_ghii, key);
  const now = new Date().toISOString();
  await storage.setMemory({
    key, ownerGaii: rec.buyer_ghii, value: rec, visibility: 'private', tags: [], ttlHours: null,
    version: existing ? existing.version + 1 : 1, createdAt: existing ? existing.createdAt : now, updatedAt: now,
  });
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
    async resolve(storage, config, ref): Promise<Sellable> {
      const extName = ref.app ?? '';
      const planId = ref.tool ?? ref.offer_id ?? '';
      if (!extName || !planId) throw new CommerceError('INVALID_ITEM', 400, 'subscription items need app: "<extension>" and tool: "<plan id>"');
      const ext = await storage.getExtension(extName);
      if (!ext || ext.status !== 'active') throw new CommerceError('EXT_NOT_FOUND', 404, `Extension "${extName}" is not installed/active`);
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
          const now = Date.now();
          const before = await readRecord(ctx.storage, session.buyerGhii, extName, planId);
          const from = before && Date.parse(before.active_until) > now ? Date.parse(before.active_until) : now;
          const rec: SubscriptionRecord = {
            ext: extName, plan: planId, title: plan.title, seller_ghii: sellerGhii, buyer_ghii: session.buyerGhii,
            amount: plan.amount, currency, period_days: plan.period_days,
            started_at: before?.started_at ?? new Date(now).toISOString(),
            active_until: new Date(from + plan.period_days * DAY_MS).toISOString(),
            auto_renew: autoRenew && !!payment?.saved,
            ...(session.buyerIdentity && session.buyerIdentity.includes('#') ? { bought_by: session.buyerIdentity } : {}),
            ...(payment?.saved ? { kept_payment: { handler: payment.handler, ...payment.saved } } : before?.kept_payment ? { kept_payment: before.kept_payment } : {}),
            last_order: `checkout:${session.id}`,
            // The payment's reference, so a full refund of it ends the subscription (commerce/membership-end.ts).
            ...(payment?.trackingCode ? { charges: withCharge(before?.charges, payment.trackingCode) } : before?.charges ? { charges: before.charges } : {}),
            updated_at: new Date(now).toISOString(),
          };
          await putRecord(ctx.storage, rec);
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

/** The caller's running subscriptions to one extension, for ctx.caller.subscriptions. */
export async function activeSubscriptions(storage: Storage, ownerGhii: string, ext: string, now = Date.now()): Promise<Array<{ plan: string; active_until: string }>> {
  const rows = await storage.listMemory(ownerGhii, { prefix: `${SUBSCRIPTION_PREFIX}${ext}.` });
  return rows
    .map(r => r.value as SubscriptionRecord)
    .filter(v => v && v.ext === ext && Date.parse(v.active_until) > now)
    .map(v => ({ plan: v.plan, active_until: v.active_until }));
}

/** What the buyer is shown: every subscription of theirs, running or ended, without card ids. */
export async function listSubscriptions(storage: Storage, ownerGhii: string, now = Date.now()) {
  const rows = await storage.listMemory(ownerGhii, { prefix: SUBSCRIPTION_PREFIX });
  return rows.map(r => r.value as SubscriptionRecord).filter(v => v && typeof v.active_until === 'string').map(v => ({
    // A membership names the app and the role it was bought for (commerce/membership-sale.ts).
    ...(v.kind === 'membership' ? { kind: v.kind, app: v.app, role: v.role } : {}),
    ...(v.refunded_at ? { refunded_at: v.refunded_at } : {}),
    seller: v.seller_ghii,
    ext: v.ext, plan: v.plan, title: v.title, amount: v.amount, currency: v.currency, period_days: v.period_days,
    started_at: v.started_at, active_until: v.active_until, active: Date.parse(v.active_until) > now,
    auto_renew: v.auto_renew, ...(v.last_failure ? { last_failure: v.last_failure } : {}),
    // A raised price this period's renewal asked the buyer about (subscription-price-ask.ts).
    ...(v.price_question && v.price_question.period === v.active_until ? { price_question: v.price_question } : {}),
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
  const { items } = await storage.listAllMemory({ prefix: SUBSCRIPTION_PREFIX, limit: 10_000 });
  for (const row of items) {
    const sub = row.value as SubscriptionRecord;
    if (!sub?.auto_renew || !sub.kept_payment?.payment_method) continue;
    const until = Date.parse(sub.active_until);
    if (!Number.isFinite(until) || until <= now || until - now > RENEW_DAYS_BEFORE * DAY_MS) continue;
    const base = { buyer: sub.buyer_ghii, ext: sub.ext, plan: sub.plan };
    const reference = renewalReference(sub);
    if (sub.last_order === reference) { out.push({ ...base, result: 'skipped', detail: 'already renewed for this period' }); continue; }
    try {
      out.push({ ...base, ...await renewOne(storage, config, sub, reference) });
    } catch (err) {
      logger.warn('subscriptions: one renewal failed, continuing', { ...base, error: String(err) });
      out.push({ ...base, result: 'failed', detail: String(err) });
    }
  }
  return out;
}

const renewalReference = (sub: SubscriptionRecord) => `subrenew:${sub.buyer_ghii}:${sub.ext}:${sub.plan}:${sub.active_until}`;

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
 * (unsettled_renewal) is not claimed again.
 */
async function claimPeriod(storage: Storage, sub: SubscriptionRecord, reference: string): Promise<'claimed' | 'off' | 'taken'> {
  const out: { answer: 'claimed' | 'off' | 'taken' } = { answer: 'taken' };
  await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => {
    out.answer = 'taken';
    if (cur && (cur.auto_renew !== true || !cur.kept_payment?.payment_method)) { out.answer = 'off'; return UNCHANGED; }
    const held = cur?.renewing && Date.now() - Date.parse(cur.renewing.at) < RENEWAL_CLAIM_HOLD_MS;
    const claimed = !!cur && cur.active_until === sub.active_until && cur.last_order !== reference && !held
      && cur.unsettled_renewal?.reference !== reference;
    if (!claimed) return UNCHANGED;
    out.answer = 'claimed';
    const at = new Date().toISOString();
    return { ...cur!, renewing: { reference, at }, updated_at: at };
  }, { tag: SUBSCRIPTION_ACTION });
  return out.answer;
}

/** The record without a renewal's claim on its period. */
function withoutClaim(rec: SubscriptionRecord): SubscriptionRecord {
  const out = { ...rec };
  delete out.renewing;
  return out;
}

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

async function renewOne(storage: Storage, config: AimeatConfig, sub: SubscriptionRecord, reference: string): Promise<Pick<SubscriptionRenewalOutcome, 'result' | 'detail'>> {
  // The plan as the extension offers it now: a price it lowered applies from the next period, a price
  // it raised waits for the buyer's yes (subscription-price-ask.ts), and a plan it removed is not renewed.
  const source = sourceOf(sub);
  const offered = await source.offer(storage, config, sub);
  if (!offered) return { result: 'skipped', detail: 'the plan is no longer offered' };
  const { plan, sellerOwner } = offered;
  const handler = getPaymentHandler(sub.kept_payment!.handler);
  if (!handler?.chargeSaved) return { result: 'skipped', detail: `handler ${sub.kept_payment!.handler} cannot charge a kept card` };
  const sellerGhii = `${sellerOwner}@${config.nodeId}`;
  if (priceRose(sub, plan)) {
    return askBuyerForPrice({ storage, config }, sub, plan, sellerGhii, async (q) => {
      await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord,
        cur => ({ ...(cur ?? sub), price_question: q, updated_at: new Date().toISOString() }), { tag: SUBSCRIPTION_ACTION });
    });
  }
  // A charge for this period the seller holds as undelivered is not taken again, even when the mark on
  // the buyer's record could not be written (secaudit2026nov08b round 15).
  if (await storage.getMemory(sellerGhii, `${UNDELIVERED_PREFIX}${reference}`)) {
    return { result: 'skipped', detail: 'this period was charged and not recorded; the seller holds the payment' };
  }
  // The period is claimed before the charge: another renewal of the same period at the same moment
  // charges nothing (secaudit2026nov08 round 14).
  const claim = await claimPeriod(storage, sub, reference);
  if (claim === 'off') return { result: 'skipped', detail: 'renewal was turned off' };
  if (claim !== 'claimed') {
    return { result: 'skipped', detail: 'already renewed, or being renewed, for this period' };
  }
  const seller = { ghii: sellerGhii, owner: sellerOwner, psp: (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined };
  // A plan an agent bought renews as that agent's purchase, held to the daily limit its owner set,
  // checked and counted in one step right before the charge and given back when the charge fails, as
  // the package renewal does (secaudit2026oct22).
  const spend = { buyerGhii: sub.buyer_ghii, currency: plan.currency, total: plan.amount };
  const agent = sub.bought_by ? agentSessionCaller(sub.bought_by, '', [], config.nodeId, storage).auth : null;
  let trackingCode: string;
  try {
    const refusal = await reserveAgentPurchase(storage, config, spend, agent);
    if (refusal) throw refusal;
    try {
      trackingCode = (await handler.chargeSaved({ config, storage }, { amount: plan.amount, currency: plan.currency, reference, saved: sub.kept_payment!, seller })).trackingCode;
    } catch (err) {
      await releaseAgentPurchase(storage, spend, agent);
      throw err;
    }
  } catch (err) {
    const overLimit = err instanceof CommerceError && err.code.startsWith('PURCHASE_LIMIT_');
    const reason = err instanceof CommerceError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
    const told = sub.last_failure?.reason.startsWith(`[${sub.active_until}]`);
    // The claim ends with the failed charge, so the next daily run tries the period again.
    await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => ({
      ...withoutClaim(cur ?? sub), last_failure: { at: new Date().toISOString(), reason: `[${sub.active_until}] ${reason}` }, updated_at: new Date().toISOString(),
    }), { tag: SUBSCRIPTION_ACTION });
    if (!told) {
      const date = sub.active_until.slice(0, 10);
      await notify(storage, sub.buyer_ghii, {
        type: 'subscription_renewal_failed',
        title: `The renewal of ${plan.title} did not go through`,
        body: overLimit
          ? `The agent that bought this subscription may not spend this today (${reason}). The card was not charged. The subscription ends on ${date} unless you renew it yourself or raise the agent's limit; this node tries again each day until then.`
          : `The card could not be charged (${reason}). The subscription ends on ${date} unless the payment goes through; this node tries again each day until then.`,
        i18n: { key: overLimit ? 'subscription_renewal_agent_limit' : 'subscription_renewal_failed', vars: { name: plan.title, date } },
        link: SUBSCRIPTION_LINK,
      });
      emitChange('notifications', sub.buyer_ghii);
    }
    return { result: 'failed', detail: reason };
  }
  // The seller's net of the renewal, shared with the plan's payees by the seller's split, as at checkout.
  // Booked in one transaction with the renewal write (commerce/settle-purchase.ts).
  // A source that takes no platform fee (an app's own membership) leaves the seller the whole amount.
  const net = source.feeFree ? plan.amount : plan.amount - percentFee(plan.amount, commerceFeePercent(config));
  let renewed: SubscriptionRecord | null | undefined;
  try {
    ({ delivered: renewed } = await settlePurchase(storage, config, {
      from: 'paid',
      deliver: async () => {
        const next = await updateRecord(storage, sub.buyer_ghii, subKey(sub.ext, sub.plan), parseRecord, cur => ({
          ...withoutClaim(cur ?? sub), amount: plan.amount, currency: plan.currency, period_days: plan.period_days, title: plan.title,
          active_until: new Date(Date.parse((cur ?? sub).active_until) + plan.period_days * DAY_MS).toISOString(),
          charges: withCharge((cur ?? sub).charges, trackingCode),
          last_order: reference, updated_at: new Date().toISOString(),
        }), { tag: SUBSCRIPTION_ACTION });
        // The same transaction carries what follows from the new period (a membership's end date).
        if (next && source.extended) await source.extended(storage, next);
        return next;
      },
      steps: [{
        books: [{
          kind: 'shares', sellerGhii, ext: sub.ext, action: SUBSCRIPTION_ACTION, net, currency: plan.currency,
          designations: designationsOf(plan), trackingCode: `sub_${trackingCode}`, buyerRef: sub.buyer_ghii, reference,
        }],
        tolerant: { message: 'subscriptions: the renewal\'s revenue split was not booked; the seller keeps the whole cut', context: { reference } },
      }],
    }));
  } catch (err) {
    return chargedNotRecorded({ storage, config }, { sub, plan, reference, trackingCode, handler, seller, spend, agent }, err);
  }
  const nextUntil = renewed!.active_until;
  emitChange('commerce', sub.buyer_ghii);
  return { result: 'renewed', detail: nextUntil };
}

/**
 * The card was charged and the period could not be written (a storage fault, or the record changing
 * under every compare-and-set attempt). The charge is refunded through the payment method, as the
 * package renewal and a checkout do (secaudit2026nov08b round 15). A refund that went through frees
 * the period and gives the agent's daily count back, so the next daily run tries it again as after a
 * declined card. A refund that did not go through is kept for the seller and the operator
 * (undelivered-payment.ts) under the renewal's reference, and the period is marked so no later run
 * charges it again. The buyer is told either way.
 */
async function chargedNotRecorded(
  ctx: { storage: Storage; config: AimeatConfig },
  r: {
    sub: SubscriptionRecord; plan: SubscriptionPlan; reference: string; trackingCode: string; handler: PaymentHandler;
    seller: { ghii: string; owner: string; psp: unknown };
    spend: Parameters<typeof releaseAgentPurchase>[1]; agent: Parameters<typeof releaseAgentPurchase>[2];
  },
  err: unknown,
): Promise<Pick<SubscriptionRenewalOutcome, 'result' | 'detail'>> {
  const { storage } = ctx;
  const { sub, plan, reference, trackingCode, handler, seller } = r;
  const reason = err instanceof Error ? err.message : String(err);
  const refund = await refundCollected(ctx, handler, { buyerGhii: sub.buyer_ghii, amount: plan.amount, trackingCode, seller });
  const returned = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
  if (returned) {
    await releaseAgentPurchase(storage, r.spend, r.agent)
      .catch(e => logger.warn('subscriptions: could not give back an agent\'s purchase count', { reference, error: String(e) }));
  } else {
    await recordUndeliveredPayment(ctx, {
      session: {
        id: reference, buyerGhii: sub.buyer_ghii, sellerGhii: seller.ghii, total: plan.amount, currency: plan.currency,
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
      ...withoutClaim(cur),
      last_failure: { at, reason: `[${sub.active_until}] The renewal was charged and could not be recorded; ${said}.` },
      ...(returned ? {} : { unsettled_renewal: { reference, tracking_code: trackingCode, at } }),
      updated_at: at,
    } : UNCHANGED), { tag: SUBSCRIPTION_ACTION });
  } catch (e) {
    // The seller's undelivered record (read before every claim) still keeps a later run from charging.
    logger.error('subscriptions: the renewal\'s failure could not be written on the subscription', { reference, error: String(e) });
  }
  const date = sub.active_until.slice(0, 10);
  await notify(storage, sub.buyer_ghii, returned ? {
    type: 'subscription_renewal_refunded',
    title: `The renewal of ${plan.title} did not go through`,
    body: `Your card was charged, and the renewal could not be saved, so the charge was refunded. The subscription ends on ${date} unless a renewal goes through. The renewal is tried again each day until then.`,
    i18n: { key: 'subscription_renewal_refunded', vars: { name: plan.title, date } },
    link: SUBSCRIPTION_LINK,
  } : {
    type: 'subscription_renewal_not_recorded',
    title: `The renewal of ${plan.title} was charged and not saved`,
    body: 'Your card was charged, and the renewal could not be saved. The refund did not go through, so the money was not returned. '
      + `Contact the seller, or the people who run this node, and give them the reference ${reference}: the seller has a record of this payment. `
      + 'This period is not charged again.',
    i18n: { key: 'subscription_renewal_not_recorded', vars: { name: plan.title, reference } },
    link: SUBSCRIPTION_LINK,
  });
  emitChange('notifications', sub.buyer_ghii);
  return { result: 'failed', detail: `${reason}; ${said}` };
}
