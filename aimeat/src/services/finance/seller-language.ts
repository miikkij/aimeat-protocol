/**
 * @file src/services/finance/seller-language.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The language a business document is written in: the invoice, the quote, the mail that
 *   carries it and the payment reminder. One rule for all of them, from the seller's country: Finnish
 *   for a seller in Finland, Spanish for one in a Spanish-speaking country, English for every other.
 *   A seller with no country is Finnish, as the e-invoice writes it (finvoice.ts).
 * @structure DocumentLang · sellerLang(seller)
 * @usage const w = WORDS[sellerLang(inv.seller)];
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the rule four files each wrote for themselves, with Spanish.
 */
import type { InvoiceParty } from '../../models/finance-schemas.js';

export type DocumentLang = 'fi' | 'en' | 'es';

/** The countries whose official language, or one of them, is Spanish (ISO 3166-1 alpha-2), and Puerto Rico. */
const SPANISH_SPEAKING = new Set([
  'AR', 'BO', 'CL', 'CO', 'CR', 'CU', 'DO', 'EC', 'ES', 'GQ', 'GT', 'HN', 'MX', 'NI', 'PA', 'PE', 'PR', 'PY', 'SV', 'UY', 'VE',
]);

export function sellerLang(seller: Pick<InvoiceParty, 'country'>): DocumentLang {
  const country = (seller.country ?? 'FI').toUpperCase();
  if (country === 'FI') return 'fi';
  return SPANISH_SPEAKING.has(country) ? 'es' : 'en';
}
