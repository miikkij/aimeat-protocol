/**
 * @file test/unit/business-document-languages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The invoice, the quote and the mails that carry them are written in the language of the
 *   seller's country: Finnish, Spanish or English. A quote that was sent keeps the language it was sent
 *   in, because the customer's acceptance is recorded against the bytes of its PDF.
 * @usage cd aimeat && pnpm exec vitest run test/unit/business-document-languages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial. There was no Spanish invoice, and every quote was in Finnish.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { sellerLang } from '../../src/services/finance/seller-language.js';
import { invoiceMailWords } from '../../src/services/finance/invoice-mail-words.js';
import { renderInvoicePdf, invoiceSaveName } from '../../src/services/finance/invoice-pdf.js';
import { renderQuotePdf, quoteSaveName } from '../../src/services/quotes/internal/quote-pdf.js';
import { createQuoteDraft, markQuoteSent, markQuoteAccepted, invoiceDraftFromQuote } from '../../src/services/quotes/quote-service.js';
import type { QuoteRecord } from '../../src/models/quote-schemas.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const DAY = new Date(2026, 11, 5);

/** The page's drawing instructions, inflated: what is on the page, whatever the compressor did. */
function content(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try { out.push(inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1')); } catch { out.push(m[1]!); }
  }
  return out.join('\n');
}

/** The words of the page: pdfkit writes them as hex strings with kerning between. */
function words(pdf: Buffer): string {
  return [...content(pdf).matchAll(/\[([^\]]*)\] TJ/g)]
    .map((m) => [...m[1]!.matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1]!, 'hex').toString('latin1')).join('')).join('\n');
}

const line = { description: 'Työ', quantityMilli: 12000, unit: 'h', unitPriceMinor: 5500, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 66000, vatMinor: 16830, grossMinor: 82830 };
const quote = (over: Record<string, unknown> = {}, country = 'FI'): QuoteRecord => ({
  id: 'q1', ownerGhii: 'alice@node.test', organismId: null, status: 'sent', numberSeq: 1, quoteNumber: 'T-0001', title: 'Keittiöremontti',
  seller: { name: 'Alice Remontti Oy', country, businessId: '1234567-8', email: 'alice@example.com' }, buyer: { name: 'Carol Koti', email: 'carol@example.com' },
  lines: [line], currency: 'EUR', totalNetMinor: 66000, totalVatMinor: 16830, totalGrossMinor: 82830,
  vatBreakdown: [{ vatRateBp: 2550, netMinor: 66000, vatMinor: 16830 }], validDays: 14, quoteDate: '2026-12-05', validUntil: '2026-12-19',
  paymentTermsDays: 14, sentAt: '2026-12-05T10:00:00.000Z', signRequestId: null, mailed: true, acceptance: null, invoiceId: null, notes: 'Kiitos',
  createdAt: '2026-12-05T09:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', version: 2, ...over,
}) as unknown as QuoteRecord;
const DRAFT = { status: 'draft', quoteNumber: null, numberSeq: null, quoteDate: null, validUntil: null, sentAt: null };
const invoice = (country: string | undefined, over: Record<string, unknown> = {}) => ({
  type: 'invoice', invoiceNumber: '2026-3', invoiceDate: '2026-12-08', dueDate: '2026-12-22', paymentTermsDays: 14, referenceNumber: '20263',
  totalNetMinor: 10000, totalGrossMinor: 125500, vatBreakdown: [{ vatRateBp: 2550, vatMinor: 2550 }], lines: [line],
  seller: { name: 'Alice', country, businessId: 'X-1' }, buyer: { name: 'Bob' }, notes: null, ...over,
}) as never;

describe('sellerLang', () => {
  it.each([[undefined, 'fi'], ['FI', 'fi'], ['fi', 'fi'], ['ES', 'es'], ['co', 'es'], ['MX', 'es'], ['IE', 'en'], ['BR', 'en']])('%s is %s', (country, lang) => {
    expect(sellerLang({ country: country as string | undefined })).toBe(lang);
  });
});

describe('the invoice of a seller in a Spanish-speaking country', () => {
  it('is in Spanish: the title, the labels, the days and the name of the file', async () => {
    const pdf = await renderInvoicePdf(invoice('CO'));
    expect(pdf.toString('latin1')).toContain('(Factura 2026-3)');
    const page = words(pdf);
    for (const w of ['FACTURA', 'Fecha de vencimiento', '22/12/2026', 'FACTURAR A', 'DATOS DE PAGO', 'Total sin IVA', 'Identificación fiscal X-1', '14 días netos']) expect(page).toContain(w);
    expect(page).not.toMatch(/Invoice|Lasku|ALV|\bVAT\b/);
    expect(invoiceSaveName(invoice('CO'), DAY)).toBe('Factura 2026-3 Bob.pdf');
    expect(invoiceSaveName(invoice('ES', { type: 'credit_note' }), DAY)).toBe('Nota de crédito 2026-3 Bob.pdf');
    expect(invoiceSaveName(invoice('ES', { invoiceNumber: null }), DAY)).toBe('Borrador de factura Bob 2026-12-05.pdf');
  });
  it('travels in a Spanish mail that names a credit note as one', () => {
    const { subject, body } = invoiceMailWords(invoice('MX', { type: 'credit_note' }));
    expect(subject).toBe('Nota de crédito 2026-3: Alice');
    expect(body).toContain('Fecha de vencimiento: 22/12/2026');
    expect(body).not.toContain('factura 2026-3');
  });
  it('greets the receiver by name where the send knows it, in each language', () => {
    expect(invoiceMailWords(invoice('FI'), 'Bob').body).toMatch(/^Hei Bob,/);
    expect(invoiceMailWords(invoice('IE'), 'Bob').body).toMatch(/^Hello Bob,/);
    expect(invoiceMailWords(invoice('ES'), 'Bob').body).toMatch(/^Hola Bob:/);
  });
  it('the English mail of a credit note says that the credit note is attached', () => {
    expect(invoiceMailWords(invoice('IE', { type: 'credit_note' })).body).toContain('The credit note is attached');
  });
});

describe('the quote', () => {
  it('is in the language it was sent in', async () => {
    const es = words(await renderQuotePdf(quote({ lang: 'es' }, 'ES')));
    for (const w of ['COTIZACIÓN', 'Válida hasta', '19/12/2026', 'CONDICIONES']) expect(es).toContain(w);
    const en = words(await renderQuotePdf(quote({ lang: 'en' }, 'IE')));
    for (const w of ['QUOTE', 'Valid until', '19 December 2026', 'TERMS']) expect(en).toContain(w);
    expect(es + en).not.toMatch(/Tarjous|Voimassa|EHDOT/);
    expect(quoteSaveName(quote({ lang: 'es' }, 'ES'))).toBe('Cotización T-0001 Keittiöremontti Alice Remontti Oy.pdf');
  });
  it('a draft follows its seller', async () => {
    expect(words(await renderQuotePdf(quote(DRAFT, 'ES')))).toContain('BORRADOR');
    expect(words(await renderQuotePdf(quote(DRAFT, 'IE')))).toContain('DRAFT');
    expect(quoteSaveName(quote(DRAFT, 'IE'), DAY)).toBe('Draft quote Keittiöremontti 2026-12-05.pdf');
  });
  it('one sent before the language was recorded keeps its Finnish page, whatever the country', async () => {
    const finnish = await renderQuotePdf(quote());
    expect((await renderQuotePdf(quote({}, 'IE'))).equals(finnish)).toBe(true);
    expect((await renderQuotePdf(quote({}, 'ES'))).equals(finnish)).toBe(true);
    // The page the code of 2026-12-06 drew from the same record: an acceptance is recorded against it.
    expect(createHash('sha256').update(content(finnish)).digest('hex')).toBe('504b6f22a4403391daec0193f48ea0309904cd55c40efccf99ab40ed1f6ad1f5');
  });
  it('fixes its language at send, and its invoice names it in the same language', async () => {
    const storage = new SqliteStorage(':memory:');
    const seller = { name: 'Alice', country: 'ES' };
    const draft = await createQuoteDraft(storage, 'alice@node.test', {
      title: 'Cocina', seller, buyer: { name: 'Carol', email: 'carol@example.com' },
      lines: [{ description: 'Trabajo', quantityMilli: 1000, unit: 'h', unitPriceMinor: 5000, vatCodeId: 'fi-std-2550' }],
    });
    expect(draft.lang).toBeUndefined();
    const sent = await markQuoteSent(storage, draft);
    expect((await storage.getQuote(sent.id))?.lang).toBe('es');
    await markQuoteAccepted(storage, sent.id, { method: 'link', email: 'carol@example.com', at: new Date().toISOString(), requestId: 'r1' });
    const { invoice: made } = await invoiceDraftFromQuote(storage, 'alice@node.test', sent.id);
    expect(made.notes).toBe(`Cotización ${sent.quoteNumber}: Cocina`);
  });
});
