/**
 * @file src/commerce/stripe-checkout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A card payment a PERSON makes: Stripe's own hosted Checkout page, on the SELLER's
 *   Stripe account, for one AIMEAT checkout session.
 *
 *   The node's other card handler (commerce/stripe-handler.ts, `com.stripe.spt`) charges a payment
 *   method id or a shared payment token the caller already holds. That suits an agent and a
 *   platform; a person in a browser holds neither, and nothing on the node let them type a card in,
 *   so a reader could not buy an episode by card (Comicland v3, KAU-07). Two steps, and the card
 *   never touches the node:
 *     1. openStripeCheckout(): a Stripe Checkout Session for exactly the session's total, with the
 *        AIMEAT session id in its metadata, and the address to send the person to.
 *     2. Completion with handler `com.stripe.checkout` and the Stripe session id as the instrument:
 *        collect() reads that session back from Stripe and takes it as payment only when it is paid,
 *        for this AIMEAT session, in this amount and currency. The app completes when the person
 *        returns; the Stripe webhook completes it when they never do (routes/commerce-webhooks.ts).
 *   A credit card records the buyer as a verified adult, as on the direct card path (A-4): at once on
 *   an operator's own Stripe account, and after the buyer's one-press confirmation on another seller's
 *   (commerce/card-adult-ask.ts). A line that renews (auto_renew) keeps the card for the renewals
 *   (setup_future_usage off_session).
 * @structure STRIPE_CHECKOUT_HANDLER_ID · stripeExpiresAt · paidReturnUrl · openStripeCheckout · CardPageFacts · readCardPage ·
 *   stripeCheckoutHandler
 * @usage
 *   const { url } = await openStripeCheckout(config, session, psp, returnUrl);
 *   registerPaymentHandler(stripeCheckoutHandler(config));
 * @version-history
 *   2026-12-26 — The adult check of a credit card is recorded only for the buyer's account that was there
 *     before Stripe was asked (security review portion 66, F-b4a1c094fe).
 *   v1.1.0 — 2026-12-22 — A page whose payment was refunded in full is not payment (PAYMENT_REFUNDED); an
 *     error of Stripe or of the seller's key on the read is a 502, never "not paid"; readCardPage; the
 *     page's metadata names the node (security review portion 34, F-7c6074e12b, F-4a8f4b62e6).
 *     paidReturnUrl, which a checkout paid already answers too (session-card-page.ts); CardPageFacts.left.
 *   v1.0.4 — 2026-11-28 — The card page's expiry stays under 24 hours (stripeExpiresAt): a session
 *     lifetime of a day or more made Stripe refuse every card page, as it refused the membership
 *     bought without an account on real Stripe test mode.
 *   v1.0.3 — 2026-11-27 — openStripeCheckout takes `customerEmail`, which the card page fills in (a
 *     membership bought without an account, commerce/membership-guest.ts).
 *   v1.0.2 — 2026-10-30 — A credit card on a seller's own Stripe account waits for the buyer's
 *     confirmation before the adult check is recorded (secaudit2026oct26 round 8c, commerce-07,
 *     commerce/stripe-checkout-complete:seller-paid-session-records-buyer-adult).
 *   v1.0.1 — 2026-10-25 — A test-mode payment records no adult check (secaudit2026oct22).
 *   v1.0.0 — 2026-10-18 — Initial (Comicland v3 A-4, A-5, KAU-07).
 */
import type { PaymentHandler, CheckoutSessionRecord } from './types.js';
import { PaymentError } from './payment-handlers.js';
import { stripePaymentHandler, stripeApi, StripeAnswerError, sellerKey, stripeIdempotencyKey, cardBuyer, cardFundingOf, recordCreditCardAdult, isStripeTestMode } from './stripe-handler.js';
import { microsToStripeMinor, stripeMinorToMicros } from './money.js';

type EncryptionConfig = { encryptionKey: string | null; totpSecretEncryptionKey: string | null };

/** Reverse-DNS id of the hosted card page handler. */
export const STRIPE_CHECKOUT_HANDLER_ID = 'com.stripe.checkout';

/** Whether a line asks for automatic renewal, which keeps the card for later charges. */
function renews(session: CheckoutSessionRecord): boolean {
  return session.items.some(i => (i.input as { auto_renew?: unknown } | undefined)?.auto_renew === true);
}

/**
 * The card page's `expires_at` in Unix seconds: the AIMEAT session's own expiry, held inside the
 * window Stripe takes, at least 30 minutes and less than 24 hours after the page is made. A longer
 * session lifetime (the operator's commerce session setting) made Stripe refuse every card page.
 */
export function stripeExpiresAt(sessionExpiresAt: string, nowMs: number = Date.now()): number {
  const now = Math.floor(nowMs / 1000);
  const wanted = Math.floor(new Date(sessionExpiresAt).getTime() / 1000);
  const latest = now + 23 * 3600;
  return Math.min(latest, Math.max(now + 1800, Number.isFinite(wanted) ? wanted : now + 1800));
}

/** `url` with the query parameters added, keeping what it already had. */
function withParams(url: string, params: Record<string, string>): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  // Stripe fills {CHECKOUT_SESSION_ID} itself, so its braces must reach Stripe unencoded.
  return u.toString().replace(encodeURIComponent('{CHECKOUT_SESSION_ID}'), '{CHECKOUT_SESSION_ID}');
}

/** Where the person comes back to after paying: `returnUrl` with the checkout and the payment that completes it. */
export function paidReturnUrl(returnUrl: string, sessionId: string, payment: string): string {
  return withParams(returnUrl, { aimeat_checkout: sessionId, stripe_session: payment });
}

/**
 * Open Stripe's hosted card page for an open money session. `returnUrl` is where the person comes
 * back: with `aimeat_checkout=<id>&stripe_session=<cs id>` after paying, with `cancelled=1` when they
 * gave up. The amount is the session's own total, never a number the caller sends.
 */
export async function openStripeCheckout(
  config: EncryptionConfig & { baseUrl: string; nodeId?: string },
  session: CheckoutSessionRecord,
  psp: unknown,
  returnUrl: string,
  /** The address the card page fills in (a membership bought without an account). */
  opts: { customerEmail?: string } = {},
): Promise<{ url: string; stripeSession: string }> {
  if (session.status !== 'open') throw new PaymentError('SESSION_NOT_OPEN', 409, `This checkout is ${session.status}.`);
  if (session.total <= 0) throw new PaymentError('NOTHING_TO_PAY', 409, 'This checkout has nothing to pay by card.');
  const amount = microsToStripeMinor(session.total);
  if (amount < 1) throw new PaymentError('AMOUNT_TOO_SMALL', 422, 'Card charge below one minor unit');
  const key = sellerKey(config, { psp });
  const title = session.items.map(i => i.title).filter(Boolean).join(', ').slice(0, 250) || `AIMEAT checkout ${session.id}`;
  const meta = { aimeat_session: session.id, aimeat_buyer: session.buyerGhii };
  const params: Record<string, string> = {
    mode: 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': session.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(amount),
    'line_items[0][price_data][product_data][name]': title,
    success_url: paidReturnUrl(returnUrl, session.id, '{CHECKOUT_SESSION_ID}'),
    cancel_url: withParams(returnUrl, { aimeat_checkout: session.id, cancelled: '1' }),
    client_reference_id: session.id,
    'metadata[aimeat_session]': meta.aimeat_session,
    'metadata[aimeat_buyer]': meta.aimeat_buyer,
    // Which node opened the page. A seller can use one Stripe account on two nodes, and both get the
    // webhook: a page whose checkout is gone is refunded only by the node that opened it.
    ...(config.nodeId ? { 'metadata[aimeat_node]': config.nodeId } : {}),
    'payment_intent_data[metadata][aimeat_session]': meta.aimeat_session,
    'payment_intent_data[description]': `AIMEAT checkout ${session.id}`,
    // The AIMEAT session's expiry, inside the window Stripe takes (stripeExpiresAt).
    expires_at: String(stripeExpiresAt(session.expiresAt)),
    ...(renews(session) ? { customer_creation: 'always', 'payment_intent_data[setup_future_usage]': 'off_session' } : {}),
    ...(opts.customerEmail ? { customer_email: opts.customerEmail } : {}),
  };
  const cs = await stripeApi(key, 'POST', 'checkout/sessions', params, undefined, stripeIdempotencyKey('hosted', `${session.id}-${session.updatedAt}`));
  if (typeof cs.url !== 'string' || typeof cs.id !== 'string') {
    throw new PaymentError('PSP_ERROR', 502, 'The card payment provider did not give a payment page. Try again shortly.');
  }
  return { url: cs.url, stripeSession: cs.id };
}

/** One card page as Stripe answers it: who and what it is for, whether it was paid, and whether that was refunded. */
export interface CardPageFacts {
  /** The purchase the page was opened for, and its buyer, as the node wrote them when it opened the page. */
  reference: string;
  buyer: string;
  /** The node that opened the page, for a page opened since 2026-12-22. */
  node: string | null;
  paid: boolean;
  /** The whole payment went back to the card. */
  refunded: boolean;
  /** What was paid, in micros of `currency`. */
  amount: number;
  /** What is left of it, in micros, after what the seller refunded by hand. */
  left: number;
  currency: string;
  /** The payment's id at Stripe, which a refund names. Null when Stripe did not give one. */
  payment: string | null;
  intent: Record<string, unknown> | null;
  raw: Record<string, unknown>;
}

/**
 * Read one card page back from Stripe on the seller's own key. Null when Stripe has no such page. Any
 * other error is on Stripe's or the seller's side and is a 502: it does not say that nobody paid.
 */
export async function readCardPage(config: EncryptionConfig, psp: unknown, stripeSession: string): Promise<CardPageFacts | null> {
  let cs: Record<string, unknown>;
  try {
    cs = await stripeApi(sellerKey(config, { psp }), 'GET',
      `checkout/sessions/${encodeURIComponent(stripeSession)}?expand[]=payment_intent.latest_charge`);
  } catch (err) {
    if (err instanceof StripeAnswerError && err.httpStatus === 404) return null;
    if (err instanceof StripeAnswerError && err.statusCode < 500) throw new StripeAnswerError(502, err.message, err.httpStatus, err.unknown);
    throw err;
  }
  const meta = (cs.metadata ?? {}) as Record<string, unknown>;
  const intent = (typeof cs.payment_intent === 'object' && cs.payment_intent ? cs.payment_intent : null) as Record<string, unknown> | null;
  const charge = (typeof intent?.latest_charge === 'object' && intent.latest_charge ? intent.latest_charge : null) as Record<string, unknown> | null;
  // A charge refunded in part is still a payment: the seller gave a part of the money back and kept the
  // rest, and the buyer gets what they paid for.
  const back = typeof charge?.amount_refunded === 'number' ? charge.amount_refunded : 0;
  const took = typeof charge?.amount === 'number' ? charge.amount : null;
  return {
    reference: String(meta.aimeat_session ?? ''),
    buyer: String(meta.aimeat_buyer ?? ''),
    node: typeof meta.aimeat_node === 'string' ? meta.aimeat_node : null,
    paid: cs.payment_status === 'paid',
    refunded: charge?.refunded === true || (took !== null && took > 0 && back >= took),
    amount: typeof cs.amount_total === 'number' ? stripeMinorToMicros(cs.amount_total) : 0,
    left: typeof cs.amount_total === 'number' ? stripeMinorToMicros(Math.max(0, cs.amount_total - back)) : 0,
    currency: String(cs.currency ?? '').toUpperCase(),
    payment: intent ? String(intent.id) : (typeof cs.payment_intent === 'string' ? cs.payment_intent : null),
    intent, raw: cs,
  };
}

/**
 * The handler that completes a session paid on the hosted page. Refunds, payouts and renewals are the
 * direct card handler's, because the money sits on the same Stripe account in the same shape.
 */
export function stripeCheckoutHandler(config: EncryptionConfig): PaymentHandler {
  const card = stripePaymentHandler(config);
  return {
    ...card,
    id: STRIPE_CHECKOUT_HANDLER_ID,
    title: 'Card payment on Stripe\'s own page, on the seller\'s Stripe account',

    async collect(ctx, { buyerGhii, amount, currency, reference, instrument, seller }) {
      if (typeof instrument !== 'string' || !instrument.startsWith('cs_')) {
        throw new PaymentError('PAYMENT_INSTRUMENT_REQUIRED', 402,
          'Pay on the card page first: POST /v1/commerce/checkout-sessions/{id}/card gives its address, and the person comes back with stripe_session, which completes this checkout.');
      }
      // A buyer with no account yet (`guest:…`, commerce/membership-guest.ts) has nobody to record the check on.
      const buyer = buyerGhii.startsWith('guest:') ? null : await cardBuyer(ctx, buyerGhii);
      const page = await readCardPage(config, seller?.psp, instrument);
      // Every fact is read back from Stripe; nothing the caller sent says the session was paid.
      if (!page || page.reference !== reference) {
        throw new PaymentError('PAYMENT_MISMATCH', 409, 'That card payment was made for another checkout.');
      }
      if (!page.paid) {
        throw new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'The card payment is not finished yet. Finish it on the card page, then try again.');
      }
      // Stripe goes on saying `paid` after the seller refunded the payment (F-7c6074e12b).
      if (page.refunded) {
        throw new PaymentError('PAYMENT_REFUNDED', 402, 'This card payment was refunded, so it does not pay for this. Start again and pay on a new card page.');
      }
      if (microsToStripeMinor(page.amount) !== microsToStripeMinor(amount) || page.currency !== currency.toUpperCase()) {
        throw new PaymentError('PAYMENT_MISMATCH', 409, 'The card payment was for a different amount than this checkout. Open the card page again.');
      }
      const { intent, raw: cs, payment: intentId } = page;
      if (!intentId) throw new PaymentError('PSP_ERROR', 502, 'The card payment provider did not say which payment this was.');
      if (buyer) await recordCreditCardAdult(ctx, buyerGhii, cardFundingOf(intent), isStripeTestMode(cs, intent), { seller, checkout: reference, payment: intentId }, buyer);
      const customer = typeof cs.customer === 'string' ? cs.customer : null;
      const method = intent && typeof intent.payment_method === 'string' ? intent.payment_method : null;
      return { trackingCode: intentId, ...(customer && method ? { saved: { customer, payment_method: method } } : {}) };
    },
  };
}
