/**
 * @file src/commerce/expected-price.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The price a buyer read, against the price now. A request states it in `expected_price`
 *   (whole micro-units) and `expected_currency`, and a purchase at another price is refused before
 *   anything is written. The comparison is written once here: an EXCHANGE contract answers TERMS_CHANGED
 *   with it (services/exchange/accept.ts, where the plan is compared too) and a checkout line answers
 *   PRICE_CHANGED.
 * @structure ExpectedPrice · expectedPriceOf · samePrice · expectedPriceText · linePriceChanged
 * @usage const refusal = linePriceChanged(title, { price, currency }, expectedPriceOf(line)); if (refusal) throw refusal;
 * @version-history
 *   v1.0.0 — 2026-12-25 — Taken out of services/exchange/accept.ts, and used by the checkout too
 *     (security review portion 56).
 */
import { CommerceError } from './errors.js';
import { formatMoneyMajor } from './money.js';

/** What the buyer read; a part that is absent is not compared. */
export interface ExpectedPrice {
  /** Micro-units for one charge. */
  price?: number | null;
  currency?: string | null;
}

/** The two fields a request states the price in, the same on REST, MCP and the CLI. Null when it states neither. */
export function expectedPriceOf(b: { expected_price?: unknown; expected_currency?: unknown }): { price: number | null; currency: string | null } | null {
  const price = typeof b.expected_price === 'number' && Number.isFinite(b.expected_price) ? b.expected_price : null;
  const currency = typeof b.expected_currency === 'string' && b.expected_currency ? b.expected_currency.toUpperCase() : null;
  return price === null && !currency ? null : { price, currency };
}

/** Is the price now the one the buyer read? */
export function samePrice(now: { price: number; currency: string }, expected: ExpectedPrice): boolean {
  return (expected.price ?? now.price) === now.price && (expected.currency ?? now.currency) === now.currency;
}

/** `1.50 EUR`: the price the buyer read, or null when they stated a currency alone. */
export function expectedPriceText(expected: ExpectedPrice, currencyNow: string): string | null {
  return expected.price === null || expected.price === undefined ? null
    : `${formatMoneyMajor(expected.price)} ${expected.currency ?? currencyNow}`;
}

/**
 * The refusal for a checkout line whose price is another one than the buyer read, with both prices; null
 * when it is the same or none was stated. A line this buyer pays nothing for (their own offer, a call their
 * contract already covers) is never refused: the price is unchanged for others and nothing is charged.
 */
export function linePriceChanged(
  title: string, now: { price: number; currency: string }, expected: { price: number | null; currency: string | null } | null,
): CommerceError | null {
  if (!expected || now.price <= 0 || samePrice(now, expected)) return null;
  const read = expectedPriceText(expected, now.currency) ?? `a price in ${expected.currency}`;
  return new CommerceError('PRICE_CHANGED', 409,
    `The price has changed: you read ${read}, and ${title} is now ${formatMoneyMajor(now.price)} ${now.currency}. Nothing was bought `
      + 'and nothing was charged. Read the price again and buy at the present one if you still want it.',
    { expected, current: { price: now.price, currency: now.currency } });
}
