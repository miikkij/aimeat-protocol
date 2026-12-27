/**
 * @file src/commerce/stripe-handler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Stripe card PaymentHandler: settles a MONEY checkout session on the SELLER's own
 *   Stripe account, using the secret key they brought themselves (`commerce.psp.secretKey` under
 *   their GHII, set from the Wallet tab or `aimeat_commerce_psp_set`). There is NO node-level Stripe
 *   key and no platform/Connect construct: the seller is the merchant of record, Stripe did their
 *   KYC, the charge lands on their account and the node never holds funds.
 *
 *   The operator's platform fee is NOT deducted from the card charge (that would require a Connect
 *   platform between buyer and seller). It is booked as a receivable by the commerce core
 *   (`recordMoneyPlatformFee` → `commerce.platform-fee.{trackingCode}`, mode `receivable`) and
 *   settled out of band.
 *
 *   collect confirms a PaymentIntent with the buyer's payment-method token; payout writes the
 *   seller's payable book entry for the receipt (the money already sits on their Stripe balance);
 *   refund reverses the intent. Amounts are 6-decimal micro-units everywhere and convert to Stripe
 *   minor units ONLY here, at the settlement rail, through the money chokepoint.
 *
 *   AN ANSWER THAT DID NOT COME IS NOT A REFUSAL. A charge, a hold and a refund are asked again once
 *   with the same idempotency key, which Stripe answers with the first request's result. When Stripe
 *   still does not say, a charge or a hold throws PossiblePaymentError (possible-payment.ts), and the
 *   caller keeps the payment for the seller and asks again before the next charge.
 * @structure STRIPE_HANDLER_ID · StripeAnswerError · stripeIdempotencyKey · stripePaymentHandler · stripeApi
 * @usage registerPaymentHandler(stripePaymentHandler(config));
 * @version-history
 *   2026-12-26 — The adult check of a credit card is recorded only for the buyer's account that was there
 *     before Stripe was asked (cardBuyer; security review portion 66, F-b4a1c094fe).
 *   2026-12-25 — sellerKeyMode moved unchanged to commerce/psp-secrets.ts, which ends an import cycle.
 *   2026-12-23 — The payable entry of a test payment says so (security review portion 43, F-52cac75f0b).
 *   2026-12-22 — The amount, the currency and whether the card is kept are in the key of a checkout's
 *     charge: Stripe refuses a known key with other parameters, so the same card could not pay for a changed
 *     cart. Only where the caller says so (`keyTerms`), so a charge an earlier version made keeps its key;
 *     `holds` says what the seller still has of a payment, less partial refunds and lost disputes
 *     (security review portion 34, change-prover).
 *   2026-12-22 — A repeated charge whose money went back is no payment (chargeOnce, ReturnedPaymentError), for a
 *     checkout and a renewal; a pending charge names its seller and account (security review portion 34,
 *     change-prover).
 *   2026-12-22 — A charge Stripe does not answer is asked again with the same key and then a possible
 *     payment, not "not paid"; chargeSaved with `again` looks for the earlier charge first; a capture
 *     that was not answered is read back; no answer, 401, 403, 409 and 429 are 502 (security review portion
 *     34, F-8e15f49456).
 *   2026-12-12 — chargeSaved puts the renewal's reference in the payment's metadata (aimeat_renewal), beside
 *     its description, so the seller's Stripe names the package and the buyer it renewed.
 *   2026-12-01 — sellerKeyMode: whether the seller's stored key charges in Stripe's test mode
 *     (commerce/product-sale.ts, services/app/internal/sale-readiness.ts).
 *   2026-10-30 — A credit card payment on a seller's own Stripe account, which only that seller
 *     attests, no longer records the buyer as an adult by itself: the buyer confirms it with one press
 *     (recordCreditCardAdult → commerce/card-adult-ask.ts). A payment on an operator's own account
 *     records it at once, as before (secaudit2026oct26 round 8c, commerce-07,
 *     commerce/stripe-checkout-complete:seller-paid-session-records-buyer-adult).
 *   2026-10-25 — collect puts `attempt` into the charge's Idempotency-Key, so a retry after a refunded
 *     attempt is a new charge (secaudit2026oct22).
 *   2026-10-25 — A test-mode payment (livemode false) records no adult check (isStripeTestMode;
 *     secaudit2026oct22).
 *   2026-10-18 — collect reads the paying card's funding type (expand latest_charge), and a credit card
 *     records the buyer as a verified adult (recordCreditCardAdult; Comicland v3 A-4). stripeApi and
 *     sellerKey are exported for the hosted Checkout handler (commerce/stripe-checkout.ts).
 *   2026-10-16 — refund answers `refunded` or `failed` instead of nothing, so a failed reversal is no
 *     longer reported to the buyer as a refund (QA audit F5-01).
 *   2026-10-16 — Every charge Stripe could make twice carries an Idempotency-Key (stripeIdempotencyKey):
 *     the checkout and its customer, the renewal of a period, the hold (QA audit S8-04).
 *   v1.5.0 — 2026-10-09 — Stripe's error text goes to the log, redacted, and the buyer gets a plain
 *     sentence; only a card_error, which Stripe writes for the cardholder, passes (secrets audit d5).
 *   v1.4.0 — 2026-10-08 — collect charges a shared payment token (spt_…) as payment_method_data
 *     under Stripe-Version 2026-09-30.preview, for the UCP guest checkout. Not run against Stripe
 *     itself here: a test-mode SPT needs a seller's Stripe account with agentic commerce on.
 *   v1.3.0 — 2026-10-02 — collect with saveForLater keeps the card at Stripe on the seller's account (a
 *     customer and setup_future_usage off_session) and returns its ids; chargeSaved charges it for an
 *     automatic renewal, off_session. Not yet run against Stripe itself: the E2E uses the test handler.
 *   v1.2.1 — 2026-10-01 — The missing-credentials message names only the Wallet tab: the MCP tool is screen-only now.
 *   v1.2.0 — 2026-09-16 — Takes the node config and opens the sealed Stripe key (commerce/psp-secrets.ts).
 *   v1.1.0 — 2026-08-06 — Hold rail (TINKI phase 1): authorize = manual-capture PaymentIntent
 *     (requires_capture), capture up to the held amount, release = cancel. The uncaptured intent
 *     is the escrow — funds guaranteed, settled onto the seller only at capture.
 *   v1.0.0 — 2026-07-28 — Promoted into core from the removed ee/ module, stripped of the Connect
 *     platform path: every seller charges on their own credentials (single edition, no fork).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PaymentHandler, PaymentContext, PaymentHeld, PendingPayment } from './types.js';
import { sellerIsOperator, askBuyerCardAdult, type CardPaymentFacts } from './card-adult-ask.js';
import { openPspSecret } from './psp-secrets.js';
import { PaymentError, ReturnedPaymentError } from './payment-handlers.js';
import { PossiblePaymentError } from './possible-payment.js';
import { bookPayable } from './payable-book.js';
import { safeFetch } from '../utils/url-validator.js';
import { logger } from '../utils/logger.js';
import { redactKeyShaped } from '../utils/redact-credentials.js';
import { MONEY_CURRENCIES, microsToStripeMinor, stripeMinorToMicros } from './money.js';
import { AccountGoneError, accountsNow, type AccountsNow } from '../services/account/late-write.js';
import { recordAdult } from '../services/account-facts/adult-assurance.js';
import { ownerGhiiOf } from '../utils/gaii.js';

type EncryptionConfig = { encryptionKey: string | null; totpSecretEncryptionKey: string | null };

/** Reverse-DNS id advertised in the /.well-known/ucp payment_handlers list. */
export const STRIPE_HANDLER_ID = 'com.stripe.spt';
/** The version a shared payment token is charged under (docs.stripe.com shared-payment-tokens, read 2026-10-08). */
export const SPT_STRIPE_VERSION = '2026-09-30.preview';

/** The seller's own Stripe secret, or a 403 naming the fix. Never logged, never returned. The stored
 *  value is sealed (commerce/psp-secrets.ts) and opened here, at the one call that sends it. */
export function sellerKey(config: EncryptionConfig, seller: { psp?: unknown } | undefined): string {
  const psp = seller?.psp as { secretKey?: unknown } | undefined;
  const key = openPspSecret(config, psp?.secretKey);
  if (!key) {
    throw new PaymentError(
      'PSP_NOT_CONFIGURED', 403,
      'The seller has no Stripe credentials — the seller sets them in the Wallet tab (Selling & payments), signed in themselves',
    );
  }
  return key;
}

/** A digest of a payment key: it says whether two charges were made on one account and in one mode, and gives nothing of the key. */
const keyMark = (key: string): string => createHash('sha256').update(`aimeat-psp:${key}`).digest('hex').slice(0, 16);

/** keyMark of the seller's stored key, or null when none is stored or it cannot be opened. */
export function sellerAccountMark(config: EncryptionConfig, psp: unknown): string | null {
  const key = openPspSecret(config, (psp as { secretKey?: unknown } | undefined)?.secretKey);
  return key ? keyMark(key) : null;
}

/** What the buyer reads when Stripe refuses for a reason on the seller's side or Stripe's own. */
const STRIPE_SELLER_SIDE = 'The card payment could not be made, because the seller\'s payment setup did not accept it. Try again later, or ask the seller.';
/** What the buyer reads when Stripe refuses this request and the reason is not one written for the buyer. */
const STRIPE_REFUSED = 'The card payment provider refused this payment. Check the card details, or try another card.';
/** What the buyer reads when Stripe's answer could not be read. */
const STRIPE_UNREADABLE = 'The card payment provider gave an answer this server could not read. Try again shortly.';
/** What the buyer reads when Stripe did not answer, or answered that another request is still at work. */
const STRIPE_NO_ANSWER = 'The card payment provider did not answer. Try again shortly.';

/**
 * Stripe's answer to one request, when it was not a success. `httpStatus` is the status Stripe sent
 * (0 when it sent none). `unknown` says that Stripe may have done what was asked: no answer in time, a
 * server error, an answer that could not be read, or a request with the same idempotency key still at
 * work. A caller that moves money asks again with the same key and never reads it as "not done"
 * (security review portion 34, F-8e15f49456).
 */
export class StripeAnswerError extends PaymentError {
  constructor(statusCode: number, message: string, public httpStatus: number, public unknown: boolean) {
    super('PSP_ERROR', statusCode, message);
  }
}

/**
 * One raw Stripe REST call through safeFetch (Rule 10: all non-constant outbound HTTP). Params are
 * form-encoded, bracket notation included. Stripe's own 4xx becomes a 422 the buyer can act on; an
 * auth failure, a rate limit, a 5xx or no answer becomes a 502, because it is the seller's or Stripe's
 * problem, not the call's.
 */
export async function stripeApi(
  key: string, method: string, path: string, params?: Record<string, string>, version?: string, idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  return (await stripeRequest(key, method, path, params, version, idempotencyKey)).body;
}

/** stripeApi, with whether Stripe answered an earlier request with the same idempotency key (`Idempotent-Replayed`). */
async function stripeRequest(
  key: string, method: string, path: string, params?: Record<string, string>, version?: string, idempotencyKey?: string,
): Promise<{ body: Record<string, unknown>; replayed: boolean }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (version) headers['Stripe-Version'] = version;
  // Stripe answers a repeated key with the first request's result instead of acting twice, so a
  // retry after a timeout, or a second completion of the same checkout, charges once (QA audit S8-04).
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  let res: Awaited<ReturnType<typeof safeFetch>>;
  let raw: string;
  try {
    res = await safeFetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers,
      body: params ? new URLSearchParams(params).toString() : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    // Read the body as TEXT first: Stripe answers JSON, but a proxy or an outage answers HTML, and
    // swallowing that into an empty object would report "Stripe failed" with no reason at all.
    raw = await res.text();
  } catch (err) {
    // A timeout or a broken connection: Stripe may have the request. A plain error here had no status,
    // and a caller that reads a missing status as a refusal took it for "not paid".
    logger.warn(`[stripe] ${path} did not answer`, { method, error: redactKeyShaped(err instanceof Error ? err.message : String(err)) });
    throw new StripeAnswerError(502, STRIPE_NO_ANSWER, 0, true);
  }
  let body: { error?: { message?: string; type?: string; code?: string } } | null = null;
  try {
    body = JSON.parse(raw) as { error?: { message?: string; type?: string; code?: string } };
  } catch (parseErr) {
    logger.error(`[stripe] non-JSON body from ${path} (${res.status}): ${redactKeyShaped(raw.slice(0, 200))} — ${String(parseErr)}`);
    if (res.ok) throw new StripeAnswerError(502, STRIPE_UNREADABLE, res.status, true);
  }
  if (!res.ok) {
    // 401 and 403 are about the seller's key, 429 is Stripe asking this server to wait, and 409 another
    // request with the same idempotency key at work. None of them is an answer about the payment.
    const status = [401, 403, 409, 429].includes(res.status) ? 502 : (res.status >= 400 && res.status < 500 ? 422 : 502);
    const unknown = res.status >= 500 || res.status === 409;
    const err = body?.error;
    // Stripe's text for anything but a card refusal describes the SELLER's account and key
    // ("Invalid API Key provided: sk_live_****abcd"), and the buyer is the one reading this
    // answer. It goes to the log; the buyer gets a sentence. A card_error is the one kind Stripe
    // writes for the cardholder ("Your card was declined."), so it passes, redacted.
    logger.warn(`[stripe] ${path} answered ${res.status}`, { type: err?.type, code: err?.code, reason: redactKeyShaped(err?.message ?? '') });
    if (err?.type === 'card_error' && err.message) {
      throw new StripeAnswerError(status, redactKeyShaped(err.message), res.status, unknown);
    }
    throw new StripeAnswerError(status, res.status === 409 || res.status === 429 ? STRIPE_NO_ANSWER : status === 502 ? STRIPE_SELLER_SIDE : STRIPE_REFUSED, res.status, unknown);
  }
  return { body: body as unknown as Record<string, unknown>, replayed: res.headers.get('idempotent-replayed') === 'true' };
}

/**
 * One keyed charge, and the ONE place where a succeeded charge is accepted as payment. Stripe answers a
 * repeated key with the first request's result as it was then: `succeeded`, also when the money went
 * back since. So a repeated answer, or a charge the caller says may be one (`repeat`), is read again as it
 * is now, and one whose money went back is a ReturnedPaymentError. A read Stripe does not answer leaves the
 * outcome unknown, as the charge itself does. With `whole`, one of which a part went back is one too.
 */
async function chargeOnce(
  key: string, params: Record<string, string>, version: string | undefined, chargeKey: string, repeat: boolean, whole = false,
): Promise<Record<string, unknown>> {
  return askTwice(async () => {
    const { body: intent, replayed } = await stripeRequest(key, 'POST', 'payment_intents', params, version, chargeKey);
    if (intent.status !== 'succeeded' || !(replayed || repeat)) return intent;
    const now = await stillHeld(key, String(intent.id)).catch((err: unknown) => {
      // Stripe took the charge and does not say whether it still has it: not known, never "not made".
      if (err instanceof StripeAnswerError) throw new StripeAnswerError(502, STRIPE_NO_ANSWER, err.httpStatus, true);
      throw err;
    });
    if (!now.held) throw new ReturnedPaymentError(String(intent.id));
    if (whole && (now.left !== undefined || now.disputed)) throw new ReturnedPaymentError(String(intent.id), true);
    return intent;
  });
}

/** The states of a dispute in which the seller has the money. In any other the bank has not decided. */
const DISPUTE_KEPT = new Set(['won', 'warning_closed']);

/**
 * What the seller still has of a payment, as Stripe says it now. What went back is the refunds, also the
 * ones the seller made by hand, and the disputes they lost: the bank took that money back.
 */
async function stillHeld(key: string, intentId: string): Promise<PaymentHeld> {
  const now = await stripeApi(key, 'GET', `payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`);
  const charge = (typeof now.latest_charge === 'object' ? now.latest_charge : null) as { amount?: unknown; amount_refunded?: unknown; refunded?: unknown; disputed?: unknown } | null;
  const refunded = typeof charge?.amount_refunded === 'number' ? charge.amount_refunded : 0;
  if (now.status !== 'succeeded' || charge?.refunded === true) return { held: false, ...(refunded > 0 ? { refunded: stripeMinorToMicros(refunded) } : {}) };
  let lost = 0;
  let disputed = false;
  if (charge?.disputed === true) {
    const answer = await stripeApi(key, 'GET', `disputes?limit=100&payment_intent=${encodeURIComponent(intentId)}`);
    for (const d of (Array.isArray(answer.data) ? answer.data : []) as Array<{ status?: unknown; amount?: unknown }>) {
      if (d.status === 'lost') lost += typeof d.amount === 'number' ? d.amount : 0;
      else if (!DISPUTE_KEPT.has(String(d.status))) disputed = true;
    }
  }
  const took = typeof charge?.amount === 'number' ? charge.amount : 0;
  const back = refunded + lost;
  const parts = { ...(back > 0 ? { refunded: stripeMinorToMicros(refunded) } : {}), ...(lost > 0 ? { lost: stripeMinorToMicros(lost) } : {}) };
  if (back > 0 && back >= took) return { held: false, ...parts };
  return { held: true, ...(back > 0 ? { left: stripeMinorToMicros(took - back) } : {}), ...parts, ...(disputed ? { disputed } : {}) };
}

/** How long the second request of askTwice waits after the first. */
const ASK_AGAIN_MS = 500;

/**
 * A request that moves money, sent again once with the same idempotency key when Stripe did not say
 * what came of it: Stripe answers the second one with the first one's result. Still unknown after
 * that, the StripeAnswerError of the second request is thrown with `unknown` set.
 */
async function askTwice(send: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  try {
    return await send();
  } catch (err) {
    if (!(err instanceof StripeAnswerError) || !err.unknown) throw err;
    await new Promise<void>(resolve => { setTimeout(resolve, ASK_AGAIN_MS); });
    try {
      return await send();
    } catch (second) {
      // A second answer that is about this server or the seller's key (a rate limit, a refused key)
      // says nothing of the first request.
      if (second instanceof StripeAnswerError && second.statusCode >= 500) second.unknown = true;
      throw second;
    }
  }
}

/** The error a charge ends with: a possible payment when Stripe never said what came of it, else the error as it is. */
function chargeError(err: unknown, a: { reference: string; description: string; chargeKey: string; amount: number; currency: string; pending?: PendingPayment }): unknown {
  if (!(err instanceof StripeAnswerError) || !err.unknown) return err;
  return new PossiblePaymentError(a.reference, {
    chargeKey: a.chargeKey, description: a.description, amountMicros: a.amount, currency: a.currency,
    reason: err.httpStatus ? `Stripe answered ${err.httpStatus}` : 'Stripe did not answer in time',
  }, a.pending ? [a.pending] : []);
}

/**
 * The funding type of the card that paid a PaymentIntent (`credit`, `debit`, `prepaid`, `unknown`),
 * from its expanded `latest_charge`; null when the intent was not expanded or no card paid.
 */
export function cardFundingOf(intent: Record<string, unknown> | null | undefined): string | null {
  const charge = intent?.latest_charge as { payment_method_details?: { card?: { funding?: unknown } } } | string | null | undefined;
  const funding = typeof charge === 'object' && charge ? charge.payment_method_details?.card?.funding : undefined;
  return typeof funding === 'string' ? funding : null;
}

/**
 * Whether Stripe says a payment was made in test mode: the intent, its expanded latest_charge or the
 * Checkout Session carries `livemode: false`. Only an explicit false counts, so an answer that leaves
 * the field out is read as live (secaudit2026oct22).
 */
export function isStripeTestMode(...objects: Array<Record<string, unknown> | null | undefined>): boolean {
  for (const o of objects) {
    if (!o || typeof o !== 'object') continue;
    if (o.livemode === false) return true;
    const charge = o.latest_charge;
    if (charge && typeof charge === 'object' && (charge as Record<string, unknown>).livemode === false) return true;
  }
  return false;
}

/**
 * The buyer's account for recordCreditCardAdult: read before the first request to Stripe. An account that
 * cannot be read does not stop the payment; the adult check after it is refused with the same error and logged.
 */
export async function cardBuyer(ctx: PaymentContext, buyerGhii: string): Promise<AccountsNow> {
  try {
    return await accountsNow(ctx.storage, buyerGhii ? ownerGhiiOf(buyerGhii) : null);
  } catch (err) {
    return { write: () => Promise.reject(err) };
  }
}

/**
 * A CREDIT card payment shows the buyer is an adult (Jouni's ruling, Comicland v3 A-4); a debit or a
 * prepaid card does not, because a minor can hold one. A test-mode payment does not either: no real
 * card and no card holder took part (secaudit2026oct22). On an operator's own Stripe account it is
 * recorded at once; on another seller's account, which only that seller attests, the buyer confirms it
 * with one press first (commerce/card-adult-ask.ts; secaudit2026oct26 round 8c, commerce-07). Never
 * fails the payment it follows: the money has moved, and a bookkeeping failure is logged.
 *
 * `buyer` is the buyer's account as it was before Stripe was asked (cardBuyer), because the account can be
 * erased while Stripe answers, and its name can be registered again: neither gets the record or the question.
 */
export async function recordCreditCardAdult(
  ctx: PaymentContext, buyerGhii: string, funding: string | null, testMode: boolean, paid: CardPaymentFacts, buyer: AccountsNow,
): Promise<void> {
  if (funding !== 'credit' || testMode) return;
  try {
    if (await sellerIsOperator(ctx.storage, paid.seller)) {
      await buyer.write(() => recordAdult(ctx.storage, ownerGhiiOf(buyerGhii), 'credit-card'));
      return;
    }
    await buyer.write(async () => undefined);   // Refuses when the account is gone. The question itself sends notices, so it is filed outside.
    await askBuyerCardAdult(ctx, buyerGhii, paid);
  } catch (err) {
    if (err instanceof AccountGoneError) {
      logger.info('[stripe] the buyer\'s account was erased while the card was charged; no adult check recorded', { checkout: paid.checkout });
      return;
    }
    logger.error('[stripe] the credit card payment was not recorded as an adult check', { buyer: buyerGhii, error: String(err) });
  }
}

/**
 * The Idempotency-Key of one charge: what it is for (`checkout`, `renewal`, `hold`), the node's own
 * reference for it, and, where the buyer supplies the card, a digest of that card token. The same
 * checkout paid with the same card gets the same key, so it is charged once however often the
 * request arrives; another card is a new attempt, so a declined card does not block a second one.
 *
 * `terms`, when the purchase can change between two charges, is in the digest: Stripe refuses a known key
 * that comes with other parameters (idempotency_error), so a charge of another amount, in another currency
 * or that also keeps the card is another charge, with a key of its own. A purchase opened before they were
 * in it keeps the key without them (CheckoutSessionRecord.chargeTerms).
 */
export function stripeIdempotencyKey(kind: string, reference: string, instrument?: string, terms: ChargeTerms | null = null): string {
  const of = terms ? `${instrument}|${terms.amount}|${terms.currency.toUpperCase()}${terms.saveForLater ? '|keep' : ''}` : instrument;
  const card = of ? `-${createHash('sha256').update(of).digest('hex').slice(0, 16)}` : '';
  return `aimeat-${kind}-${reference}${card}`.slice(0, 255);
}

/** What a charge is besides its card: the parameters a repeated request must not change. */
export interface ChargeTerms { amount: number; currency: string; saveForLater?: boolean }

/** The idempotency key of a checkout's card charge; `attempt` is counted after a refunded try, so the retry is a new charge. */
export function checkoutChargeKey(reference: string, instrument: string, attempt?: number, terms: ChargeTerms | null = null): string {
  return stripeIdempotencyKey('checkout', attempt ? `${reference}-r${attempt}` : reference, instrument, terms);
}

/**
 * The payment an earlier renewal charge of `reference` made, or null when Stripe knows none: found by
 * the reference in its metadata, succeeded, in this amount and not refunded. A search that fails is
 * thrown, because "not found" is what lets the caller charge.
 */
async function chargeOfRenewal(key: string, reference: string, stripeAmount: number): Promise<string | null> {
  const wanted = reference.slice(0, 500);
  const query = `metadata['aimeat_renewal']:'${wanted.replace(/[\\']/g, m => `\\${m}`)}'`;
  const found = await stripeApi(key, 'GET', `payment_intents/search?limit=20&expand[]=data.latest_charge&query=${encodeURIComponent(query)}`);
  const hit = (Array.isArray(found.data) ? found.data as Array<Record<string, unknown>> : []).find(p => {
    const charge = p.latest_charge as { refunded?: unknown } | string | null | undefined;
    const refunded = typeof charge === 'object' && !!charge && charge.refunded === true;
    return p.status === 'succeeded' && p.amount === stripeAmount && !refunded
      && (p.metadata as Record<string, unknown> | undefined)?.aimeat_renewal === wanted;
  });
  return hit ? String(hit.id) : null;
}

/**
 * The Stripe handler. Always registered — it carries no node-level credential, so a node without
 * any selling owner simply never reaches a charge. A seller who has not set a key gets
 * PSP_NOT_CONFIGURED at collect, which names exactly what to do.
 */
export function stripePaymentHandler(config: EncryptionConfig): PaymentHandler {
  return {
    id: STRIPE_HANDLER_ID,
    title: 'Card payment on the seller\'s own Stripe account',
    currencies: [...MONEY_CURRENCIES],

    async collect(ctx, { buyerGhii, amount, currency, reference, instrument, seller, saveForLater, attempt, repeat, whole, keyTerms, chargeKey: askedKey }) {
      if (typeof instrument !== 'string' || !instrument) {
        throw new PaymentError(
          'PAYMENT_INSTRUMENT_REQUIRED', 402,
          'Provide payment.instrument: a Stripe PaymentMethod id (e.g. a test-mode pm_… token)',
        );
      }
      // Micro-units → Stripe minor units happens ONLY here, at the rail.
      const stripeAmount = microsToStripeMinor(amount);
      if (stripeAmount < 1) {
        throw new PaymentError('AMOUNT_TOO_SMALL', 422, 'Card charge below one minor unit — aggregate sub-cent calls before settling');
      }
      const key = sellerKey(config, seller);
      const buyer = await cardBuyer(ctx, buyerGhii);
      // Automatic renewal: the card is kept at Stripe for charges without the buyer present, on the
      // seller's own account. Stripe needs a customer to attach it to, and setup_future_usage tells the
      // bank at this first charge, with the buyer present, that later ones will come.
      // A retry after a refunded attempt is a new charge: Stripe answers a repeated key with the first
      // (refunded) intent. A retry after a timeout keeps the key and gets the first charge's result.
      const chargeKey = askedKey ?? checkoutChargeKey(reference, instrument, attempt, keyTerms ? { amount, currency, saveForLater } : null);
      const customer = saveForLater
        ? String((await stripeApi(key, 'POST', 'customers', { description: `AIMEAT buyer, checkout ${reference}` }, undefined, `${chargeKey}-customer`)).id)
        : null;
      // A shared payment token (spt_…) is an AI platform's grant for this one charge (the UCP guest
      // checkout, commerce/ucp-guest-checkout.ts): Stripe takes it as payment_method_data, under the
      // preview version its agentic commerce guide names, and clones the buyer's card from it.
      const isSpt = instrument.startsWith('spt_');
      const description = `AIMEAT checkout ${reference}`;
      const intent = await chargeOnce(key, {
        amount: String(stripeAmount),
        currency: currency.toLowerCase(),
        ...(isSpt ? { 'payment_method_data[shared_payment_granted_token]': instrument } : { payment_method: instrument }),
        confirm: 'true',
        // The buyer is present at checkout, so disallow redirect-based methods: a card token
        // confirms synchronously to `succeeded` without needing a return_url. A shared payment
        // token is sent the way Stripe's own example sends it, with nothing beside it.
        ...(isSpt ? {} : {
          'automatic_payment_methods[enabled]': 'true',
          'automatic_payment_methods[allow_redirects]': 'never',
        }),
        description,
        ...(customer ? { customer, setup_future_usage: 'off_session' } : {}),
        // The charge comes back with the card's funding type, which a credit card's adult check reads.
        'expand[]': 'latest_charge',
      }, isSpt ? SPT_STRIPE_VERSION : undefined, chargeKey, repeat === true, whole === true).catch((err: unknown) => {
        // Not answered twice: the charge may exist. The error carries what to send again to learn it.
        throw chargeError(err, {
          reference, description, chargeKey, amount, currency,
          pending: {
            handler: STRIPE_HANDLER_ID, instrument, amount, currency, chargeKey, at: new Date().toISOString(),
            seller: { ghii: seller?.ghii ?? '', owner: seller?.owner ?? '', account: keyMark(key) },
            ...(attempt ? { attempt } : {}), ...(saveForLater ? { saveForLater } : {}),
          },
        });
      });
      if (intent.status !== 'succeeded') {
        throw new PaymentError('PAYMENT_NOT_CAPTURED', 402, `Stripe payment intent status: ${String(intent.status)}`);
      }
      await recordCreditCardAdult(ctx, buyerGhii, cardFundingOf(intent), isStripeTestMode(intent), { seller, checkout: reference, payment: String(intent.id) }, buyer);
      return { trackingCode: String(intent.id), ...(customer ? { saved: { customer, payment_method: instrument } } : {}) };
    },

    async holds(_ctx, { trackingCode, seller }) {
      return stillHeld(sellerKey(config, seller), trackingCode);
    },

    // An automatic renewal: the card saved at the first payment, charged with the buyer not present.
    // A card that needs the buyer to confirm (requires_action) is a failure here: the owner is told and
    // renews by hand, which is the rule for any failed renewal.
    async chargeSaved(_ctx, { amount, currency, reference, saved, seller, again }) {
      const { customer, payment_method: method } = saved;
      if (!customer || !method) {
        throw new PaymentError('NO_SAVED_PAYMENT', 402, 'No card was kept for this renewal.');
      }
      const stripeAmount = microsToStripeMinor(amount);
      if (stripeAmount < 1) throw new PaymentError('AMOUNT_TOO_SMALL', 422, 'Card charge below one minor unit');
      const key = sellerKey(config, seller);
      // An earlier run did not hear what came of this charge: it is looked for first.
      const made = again ? await chargeOfRenewal(key, reference, stripeAmount) : null;
      if (made) return { trackingCode: made };
      const description = `AIMEAT renewal ${reference}`;
      const chargeKey = stripeIdempotencyKey('renewal', reference);
      const intent = await chargeOnce(key, {
        amount: String(stripeAmount),
        currency: currency.toLowerCase(),
        customer,
        payment_method: method,
        off_session: 'true',
        confirm: 'true',
        description,
        // The same reference as metadata, as a checkout's card page carries aimeat_session, so the
        // seller's Stripe names what the charge renewed where its tools filter by metadata.
        'metadata[aimeat_renewal]': reference.slice(0, 500),
        // The renewal's reference names the period, so the daily job that retries a charge Stripe
        // accepted but the node timed out on gets the first charge back instead of a second one.
      }, undefined, chargeKey, false).catch((err: unknown) => { throw chargeError(err, { reference, description, chargeKey, amount, currency }); });
      if (intent.status !== 'succeeded') {
        throw new PaymentError('PAYMENT_NOT_CAPTURED', 402, `Stripe payment intent status: ${String(intent.status)}`);
      }
      return { trackingCode: String(intent.id) };
    },

    async findSaved(_ctx, { amount, reference, seller }) {
      const made = await chargeOfRenewal(sellerKey(config, seller), reference, microsToStripeMinor(amount));
      return made ? { trackingCode: made } : null;
    },

    async payout(ctx, { toGhii, amount, currency, trackingCode, reference, test }) {
      // No custody: the charge already landed on the seller's own Stripe balance. This is the book
      // entry the receipt reads, not a movement of money.
      await bookPayable(ctx, toGhii, trackingCode, {
        amount, currency, reference, method: 'stripe', status: 'settled', ...(test ? { test: true as const } : {}),
      });
    },

    async refund(_ctx, { amount, trackingCode, seller, refundKey }) {
      try {
        const key = sellerKey(config, seller);
        // The key makes a repeated request answer the first refund. Without a caller's own key it covers
        // this call only: Stripe keeps a refusal under a key for a day, and a seller who tops up their
        // balance and tries again must reach a new one.
        const once = stripeIdempotencyKey('refund', refundKey ?? randomUUID());
        await askTwice(() => stripeApi(key, 'POST', 'refunds', {
          payment_intent: trackingCode,
          amount: String(microsToStripeMinor(amount)),
        }, undefined, once));
        return { outcome: 'refunded' };
      } catch (err) {
        // Contract: refund must not throw. It answers `failed`, and the session service stores the
        // undelivered payment, tells the operator and tells the buyer the money was not returned.
        const reason = err instanceof Error ? err.message : String(err);
        logger.error(`[stripe] refund failed for ${trackingCode}: ${reason}`);
        return { outcome: 'failed', detail: `Stripe refused or did not answer the refund: ${reason}`.slice(0, 300) };
      }
    },

    // ── Hold rail: authorize (manual capture) → capture | release ──
    // The uncaptured PaymentIntent IS the escrow: money is guaranteed on the buyer's card but
    // lands on the seller's account only at capture. Stripe expires uncaptured card intents
    // after ~7 days — the hold book keeps its own expiry safely inside that.

    async authorize(_ctx, { amount, currency, reference, instrument, seller }) {
      if (typeof instrument !== 'string' || !instrument) {
        throw new PaymentError(
          'PAYMENT_INSTRUMENT_REQUIRED', 402,
          'Provide payment.instrument: a Stripe PaymentMethod id (e.g. a test-mode pm_… token) or a shared payment token (spt_…)',
        );
      }
      const stripeAmount = microsToStripeMinor(amount);
      if (stripeAmount < 1) {
        throw new PaymentError('AMOUNT_TOO_SMALL', 422, 'Hold below one minor unit');
      }
      // Two instrument shapes, one rail. A PaymentMethod id (pm_…) is the ordinary card token,
      // tokenized against THIS seller's account. A shared payment token (spt_…) is Stripe's
      // agentic-commerce grant: the buyer's agent grants the seller a scoped, expiring, amount-
      // capped credential, and the seller confirms it as payment_method_data instead. SPTs are
      // a preview feature limited to US/CA sellers, so this branch is untested from the EU —
      // it is here so an agent that HAS one is not turned away by a parameter name.
      const isSpt = instrument.startsWith('spt_');
      const key = sellerKey(config, seller);
      const description = `AIMEAT hold ${reference}`;
      const chargeKey = stripeIdempotencyKey('hold', reference, instrument);
      const intent = await askTwice(() => stripeApi(key, 'POST', 'payment_intents', {
        amount: String(stripeAmount),
        currency: currency.toLowerCase(),
        ...(isSpt
          ? { 'payment_method_data[shared_payment_granted_token]': instrument }
          : { payment_method: instrument }),
        confirm: 'true',
        'capture_method': 'manual',
        'automatic_payment_methods[enabled]': 'true',
        'automatic_payment_methods[allow_redirects]': 'never',
        description,
      }, undefined, chargeKey)).catch((err: unknown) => { throw chargeError(err, { reference, description, chargeKey, amount, currency }); });
      if (intent.status !== 'requires_capture') {
        throw new PaymentError('HOLD_NOT_PLACED', 402, `Stripe payment intent status: ${String(intent.status)}`);
      }
      return { trackingCode: String(intent.id) };
    },

    async capture(_ctx, { amount, trackingCode, seller }) {
      const key = sellerKey(config, seller);
      let captured: Record<string, unknown>;
      try {
        captured = await stripeApi(key, 'POST', `payment_intents/${trackingCode}/capture`, {
          amount_to_capture: String(microsToStripeMinor(amount)),
        });
      } catch (err) {
        // Not answered: the intent itself says whether this capture, or an earlier try of it, went through.
        if (!(err instanceof StripeAnswerError) || !err.unknown) throw err;
        captured = await stripeApi(key, 'GET', `payment_intents/${encodeURIComponent(trackingCode)}`);
        if (captured.status === 'requires_capture') throw err;
      }
      if (captured.status !== 'succeeded') {
        throw new PaymentError('CAPTURE_FAILED', 402, `Stripe capture status: ${String(captured.status)}`);
      }
    },

    async release(_ctx, { trackingCode, seller }) {
      await stripeApi(sellerKey(config, seller), 'POST', `payment_intents/${trackingCode}/cancel`, {
        cancellation_reason: 'requested_by_customer',
      });
    },
  };
}
