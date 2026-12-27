/**
 * @file src/services/metered/entitlement-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MONEY settlement rail for EXCHANGE entitlements (TARGET-045) — the "identical seam"
 *   the morsel gateway (entitlement-gate.ts) mirrors, but settling REAL money (EUR/USD) per call via the
 *   ACCRUAL model: each metered call records a real currency obligation (buyer → seller, minus the
 *   platform rake) through a registered money PaymentHandler, off the morsel ledger. No per-call PSP
 *   charge and no custodial escrow — amounts accrue and settle in a batch (the `io.aimeat.invoice`
 *   receivable rail in prod, or `com.stripe.spt` when activated; the OSS `test.money` double in E2E),
 *   which matches AIMEAT's non-custodial + aggregation design (see money.ts). The entitlement's budget
 *   (in currency micro-units) is the buyer's committed spend cap.
 * @structure resolveAccrualHandler · settleEntitlementMoney · refundEntitlementMoney
 * @usage
 *   const s = await settleEntitlementMoney(storage, config, { consumerGhii, providerGhii, priceMicros, currency, feePct, reference });
 *   if (!s.ok) // deny; else keep s.trackingCode for a later refund
 * @version-history
 *   2026-12-23 — The bookings of one call are a savepoint of a caller's transaction (work-deliver.ts settles a
 *     task in one; security review portion 36).
 *   2026-12-23 — What a call books on the test money rail says that no money moved (security review portion
 *     43, F-52cac75f0b).
 *   2026-12-22 — A failed paid call gives back the seller's claim and the operator's fee, not only the
 *     buyer's budget, and a settlement that fails after the seller's claim was booked takes it back
 *     (security review portion 34, F-6569f17282).
 *   2026-11-04 — The operator's fee is booked through settlePurchase (commerce/settle-purchase.ts), still
 *     strict (codebase analysis 2026-11-03, item B2).
 *   v1.0.0 — 2026-07-20 — Initial money accrual rail for the entitlement gateway (EXCHANGE money unit).
 *   v1.0.1 — 2026-09-26 — ownerOf takes the account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.0.2 — 2026-10-11 — The morsel payment handler no longer exists, so the accrual handler is picked from every registered handler. recordMoneyPlatformFee comes from commerce/platform-fee.ts, which breaks the import cycle with the checkout.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PaymentContext, PaymentHandler } from '../../commerce/types.js';
import { listPaymentHandlers } from '../../commerce/payment-handlers.js';
import { TEST_MONEY_HANDLER_ID } from '../../commerce/test-money-handler.js';
import { percentFee } from '../../commerce/money.js';
import { settlePurchase } from '../../commerce/settle-purchase.js';
import { reversePayable } from '../../commerce/payable-book.js';
import { reverseMoneyPlatformFee } from '../../commerce/platform-fee.js';
import { saleMovedNoMoney } from '../../commerce/seller-money-mode.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';

/** The invoice/receivable rail that accrues real money without a live per-call PSP charge (prod EE). */
const ACCRUAL_HANDLER_ID = 'io.aimeat.invoice';

/** Pick the money handler to accrue against for a currency: prefer the invoice receivable rail, then the
 *  OSS test double, then any other handler. Null when no money handler is registered. */
export function resolveAccrualHandler(currency: string): PaymentHandler | null {
  const money = listPaymentHandlers().filter(h => h.currencies.includes(currency));
  return money.find(h => h.id === ACCRUAL_HANDLER_ID)
    ?? money.find(h => h.id === TEST_MONEY_HANDLER_ID)
    ?? money[0]
    ?? null;
}

const ownerOf = (ghii: string): string => localAccountName(ghii);

/**
 * Settle ONE metered call in real money: collect the price from the consumer, pay the provider its net
 * (price − rake), and account the operator's rake — all through the resolved money handler (accrual).
 * Returns the tracking code so a post-payment script throw can refund. Never throws — a handler failure
 * comes back as `{ ok:false }` so the gateway denies the call cleanly (no partial settlement).
 */
export async function settleEntitlementMoney(
  storage: Storage,
  config: AimeatConfig,
  args: { consumerGhii: string; providerGhii: string; priceMicros: number; currency: string; feePct: number; reference: string },
): Promise<{ ok: true; handler: string; trackingCode: string; fee: number; net: number; test: boolean } | { ok: false; reason: string }> {
  const handler = resolveAccrualHandler(args.currency);
  if (!handler) return { ok: false, reason: 'no_money_handler' };
  // The test money rail and a test network move no money, and what they book says so.
  const test = await saleMovedNoMoney(storage, config, { sellerGhii: args.providerGhii, handler: handler.id });
  const price = Math.max(0, Math.floor(args.priceMicros));
  const fee = percentFee(price, args.feePct);
  const net = price - fee;
  const ctx: PaymentContext = { config, storage };
  const seller = { ghii: args.providerGhii, owner: ownerOf(args.providerGhii) };
  let trackingCode = '';
  try {
    // A savepoint: inside a caller's transaction a failure here leaves the transaction usable for the answer.
    await storage.savepoint(async () => {
      ({ trackingCode } = await handler.collect(ctx, {
        buyerGhii: args.consumerGhii, amount: price, currency: args.currency, reference: args.reference, fee, seller,
      }));
      if (net > 0) {
        await handler.payout(ctx, {
          toGhii: args.providerGhii, amount: net, currency: args.currency,
          buyerGhii: args.consumerGhii, trackingCode, reference: args.reference, test,
        });
      }
      // The provider has their net; the operator's fee is booked (commerce/settle-purchase.ts). Strict, as
      // before: a fee that cannot be booked fails the settlement.
      await settlePurchase(storage, config, {
        from: 'delivered',
        steps: [{ books: [{
          kind: 'fee', fee, currency: args.currency, sellerGhii: args.providerGhii, buyerRef: args.consumerGhii,
          trackingCode, handler: handler.id, saleTotal: price, test,
        }] }],
      });
    });
    return { ok: true, handler: handler.id, trackingCode, fee, net, test };
  } catch (err) {
    logger.warn('[entitlement-money] a call could not be settled; what was booked for it goes back', { trackingCode, error: String(err) });
    if (trackingCode) await refundEntitlementMoney(storage, config, { ...args, trackingCode });
    return { ok: false, reason: 'settlement_failed' };
  }
}

/**
 * Best-effort reverse of a money accrual (post-payment script throw): the handler's refund leg, and what
 * the call booked, the seller's claim and the operator's fee. A failed call's price goes back whole or not
 * at all (services/metered/meter.ts uncountCall), so both are reversed whole.
 */
export async function refundEntitlementMoney(
  storage: Storage,
  config: AimeatConfig,
  args: { consumerGhii: string; providerGhii: string; priceMicros: number; currency: string; trackingCode: string },
): Promise<void> {
  const handler = resolveAccrualHandler(args.currency);
  if (!handler) return;
  const ctx: PaymentContext = { config, storage };
  try {
    const done = await handler.refund(ctx, {
      buyerGhii: args.consumerGhii, amount: Math.max(0, Math.floor(args.priceMicros)), trackingCode: args.trackingCode,
      seller: { ghii: args.providerGhii, owner: ownerOf(args.providerGhii) },
    });
    if (done.outcome === 'failed' || done.outcome === 'not_possible') {
      // The seller still has money that was taken, so their book keeps the entry.
      logger.error('[entitlement-money] the money of a failed call did not go back', { trackingCode: args.trackingCode, provider: args.providerGhii, outcome: done.outcome, detail: done.detail });
      return;
    }
    await reversePayable(storage, args.providerGhii, args.trackingCode);
    await reverseMoneyPlatformFee(storage, { sellerGhii: args.providerGhii, trackingCode: args.trackingCode });
  } catch (err) { logger.warn('refundEntitlementMoney: refund is best-effort; the handler contract says it must not throw, but guard anyway', { error: String(err) }); }
}
