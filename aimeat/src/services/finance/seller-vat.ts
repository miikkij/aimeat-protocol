/**
 * @file src/services/finance/seller-vat.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an invoice or a quote may say about VAT, by its seller. A seller that is not in the
 *   VAT register (a small business under the turnover limit, an exempt activity) may show neither a VAT
 *   rate nor a VAT amount on an invoice (Finnish Tax Administration, VH/3634/00.01.00/2023, 5.1.10):
 *   the PDF, the Finvoice XML and the quote's acceptance page read the rule here, and a line with a
 *   rate above zero is refused before it is stored. A seller that has not said is treated as before.
 *
 *   No storage here: what the company itself says is read in seller-vat-status.ts.
 * @structure outsideVatRegister(seller) · NO_VAT_NOTE · assertLinesFitSeller(seller, lines)
 * @usage if (outsideVatRegister(inv.seller)) push(NO_VAT_NOTE[lang]);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-laskun-pdf-ei-alv-rivej-myyj-lle-joka-ei-ole-alv-rekisteriss).
 */
import type { InvoiceLine, InvoiceParty } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import type { DocumentLang } from './seller-language.js';

/** Whether the seller has said that it is not in the VAT register. */
export function outsideVatRegister(seller: Pick<InvoiceParty, 'vatStatus'>): boolean {
  return seller.vatStatus === 'not_registered';
}

/** Why the document shows no VAT, in the document's language. At most 70 characters: Finvoice VatFreeText. */
export const NO_VAT_NOTE: Record<DocumentLang, string> = {
  fi: 'Myyjä ei ole arvonlisäverovelvollisten rekisterissä.',
  en: 'The seller is not registered for VAT.',
  es: 'El vendedor no está en el registro del IVA.',
};

/** Refuses a line with a VAT rate above zero when the seller is not in the VAT register. */
export function assertLinesFitSeller(seller: Pick<InvoiceParty, 'vatStatus'>, lines: ReadonlyArray<Pick<InvoiceLine, 'description' | 'vatCodeId' | 'vatRateBp'>>): void {
  if (!outsideVatRegister(seller)) return;
  const taxed = lines.find((l) => l.vatRateBp > 0);
  if (!taxed) return;
  throw new FinanceError('SELLER_NOT_VAT_REGISTERED', 422,
    `The seller is not in the VAT register, so its invoices and quotes carry no VAT. The line "${taxed.description}" has VAT code ${taxed.vatCodeId}. `
    + 'Use vatCodeId "fi-exempt" on every line, or set the company\'s vat_status to "registered" if it has joined the register.');
}
