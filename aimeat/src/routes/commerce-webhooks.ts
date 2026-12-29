/**
 * @file src/routes/commerce-webhooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stripe webhook endpoint → accounting vouchers. Per-seller path
 *   (/v1/commerce/webhooks/stripe/:owner) because every seller runs their OWN Stripe
 *   account (no Connect, no node-level key): each endpoint verifies against that
 *   seller's endpoint signing secret, stored in the merged commerce.psp record
 *   (PUT /v1/commerce/payout/stripe with webhook_secret).
 *
 *   Event mapping:
 *   - payment_intent.succeeded → income voucher (source 'stripe'), unless the sale on this node booked
 *     the same payment already (commerce/sale-income.ts); when the intent's
 *     metadata.aimeat_reference matches one of the seller's sent invoices, and the payment is that
 *     invoice's amount in its currency, the invoice is marked paid instead (which books the voucher
 *     WITH its VAT breakdown). Another amount is an ordinary charge, and the seller is told. When the
 *     reference is a priced data space agreement of the seller, and the amount is its price, the payment is
 *     linked to that sale, which is income already.
 *   - checkout.session.completed → an AI shopping agent's order through Stripe's Agentic
 *     Commerce Suite becomes an order and its fulfilment (commerce/agent-order-intake.ts) when
 *     a line names a product of this seller's feed and Stripe reads the session as paid; any other
 *     checkout is left alone. checkout.session.async_payment_succeeded takes such an order once a
 *     delayed payment method has paid.
 *   - charge.refunded → a full refund ends what the payment bought (commerce/refund-ends.ts); then an
 *     expense voucher for what this report adds to the refunds booked before. A fiscal year that is
 *     locked stops the voucher only: the seller is told, and the purchase has ended.
 *   - charge.dispute.closed with status lost → expense voucher for the disputed amount, and the payment's
 *     rights end as on a full refund (commerce/refund-ends.ts). A dispute that is open, won or only
 *     an inquiry ends nothing.
 *   - For both, Stripe is asked what went back of the payment before anything is written
 *     (commerce/stripe-went-back.ts): the operator's fee, the shares of others and the buyer's right follow
 *     that answer, and the seller's own vouchers follow the report. No answer is a 500, so Stripe sends the
 *     report again. Without a key that reads the payment, the report is used as it is.
 *   - payout.paid → TRANSFER voucher (Stripe balance → bank account; not revenue).
 *   Everything else acks 200 without booking — Stripe retries on non-2xx, and an
 *   unhandled event type is not an error.
 *
 *   Idempotency: the voucher's externalRef is the Stripe event id; bookVoucher returns
 *   the existing voucher on a redelivery. Signature: HMAC-SHA256 over `${t}.${rawBody}`
 *   (the Stripe v1 scheme) with a 5-minute timestamp tolerance, compared in constant
 *   time. The raw body is available because server.ts mounts express.raw on this prefix
 *   before the JSON parser.
 *
 * @structure verifyStripeSignature · event mapping · commerceWebhooksRouter
 * @usage app.use(commerceWebhooksRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-29 — A refund and a lost chargeback take back the fee, the shares and the buyer's right by Stripe's
 *     own answer about the payment (security review portion 90, C-4; Jouni, 2026-12-29).
 *   2026-12-26 — A voucher of a delivery is booked only while the seller's account stands (security review
 *     portion U3).
 *   2026-12-24 — A payment whose aimeat_reference is a priced data space agreement is linked to its sale
 *     (services/dataspace/sale-refund.ts), so a full refund ends the agreement; an account without Stripe answers
 *     as a wrong signature does, 401 (Jouni, 2026-12-24).
 *   2026-12-24 — What Stripe reports is booked on the seller's day (services/finance/business-day.ts), as an
 *     invoice is. It was the UTC day (Jouni, 2026-12-24).
 *   2026-12-23 — A lost chargeback (charge.dispute.closed, status lost) books the money that left and ends
 *     what the payment bought, on the refund's path (commerce/refund-ends.ts;
 *     wish-a-lost-chargeback-ends-the-right-the-payment-bought); the operator's fee and the shares go back
 *     by the disputed amount, as on a refund (security review portion 43, coherence C1).
 *   2026-12-23 — A refund, full or partial, takes back the operator's fee, the payable entry and the shares of
 *     the sale (security review portion 43, coherence C1).
 *   2026-12-23 — An invoice is paid on the day Stripe took the payment; a payment for an invoice already
 *     marked paid is linked to it or booked as a second one, and the seller is told (security review
 *     portion 44: C7, C10).
 *   2026-12-23 — An event of the account's test mode (livemode false) books no voucher and pays no invoice; a
 *     refund of a captured hold takes its fee and shares back (security review portion 43, F-11da83ce7d,
 *     F-9bea51658d).
 *   2026-12-22 — One income voucher per payment, whichever of the sale and this delivery comes first; a
 *     partial refund books its own part; a refund ends the purchase before the books are asked; an invoice
 *     is paid by its own amount and currency only; a party's data package and a claim-code package end too
 *     (security review portion 34, F-6169e0f1d7, F-656d7eb6b7, F-0554a40a5a, coherence C3, C5).
 *   2026-12-12 — A full refund of a place's payment for a package revokes its grant and stops its automatic
 *     renewal (services/packages/sale/package-place-refund.ts; Jouni, 2026-12-12).
 *   2026-12-01 — A full refund ends the purchase of one product of an app that the payment made
 *     (commerce/product-sale.ts).
 *   2026-11-27 — An app membership the seller sells on their own Stripe: invoice.paid, a paid one-time
 *     checkout.session.completed, customer.subscription.deleted and .updated act on it
 *     (commerce/membership-stripe.ts); a full charge.refunded ends the membership it paid for, bought
 *     here or there (commerce/membership-end.ts) (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-10-31 — charge.refunded with `refunded: true` ends the package purchase that charge paid for
 *     (refundByTrackingCode; wish-tekij-myy-oman-pakettinsa-toiselle-k-ytt-j-lle-samassa-solmu).
 *   2026-10-25 — An agent order is taken only when Stripe reads the session as paid, and
 *     checkout.session.async_payment_succeeded takes a delayed one (secaudit2026oct22).
 *   2026-10-18 — checkout.session.completed for the node's hosted card page finishes the AIMEAT checkout
 *     it was for (commerce/stripe-checkout-complete.ts; Comicland v3 A-4).
 *   2026-10-16 — A delivery with a wrong or missing Stripe signature writes a warn line naming the seller
 *     (never the signature); the refusal log gets it through middleware/refusal-recorder.ts (QA audit E2-08).
 *   v1.1.0 — 2026-10-08 — checkout.session.completed: agent orders from Stripe's Agentic Commerce Suite (AI visibility, layer E).
 *   v1.0.1 — 2026-09-16 — Opens the sealed webhook secret (commerce/psp-secrets.ts).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { Router } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { emitChange } from '../services/event-bus.js';
import { logger as log } from '../utils/logger.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { paymentAccounts } from '../commerce/payment-accounts.js';
import { openPspSecret } from '../commerce/psp-secrets.js';
import { businessDay } from '../services/finance/business-day.js';
import { FinanceError } from '../services/finance/errors.js';
import { bookVoucher } from '../services/finance/vouchers.js';
import { settleReportedPayment } from '../services/finance/invoice-service.js';
import { intakeAgentOrder } from '../commerce/agent-order-intake.js';
import { completeFromStripeCheckout } from '../commerce/stripe-checkout-complete.js';
import { placePurchasePeers } from '../services/packages/sale/package-place-purchase.js';
import { handleMembershipStripeEvent } from '../commerce/membership-stripe.js';
import { endWhatWasPaid, type RefundDeps } from '../commerce/refund-ends.js';
import { endAgreementsByCharge, linkAgreementPayment } from '../services/dataspace/sale-refund.js';
import { takeBackSaleBooks } from '../commerce/sale-refund-books.js';
import { bookLostDispute, bookProviderIncome, bookProviderRefund, takenByThisNode } from '../commerce/sale-income.js';
import { countWentBack, type WentBack } from '../commerce/went-back.js';
import { stripeWentBack, type StripeWentBack } from '../commerce/stripe-went-back.js';
import { notify } from '../services/notify.js';
import { formatMoneyMajor } from '../commerce/money.js';

const TOLERANCE_SECONDS = 300;

/** What a delivery to an account without a webhook secret is checked against: random, and never told to anyone. */
// process-local: nothing breaks; no signature is ever made with it, so every process may hold its own.
const NO_SECRET = randomBytes(32).toString('hex');

/** Verifies a Stripe `t=...,v1=...` signature header against the raw payload. */
export function verifyStripeSignature(rawBody: Buffer, header: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const parts = new Map<string, string[]>();
  for (const piece of header.split(',')) {
    const eq = piece.indexOf('=');
    if (eq < 1) continue;
    const k = piece.slice(0, eq).trim();
    const v = piece.slice(eq + 1).trim();
    parts.set(k, [...(parts.get(k) ?? []), v]);
  }
  const t = Number(parts.get('t')?.[0]);
  const signatures = parts.get('v1') ?? [];
  if (!Number.isFinite(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf-8');
  return signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, 'utf-8');
    return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
  });
}

interface StripeEvent {
  id?: string;
  type?: string;
  created?: number;
  /** False for an event of the account's test mode: no money moved. */
  livemode?: boolean;
  data?: { object?: Record<string, unknown> };
}

function instantOf(created: number | undefined): string {
  return (created && Number.isFinite(created) ? new Date(created * 1000) : new Date()).toISOString();
}

/**
 * What went back of a payment in all. Stripe's answer is all of it, except a refund made on this node that
 * Stripe has not counted yet; without an answer the reports on the payment's record say it (went-back.ts).
 */
const returnedOf = (back: WentBack, says: StripeWentBack | null): number => (says ? Math.max(says.refunded, back.ofSale) + says.lost : back.all);

/** The ids a purchase can be known by in a report. Only `payment_intent` names a PaymentIntent: it is the one Stripe was asked about. */
const refsOf = (payment: string | null, ...others: unknown[]): string[] =>
  [payment, ...others.filter(o => typeof o === 'string' && !o.startsWith('pi_'))].filter((r): r is string => !!r);

/** `peers`: this node's live federation peers, which a refunded place purchase is revoked through. */
export function commerceWebhooksRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo> = placePurchasePeers()): Router {
  const router = Router();
  const refundDeps: RefundDeps = { storage, config, peers, endAgreements: (seller, refs) => endAgreementsByCharge({ storage, config }, seller, refs) };
  // keyBy ip: the caller is Stripe, unauthenticated; a flood must not starve other paths.
  const webhookLimit = rateLimit({ windowMs: 60_000, max: 120, keyBy: 'ip' });

  /** The locked year refuses the voucher; the seller books this money by hand, so they are told. */
  async function tellYearLocked(ownerGhii: string, eventId: string, minor: number, currency: string): Promise<void> {
    const amount = `${formatMoneyMajor(minor * 10_000)} ${currency}`;
    log.error('commerce-webhooks: a money event was not booked, its fiscal year is locked; the seller books it by hand', { seller: ownerGhii, event: eventId });
    await notify(storage, ownerGhii, {
      type: 'stripe_event_not_booked',
      title: 'A Stripe payment or refund is not in your books',
      body: `Stripe reported ${amount} (${eventId}) for a fiscal year you have locked, so no voucher was made. Look at it in Stripe and book it by hand.`,
      i18n: { key: 'stripe_event_not_booked', vars: { amount, event: eventId } },
      link: '/v1/profile?tab=pnl',
    });
  }

  /** A payment that names an invoice and is not its sum leaves the invoice open; the seller decides. */
  async function tellInvoiceNotPaid(ownerGhii: string, invoice: { invoiceNumber: string | null; totalGrossMinor: number; currency: string }, minor: number, currency: string): Promise<void> {
    const vars = {
      invoice: invoice.invoiceNumber ?? '', paid: `${formatMoneyMajor(minor * 10_000)} ${currency}`,
      total: `${formatMoneyMajor(invoice.totalGrossMinor * 10_000)} ${invoice.currency}`,
    };
    await notify(storage, ownerGhii, {
      type: 'invoice_paid_other_amount',
      title: `A payment for the invoice ${vars.invoice} is not its sum`,
      body: `Stripe reported ${vars.paid} for the invoice ${vars.invoice}, whose sum is ${vars.total}. The payment was booked as income and the invoice is still open. Look at the payment in Stripe, and return it or ask for the rest. If you mark the invoice paid, reverse the voucher of this payment first, so the income is booked once.`,
      i18n: { key: 'invoice_paid_other_amount', vars },
      link: '/v1/profile?tab=pnl',
    });
  }

  /**
   * A payment that names an invoice marked paid already. The first one with the invoice's sum is taken as
   * the payment the seller marked (`booked` false); any other is booked as income of its own. The customer
   * may have paid twice in both, and only the seller can see that.
   */
  async function tellPaymentOfPaidInvoice(ownerGhii: string, invoice: { invoiceNumber: string | null }, minor: number, currency: string, booked: boolean): Promise<void> {
    const vars = { invoice: invoice.invoiceNumber ?? '', paid: `${formatMoneyMajor(minor * 10_000)} ${currency}` };
    await notify(storage, ownerGhii, booked ? {
      type: 'invoice_paid_twice',
      title: `One more payment for the paid invoice ${vars.invoice}`,
      body: `Stripe reported ${vars.paid} for the invoice ${vars.invoice}, which was paid before. The payment was booked as income of its own. If the customer paid twice, return the payment in Stripe.`,
      i18n: { key: 'invoice_paid_twice', vars },
      link: '/v1/profile?tab=pnl',
    } : {
      type: 'invoice_payment_linked',
      title: `Stripe reported the payment of the invoice ${vars.invoice}`,
      body: `You had marked the invoice ${vars.invoice} paid, and Stripe has now reported ${vars.paid} for it. It was taken as the same payment, so no new income was booked. If the customer paid you some other way too, return one of the payments.`,
      i18n: { key: 'invoice_payment_linked', vars },
      link: '/v1/profile?tab=pnl',
    });
  }

  router.post('/v1/commerce/webhooks/stripe/:owner', webhookLimit, async (req, res) => {
    const ownerName = String(req.params.owner ?? '');
    const named = /^[a-z0-9_-]{1,60}$/i.test(ownerName);
    const ownerGhii = `${ownerName}@${config.nodeId}`;
    const psp = (named ? await storage.getMemory(ownerGhii, 'commerce.psp') : null)?.value as { webhookSecret?: unknown } | undefined;
    // Stored sealed (commerce/psp-secrets.ts); a record from before that still holds a plain string.
    const secret = openPspSecret(config, psp?.webhookSecret);
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}), 'utf-8');
    const signature = req.headers['stripe-signature'];
    // One answer to every delivery Stripe did not sign for this seller: no such account, an account without
    // Stripe, and a wrong signature are the same to the sender, so the address does not say who uses Stripe
    // (Jouni, 2026-12-24). Without a secret the signature is compared with one nobody knows, which is the same work.
    const signed = verifyStripeSignature(rawBody, typeof signature === 'string' ? signature : '', secret || NO_SECRET);
    if (!secret || !signed) {
      // A seller whose saved webhook secret is wrong, or was rotated in Stripe, books no payment; this
      // line is how the operator finds out. The signature itself is never written.
      if (secret) log.warn('commerce-webhooks: a Stripe delivery was refused, its signature does not match the webhook secret the seller saved', {
        seller: ownerGhii, signature_present: typeof signature === 'string', ip: req.ip ?? '',
      });
      res.status(401).json(error(config.nodeId, 'INVALID_SIGNATURE', 'Stripe signature verification failed'));
      return;
    }

    let event: StripeEvent;
    try {
      event = JSON.parse(rawBody.toString('utf-8')) as StripeEvent;
    } catch {
      res.status(400).json(error(config.nodeId, 'INVALID_PAYLOAD', 'Body is not JSON'));
      return;
    }
    if (!event.id || !event.type) {
      res.status(400).json(error(config.nodeId, 'INVALID_PAYLOAD', 'Missing event id/type'));
      return;
    }
    const eventId = event.id;

    // A voucher is booked only while the account this delivery was signed for stands (commerce/payment-accounts.ts).
    const accounts = await paymentAccounts(storage, [ownerGhii]);
    const whileSellerStands = <T>(book: () => Promise<T>): Promise<T> => accounts.write([ownerGhii], book);
    const object = event.data?.object ?? {};
    const currency = typeof object.currency === 'string' ? object.currency.toUpperCase() : 'EUR';
    const date = await businessDay(storage, ownerGhii, { instant: instantOf(event.created) });
    // A test payment is no income, pays no invoice and gives nothing back (commerce/sale-income.ts); what
    // it bought is delivered and ended as always, so a seller can try the whole path.
    const noMoney = event.livemode === false;
    const askStripe = (payment: string | null): Promise<StripeWentBack | null> => stripeWentBack(config, storage, { ghii: ownerGhii, owner: ownerName, psp }, payment);
    const tellReportNotSo = (what: string, payment: string | null, minor: number, says: StripeWentBack): void => {
      log.warn('commerce-webhooks: a report says more than Stripe\'s own answer; the fee, the shares and the buyer\'s right follow Stripe\'s answer', {
        seller: ownerGhii, event: eventId, what, payment, reported: Math.round(minor) * 10_000, refunded: says.refunded, lost: says.lost,
      });
    };

    try {
      let booked: { action: string; voucherId?: string; invoiceId?: string; orderId?: string; detail?: string } = { action: 'ignored' };
      // A membership the seller sells on their own Stripe (commerce/membership-stripe.ts). A checkout the
      // node opened itself (aimeat_session) is never one of these.
      const membership = typeof (object.metadata as Record<string, unknown> | undefined)?.aimeat_session === 'string'
        ? null
        : await handleMembershipStripeEvent(storage, config, ownerGhii, { id: event.id, type: event.type, data: { object } });

      if (membership) {
        booked = { action: membership.action, ...(membership.detail ? { detail: membership.detail } : {}) };
      } else if (event.type === 'payment_intent.succeeded') {
        const amount = Number(object.amount_received ?? object.amount ?? 0);
        const intentId = typeof object.id === 'string' ? object.id : null;
        const metadata = (object.metadata ?? {}) as Record<string, unknown>;
        const reference = typeof metadata.aimeat_reference === 'string' ? metadata.aimeat_reference : null;
        if (amount > 0 && noMoney) {
          booked = { action: 'test_event_not_booked' };
        } else if (amount > 0) {
          // The day of the payment is the day Stripe took it, however late this report comes.
          const settled = reference ? await settleReportedPayment(storage, ownerGhii, reference, {
            payment: intentId, eventId: event.id, amountMinor: Math.round(amount), currency, paidAt: instantOf(event.created),
          }) : { kind: 'none' as const };
          if (settled.kind === 'paid' || settled.kind === 'linked' || settled.kind === 'seen') {
            const action = settled.kind === 'linked' ? 'invoice_payment_linked' : settled.kind === 'seen' ? 'charge_booked_before' : 'invoice_paid';
            booked = { action, invoiceId: settled.invoice.id };
            if (settled.kind === 'linked') await tellPaymentOfPaidInvoice(ownerGhii, settled.invoice, Math.round(amount), currency, false);
          } else if (settled.kind === 'none' && reference && intentId
            && await linkAgreementPayment(storage, ownerGhii, { reference, payment: intentId, amountMinor: Math.round(amount), currency })) {
            // The payment of a priced data space agreement, whose sale was booked when the agreement was made.
            booked = { action: 'agreement_payment_linked', detail: reference };
          } else {
            const { voucher, fresh } = await whileSellerStands(() => bookProviderIncome(storage, ownerGhii, {
              eventId, date, payment: intentId, currency, source: 'stripe', amountMinor: Math.round(amount),
              description: `Stripe charge${typeof object.description === 'string' ? `: ${object.description}` : ''}`,
              counterparty: typeof object.receipt_email === 'string' ? object.receipt_email : null,
            }));
            booked = { action: fresh || voucher.externalRef === event.id ? 'charge_booked' : 'charge_booked_before', voucherId: voucher.id };
            if (fresh && settled.kind === 'other_sum') await tellInvoiceNotPaid(ownerGhii, settled.invoice, Math.round(amount), currency);
            if (fresh && settled.kind === 'second') await tellPaymentOfPaidInvoice(ownerGhii, settled.invoice, Math.round(amount), currency, true);
          }
        }
      } else if (event.type === 'checkout.session.completed' && typeof (object.metadata as Record<string, unknown> | undefined)?.aimeat_session === 'string') {
        // A person paid on the node's hosted card page and did not come back: finish the AIMEAT
        // checkout the payment was for (commerce/stripe-checkout.ts). Completion reads the payment
        // back from Stripe itself, so nothing in this delivery is taken as proof.
        const r = await completeFromStripeCheckout(storage, config, ownerGhii, object);
        booked = { action: r };
      } else if (event.type === 'checkout.session.completed'
        || (event.type === 'checkout.session.async_payment_succeeded' && typeof (object.metadata as Record<string, unknown> | undefined)?.aimeat_session !== 'string')) {
        // An AI shopping agent's order through Stripe's Agentic Commerce Suite becomes an order and
        // its fulfilment here (commerce/agent-order-intake.ts). Any other checkout is left alone;
        // its money is booked by payment_intent.succeeded as before. A delayed payment method
        // completes the checkout unpaid (not_yet_paid, no order); async_payment_succeeded then takes
        // the order once (secaudit2026oct22).
        const r = await intakeAgentOrder(storage, config, ownerGhii, object, event.id);
        if (r.action === 'agent_order') booked = { action: 'agent_order', orderId: r.orderId };
        else if (r.action === 'already_taken') booked = { action: 'agent_order_seen', orderId: r.orderId };
        else if (r.action === 'not_yet_paid') booked = { action: 'agent_order_not_yet_paid', orderId: r.orderId };
      } else if (event.type === 'charge.refunded') {
        const amount = Number(object.amount_refunded ?? 0);
        const intentId = typeof object.payment_intent === 'string' ? object.payment_intent : null;
        // What went back is Stripe's own answer; no answer throws here, before anything is written.
        const says = amount > 0 || object.refunded === true ? await askStripe(intentId) : null;
        const whole = object.refunded === true && (!says || says.whole);
        if (says && (says.refunded < Math.round(amount) * 10_000 || (object.refunded === true && !says.whole))) tellReportNotSo('refund', intentId, amount, says);
        // Any refund, a part too, takes its part of the operator's fee and of the shares back. It comes
        // first: a checkout that is still running is told of the refund here, and ends itself what it
        // delivers later, so no line is delivered between the two steps unseen.
        const failed: string[] = [];
        const captured = Number(object.amount_captured ?? object.amount);
        const charged = Number.isFinite(captured) && captured > 0 ? Math.round(captured) : null;
        if (intentId && amount > 0) {
          try {
            // Stripe's total leaves out what a lost chargeback took, and the record of the payment holds both.
            const back = await countWentBack(storage, ownerGhii, intentId, {
              refunds: says?.refunded ?? Math.round(amount) * 10_000, charged: charged === null ? null : charged * 10_000,
            }, takenByThisNode(object));
            await takeBackSaleBooks(storage, config, {
              sellerGhii: ownerGhii, payment: intentId, returned: returnedOf(back, says), ofSale: back.ofSale,
              // The sale's own records say what the payment was when they say more than the report.
              charged: (says ? back.charged : null) ?? (charged ?? Math.round(amount)) * 10_000, whole: says ? says.whole : whole,
            });
          } catch (err) {
            failed.push(`the fee and the shares of the sale: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // Stripe copies the payment's metadata to its charge, so a refund whose payment was never reported here
        // still names the data space agreement it paid for.
        const paidFor = (object.metadata as Record<string, unknown> | undefined)?.aimeat_reference;
        if (whole && !noMoney && intentId && charged !== null && typeof paidFor === 'string') {
          await linkAgreementPayment(storage, ownerGhii, { reference: paidFor, payment: intentId, amountMinor: charged, currency });
        }
        // A FULL refund ends what the payment bought, before the refund's voucher is booked: a locked fiscal
        // year refuses the voucher, and the buyer has the money back all the same. A part leaves the purchase.
        const ends = whole ? await endWhatWasPaid(refundDeps, ownerGhii, intentId, refsOf(intentId, object.id, object.invoice)) : null;
        if (ends && ends.action !== 'ignored') booked = { action: ends.action, ...(ends.detail ? { detail: ends.detail } : {}) };
        failed.push(...ends?.failed ?? []);
        try {
          if (amount > 0 && noMoney) {
            if (booked.action === 'ignored') booked = { action: 'test_event_not_booked' };
          } else if (amount > 0) {
            const voucher = await whileSellerStands(() => bookProviderRefund(storage, ownerGhii, {
              eventId, date, payment: intentId, currency, source: 'stripe', returnedMinor: Math.round(amount),
              chargedMinor: charged, ours: takenByThisNode(object),
            }));
            if (voucher) booked = { ...booked, action: 'refund_booked', voucherId: voucher.id };
            else if (booked.action === 'ignored') booked = { ...booked, action: 'refund_booked_before' };
          }
        } catch (e) {
          if (!(e instanceof FinanceError && e.code === 'FISCAL_YEAR_LOCKED')) throw e;
          await tellYearLocked(ownerGhii, event.id, amount, currency);
          booked = { ...booked, action: 'rejected_locked_fiscal_year' };
        }
        // What could not be ended now is tried again by Stripe's next delivery of the same report; what
        // was ended and booked is not done twice.
        if (failed.length) throw new Error(`a refunded purchase could not be ended: ${failed.join('; ')}`);
      } else if (event.type === 'charge.dispute.closed' && object.status === 'lost') {
        // The bank gave the money back to the buyer: the same as a refund, in the same order. The rights end
        // whatever part of the payment the dispute was about, and the fee and the shares by its amount.
        const amount = Number(object.amount ?? 0);
        const intentId = typeof object.payment_intent === 'string' ? object.payment_intent : null;
        const reported = Math.round(amount) * 10_000;
        // As above: Stripe says what the bank took back, and no answer throws before anything is written.
        const says = await askStripe(intentId);
        // Stripe names a payment that went back in full by its refunds alone.
        const wasLost = !says || says.lost > 0 || says.whole;
        if (says && !says.whole && says.lost < reported) tellReportNotSo('lost chargeback', intentId, amount, says);
        const failed: string[] = [];
        if (intentId && amount > 0) {
          try {
            const back = await countWentBack(storage, ownerGhii, intentId, {
              ...(says ? { refunds: says.refunded } : {}),
              lost: { event: event.id, amount: says && !says.whole ? Math.min(reported, says.lost) : reported },
            });
            // The report does not say what the payment was, so only the sale's own records say it.
            await takeBackSaleBooks(storage, config, {
              sellerGhii: ownerGhii, payment: intentId, returned: returnedOf(back, says), ofSale: back.ofSale, charged: back.charged ?? 0, whole: says?.whole ?? false,
            });
          } catch (err) {
            failed.push(`the fee and the shares of the sale: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const ends = wasLost ? await endWhatWasPaid(refundDeps, ownerGhii, intentId, refsOf(intentId, object.charge), 'chargeback') : null;
        booked = { action: 'dispute_lost', ...(ends?.detail ? { detail: ends.detail } : {}) };
        failed.push(...ends?.failed ?? []);
        if (amount > 0 && !noMoney) {
          try {
            const voucher = await whileSellerStands(() => bookLostDispute(storage, ownerGhii, {
              eventId, date, payment: intentId, currency, source: 'stripe', lostMinor: Math.round(amount),
            }));
            if (voucher) booked.voucherId = voucher.id;
          } catch (e) {
            if (!(e instanceof FinanceError && e.code === 'FISCAL_YEAR_LOCKED')) throw e;
            await tellYearLocked(ownerGhii, event.id, amount, currency);
            booked = { ...booked, action: 'rejected_locked_fiscal_year' };
          }
        }
        if (failed.length) throw new Error(`a purchase whose payment was lost in a dispute could not be ended: ${failed.join('; ')}`);
      } else if (event.type === 'payout.paid') {
        const amount = Number(object.amount ?? 0);
        if (amount > 0 && noMoney) {
          booked = { action: 'test_event_not_booked' };
        } else if (amount > 0) {
          const voucher = await whileSellerStands(() => bookVoucher(storage, ownerGhii, {
            date, description: 'Stripe payout to bank account',
            direction: 'transfer', source: 'stripe',
            amountMinor: Math.round(amount), currency,
            trackingCode: typeof object.id === 'string' ? object.id : null,
            externalRef: event.id,
          }));
          booked = { action: 'payout_booked', voucherId: voucher.id };
        }
      }

      if (booked.action !== 'ignored') emitChange('finance', ownerGhii);
      res.json(success(config.nodeId, { received: event.id, ...booked }));
    } catch (e) {
      if (e instanceof AccountGoneError) {
        // The seller's account was erased while this delivery was handled: nobody's books take it, and Stripe need not try again.
        res.json(success(config.nodeId, { received: event.id, action: 'ignored' }));
        return;
      }
      if (e instanceof FinanceError && e.code === 'FISCAL_YEAR_LOCKED') {
        // A locked year rejecting a live money event is an operator problem, not Stripe's:
        // ack the event (Stripe must not retry forever) and log loudly for reconciliation.
        log.error(`Webhook event ${event.id} for ${ownerName} hit a locked fiscal year — book manually`);
        await tellYearLocked(ownerGhii, event.id, Number(object.amount_received ?? object.amount ?? 0), currency);
        res.json(success(config.nodeId, { received: event.id, action: 'rejected_locked_fiscal_year' }));
        return;
      }
      log.error(`Webhook processing failed for ${ownerName}: ${(e as Error).message}`);
      res.status(500).json(error(config.nodeId, 'WEBHOOK_ERROR', 'Event processing failed'));
    }
  });

  return router;
}
