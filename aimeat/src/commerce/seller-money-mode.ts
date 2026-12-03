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
 * @structure sellerMoneyMode()
 * @usage const mode = sellerMoneyMode(config, (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value);
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial; the rule was written inline in routes/apps/products.ts and
 *     commerce/product-sale.ts.
 */
import type { AimeatConfig } from '../config.js';
import { sellerKeyMode } from './stripe-handler.js';
import { getPaymentHandler } from './payment-handlers.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';

/** `live`, `test` or `none` for the seller whose stored payment settings are `psp`. The key never leaves. */
export function sellerMoneyMode(config: AimeatConfig, psp: unknown): 'live' | 'test' | 'none' {
  const key = sellerKeyMode(config, psp);
  if (key !== 'none') return key;
  return getPaymentHandler(TEST_MONEY_HANDLER_ID) ? 'test' : 'none';
}
