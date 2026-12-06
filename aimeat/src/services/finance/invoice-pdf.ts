/**
 * @file src/services/finance/invoice-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invoice PDF rendering: the human-readable A4 document attached to invoice emails and
 *   downloadable from the API. What goes on an invoice is said here; the page is drawn by the layout
 *   an invoice and a quote share (document-pdf.ts): parties top, line table middle, totals
 *   right-aligned, and the payment box (IBAN/BIC, viite, due date, amount) at the bottom where a
 *   payer's eye looks for it. Money and dates render in Finnish locale.
 * @usage const pdf = await renderInvoicePdf(invoice); // Buffer
 * @version-history
 *   v1.2.0 — 2026-12-06 — The page is drawn by document-pdf.ts, shared with the quote PDF; the
 *     formats moved there too and are exported from here as before. The bytes are unchanged.
 *   v1.1.0 — 2026-12-05 — invoiceSaveName() and localDay(): the name a download is saved under says
 *     the kind, the number and the buyer. The mail attachment keeps its name.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { documentFileName } from '../../utils/document-file-name.js';
import { renderDocumentPdf, euros, finDate, localDay } from './document-pdf.js';

export { euros, percentLabel, quantityLabel, finDate, localDay } from './document-pdf.js';

/**
 * The name a person saves the PDF under, in the document's language (Finnish): "Lasku 2026-3
 * <buyer>", a credit note "Hyvityslasku …". An invoice has no title, so the buyer says which one it
 * is; the seller is the person who saves it, and two company names in a row would not say which is
 * which. A draft has no number, so its name says the day it was made: "Laskuluonnos <buyer> 2026-12-05".
 */
export function invoiceSaveName(inv: InvoiceRecord, now: Date = new Date()): string {
  const kind = inv.type === 'credit_note' ? 'Hyvityslasku' : 'Lasku';
  if (!inv.invoiceNumber) return documentFileName([`${kind}luonnos`, inv.buyer.name, localDay(now)], 'pdf');
  return documentFileName([kind, inv.invoiceNumber, inv.buyer.name], 'pdf');
}

/** Renders the invoice as an A4 PDF. The invoice must be sent (number + dates assigned). */
export function renderInvoicePdf(inv: InvoiceRecord): Promise<Buffer> {
  if (!inv.invoiceNumber || !inv.invoiceDate || !inv.referenceNumber) {
    throw new FinanceError('NOT_SENT', 409, 'A PDF can only be rendered for a sent invoice');
  }
  const referenceNumber = inv.referenceNumber;
  const rows: Array<[string, string]> = [];
  if (inv.seller.iban) rows.push(['IBAN', inv.seller.iban]);
  if (inv.seller.bic) rows.push(['BIC', inv.seller.bic]);
  rows.push(['Viitenumero', referenceNumber]);
  rows.push(['Eräpäivä', finDate(inv.dueDate)]);
  rows.push(['Maksettava', euros(inv.totalGrossMinor)]);
  return renderDocumentPdf({
    info: { Title: `${inv.type === 'credit_note' ? 'Hyvityslasku' : 'Lasku'} ${inv.invoiceNumber}` },
    heading: inv.type === 'credit_note' ? 'HYVITYSLASKU' : 'LASKU',
    number: inv.invoiceNumber,
    seller: inv.seller,
    meta: [
      ['Laskun päivämäärä', finDate(inv.invoiceDate)],
      ['Eräpäivä', finDate(inv.dueDate)],
      ['Maksuehto', `${inv.paymentTermsDays} pv netto`],
      ['Viitenumero', referenceNumber],
    ],
    receiverLabel: 'LASKUN SAAJA',
    buyer: inv.buyer,
    lines: inv.lines,
    totalNetMinor: inv.totalNetMinor, vatBreakdown: inv.vatBreakdown, totalGrossMinor: inv.totalGrossMinor,
    box: { kind: 'payment', rows, iban: !!inv.seller.iban, bic: !!inv.seller.bic },
    notes: inv.notes,
  });
}
