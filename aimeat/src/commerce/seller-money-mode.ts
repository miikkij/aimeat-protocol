/**
 * @file src/commerce/seller-money-mode.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether money paid to a seller now is real: `live`, `test`, or `none` when the seller
 *   cannot take money at all.
 *
 *   `test` is a Stripe test key in the seller's payment settings (sellerKeyMode), or no key on a node
 *   that runs the test money rail: a card paid then is a test card and no money moves. One rule for
 *   every place that tells a buyer, before they pay, whether the money is real: an app's products
 *   (GET /v1/apps/:owner/:filename/products), a product purchase's test mark, and an EXCHANGE offering's
 *   detail, which said "Real money" on a seller with a test key until 2026-12-03.
 *
 *   The same rule decides what a purchase keeps (Jouni, 2026-12-22): isTestPayment says whether a
 *   payment is marked as a test when it is taken, testPaymentCounts whether a marked one gives its right
 *   now, and testRailRefusal keeps the test money rail away from a seller with a key of their own. A
 *   reader without a configuration asks commerce/test-payment.ts, which this file answers at boot.
 * @structure sellerMoneyMode() · testPaymentCounts() · isTestPayment() · movedNoMoney() · saleMovedNoMoney() ·
 *   isTestSale() · testRailRefusal()
 * @usage const mode = sellerMoneyMode(config, (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value);
 * @version-history
 *   2026-12-25 — Imports no payment handler: sellerKeyMode is in psp-secrets.ts and X402_HANDLER_ID in
 *     x402-facilitator.ts. The memory write reaches this file, and a handler reaches the memory write.
 *   2026-12-23 — movedNoMoney and saleMovedNoMoney: a test payment or a transfer on a test network, for
 *     every book and sum of money (security review portion 43, F-52cac75f0b).
 *   2026-12-23 — isTestSale: isTestPayment for a caller that has not read the seller's payment settings
 *     (security review portion 43, F-11da83ce7d).
 *   2026-12-22 — testPaymentCounts, isTestPayment and testRailRefusal: the product's test rule, shared
 *     with a membership, a plan and an account's package (security review portion 34, C4, F-1784766a3b).
 *   v1.0.0 — 2026-12-03 — Initial; the rule was written inline in routes/apps/products.ts and
 *     commerce/product-sale.ts.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { sellerKeyMode } from './psp-secrets.js';
import { getPaymentHandler } from './payment-handlers.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';
import { X402_HANDLER_ID, getX402Network } from './x402-facilitator.js';
import { CommerceError } from './errors.js';

/** `live`, `test` or `none` for the seller whose stored payment settings are `psp`. The key never leaves. */
export function sellerMoneyMode(config: AimeatConfig, psp: unknown): 'live' | 'test' | 'none' {
  const key = sellerKeyMode(config, psp);
  if (key !== 'none') return key;
  return getPaymentHandler(TEST_MONEY_HANDLER_ID) ? 'test' : 'none';
}

/** Whether a purchase paid with a test payment gives its right now: only while the seller takes test money. */
export function testPaymentCounts(config: AimeatConfig, psp: unknown): boolean {
  return sellerMoneyMode(config, psp) === 'test';
}

/**
 * Whether the payment `handler` has just taken moved no money: the test money rail, a card taken with
 * the seller's Stripe test key, or a Stripe card page of the test mode (`cs_test_…`). `psp` is the
 * seller's payment settings the payment was taken with.
 */
export function isTestPayment(config: AimeatConfig, a: { handler: string; psp: unknown; instrument?: unknown }): boolean {
  if (a.handler === TEST_MONEY_HANDLER_ID) return true;
  // A card page says its own mode in its id, whatever key is stored by the time it is paid.
  if (typeof a.instrument === 'string' && a.instrument.startsWith('cs_')) return a.instrument.startsWith('cs_test_');
  return a.handler.startsWith('com.stripe.') && sellerKeyMode(config, a.psp) === 'test';
}

/**
 * Whether the payment moved no money, for the books: a test payment, or a stablecoin transfer on a test
 * network, whose coins have no value. What the purchase gives follows isTestPayment and not this: a sale
 * on a test network keeps its right, and no fee, share, voucher or sum of it counts as money.
 */
export function movedNoMoney(config: AimeatConfig, a: { handler: string; psp: unknown; instrument?: unknown }): boolean {
  return isTestPayment(config, a) || (a.handler === X402_HANDLER_ID && getX402Network(config.x402Network)?.testnet === true);
}

/** movedNoMoney for a caller that has not read the seller's payment settings. */
export async function saleMovedNoMoney(storage: Storage, config: AimeatConfig, a: { sellerGhii: string; handler: string; instrument?: unknown }): Promise<boolean> {
  return movedNoMoney(config, { handler: a.handler, instrument: a.instrument, psp: (await storage.getMemory(a.sellerGhii, 'commerce.psp'))?.value });
}

/** Whether a sale paid through `handler` just now moved no money, on the seller's payment settings as they are stored. */
export async function isTestSale(storage: Storage, config: AimeatConfig, a: { sellerGhii: string; handler: string; instrument?: unknown }): Promise<boolean> {
  return isTestPayment(config, { handler: a.handler, instrument: a.instrument, psp: (await storage.getMemory(a.sellerGhii, 'commerce.psp'))?.value });
}

/**
 * The refusal of a purchase that the test money rail would complete for a seller with a Stripe key of
 * their own, or null. The rail stands in for a card only where the seller has none. A signed-in checkout
 * names its payment method itself, so there (`liveOnly`) the rail also completes a purchase from a
 * seller with a test key, and never one from a seller with a live key.
 */
export function testRailRefusal(config: AimeatConfig, a: { handler: string; psp: unknown; liveOnly?: boolean }): CommerceError | null {
  if (a.handler !== TEST_MONEY_HANDLER_ID) return null;
  const key = sellerKeyMode(config, a.psp);
  if (key === 'none' || (a.liveOnly && key === 'test')) return null;
  return new CommerceError('PAYMENT_MISMATCH', 409, 'This seller takes card payments; the test money rail does not complete this purchase.');
}
