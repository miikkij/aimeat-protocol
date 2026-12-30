/**
 * @file src/services/finance/finvoice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finvoice 3.0 XML generation from an InvoiceRecord. The output validates
 *   against the official Finanssiala schema (vendored at resources/finvoice/Finvoice3.0.xsd;
 *   the E2E golden-file suite runs xmllint against it), so any operator or bank channel
 *   that speaks Finvoice accepts the document.
 *
 *   Format rules the schema imposes (and this file owns):
 *   - dates are CCYYMMDD with a Format attribute; timestamps ISO 8601
 *   - amounts are comma-decimal strings with an AmountCurrencyIdentifier attribute;
 *     EPI amounts require exactly two decimals
 *   - InvoiceTypeCode is INV01 for an invoice, INV02 for a credit note
 *   - the payment reference goes to EpiRemittanceInfoIdentifier with
 *     IdentificationSchemeName SPY (Finnish viite) or ISO (RF reference)
 *
 *   The signs of a credit note come from the Finvoice 3.0 Implementation Guidelines, version 2.6 of
 *   16 September 2025 (https://file.finanssiala.fi/finvoice/Finvoice_3_0_implementation_guidelines.pdf):
 *   - section 10.5: the total of an INV02 is "Always a zero or a negative total sum"
 *   - section 14: the total is the sum of the rows, VatBaseAmount and VatRateAmount are the sums of
 *     RowVatExcludedAmount and RowVatAmount, and EpiInstructedAmount is what is to be paid; so the row
 *     sums, the VAT sums, the totals and EpiInstructedAmount of a credit note are negative
 *   - a row sum is the quantity times the unit price (data list 3.0), and the item net price is never
 *     negative (EN 16931, BR-27), so the quantity carries the minus of a row
 *   The stored record of a credit note has positive amounts; only the document has the signs.
 *
 * @usage const xml = buildFinvoiceXml(invoice); // invoice must be sent (number + dates assigned)
 * @version-history
 *   v1.1.0 — 2026-12-24 — A credit note is written with negative sums and quantities, as the guidelines
 *     version 2.6 say (sections 10.5 and 14). It had positive ones (Jouni, 2026-12-24).
 *   v1.0.1 — 2026-12-23 — A control character in a name or a line is left out (utils/xml-text.ts): the
 *     document was unreadable to every operator (security review portion 44: F-8af503587c).
 *   2026-12-23 — A seller outside the VAT register: no rate, no VAT amount and no VAT number, and the code O
 *     (not subject to VAT, UNTDID 5305) with the reason, as EN 16931 asks (BR-O-05, BR-O-10).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { xmlText as esc } from '../../utils/xml-text.js';
import { FinanceError } from './errors.js';
import { sellerLang } from './seller-language.js';
import { outsideVatRegister, NO_VAT_NOTE } from './seller-vat.js';
import { trimEndOf } from '../../utils/trim-end.js';

/** Cents → "1234,56" (comma decimal, exactly two decimals). */
function money(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

/** Basis points → "25,5" (no trailing zeros beyond what the rate needs). */
function percent(rateBp: number): string {
  const whole = Math.floor(rateBp / 100);
  const frac = rateBp % 100;
  if (frac === 0) return String(whole);
  const fracStr = String(frac).padStart(2, '0').replace(/0$/, '');
  return `${whole},${fracStr}`;
}

/** Thousandths → "1,5" or "-1,5" (comma decimal, trailing zeros trimmed). */
function quantity(quantityMilli: number): string {
  const sign = quantityMilli < 0 ? '-' : '';
  const abs = Math.abs(quantityMilli);
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  if (frac === 0) return `${sign}${whole}`;
  return `${sign}${whole},${trimEndOf(String(frac).padStart(3, '0'), '0')}`;
}

/** "2026-08-06" → "20260806". */
function ccyymmdd(isoDate: string): string {
  return isoDate.replace(/-/g, '');
}

/** Truncates to a schema length limit without splitting surrogate pairs. */
function clip(s: string, max: number): string {
  return [...s].slice(0, max).join('');
}

/**
 * Builds a schema-valid Finvoice 3.0 document. The invoice must have been sent: number,
 * reference, invoice date and due date assigned. Credit notes carry INV02 and reference
 * the original invoice number.
 */
export function buildFinvoiceXml(inv: InvoiceRecord, opts?: { originalInvoiceNumber?: string | null }): string {
  if (!inv.invoiceNumber || !inv.invoiceDate || !inv.dueDate || !inv.referenceNumber) {
    throw new FinanceError('NOT_SENT', 409, 'Finvoice XML can only be generated for a sent invoice (number, dates and reference assigned)');
  }
  const cur = inv.currency;
  const isCredit = inv.type === 'credit_note';
  // A sum as the document has it: a credit note's are the opposite of the record's.
  const sum = (minor: number): string => money(isCredit ? -minor : minor);
  const noVat = outsideVatRegister(inv.seller);
  const seller = inv.seller;
  const buyer = inv.buyer;
  if (!seller.iban) throw new FinanceError('MISSING_IBAN', 422, 'seller.iban is required for Finvoice generation (payment instructions)');

  const isRf = inv.referenceNumber.startsWith('RF');
  const lines: string[] = [];
  const push = (s: string): void => { lines.push(s); };

  push('<?xml version="1.0" encoding="UTF-8"?>');
  push('<Finvoice Version="3.0">');

  // Seller
  push('  <SellerPartyDetails>');
  if (seller.businessId) push(`    <SellerPartyIdentifier>${esc(clip(seller.businessId, 35))}</SellerPartyIdentifier>`);
  push(`    <SellerOrganisationName>${esc(clip(seller.name, 70))}</SellerOrganisationName>`);
  if (seller.vatId && !noVat) push(`    <SellerOrganisationTaxCode>${esc(clip(seller.vatId, 35))}</SellerOrganisationTaxCode>`);
  if (seller.streetAddress && seller.city && seller.postalCode) {
    push('    <SellerPostalAddressDetails>');
    push(`      <SellerStreetName>${esc(clip(seller.streetAddress, 35))}</SellerStreetName>`);
    push(`      <SellerTownName>${esc(clip(seller.city, 35))}</SellerTownName>`);
    push(`      <SellerPostCodeIdentifier>${esc(clip(seller.postalCode, 35))}</SellerPostCodeIdentifier>`);
    push(`      <CountryCode>${esc(seller.country ?? 'FI')}</CountryCode>`);
    push('    </SellerPostalAddressDetails>');
  }
  push('  </SellerPartyDetails>');

  // Buyer
  push('  <BuyerPartyDetails>');
  if (buyer.businessId) push(`    <BuyerPartyIdentifier>${esc(clip(buyer.businessId, 35))}</BuyerPartyIdentifier>`);
  push(`    <BuyerOrganisationName>${esc(clip(buyer.name, 70))}</BuyerOrganisationName>`);
  if (buyer.vatId) push(`    <BuyerOrganisationTaxCode>${esc(clip(buyer.vatId, 35))}</BuyerOrganisationTaxCode>`);
  if (buyer.streetAddress && buyer.city && buyer.postalCode) {
    push('    <BuyerPostalAddressDetails>');
    push(`      <BuyerStreetName>${esc(clip(buyer.streetAddress, 35))}</BuyerStreetName>`);
    push(`      <BuyerTownName>${esc(clip(buyer.city, 35))}</BuyerTownName>`);
    push(`      <BuyerPostCodeIdentifier>${esc(clip(buyer.postalCode, 35))}</BuyerPostCodeIdentifier>`);
    push(`      <CountryCode>${esc(buyer.country ?? 'FI')}</CountryCode>`);
    push('    </BuyerPostalAddressDetails>');
  }
  push('  </BuyerPartyDetails>');

  // Invoice details
  push('  <InvoiceDetails>');
  push(`    <InvoiceTypeCode>${isCredit ? 'INV02' : 'INV01'}</InvoiceTypeCode>`);
  push(`    <InvoiceTypeText>${isCredit ? 'HYVITYSLASKU' : 'LASKU'}</InvoiceTypeText>`);
  push('    <OriginCode>Original</OriginCode>');
  push(`    <InvoiceNumber>${esc(clip(inv.invoiceNumber, 20))}</InvoiceNumber>`);
  push(`    <InvoiceDate Format="CCYYMMDD">${ccyymmdd(inv.invoiceDate)}</InvoiceDate>`);
  if (isCredit && opts?.originalInvoiceNumber) {
    push(`    <OriginalInvoiceNumber>${esc(clip(opts.originalInvoiceNumber, 20))}</OriginalInvoiceNumber>`);
  }
  push(`    <InvoiceTotalVatExcludedAmount AmountCurrencyIdentifier="${cur}">${sum(inv.totalNetMinor)}</InvoiceTotalVatExcludedAmount>`);
  if (!noVat) push(`    <InvoiceTotalVatAmount AmountCurrencyIdentifier="${cur}">${sum(inv.totalVatMinor)}</InvoiceTotalVatAmount>`);
  push(`    <InvoiceTotalVatIncludedAmount AmountCurrencyIdentifier="${cur}">${sum(inv.totalGrossMinor)}</InvoiceTotalVatIncludedAmount>`);
  if (noVat) {
    push('    <VatSpecificationDetails>');
    push(`      <VatBaseAmount AmountCurrencyIdentifier="${cur}">${sum(inv.totalNetMinor)}</VatBaseAmount>`);
    push('      <VatCode>O</VatCode>');
    push(`      <VatFreeText>${esc(NO_VAT_NOTE[sellerLang(seller)])}</VatFreeText>`);
    push('    </VatSpecificationDetails>');
  }
  for (const entry of noVat ? [] : inv.vatBreakdown) {
    push('    <VatSpecificationDetails>');
    push(`      <VatBaseAmount AmountCurrencyIdentifier="${cur}">${sum(entry.netMinor)}</VatBaseAmount>`);
    push(`      <VatRatePercent>${percent(entry.vatRateBp)}</VatRatePercent>`);
    push(`      <VatRateAmount AmountCurrencyIdentifier="${cur}">${sum(entry.vatMinor)}</VatRateAmount>`);
    push('    </VatSpecificationDetails>');
  }
  push('    <PaymentTermsDetails>');
  push(`      <PaymentTermsFreeText>${esc(`${inv.paymentTermsDays} pv netto`)}</PaymentTermsFreeText>`);
  push(`      <InvoiceDueDate Format="CCYYMMDD">${ccyymmdd(inv.dueDate)}</InvoiceDueDate>`);
  push('    </PaymentTermsDetails>');
  push('  </InvoiceDetails>');

  // Rows
  for (const line of inv.lines) {
    push('  <InvoiceRow>');
    push(`    <ArticleName>${esc(clip(line.description, 100))}</ArticleName>`);
    push(`    <DeliveredQuantity QuantityUnitCode="${esc(line.unit)}">${quantity(isCredit ? -line.quantityMilli : line.quantityMilli)}</DeliveredQuantity>`);
    push(`    <UnitPriceAmount AmountCurrencyIdentifier="${cur}">${money(line.unitPriceMinor)}</UnitPriceAmount>`);
    if (noVat) push('    <RowVatCode>O</RowVatCode>');
    else {
      push(`    <RowVatRatePercent>${percent(line.vatRateBp)}</RowVatRatePercent>`);
      push(`    <RowVatAmount AmountCurrencyIdentifier="${cur}">${sum(line.vatMinor)}</RowVatAmount>`);
    }
    push(`    <RowVatExcludedAmount AmountCurrencyIdentifier="${cur}">${sum(line.netMinor)}</RowVatExcludedAmount>`);
    push(`    <RowAmount AmountCurrencyIdentifier="${cur}">${sum(line.grossMinor)}</RowAmount>`);
    push('  </InvoiceRow>');
  }

  // Payment instructions (EPI)
  push('  <EpiDetails>');
  push('    <EpiIdentificationDetails>');
  push(`      <EpiDate Format="CCYYMMDD">${ccyymmdd(inv.invoiceDate)}</EpiDate>`);
  push(`      <EpiReference>${esc(inv.referenceNumber)}</EpiReference>`);
  push('    </EpiIdentificationDetails>');
  push('    <EpiPartyDetails>');
  push('      <EpiBfiPartyDetails>');
  if (seller.bic) push(`        <EpiBfiIdentifier IdentificationSchemeName="BIC">${esc(seller.bic)}</EpiBfiIdentifier>`);
  push('      </EpiBfiPartyDetails>');
  push('      <EpiBeneficiaryPartyDetails>');
  push(`        <EpiNameAddressDetails>${esc(clip(seller.name, 35))}</EpiNameAddressDetails>`);
  push(`        <EpiAccountID IdentificationSchemeName="IBAN">${esc(seller.iban)}</EpiAccountID>`);
  push('      </EpiBeneficiaryPartyDetails>');
  push('    </EpiPartyDetails>');
  push('    <EpiPaymentInstructionDetails>');
  push(`      <EpiRemittanceInfoIdentifier IdentificationSchemeName="${isRf ? 'ISO' : 'SPY'}">${esc(inv.referenceNumber)}</EpiRemittanceInfoIdentifier>`);
  push(`      <EpiInstructedAmount AmountCurrencyIdentifier="${cur}">${sum(inv.totalGrossMinor)}</EpiInstructedAmount>`);
  push('      <EpiCharge ChargeOption="SHA">SHA</EpiCharge>');
  push(`      <EpiDateOptionDate Format="CCYYMMDD">${ccyymmdd(inv.dueDate)}</EpiDateOptionDate>`);
  push('    </EpiPaymentInstructionDetails>');
  push('  </EpiDetails>');

  push('</Finvoice>');
  return lines.join('\n');
}
