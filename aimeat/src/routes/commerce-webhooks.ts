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
 *   - payment_intent.succeeded → income voucher (source 'stripe'); when the intent's
 *     metadata.aimeat_reference matches one of the seller's sent invoices, the invoice
 *     is marked paid instead (which books the voucher WITH its VAT breakdown).
 *   - checkout.session.completed → an AI shopping agent's order through Stripe's Agentic
 *     Commerce Suite becomes an order and its fulfilment (commerce/agent-order-intake.ts) when
 *     a line names a product of this seller's feed and Stripe reads the session as paid; any other
 *     checkout is left alone. checkout.session.async_payment_succeeded takes such an order once a
 *     delayed payment method has paid.
 *   - charge.refunded → expense voucher for the refunded amount; a full refund of a charge that paid
 *     for a package the seller sells to accounts also ends that purchase.
 *   - charge.dispute.closed with status lost → expense voucher for the disputed amount, and the payment's
 *     rights end as on a full refund (commerce/payment-reversal.ts). A dispute that is open, won or only
 *     an inquiry ends nothing.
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
 *   2026-12-23 — A lost chargeback (charge.dispute.closed, status lost) books the money that left and ends
 *     what the payment bought, on the refund's path (commerce/payment-reversal.ts;
 *     wish-a-lost-chargeback-ends-the-right-the-payment-bought). On both events the rights end before the
 *     voucher is booked: a locked fiscal year refused the voucher of a refund and left the access on.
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
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { emitChange } from '../services/event-bus.js';
import { logger as log } from '../utils/logger.js';
import { openPspSecret } from '../commerce/psp-secrets.js';
import { FinanceError } from '../services/finance/errors.js';
import { bookVoucher } from '../services/finance/vouchers.js';
import { markPaid } from '../services/finance/invoice-service.js';
import { intakeAgentOrder } from '../commerce/agent-order-intake.js';
import { completeFromStripeCheckout } from '../commerce/stripe-checkout-complete.js';
import { placePurchasePeers } from '../services/packages/sale/package-place-purchase.js';
import { handleMembershipStripeEvent } from '../commerce/membership-stripe.js';
import { endRightsOfPayment } from '../commerce/payment-reversal.js';

const TOLERANCE_SECONDS = 300;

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
  data?: { object?: Record<string, unknown> };
}

function isoDateOf(created: number | undefined): string {
  const d = created && Number.isFinite(created) ? new Date(created * 1000) : new Date();
  return d.toISOString().slice(0, 10);
}

/** `peers`: this node's live federation peers, which a refunded place purchase is revoked through. */
export function commerceWebhooksRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo> = placePurchasePeers()): Router {
  const router = Router();
  // keyBy ip: the caller is Stripe, unauthenticated; a flood must not starve other paths.
  const webhookLimit = rateLimit({ windowMs: 60_000, max: 120, keyBy: 'ip' });

  router.post('/v1/commerce/webhooks/stripe/:owner', webhookLimit, async (req, res) => {
    const ownerName = String(req.params.owner ?? '');
    if (!/^[a-z0-9_-]{1,60}$/i.test(ownerName)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Unknown endpoint'));
      return;
    }
    const ownerGhii = `${ownerName}@${config.nodeId}`;
    const psp = (await storage.getMemory(ownerGhii, 'commerce.psp'))?.value as { webhookSecret?: unknown } | undefined;
    // Stored sealed (commerce/psp-secrets.ts); a record from before that still holds a plain string.
    const secret = openPspSecret(config, psp?.webhookSecret);
    // Missing seller and missing webhook config answer identically: endpoint paths must not
    // reveal which owners exist or which have Stripe configured.
    if (!secret) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Unknown endpoint'));
      return;
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}), 'utf-8');
    const signature = req.headers['stripe-signature'];
    if (typeof signature !== 'string' || !verifyStripeSignature(rawBody, signature, secret)) {
      // A seller whose saved webhook secret is wrong, or was rotated in Stripe, books no payment; this
      // line is how the operator finds out. The signature itself is never written.
      log.warn('commerce-webhooks: a Stripe delivery was refused, its signature does not match the webhook secret the seller saved', {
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

    const object = event.data?.object ?? {};
    const currency = typeof object.currency === 'string' ? object.currency.toUpperCase() : 'EUR';
    const date = isoDateOf(event.created);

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
        if (amount > 0) {
          const invoice = reference ? await storage.findInvoiceByReference(ownerGhii, reference) : undefined;
          if (invoice && (invoice.status === 'sent' || invoice.status === 'overdue')) {
            const paid = await markPaid(storage, ownerGhii, invoice.id, {
              trackingCode: intentId ?? undefined, externalRef: event.id,
            });
            booked = { action: 'invoice_paid', invoiceId: paid.id };
          } else {
            const voucher = await bookVoucher(storage, ownerGhii, {
              date, description: `Stripe charge${typeof object.description === 'string' ? `: ${object.description}` : ''}`,
              direction: 'income', source: 'stripe',
              amountMinor: Math.round(amount), currency,
              counterparty: typeof object.receipt_email === 'string' ? object.receipt_email : null,
              trackingCode: intentId, externalRef: event.id,
            });
            booked = { action: 'charge_booked', voucherId: voucher.id };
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
        // A FULL refund ends what the payment bought from this seller; a partial refund leaves it. The
        // rights end before the voucher is booked: a locked fiscal year refuses the voucher, and access
        // must not go on because of it.
        if (object.refunded === true) {
          const refs = [intentId, typeof object.id === 'string' ? object.id : null, typeof object.invoice === 'string' ? object.invoice : null]
            .filter((r): r is string => !!r);
          const ended = await endRightsOfPayment({ storage, config, peers }, ownerGhii, { intentId, refs, via: 'refund' });
          if (ended.memberships) booked = { action: 'membership_refunded' };
          else if (ended.products) booked = { action: 'product_purchase_refunded' };
          if (ended.detail) booked.detail = ended.detail;
        }
        if (amount > 0) {
          const voucher = await bookVoucher(storage, ownerGhii, {
            date, description: 'Stripe refund',
            direction: 'expense', source: 'stripe',
            amountMinor: Math.round(amount), currency,
            trackingCode: intentId, externalRef: event.id,
          });
          booked = { ...booked, action: 'refund_booked', voucherId: voucher.id };
        }
      } else if (event.type === 'charge.dispute.closed' && object.status === 'lost') {
        // The bank gave the money back to the buyer: the rights end first, as on a refund.
        const intentId = typeof object.payment_intent === 'string' ? object.payment_intent : null;
        const refs = [intentId, typeof object.charge === 'string' ? object.charge : null].filter((r): r is string => !!r);
        const ended = await endRightsOfPayment({ storage, config, peers }, ownerGhii, { intentId, refs, via: 'chargeback' });
        booked = { action: 'dispute_lost', ...(ended.detail ? { detail: ended.detail } : {}) };
        const amount = Number(object.amount ?? 0);
        if (amount > 0) {
          const voucher = await bookVoucher(storage, ownerGhii, {
            date, description: 'Stripe dispute lost',
            direction: 'expense', source: 'stripe',
            amountMinor: Math.round(amount), currency,
            trackingCode: intentId, externalRef: event.id,
          });
          booked.voucherId = voucher.id;
        }
      } else if (event.type === 'payout.paid') {
        const amount = Number(object.amount ?? 0);
        if (amount > 0) {
          const voucher = await bookVoucher(storage, ownerGhii, {
            date, description: 'Stripe payout to bank account',
            direction: 'transfer', source: 'stripe',
            amountMinor: Math.round(amount), currency,
            trackingCode: typeof object.id === 'string' ? object.id : null,
            externalRef: event.id,
          });
          booked = { action: 'payout_booked', voucherId: voucher.id };
        }
      }

      if (booked.action !== 'ignored') emitChange('finance', ownerGhii);
      res.json(success(config.nodeId, { received: event.id, ...booked }));
    } catch (e) {
      if (e instanceof FinanceError && e.code === 'FISCAL_YEAR_LOCKED') {
        // A locked year rejecting a live money event is an operator problem, not Stripe's:
        // ack the event (Stripe must not retry forever) and log loudly for reconciliation.
        log.error(`Webhook event ${event.id} for ${ownerName} hit a locked fiscal year — book manually`);
        res.json(success(config.nodeId, { received: event.id, action: 'rejected_locked_fiscal_year' }));
        return;
      }
      log.error(`Webhook processing failed for ${ownerName}: ${(e as Error).message}`);
      res.status(500).json(error(config.nodeId, 'WEBHOOK_ERROR', 'Event processing failed'));
    }
  });

  return router;
}
