/**
 * @file test/unit/finvoice-credit-note-signs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signs of a credit note in the Finvoice document, by the Finvoice 3.0 Implementation
 *   Guidelines version 2.6 (16 September 2025): the total of an INV02 is zero or negative (section 10.5) and
 *   is the sum of its rows (section 14). The stored record keeps its positive amounts, and an ordinary
 *   invoice is written as before.
 *
 *   The documents are validated against the vendored Finanssiala schema with xmllint.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finvoice-credit-note-signs.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import type { InvoiceLine, InvoiceRecord } from '../../src/models/finance-schemas.js';
import { buildFinvoiceXml } from '../../src/services/finance/finvoice.js';

const XSD = { fileName: 'Finvoice3.0.xsd', contents: readFileSync(new URL('../../resources/finvoice/Finvoice3.0.xsd', import.meta.url), 'utf8') };

const line = (over: Partial<InvoiceLine>): InvoiceLine => ({
  description: 'Lauta', quantityMilli: 2500, unit: 'm', unitPriceMinor: 1000, vatCodeId: 'fi-std-2550', vatRateBp: 2550,
  netMinor: 2500, vatMinor: 638, grossMinor: 3138, ...over,
});

/** Two rates and two rows; the amounts are positive, as the stored record has them. */
function invoice(over: Partial<InvoiceRecord> = {}): InvoiceRecord {
  return {
    id: 'inv-1', ownerGhii: 'alice@unit-001', organismId: null, type: 'invoice', creditsInvoiceId: null,
    status: 'sent', numberSeq: 15, invoiceNumber: '2026-15',
    seller: { name: 'Alice Oy', country: 'FI', iban: 'FI2112345600000785', bic: 'NDEAFIHH' },
    buyer: { name: 'Bob Oy', country: 'FI' },
    lines: [line({}), line({ description: 'Kirja', quantityMilli: 1000, unit: 'kpl', vatCodeId: 'fi-red-1350', vatRateBp: 1350, netMinor: 1000, vatMinor: 135, grossMinor: 1135 })],
    currency: 'EUR', totalNetMinor: 3500, totalVatMinor: 773, totalGrossMinor: 4273,
    vatBreakdown: [
      { vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 2500, vatMinor: 638 },
      { vatCodeId: 'fi-red-1350', vatRateBp: 1350, netMinor: 1000, vatMinor: 135 },
    ],
    referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: '2026-08-06', dueDate: '2026-08-20',
    deliveryMethod: 'finvoice', sentAt: '2026-08-06T09:00:00.000Z', deliveryStatus: 'pending',
    operatorMessageId: null, finvoiceXmlKey: null, paidAt: null, paidTrackingCode: null,
    externalRef: null, fiscalYearId: 'fy', notes: null, createdAt: '2026-08-06T09:00:00.000Z', updatedAt: '2026-08-06T09:00:00.000Z',
    ...over,
  };
}
const creditNote = (over: Partial<InvoiceRecord> = {}): InvoiceRecord => invoice({ type: 'credit_note', creditsInvoiceId: 'inv-0', ...over });

const values = (xml: string, element: string): string[] => [...xml.matchAll(new RegExp(`<${element}[ >][^<]*?>?([^<>]*)</${element}>`, 'g'))].map((m) => m[1]);
async function schemaErrors(xml: string): Promise<string[]> {
  return (await validateXML({ xml: [{ fileName: 'invoice.xml', contents: xml }], schema: [XSD] })).errors.map((e) => e.message);
}

describe('a credit note in the Finvoice document', () => {
  it('has a negative total, negative VAT sums and negative row sums, and the rows add up to the total', async () => {
    const xml = buildFinvoiceXml(creditNote(), { originalInvoiceNumber: '2026-14' });
    expect(await schemaErrors(xml)).toEqual([]);
    expect({
      type: values(xml, 'InvoiceTypeCode'),
      totals: [values(xml, 'InvoiceTotalVatExcludedAmount'), values(xml, 'InvoiceTotalVatAmount'), values(xml, 'InvoiceTotalVatIncludedAmount')],
      vat: [values(xml, 'VatBaseAmount'), values(xml, 'VatRateAmount'), values(xml, 'VatRatePercent')],
      rows: [values(xml, 'RowVatExcludedAmount'), values(xml, 'RowVatAmount'), values(xml, 'RowAmount')],
      toPay: values(xml, 'EpiInstructedAmount'),
    }).toEqual({
      type: ['INV02'],
      totals: [['-35,00'], ['-7,73'], ['-42,73']],
      vat: [['-25,00', '-10,00'], ['-6,38', '-1,35'], ['25,5', '13,5']],
      rows: [['-25,00', '-10,00'], ['-6,38', '-1,35'], ['-31,38', '-11,35']],
      toPay: ['-42,73'],
    });
  });

  it('carries the minus of a row in the quantity, so that quantity times price is the row sum', () => {
    const xml = buildFinvoiceXml(creditNote());
    expect(values(xml, 'DeliveredQuantity')).toEqual(['-2,5', '-1']);
    expect(values(xml, 'UnitPriceAmount')).toEqual(['10,00', '10,00']);
    const number = (s: string): number => Number(s.replace(',', '.'));
    expect(values(xml, 'DeliveredQuantity').map((q, i) => number(q) * number(values(xml, 'UnitPriceAmount')[i])))
      .toEqual(values(xml, 'RowVatExcludedAmount').map(number));
  });

  it('writes a sum of zero without a sign, also when the whole note is zero', async () => {
    const zero = { netMinor: 0, vatMinor: 0 };
    const xml = buildFinvoiceXml(creditNote({
      lines: [line({ ...zero, grossMinor: 0, unitPriceMinor: 0 })], totalNetMinor: 0, totalVatMinor: 0, totalGrossMinor: 0,
      vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, ...zero }],
    }));
    expect(await schemaErrors(xml)).toEqual([]);
    expect(xml).not.toContain('-0');
    expect([...values(xml, 'InvoiceTotalVatIncludedAmount'), ...values(xml, 'RowVatAmount'), ...values(xml, 'EpiInstructedAmount')]).toEqual(['0,00', '0,00', '0,00']);
  });

  it('of a seller outside the VAT register has a negative base too, and no VAT', async () => {
    const xml = buildFinvoiceXml(creditNote({
      seller: { ...invoice().seller, vatStatus: 'not_registered' },
      lines: [line({ vatCodeId: 'fi-zero', vatRateBp: 0, vatMinor: 0, grossMinor: 2500 })],
      totalNetMinor: 2500, totalVatMinor: 0, totalGrossMinor: 2500, vatBreakdown: [{ vatCodeId: 'fi-zero', vatRateBp: 0, netMinor: 2500, vatMinor: 0 }],
    }));
    expect(await schemaErrors(xml)).toEqual([]);
    expect([values(xml, 'VatBaseAmount'), values(xml, 'RowAmount'), values(xml, 'InvoiceTotalVatIncludedAmount')]).toEqual([['-25,00'], ['-25,00'], ['-25,00']]);
  });

  it('leaves the record it was written from as it is', () => {
    const note = creditNote();
    buildFinvoiceXml(note);
    expect(note).toEqual(creditNote());
  });
});

describe('an ordinary invoice', () => {
  /** An invoice with a row of its own below zero, as a discount row is written. */
  const withDiscountRow = (): InvoiceRecord => invoice({
    lines: [line({}), line({ description: 'Alennus', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: -500, netMinor: -500, vatMinor: -128, grossMinor: -628 })],
    totalNetMinor: 2000, totalVatMinor: 510, totalGrossMinor: 2510,
    vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 2000, vatMinor: 510 }],
  });
  const sha = (xml: string): string => createHash('sha256').update(xml).digest('hex');

  it('USE KEPT: is the same document as before, byte for byte, with and without a negative row', () => {
    // The two sums were taken from the code before the credit note's signs were changed.
    expect({ plain: sha(buildFinvoiceXml(invoice())), discount: sha(buildFinvoiceXml(withDiscountRow())) })
      .toEqual({
        plain: '57f5aefe9e8a441b50f65320f9792887a332c33f9c2a324e7f60c09837950cec',
        discount: '21d20b9a5a8e40c1cb38055aaaee017eb53041926037fa01d56d17116d4797df',
      });
    const xml = buildFinvoiceXml(withDiscountRow());
    expect([values(xml, 'RowAmount'), values(xml, 'UnitPriceAmount'), values(xml, 'EpiInstructedAmount')])
      .toEqual([['31,38', '-6,28'], ['10,00', '-5,00'], ['25,10']]);
  });
});
