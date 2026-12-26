/**
 * @file test/unit/finance-seller-outside-vat-register.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A seller that is not in the VAT register shows no VAT rate and no VAT amount on its
 *   invoices and quotes (Finnish Tax Administration, VH/3634/00.01.00/2023, 5.1.10). The company says
 *   whether it is in the register (`vatStatus`), the seller block carries it, and the PDF, the Finvoice
 *   XML, the line rules and the quote's acceptance view follow it.
 *
 *   The use that must stay: a registered seller, and a seller that has not said, get the same document
 *   as before, VAT rows included.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-seller-outside-vat-register.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-12-23 — Initial (wish-laskun-pdf-ei-alv-rivej-myyj-lle-joka-ei-ole-alv-rekisteriss).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { validateXML } from 'xmllint-wasm';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import type { QuoteRecord } from '../../src/models/quote-schemas.js';
import type { AimeatConfig } from '../../src/config.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { buildFinvoiceXml } from '../../src/services/finance/finvoice.js';
import { renderInvoicePdf } from '../../src/services/finance/invoice-pdf.js';
import { renderQuotePdf } from '../../src/services/quotes/internal/quote-pdf.js';
import { draftInvoice, patchDraft } from '../../src/services/finance/invoice-requests.js';
import { createCreditNote, send } from '../../src/services/finance/invoice-service.js';
import { draftQuote, patchQuote, quoteOfferView } from '../../src/services/quotes/quote-requests.js';
import { invoiceDraftFromQuote, markQuoteAccepted, markQuoteSent } from '../../src/services/quotes/quote-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { standingAccount } from '../helpers/standing-account.js';
import { readPdfBounded, DEFAULT_PDF_READ_LIMITS } from '../../src/services/file-text/pdf-bounded.js';

const here = dirname(fileURLToPath(import.meta.url));
const XSD = readFileSync(join(here, '../../resources/finvoice/Finvoice3.0.xsd'), 'utf-8');
const OWNER = 'alice@vat-node';
const BUYER = { name: 'Bob Ostaja Oy', email: 'bob@example.test', country: 'FI' };
const REACH = { contacts: false };
const line = (vatCodeId: string) => ({ description: 'Pihatyö', quantityMilli: 2000, unit: 'h', unitPriceMinor: 4500, vatCodeId });

let storage: Storage;
const deps = () => ({ config: {} as AimeatConfig, storage });

beforeEach(async () => { resetVatSeedCache(); storage = new SqliteStorage(':memory:') as unknown as Storage; await standingAccount(storage, OWNER); });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const company = (vatStatus?: string, more: Record<string, unknown> = {}) => createCompany(storage, OWNER, {
  name: 'Alice Pihatyöt', businessId: '1234567-1', vatId: 'FI12345671', country: 'FI', iban: 'FI2112345600000785',
  ...(vatStatus ? { vatStatus } : {}), ...more,
} as never);

const draftFor = async (companyId: string, vatCodeId = 'fi-exempt') =>
  (await draftInvoice(deps(), OWNER, { company_id: companyId, buyer: BUYER, lines: [line(vatCodeId)] }, REACH)).invoice;

async function sentFor(companyId: string, vatCodeId = 'fi-exempt'): Promise<InvoiceRecord> {
  const draft = await draftFor(companyId, vatCodeId);
  return send(storage, OWNER, draft.id, 'manual');
}

const pdfText = async (pdf: Buffer): Promise<string> =>
  String((await readPdfBounded(pdf, DEFAULT_PDF_READ_LIMITS, { text: true })).text ?? '').replace(/\s+/g, ' ');

async function expectValid(xml: string): Promise<void> {
  const result = await validateXML({ xml: [{ fileName: 'invoice.xml', contents: xml }], schema: [XSD] });
  expect(result.valid ? '' : result.errors.map((e) => e.message).join('\n')).toBe('');
}

describe('the company says whether it is in the VAT register', () => {
  it('is stored, changed and cleared, and nothing said is null', async () => {
    const c = await company();
    expect((await storage.getCompany(c.id))?.vatStatus).toBeNull();
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'not_registered' } as never);
    expect((await storage.getCompany(c.id))?.vatStatus).toBe('not_registered');
    await updateCompany(storage, OWNER, c.id, { phone: '+358401234567' });
    expect((await storage.getCompany(c.id))?.vatStatus).toBe('not_registered');
    await updateCompany(storage, OWNER, c.id, { vatStatus: '' } as never);
    expect((await storage.getCompany(c.id))?.vatStatus).toBeNull();
  });

  it('refuses any other value and stores nothing', async () => {
    const c = await company('registered');
    await expect(updateCompany(storage, OWNER, c.id, { vatStatus: 'maybe' } as never)).rejects.toMatchObject({ code: 'INVALID_VAT_STATUS', statusCode: 400 });
    expect((await storage.getCompany(c.id))?.vatStatus).toBe('registered');
    await expect(company('no')).rejects.toMatchObject({ code: 'INVALID_VAT_STATUS' });
  });
});

describe('the documents of a seller outside the register', () => {
  it('the PDF has no VAT rate, amount or VAT id, and says why', async () => {
    const inv = await sentFor((await company('not_registered')).id);
    const text = await pdfText(await renderInvoicePdf(inv));
    expect(text).toContain('90,00');
    expect(text).not.toMatch(/\bALV\b|ALV-tunnus|FI12345671|Veroton yhteensä|NETTO|0 %/);
    expect(text).toContain('Myyjä ei ole arvonlisäverovelvollisten rekisterissä');
  });

  it.each([['ES', /\bIVA\b.*%|N\.º de IVA|Total sin IVA/, 'El vendedor no está en el registro del IVA'], ['DE', /VAT ID|Total excl|VAT \d/, 'The seller is not registered for VAT']])(
    'and in the language of a seller in %s', async (country, never, note) => {
      const inv = await sentFor((await company('not_registered', { country })).id);
      const text = await pdfText(await renderInvoicePdf(inv));
      expect(text).not.toMatch(never);
      expect(text).toContain(note);
    });

  it('the Finvoice validates and has no VAT rate, no VAT amount and no VAT number of the seller', async () => {
    const inv = await sentFor((await company('not_registered')).id);
    const xml = buildFinvoiceXml(inv);
    await expectValid(xml);
    expect(xml).not.toMatch(/VatRatePercent|VatRateAmount|InvoiceTotalVatAmount|RowVatAmount|SellerOrganisationTaxCode/);
    expect(xml).toContain('<InvoiceTotalVatIncludedAmount AmountCurrencyIdentifier="EUR">90,00</InvoiceTotalVatIncludedAmount>');
    expect(xml).toContain('<VatCode>O</VatCode>');
  });

  it('a credit note of it carries no VAT either', async () => {
    const inv = await sentFor((await company('not_registered')).id);
    const credit = await send(storage, OWNER, (await createCreditNote(storage, OWNER, inv.id)).id, 'manual');
    expect(await pdfText(await renderInvoicePdf(credit))).not.toMatch(/\bALV\b/);
    const xml = buildFinvoiceXml(credit, { originalInvoiceNumber: inv.invoiceNumber });
    await expectValid(xml);
    expect(xml).not.toMatch(/VatRatePercent|VatRateAmount|InvoiceTotalVatAmount/);
  });

  it.each([['registered'], [undefined]])('a seller that says %s keeps its VAT rows', async (status) => {
    const inv = await sentFor((await company(status)).id, 'fi-std-2550');
    const text = await pdfText(await renderInvoicePdf(inv));
    expect(text).toContain('ALV 25,5 %');
    expect(text).toContain('Veroton yhteensä');
    expect(text).toContain('ALV-tunnus FI12345671');
    expect(text).not.toContain('rekisterissä');
    const xml = buildFinvoiceXml(inv);
    await expectValid(xml);
    expect(xml).toContain('<VatRatePercent>25,5</VatRatePercent>');
    expect(xml).toContain('<SellerOrganisationTaxCode>FI12345671</SellerOrganisationTaxCode>');
  });
});

describe('the lines of a seller outside the register', () => {
  const REFUSED = { code: 'SELLER_NOT_VAT_REGISTERED', statusCode: 422 };

  it('a rate above zero is refused before anything is stored', async () => {
    const c = await company('not_registered');
    await expect(draftFor(c.id, 'fi-std-2550')).rejects.toMatchObject(REFUSED);
    expect(await storage.listInvoices({ ownerGhii: OWNER })).toHaveLength(0);
  });

  it('a seller block that names the company follows what the company says', async () => {
    await company('not_registered');
    const seller = { name: 'Alice Pihatyöt', businessId: '1234567-1' };
    await expect(draftInvoice(deps(), OWNER, { seller, buyer: BUYER, lines: [line('fi-std-2550')] }, REACH)).rejects.toMatchObject(REFUSED);
    const own = await draftInvoice(deps(), OWNER, { seller, buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    expect(own.invoice.seller.vatStatus).toBe('not_registered');
  });

  it('a draft made before the company said it is refused at the send, and stays a draft', async () => {
    const c = await company();
    const draft = await draftFor(c.id, 'fi-std-2550');
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'not_registered' } as never);
    await expect(send(storage, OWNER, draft.id, 'manual')).rejects.toMatchObject(REFUSED);
    expect((await storage.getInvoice(draft.id))?.status).toBe('draft');
    await patchDraft(deps(), OWNER, draft.id, { lines: [line('fi-exempt')] }, REACH);
    const sent = await send(storage, OWNER, draft.id, 'manual');
    expect(sent.totalVatMinor).toBe(0);
    expect(await pdfText(await renderInvoicePdf(sent))).not.toMatch(/\bALV\b/);
  });

  it('a draft without VAT is not sent after the company joined the register, until its lines are set again', async () => {
    const c = await company('not_registered');
    const draft = await draftFor(c.id);
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'registered' } as never);
    await expect(send(storage, OWNER, draft.id, 'manual')).rejects.toMatchObject({ code: 'SELLER_VAT_STATUS_CHANGED', statusCode: 409 });
    expect((await storage.getInvoice(draft.id))?.status).toBe('draft');
    await patchDraft(deps(), OWNER, draft.id, { lines: [line('fi-std-2550')] }, REACH);
    expect((await send(storage, OWNER, draft.id, 'manual')).totalVatMinor).toBe(2295);
  });

  it('a credit note mirrors its original, whatever the company says by then', async () => {
    const c = await company();
    const inv = await sentFor(c.id, 'fi-std-2550');
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'not_registered' } as never);
    const credit = await send(storage, OWNER, (await createCreditNote(storage, OWNER, inv.id)).id, 'manual');
    expect(credit.totalVatMinor).toBe(inv.totalVatMinor);
    expect(await pdfText(await renderInvoicePdf(credit))).toContain('ALV 25,5 %');
  });
});

describe('a quote of a seller outside the register', () => {
  const quoteFor = async (companyId: string, vatCodeId = 'fi-exempt'): Promise<QuoteRecord> => (await draftQuote(deps(), OWNER, {
    company_id: companyId, title: 'Pihan kevättyöt', buyer: BUYER, lines: [line(vatCodeId)],
  }, REACH)).quote;

  it('refuses a rate, and its PDF and the page the customer opens show no VAT', async () => {
    const c = await company('not_registered');
    await expect(quoteFor(c.id, 'fi-std-2550')).rejects.toMatchObject({ code: 'SELLER_NOT_VAT_REGISTERED' });
    const sent = await markQuoteSent(storage, await quoteFor(c.id));
    const text = await pdfText(await renderQuotePdf(sent));
    expect(text).not.toMatch(/\bALV\b|Veroton yhteensä/);
    expect(text).toContain('Myyjä ei ole arvonlisäverovelvollisten rekisterissä');
    expect(quoteOfferView(sent).seller).toMatchObject({ vatStatus: 'not_registered' });
  });

  it('follows the company at the send, and a changed draft follows it too', async () => {
    const c = await company();
    const draft = await quoteFor(c.id, 'fi-std-2550');
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'not_registered' } as never);
    await expect(markQuoteSent(storage, draft)).rejects.toMatchObject({ code: 'SELLER_NOT_VAT_REGISTERED' });
    const { quote } = await patchQuote(deps(), OWNER, draft.id, { lines: [line('fi-exempt')] }, REACH);
    expect(quote.seller.vatStatus).toBe('not_registered');
    expect((await markQuoteSent(storage, quote)).totalVatMinor).toBe(0);
  });

  it('an accepted quote still becomes a draft after the company left the register; the send asks for new lines', async () => {
    const c = await company('registered');
    const sent = await markQuoteSent(storage, await quoteFor(c.id, 'fi-std-2550'));
    await markQuoteAccepted(storage, sent.id, { method: 'link', email: BUYER.email, at: new Date().toISOString(), requestId: 'r1' });
    await updateCompany(storage, OWNER, c.id, { vatStatus: 'not_registered' } as never);
    const { invoice } = await invoiceDraftFromQuote(storage, OWNER, sent.id);
    expect(invoice.totalVatMinor).toBe(2295);
    await expect(send(storage, OWNER, invoice.id, 'manual')).rejects.toMatchObject({ code: 'SELLER_NOT_VAT_REGISTERED' });
  });
});
