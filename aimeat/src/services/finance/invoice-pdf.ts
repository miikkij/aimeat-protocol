/**
 * @file src/services/finance/invoice-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invoice PDF rendering: the human-readable A4 document attached to invoice emails and
 *   downloadable from the API. What goes on an invoice is said here; the page is drawn by the layout
 *   an invoice and a quote share (document-pdf.ts): parties top, line table middle, totals
 *   right-aligned, and the payment box (IBAN/BIC, viite, due date, amount) at the bottom where a
 *   payer's eye looks for it. Finnish, Spanish or English by the seller's country
 *   (seller-language.ts); money keeps the Finnish format in all three.
 * @usage const pdf = await renderInvoicePdf(invoice); // Buffer
 * @version-history
 *   v1.4.0 — 2026-12-23 — The invoice of a seller in a Spanish-speaking country is in Spanish.
 *   v1.3.0 — 2026-12-23 — The invoice of a seller outside Finland, and the name it is saved under, are
 *     in English, as the mail that carries it already was.
 *   v1.3.0 — 2026-12-23 — A credit note shows the invoice it corrects and the sum it returns; it said when
 *     and where to pay it (security review portion 44: C6). `draft`: the seller's preview of a draft, marked
 *     LUONNOS; the page's "Preview as PDF" was refused with 409.
 *   v1.2.0 — 2026-12-06 — The page is drawn by document-pdf.ts, shared with the quote PDF; the
 *     formats moved there too and are exported from here as before. The bytes are unchanged.
 *   v1.1.0 — 2026-12-05 — invoiceSaveName() and localDay(): the name a download is saved under says
 *     the kind, the number and the buyer. The mail attachment keeps its name.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { moneyExpected } from './credit-notes.js';
import { FinanceError } from './errors.js';
import { documentFileName } from '../../utils/document-file-name.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { sellerLang, type DocumentLang } from './seller-language.js';
import { renderDocumentPdf, euros, finDate, localDay } from './document-pdf.js';

export { euros, percentLabel, quantityLabel, finDate, localDay } from './document-pdf.js';

/** What an invoice says in each language it is written in. */
const INVOICE_WORDS = {
  fi: {
    invoice: 'Lasku', creditNote: 'Hyvityslasku', invoiceDraft: 'Laskuluonnos', creditNoteDraft: 'Hyvityslaskuluonnos',
    invoiceDate: 'Laskun päivämäärä', dueDate: 'Eräpäivä', terms: 'Maksuehto', days: (n: number) => `${n} pv netto`,
    reference: 'Viitenumero', toPay: 'Maksettava', receiver: 'LASKUN SAAJA', date: finDate,
    creditDate: 'Päivämäärä', credits: 'Hyvittää laskua', creditReceiver: 'HYVITYKSEN SAAJA', creditBox: 'HYVITYS',
    creditText: (original: string | null, sum: string) => `Tämä hyvityslasku hyvittää laskua${original ? ` ${original}` : ''}. Hyvitettävä summa on ${sum}. Hyvityslaskua ei makseta.`,
    draft: 'LUONNOS',
    creditDraftText: 'Hyvityslaskua ei ole lähetetty, eikä sillä ole vielä numeroa eikä päivämäärää.',
    invoiceDraftText: 'Laskua ei ole lähetetty, eikä sillä ole vielä numeroa, eräpäivää eikä viitenumeroa.',
  },
  en: {
    invoice: 'Invoice', creditNote: 'Credit note', invoiceDraft: 'Draft invoice', creditNoteDraft: 'Draft credit note',
    invoiceDate: 'Invoice date', dueDate: 'Due date', terms: 'Payment terms', days: (n: number) => `${n} days net`,
    reference: 'Reference', toPay: 'Amount due', receiver: 'BILL TO', date: (day: string | null) => (day ? calendarDayText(day, 'en') : ''),
    creditDate: 'Date', credits: 'Credits invoice', creditReceiver: 'CREDIT TO', creditBox: 'CREDIT',
    creditText: (original: string | null, sum: string) => `This credit note credits ${original ? `invoice ${original}` : 'an earlier invoice'}. The credited amount is ${sum}. There is nothing to pay.`,
    draft: 'DRAFT',
    creditDraftText: 'The credit note has not been sent, and it has no number or date yet.',
    invoiceDraftText: 'The invoice has not been sent, and it has no number, due date or reference yet.',
  },
  es: {
    invoice: 'Factura', creditNote: 'Nota de crédito', invoiceDraft: 'Borrador de factura', creditNoteDraft: 'Borrador de nota de crédito',
    invoiceDate: 'Fecha de la factura', dueDate: 'Fecha de vencimiento', terms: 'Condiciones de pago', days: (n: number) => `${n} días netos`,
    reference: 'Referencia', toPay: 'Total a pagar', receiver: 'FACTURAR A', date: (day: string | null) => (day ? calendarDayText(day, 'es') : ''),
    creditDate: 'Fecha', credits: 'Corrige la factura', creditReceiver: 'ABONAR A', creditBox: 'ABONO',
    creditText: (original: string | null, sum: string) => `Esta nota de crédito corrige ${original ? `la factura ${original}` : 'una factura anterior'}. El importe abonado es de ${sum}. No hay nada que pagar.`,
    draft: 'BORRADOR',
    creditDraftText: 'La nota de crédito no se ha enviado y todavía no tiene número ni fecha.',
    invoiceDraftText: 'La factura no se ha enviado y todavía no tiene número, fecha de vencimiento ni referencia.',
  },
} as const satisfies Record<DocumentLang, unknown>;

/**
 * The name a person saves the PDF under, in the document's language: "Lasku 2026-3
 * <buyer>", a credit note "Hyvityslasku …". An invoice has no title, so the buyer says which one it
 * is; the seller is the person who saves it, and two company names in a row would not say which is
 * which. A draft has no number, so its name says the day it was made: "Laskuluonnos <buyer> 2026-12-05".
 */
export function invoiceSaveName(inv: InvoiceRecord, now: Date = new Date()): string {
  const w = INVOICE_WORDS[sellerLang(inv.seller)];
  const credit = inv.type === 'credit_note';
  if (!inv.invoiceNumber) return documentFileName([credit ? w.creditNoteDraft : w.invoiceDraft, inv.buyer.name, localDay(now)], 'pdf');
  return documentFileName([credit ? w.creditNote : w.invoice, inv.invoiceNumber, inv.buyer.name], 'pdf');
}

/** A credit note: which invoice it corrects and the sum it takes off, with no due date and nothing to pay. */
function renderCreditNotePdf(inv: InvoiceRecord, original: string | null): Promise<Buffer> {
  const lang = sellerLang(inv.seller);
  const w = INVOICE_WORDS[lang];
  return renderDocumentPdf({
    lang,
    info: { Title: `${w.creditNote} ${inv.invoiceNumber}` },
    heading: w.creditNote.toUpperCase(),
    number: inv.invoiceNumber ?? '',
    seller: inv.seller,
    meta: [[w.creditDate, w.date(inv.invoiceDate)], ...(original ? [[w.credits, original] as [string, string]] : [])],
    receiverLabel: w.creditReceiver,
    buyer: inv.buyer,
    lines: inv.lines,
    totalNetMinor: inv.totalNetMinor, vatBreakdown: inv.vatBreakdown, totalGrossMinor: inv.totalGrossMinor,
    box: { kind: 'terms', title: w.creditBox, text: w.creditText(original, euros(inv.totalGrossMinor)) },
    notes: inv.notes,
  });
}

/** A draft as its seller looks at it before the send: marked as a draft, with nothing in it that could be paid. */
function renderDraftPdf(inv: InvoiceRecord, original: string | null): Promise<Buffer> {
  const credit = !moneyExpected(inv);
  const lang = sellerLang(inv.seller);
  const w = INVOICE_WORDS[lang];
  const kind = credit ? w.creditNote : w.invoice;
  const meta: Array<[string, string]> = credit
    ? (original ? [[w.credits, original]] : [])
    : [[w.terms, w.days(inv.paymentTermsDays)]];
  return renderDocumentPdf({
    lang,
    info: { Title: `${kind} ${w.draft}`, CreationDate: new Date(inv.createdAt) },
    heading: kind.toUpperCase(),
    number: w.draft,
    seller: inv.seller,
    meta,
    receiverLabel: credit ? w.creditReceiver : w.receiver,
    buyer: inv.buyer,
    lines: inv.lines,
    totalNetMinor: inv.totalNetMinor, vatBreakdown: inv.vatBreakdown, totalGrossMinor: inv.totalGrossMinor,
    box: { kind: 'terms', title: w.draft, text: credit ? w.creditDraftText : w.invoiceDraftText },
    notes: inv.notes,
  });
}

/**
 * Renders the invoice as an A4 PDF. The invoice must be sent (number + dates assigned); `draft` lets the
 * seller's own preview of a draft through, and the mail that carries the PDF to the buyer never sets it. A
 * credit note asks for no payment and names the invoice it corrects (originalNumberOf, credit-notes.ts).
 */
export function renderInvoicePdf(inv: InvoiceRecord, opts?: { originalInvoiceNumber?: string | null; draft?: boolean }): Promise<Buffer> {
  if (opts?.draft && inv.status === 'draft') return renderDraftPdf(inv, opts.originalInvoiceNumber ?? null);
  if (!inv.invoiceNumber || !inv.invoiceDate || !inv.referenceNumber) {
    throw new FinanceError('NOT_SENT', 409, 'A PDF can only be rendered for a sent invoice');
  }
  if (!moneyExpected(inv)) return renderCreditNotePdf(inv, opts?.originalInvoiceNumber ?? null);
  const referenceNumber = inv.referenceNumber;
  const lang = sellerLang(inv.seller);
  const w = INVOICE_WORDS[lang];
  const kind = w.invoice;
  const rows: Array<[string, string]> = [];
  if (inv.seller.iban) rows.push(['IBAN', inv.seller.iban]);
  if (inv.seller.bic) rows.push(['BIC', inv.seller.bic]);
  rows.push([w.reference, referenceNumber]);
  rows.push([w.dueDate, w.date(inv.dueDate)]);
  rows.push([w.toPay, euros(inv.totalGrossMinor)]);
  return renderDocumentPdf({
    lang,
    info: { Title: `${kind} ${inv.invoiceNumber}` },
    heading: kind.toUpperCase(),
    number: inv.invoiceNumber,
    seller: inv.seller,
    meta: [
      [w.invoiceDate, w.date(inv.invoiceDate)],
      [w.dueDate, w.date(inv.dueDate)],
      [w.terms, w.days(inv.paymentTermsDays)],
      [w.reference, referenceNumber],
    ],
    receiverLabel: w.receiver,
    buyer: inv.buyer,
    lines: inv.lines,
    totalNetMinor: inv.totalNetMinor, vatBreakdown: inv.vatBreakdown, totalGrossMinor: inv.totalGrossMinor,
    box: { kind: 'payment', rows, iban: !!inv.seller.iban, bic: !!inv.seller.bic },
    notes: inv.notes,
  });
}
