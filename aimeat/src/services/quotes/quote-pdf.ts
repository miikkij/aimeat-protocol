/**
 * @file src/services/quotes/quote-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PDF of a sales quote: the A4 document mailed to the customer and shown on the
 *   acceptance page. What goes on a quote is said here; the page is drawn by the layout an invoice
 *   and a quote share (services/finance/document-pdf.ts): parties at the top, the quote's title, the
 *   line table, totals at the right, then the terms box (valid until, payment terms) where the
 *   invoice has its payment box.
 *
 *   THE SAME BYTES EVERY TIME. The acceptance is recorded against the SHA-256 of this file
 *   (services/docsign), so a sent quote renders to the same bytes on every call: the creation date
 *   is the time the quote was sent, and nothing else in the file depends on the clock. A draft has
 *   no number and no dates yet and renders as a preview, marked as one.
 * @structure renderQuotePdf(quote) · quoteSaveName(quote)
 * @usage const pdf = await renderQuotePdf(quote); // Buffer
 * @version-history
 *   v1.3.0 — 2026-12-06 — The page is drawn by services/finance/document-pdf.ts, shared with the
 *     invoice PDF. The bytes are unchanged, so an acceptance already recorded still matches.
 *   v1.2.0 — 2026-12-06 — quoteFileName goes: the mail attachment and the signing request carry
 *     quoteSaveName too, so a quote has one name wherever it travels.
 *   v1.1.0 — 2026-12-05 — quoteSaveName(): the name a download is saved under says the kind, the
 *     number, the title and the seller; a draft's says the day. The mail attachment keeps its name.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import type { QuoteRecord } from '../../models/quote-schemas.js';
import { renderDocumentPdf, finDate, localDay } from '../finance/document-pdf.js';
import { documentFileName } from '../../utils/document-file-name.js';

/**
 * The name a person saves the PDF under, in the document's language (Finnish): a sent quote is
 * "Tarjous T-0001 <title> <seller>", a draft "Tarjousluonnos <title> <the day it was made>", since a
 * draft has no number and changes until it is sent. A quote with no title names the buyer.
 */
export function quoteSaveName(q: QuoteRecord, now: Date = new Date()): string {
  const what = q.title?.trim() || q.buyer.name;
  if (!q.quoteNumber) return documentFileName(['Tarjousluonnos', what, localDay(now)], 'pdf');
  return documentFileName(['Tarjous', q.quoteNumber, what, q.seller.name], 'pdf');
}

/** Renders the quote as an A4 PDF. A sent quote renders to the same bytes on every call. */
export function renderQuotePdf(q: QuoteRecord): Promise<Buffer> {
  const number = q.quoteNumber ?? 'LUONNOS';
  const terms = q.validUntil
    ? `Tarjous on voimassa ${finDate(q.validUntil)} asti. Tarjous hyväksytään sähköpostiin lähetetystä linkistä. Hyväksynnän jälkeen työstä tehdään lasku, maksuehto ${q.paymentTermsDays} pv netto.`
    : 'Luonnos. Tarjousta ei ole lähetetty, eikä sillä ole vielä numeroa eikä voimassaoloaikaa.';
  return renderDocumentPdf({
    info: { Title: `Tarjous ${number}`, CreationDate: new Date(q.sentAt ?? q.createdAt) },
    heading: 'TARJOUS',
    number,
    seller: q.seller,
    meta: [
      ['Tarjouksen päivämäärä', finDate(q.quoteDate)],
      ['Voimassa', q.validUntil ? `${finDate(q.validUntil)} asti` : `${q.validDays} pv lähetyksestä`],
      ['Maksuehto', `${q.paymentTermsDays} pv netto`],
    ],
    receiverLabel: 'TARJOUKSEN SAAJA',
    buyer: q.buyer,
    subject: q.title,
    lines: q.lines,
    totalNetMinor: q.totalNetMinor, vatBreakdown: q.vatBreakdown, totalGrossMinor: q.totalGrossMinor,
    box: { kind: 'terms', text: terms },
    notes: q.notes,
  });
}
