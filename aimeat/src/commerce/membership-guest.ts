/**
 * @file src/commerce/membership-guest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A membership bought by somebody with no account on this node: the sign-up and the
 *   payment are one path, and at its end the person is a member and the app opens.
 *
 *   1. openGuestPurchase (POST /v1/apps/:owner/:filename/membership/guest): the person gives the role
 *      and an email address; the node keeps a purchase record (`gm_…`, platform namespace
 *      `app-member-purchase`, private) and opens Stripe's own card page on the app owner's Stripe
 *      account for exactly the role's price, with the address filled in.
 *   2. completeGuestPurchase: when the person comes back (POST …/membership/guest/complete with the
 *      Stripe session id) or, when they never do, from the seller's webhook (stripe-checkout-complete.ts
 *      on `checkout.session.completed`). The payment is read back from Stripe (the card page handler's
 *      collect: paid, for this purchase, in this amount), never taken from the request.
 *   3. The paid membership goes to the address (commerce/membership-deliver.ts): a verified account is a
 *      member at once; any other address gets an invitation carrying the paid term and the kept card,
 *      and the account its link makes is a member and renews. The answer is the same in both cases,
 *      so the page tells nobody whether an address has an account here.
 *
 *   A purchase is an invitation: it is refused in registration mode `closed` and works in open,
 *   invite and oauth (decision-app-membership-sale-a-purchase-is-an-invitation-closed-regis).
 *
 *   A node that runs the test money rail (utils/test-money-guard.ts) completes a purchase with it, so
 *   the path is proven end to end in E2E without Stripe.
 *
 *   LIFECYCLE: an open purchase lives 23 hours (a card page may live less than a day); sweepGuestPurchases (the hourly member sweep) deletes
 *   open ones past that (three days later for one with a card page, which a late webhook may still
 *   complete: commerce/late-card-page.ts) and delivered or failed ones after 30 days. A paid page for a
 *   purchase that will not be delivered (the price changed, the role is no longer sold) is refunded and
 *   the purchase marked failed (refuseAfterPaidPage).
 * @structure NS_PURCHASE · GuestPurchase · isGuestMembershipId · guestPurchaseRefusal · openGuestPurchase ·
 *   hasGuestPurchase · completeGuestPurchase · sweepGuestPurchases
 * @version-history
 *   2026-12-29 — sweepGuestPurchases deletes for good, not to the bin (security review portion 92, part K).
 *   2026-12-26 — The seller's income is written with the outcome, while the seller's account stands (security
 *     review portion U3).
 *   2026-12-26 — hasGuestPurchase(), for the route of an app closed to new sales.
 *   2026-12-25 — Imports sellerKeyMode from psp-secrets.ts, where it moved.
 *   2026-12-25 — The sweep reads by the last row of each page (security review portion 59, F-bc9dc1a667).
 *   2026-12-25 — A payment made while the seller's account was erased goes back, or the operator is told;
 *     it was answered as delivered already.
 *   2026-12-22 — A given membership books the seller's income (sale-income.ts).
 *   2026-12-22 — What would keep the membership from being given (every seat taken, no mail, too many
 *     invitations, a deactivated seller) refuses the purchase before the payment; a purchase that could not
 *     be given is marked failed; a test payment is marked, and the test money rail never completes a sale
 *     of a seller with a Stripe key; the seller's feed names the sale (security review portion 34,
 *     F-a5ac4f0b14, F-902f326320, F-1784766a3b, C4, C7, C10).
 *   2026-12-22 — The buyer's address is checked by the shared isValidEmail (utils/email-validator.ts).
 *   2026-12-17 — A card page paid while it was open and brought back after the purchase's day is delivered
 *     (commerce/late-card-page.ts, the party purchase's rule); it was refused as expired with the money kept.
 *     An open purchase with a card page is swept three days after its day (secaudit portion 28, coherence C1).
 *   2026-12-17 — A paid card page brought back after the role's price changed, or after the seller stopped
 *     selling the role, is refunded (or kept as an undelivered payment) and the purchase marked `failed`,
 *     through the place purchase's shared step refuseAfterPaidPage; it was refused before the collect, so
 *     the money stayed with the seller with nothing delivered and no record (secaudit portion 28,
 *     F-a8df76e4cb, C1). A failed purchase answers FULFILLMENT_FAILED 409 and is swept after 30 days.
 *   2026-12-16 — A purchase of a membership of an app the operator hid is refused 404 APP_NOT_FOUND
 *     (readSoldRole); one opened before the hide is completed (security review portion 22, C2).
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import type { CheckoutSessionRecord } from './types.js';
import { CommerceError } from './errors.js';
import { getPaymentHandler } from './payment-handlers.js';
import { STRIPE_CHECKOUT_HANDLER_ID, openStripeCheckout } from './stripe-checkout.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';
import { sellerKeyMode } from './psp-secrets.js';
import { sellerMaySell } from './seller-open.js';
import { writeSaleIncome } from './sale-income.js';
import { emitChange } from '../services/event-bus.js';
import { isTestPayment, testRailRefusal } from './seller-money-mode.js';
import { readSoldRole, seatRefusal, type SoldRole } from './membership-sale.js';
import { deliverPaidMembership, notGivenWords } from './membership-deliver.js';
import { listInvites, MAX_OPEN_INVITES_PER_APP } from '../services/app/member-invites.js';
import { recordAccountEvent } from '../services/account/events.js';
import { nodeContext } from '../services/node/context.js';
import { refundCollected, recordUndeliveredPayment, refundSentence, refusePaymentWithNoSale } from './undelivered-payment.js';
import { paymentAccounts } from './payment-accounts.js';
import { latePurchase, expiredAfterCollect, openPurchaseStale, refuseAfterPaidPage } from './late-card-page.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { inviteEmailHash } from '../services/invitations.js';
import { registrationRefusal } from '../services/owner/provisioning.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { equalAppId } from '../services/app-record/record-keys.js';
import { isValidEmail } from '../utils/email-validator.js';
import { logger } from '../utils/logger.js';

export const NS_PURCHASE = 'app-member-purchase';
const KEY_PREFIX = 'appmempur.';
// Under a day: Stripe refuses a card page whose expiry is 24 hours or more from its creation.
const OPEN_MS = 23 * 3_600_000;
const KEEP_DELIVERED_MS = 30 * 86_400_000;
const expired = (): CommerceError => new CommerceError('PURCHASE_EXPIRED', 409, 'This purchase was opened more than a day ago. Start it again.');
const DAY_MS = 86_400_000;

export interface GuestPurchase {
  id: string;
  appId: string;
  role: string;
  emailHash: string;
  /** The address as typed: the delivery mails it. Private, never answered back. */
  emailShown: string;
  amount: number;
  currency: string;
  days: number;
  renews: boolean;
  /** `failed`: a paid page came back for a purchase that will not be delivered, and its payment went back. */
  status: 'open' | 'delivered' | 'failed';
  /** The Stripe card pages the node opened for this purchase; only these complete it. */
  cardPages: string[];
  trackingCode?: string;
  outcome?: string;
  /** Why a failed purchase was not delivered, and what happened to the money. */
  failure?: string;
  createdAt: string;
  expiresAt: string;
  deliveredAt?: string;
  finishedAt?: string;
}

export const isGuestMembershipId = (id: string): boolean => /^gm_[a-f0-9]{24}$/.test(id);
const keyOf = (id: string) => `${KEY_PREFIX}${id}`;
const parse = (v: unknown): GuestPurchase | null => {
  const p = v as GuestPurchase | undefined;
  return p && typeof p.id === 'string' && typeof p.appId === 'string' ? p : null;
};

/** The purchase as Stripe's card page reads a checkout: the amount, the title, the metadata. */
function asCheckout(p: GuestPurchase, title: string): CheckoutSessionRecord {
  return {
    id: p.id, status: 'open', total: p.amount, currency: p.currency, buyerGhii: `guest:${p.id}`,
    items: [{ kind: 'membership', agent: p.appId, offerId: p.role, quantity: 1, title, unitPrice: p.amount, ...(p.renews ? { input: { auto_renew: true } } : {}) }],
    expiresAt: p.expiresAt, updatedAt: p.createdAt, createdAt: p.createdAt,
  } as unknown as CheckoutSessionRecord;
}

/** The refusal of a purchase without an account where the server takes no new accounts: the purchase is an invitation. */
function registrationClosed(config: AimeatConfig): CommerceError | null {
  const refusal = registrationRefusal(config, 'invitation');
  return refusal ? new CommerceError('REGISTRATION_CLOSED', 403, `${refusal} Sign in to buy a membership.`) : null;
}

/**
 * Why nobody can buy a membership of this seller's apps without an account now, or null: closed
 * registration, a seller whose account is deactivated, or a server that sends no mail, where the buyer
 * would pay and never get the invitation. The test money rail needs no mail: nobody pays there.
 */
export async function guestPurchaseRefusal(storage: Storage, config: AimeatConfig, sellerGhii: string): Promise<CommerceError | null> {
  const closed = registrationClosed(config) ?? await sellerMaySell(storage, sellerGhii, { what: 'this membership' });
  if (closed) return closed;
  const mail = nodeContext().email;
  if (!mail || mail.enabled) return null;
  if (sellerKeyMode(config, (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined) === 'none') return null;
  return new CommerceError('MAIL_NOT_CONFIGURED', 503, 'This server sends no mail, so it could not send you the membership after the payment. Sign in, or create an account, and buy it there.');
}

/** An app with as many open invitations as it can have takes no purchase that would become one more. */
async function roomForInvite(storage: Storage, sold: SoldRole): Promise<CommerceError | null> {
  if ((await listInvites(storage, sold.appId)).length < MAX_OPEN_INVITES_PER_APP) return null;
  return new CommerceError('TOO_MANY_INVITES', 409, 'This app cannot invite more people by mail now. Sign in to buy the membership, or tell the owner of the app.');
}

/** Open the purchase and its card page. `returnUrl` is where the person comes back with `stripe_session`. */
export async function openGuestPurchase(
  storage: Storage, config: AimeatConfig,
  a: { appRef: string; role: string; email: string; returnUrl: string; autoRenew?: boolean },
): Promise<{ purchase: string; url: string | null; testMoney?: true }> {
  const closed = registrationClosed(config);
  if (closed) throw closed;
  const email = String(a.email ?? '').trim();
  if (!isValidEmail(email)) throw new CommerceError('INVALID_INPUT', 400, 'Give the email address the membership is for.');
  const sold = await readSoldRole(storage, config, a.appRef, a.role);
  // Everything that would keep the membership from being given is asked before a card page opens. The
  // answers are the same for every address, so none of them says whether an address has an account here.
  const refusal = await guestPurchaseRefusal(storage, config, sold.sellerGhii) ?? await seatRefusal(storage, sold) ?? await roomForInvite(storage, sold);
  if (refusal) throw refusal;
  const now = new Date();
  const p: GuestPurchase = {
    id: `gm_${randomUUID().replace(/-/g, '').slice(0, 24)}`, appId: sold.appId, role: sold.role,
    emailHash: inviteEmailHash(email), emailShown: email.slice(0, 254),
    amount: sold.sale.amount, currency: sold.sale.currency, days: sold.days,
    renews: sold.sale.renews && a.autoRenew !== false, status: 'open', cardPages: [],
    createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + OPEN_MS).toISOString(),
  };
  const psp = (await storage.getMemory(sold.sellerGhii, 'commerce.psp'))?.value ?? undefined;
  // The test money rail, where the node runs it, needs no card page: completion names the handler.
  if (sellerKeyMode(config, psp) === 'none' && getPaymentHandler(TEST_MONEY_HANDLER_ID)) {
    await storage.setMemory(record(p));
    return { purchase: p.id, url: null, testMoney: true };
  }
  const page = await openStripeCheckout(config, asCheckout(p, `${sold.plan.title} (${sold.days} days)`), psp, a.returnUrl, { customerEmail: email });
  p.cardPages = [page.stripeSession];
  await storage.setMemory(record(p));
  return { purchase: p.id, url: page.url };
}

function record(p: GuestPurchase) {
  const now = new Date().toISOString();
  return {
    key: keyOf(p.id), ownerGaii: NS_PURCHASE, value: p as unknown as Record<string, unknown>, visibility: 'private' as const,
    tags: ['app-member'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  };
}

/**
 * A purchase that will not be delivered (`refusal`), asked with one of its card pages: paid, the
 * payment goes back or is kept as undelivered and the purchase is marked failed (the shared step,
 * commerce/late-card-page.ts refuseAfterPaidPage, as the place's package purchase does). The seller is
 * the app's owner, read from the purchase, since the role may no longer be sold.
 */
async function refusedAfterPaid(
  storage: Storage, config: AimeatConfig, p: GuestPurchase, instrument: unknown, sellerAsked: string | undefined, refusal: CommerceError,
): Promise<never> {
  if (!(typeof instrument === 'string' && p.cardPages.includes(instrument))) throw refusal;
  const owner = p.appId.slice(0, p.appId.indexOf('/'));
  if (!owner) throw refusal;
  const sellerGhii = await resolveGhii(storage, owner, config);
  // The seller's webhook speaks only for its own sales.
  if (sellerAsked && sellerAsked !== sellerGhii) throw refusal;
  const seller = { ghii: sellerGhii, owner, psp: (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined };
  return refuseAfterPaidPage({ config, storage }, {
    purchase: { id: p.id, amount: p.amount, currency: p.currency, title: `${p.appId} · ${p.role}`, cardPages: p.cardPages },
    instrument, buyerRef: `guest:${p.id}`, seller, refusal, log: 'membership-guest',
    claim: async (trackingCode) => {
      let mine: boolean | 'gone' = false;
      await updateRecord(storage, NS_PURCHASE, keyOf(p.id), parse, cur => {
        mine = cur ? cur.status === 'open' : 'gone';
        if (!cur || mine !== true) return UNCHANGED;
        return { ...cur, status: 'failed' as const, trackingCode, failure: refusal.message, finishedAt: new Date().toISOString() };
      }, { tag: 'app-member' });
      return mine;
    },
    note: async (failure) => {
      await updateRecord(storage, NS_PURCHASE, keyOf(p.id), parse, cur => (cur ? { ...cur, failure } : UNCHANGED), { tag: 'app-member' });
    },
  });
}

/** Whether the app has a guest purchase with this id. */
export async function hasGuestPurchase(storage: Storage, id: unknown, appId: string): Promise<boolean> {
  return typeof id === 'string' && await guestPurchaseOf(storage, id, appId) !== null;
}

/** The guest purchase with this id, of `appId` when the caller names one, or null. */
async function guestPurchaseOf(storage: Storage, id: string, appId?: string): Promise<GuestPurchase | null> {
  const p = isGuestMembershipId(id) ? parse((await storage.getMemory(NS_PURCHASE, keyOf(id)))?.value) : null;
  return p && (!appId || equalAppId(appId, p.appId)) ? p : null;
}

/**
 * Collect and deliver a guest purchase. `instrument` is the Stripe session id (`cs_…`), or, on a node
 * running the test money rail, that rail's instrument. Delivered already: answered as such, nothing
 * charged again. `sellerGhii`, when the seller's webhook calls, must be the app's owner.
 */
export async function completeGuestPurchase(
  storage: Storage, config: AimeatConfig, id: string, instrument: unknown, opts: { handler?: string; sellerGhii?: string; appId?: string } = {},
): Promise<{ status: 'delivered'; already: boolean }> {
  const p = await guestPurchaseOf(storage, id, opts.appId);
  if (!p) throw new CommerceError('NOT_FOUND', 404, 'No such purchase.');
  if (p.status === 'delivered') return { status: 'delivered', already: true };
  if (p.status === 'failed') throw new CommerceError('FULFILLMENT_FAILED', 409, p.failure ?? 'This purchase could not be delivered.');
  const handlerId = opts.handler === TEST_MONEY_HANDLER_ID ? TEST_MONEY_HANDLER_ID : STRIPE_CHECKOUT_HANDLER_ID;
  // Past its day, a card page paid while it was open is still delivered (commerce/late-card-page.ts).
  const late = latePurchase(p.expiresAt, handlerId);
  if (late.refuse) throw expired();
  // A purchase opened before the operator hid the app is a sale already made: it is completed.
  let sold: SoldRole;
  try {
    sold = await readSoldRole(storage, config, p.appId, p.role, { madeSale: true });
  } catch (err) {
    // The seller stopped selling the role, or the app is gone: a page paid for it goes back.
    if (err instanceof CommerceError && err.statusCode < 500) await refusedAfterPaid(storage, config, p, instrument, opts.sellerGhii, err);
    throw err;
  }
  if (opts.sellerGhii && opts.sellerGhii !== sold.sellerGhii) throw new CommerceError('NOT_FOUND', 404, 'No such purchase.');
  if (sold.sale.amount !== p.amount || sold.sale.currency !== p.currency) {
    // The card page took the old price, so this purchase can never be delivered: paid, it goes back.
    await refusedAfterPaid(storage, config, p, instrument, opts.sellerGhii,
      new CommerceError('PRICE_CHANGED', 409, 'The price changed after this purchase was opened. Start it again.'));
  }
  const handler = getPaymentHandler(handlerId);
  if (!handler) throw new CommerceError('UNKNOWN_PAYMENT_HANDLER', 422, `Payment handler not available on this node: ${handlerId}`);
  if (handlerId === STRIPE_CHECKOUT_HANDLER_ID && !(typeof instrument === 'string' && p.cardPages.includes(instrument))) {
    throw new CommerceError('PAYMENT_MISMATCH', 409, 'That card payment was not made for this purchase.');
  }
  const psp = (await storage.getMemory(sold.sellerGhii, 'commerce.psp'))?.value ?? undefined;
  // The test money rail stands in for a card only for a seller with no key of their own.
  const wrongRail = testRailRefusal(config, { handler: handlerId, psp });
  if (wrongRail) throw wrongRail;
  // The seller's account was deactivated after the page was opened: a payment made on it goes back.
  const sellerClosed = await sellerMaySell(storage, sold.sellerGhii, { what: 'this membership', paid: handlerId === STRIPE_CHECKOUT_HANDLER_ID });
  if (sellerClosed) await refusedAfterPaid(storage, config, p, instrument, opts.sellerGhii, sellerClosed);
  const seller = { ghii: sold.sellerGhii, owner: sold.owner, psp };
  const ctx = { config, storage, accounts: await paymentAccounts(storage, [sold.sellerGhii]) };
  let collected: Awaited<ReturnType<typeof handler.collect>>;
  try {
    collected = await handler.collect(ctx, {
      buyerGhii: `guest:${p.id}`, amount: p.amount, currency: p.currency, reference: p.id, fee: 0, instrument, seller,
      ...(p.renews ? { saveForLater: true } : {}),
    });
  } catch (err) {
    if (expiredAfterCollect(late, err)) throw expired();
    throw err;
  }
  // One completion delivers: the purchase is marked on its version before the membership is made.
  const mine = await ctx.accounts.claim([sold.sellerGhii], async () => {
    let claimed: boolean | 'gone' = false;
    await updateRecord(storage, NS_PURCHASE, keyOf(id), parse, cur => {
      claimed = cur ? cur.status === 'open' : 'gone';
      if (!cur || claimed !== true) return UNCHANGED;
      return { ...cur, status: 'delivered' as const, trackingCode: collected.trackingCode, deliveredAt: new Date().toISOString() };
    }, { tag: 'app-member' });
    return claimed as boolean | 'gone';
  });
  const buyerRef = `guest:${p.id}`;
  const session = { ...asCheckout(p, sold.plan.title), sellerGhii: sold.sellerGhii };
  // The seller's account, or the purchase with it, went away while the person paid: nothing can be given.
  if (mine === 'gone') {
    return refusePaymentWithNoSale(ctx, {
      session, handler, trackingCode: collected.trackingCode, buyerGhii: buyerRef, seller,
      reason: 'The seller\'s account was deleted while the payment was made.',
    });
  }
  if (!mine) return { status: 'delivered', already: true };
  const renews = p.renews && !!collected.saved;
  const test = isTestPayment(config, { handler: handlerId, psp, instrument });
  const start = Date.now();
  try {
    const out = await deliverPaidMembership(storage, config, {
      appId: p.appId, role: p.role, email: p.emailShown,
      paid: {
        via: 'checkout', until: new Date(start + p.days * DAY_MS).toISOString(), renews,
        ...(test ? { testFrom: new Date(start).toISOString() } : {}),
        amount: p.amount, currency: p.currency, periodDays: p.days, charges: [collected.trackingCode], purchase: p.id,
        ...(collected.saved ? { keptPayment: { handler: handler.id, ...collected.saved } } : {}),
      },
    });
    if (out.outcome === 'refused' || out.outcome === 'owner') throw new Error(notGivenWords(out.outcome === 'owner' ? 'OWNER' : out.detail ?? 'REFUSED'));
    // The outcome and the seller's income, while the seller's account stands: an erased one keeps neither.
    let earned = false;
    await ctx.accounts.claim([sold.sellerGhii], async () => {
      await updateRecord(storage, NS_PURCHASE, keyOf(id), parse, cur => (cur ? { ...cur, outcome: out.outcome } : UNCHANGED), { tag: 'app-member' });
      earned = await writeSaleIncome(storage, {
        sellerGhii: sold.sellerGhii, payment: collected.trackingCode, amount: p.amount, currency: p.currency, what: `Membership: ${sold.plan.title}`, test,
      });
    });
    if (earned) emitChange('finance', sold.sellerGhii);
    // The seller hears of this sale as of every other one (commerce/session-close.ts).
    void recordAccountEvent(storage, {
      ownerGhii: sold.sellerGhii, kind: 'payment_received', subject: p.id, link: '/v1/profile?tab=wallet',
      data: { amount: `${(p.amount / 1_000_000).toFixed(2)} ${p.currency}${test ? ' (test)' : ''}`, what: sold.plan.title.slice(0, 120), who: 'a buyer without an account' },
    }, config);
  } catch (err) {
    // Paid and not delivered: the payment goes back, or the seller holds it as undelivered.
    const refund = await refundCollected(ctx, handler, { buyerGhii: buyerRef, amount: p.amount, trackingCode: collected.trackingCode, seller });
    const sellerGone = refund.outcome !== 'refunded' && refund.outcome !== 'nothing_captured'
      && (await recordUndeliveredPayment(ctx, { session, trackingCode: collected.trackingCode, rail: handler.id, refund, reason: String(err) })).sellerGone;
    logger.error('membership-guest: a paid purchase was not delivered', { purchase: id, app: p.appId, refund: refund.outcome, error: String(err) });
    // The purchase says so: a second return answered that the membership was delivered.
    const failure = sellerGone
      ? `The membership could not be given. ${refundSentence(refund, p.id, { sellerGone })}`
      : `The membership could not be given, so ${refund.outcome === 'refunded' ? 'the payment was refunded' : 'the seller was told to refund the payment'}.`;
    await updateRecord(storage, NS_PURCHASE, keyOf(id), parse, cur => (cur
      ? { ...cur, status: 'failed' as const, failure, finishedAt: new Date().toISOString() } : UNCHANGED), { tag: 'app-member' })
      .catch(e => logger.error('membership-guest: the failed purchase could not be marked', { purchase: id, error: String(e) }));
    throw new CommerceError('FULFILLMENT_FAILED', 502, failure);
  }
  return { status: 'delivered', already: false };
}

/**
 * Delete open purchases past their day and delivered ones after 30 days, for good: the bin would keep the
 * guest's name past that time. Answers how many went.
 */
export async function sweepGuestPurchases(storage: Storage, now = Date.now()): Promise<number> {
  const stale: string[] = [];
  for (const r of (await listAllMemoryPages(storage, { ownerPrefix: NS_PURCHASE, prefix: KEY_PREFIX })).items) {
    if (r.ownerGaii !== NS_PURCHASE) continue;
    const p = parse(r.value);
    const old = !p || (p.status === 'open' ? openPurchaseStale(p.expiresAt, p.cardPages, now) : Date.parse(p.deliveredAt ?? p.finishedAt ?? p.createdAt) + KEEP_DELIVERED_MS < now);
    if (old) stale.push(r.key);
  }
  return stale.length ? storage.bulkDeleteMemory(stale.map(key => ({ ownerGaii: NS_PURCHASE, key }))) : 0;
}
