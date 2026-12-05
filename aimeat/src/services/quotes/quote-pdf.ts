/**
 * @file src/services/quotes/quote-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PDF of a sales quote (pdfkit): the A4 document mailed to the customer and shown
 *   on the acceptance page. The layout follows the invoice PDF (services/finance/invoice-pdf.ts):
 *   parties at the top, the line table, totals at the right, then the terms box (valid until,
 *   payment terms) where the invoice has its payment box.
 *
 *   THE SAME BYTES EVERY TIME. The acceptance is recorded against the SHA-256 of this file
 *   (services/docsign), so a sent quote renders to the same bytes on every call: the creation date
 *   is the time the quote was sent, and nothing else in the file depends on the clock. A draft has
 *   no number and no dates yet and renders as a preview, marked as one.
 * @structure renderQuotePdf(quote) · quoteFileName(quote) · quoteSaveName(quote)
 * @usage const pdf = await renderQuotePdf(quote); // Buffer
 * @version-history
 *   v1.1.0 — 2026-12-05 — quoteSaveName(): the name a download is saved under says the kind, the
 *     number, the title and the seller; a draft's says the day. The mail attachment keeps its name.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import PDFDocument from 'pdfkit';
import type { QuoteRecord } from '../../models/quote-schemas.js';
import { euros, percentLabel, quantityLabel, finDate, localDay } from '../finance/invoice-pdf.js';
import { documentFileName } from '../../utils/document-file-name.js';

const M = 50;          // page margin
const W = 495;         // usable width (A4 595 − 2×50)

/** The file name the PDF travels under. */
export function quoteFileName(q: QuoteRecord): string {
  return `tarjous-${q.quoteNumber ?? 'luonnos'}.pdf`;
}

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
  return new Promise((resolvePdf, rejectPdf) => {
    const doc = new PDFDocument({
      size: 'A4', margin: M,
      info: { Title: `Tarjous ${number}`, CreationDate: new Date(q.sentAt ?? q.createdAt) },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)));
    doc.on('error', rejectPdf);

    // Header: seller name left, document title and number right.
    doc.font('Helvetica-Bold').fontSize(16).text(q.seller.name, M, M);
    doc.fontSize(14).text('TARJOUS', M, M, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).text(number, M, M + 18, { width: W, align: 'right' });
    let y = M + 30;
    doc.fontSize(8).fillColor('#555555');
    const sellerMeta = [
      q.seller.businessId ? `Y-tunnus ${q.seller.businessId}` : null,
      q.seller.vatId ? `ALV-tunnus ${q.seller.vatId}` : null,
      [q.seller.streetAddress, q.seller.postalCode, q.seller.city].filter(Boolean).join(', ') || null,
      q.seller.email ?? null,
    ].filter(Boolean) as string[];
    for (const line of sellerMeta) { doc.text(line, M, y); y += 11; }
    doc.fillColor('#000000');

    // Meta block right: dates and terms.
    const metaX = 330;
    let metaY = M + 34;
    const meta: [string, string][] = [
      ['Tarjouksen päivämäärä', finDate(q.quoteDate)],
      ['Voimassa', q.validUntil ? `${finDate(q.validUntil)} asti` : `${q.validDays} pv lähetyksestä`],
      ['Maksuehto', `${q.paymentTermsDays} pv netto`],
    ];
    doc.fontSize(9);
    for (const [label, value] of meta) {
      doc.font('Helvetica').text(label, metaX, metaY, { width: 110 });
      doc.font('Helvetica-Bold').text(value, metaX + 115, metaY, { width: W + M - metaX - 115, align: 'right' });
      metaY += 14;
    }

    // Buyer block.
    y = Math.max(y, metaY) + 18;
    doc.font('Helvetica').fontSize(8).fillColor('#555555').text('TARJOUKSEN SAAJA', M, y);
    y += 12;
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(10).text(q.buyer.name, M, y);
    y += 13;
    doc.font('Helvetica').fontSize(9);
    const buyerMeta = [
      q.buyer.businessId ? `Y-tunnus ${q.buyer.businessId}` : null,
      [q.buyer.streetAddress, q.buyer.postalCode, q.buyer.city].filter(Boolean).join(', ') || null,
      q.buyer.email ?? null,
    ].filter(Boolean) as string[];
    for (const line of buyerMeta) { doc.text(line, M, y); y += 12; }

    // What the quote is for.
    y += 14;
    doc.font('Helvetica-Bold').fontSize(12).text(q.title, M, y, { width: W });
    y += doc.heightOfString(q.title, { width: W }) + 10;

    // Line table.
    const cols = { desc: M, qty: 300, unit: 345, price: 380, vat: 440, net: 480 };
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555');
    doc.text('SELITE', cols.desc, y, { width: cols.qty - cols.desc - 8 });
    doc.text('MÄÄRÄ', cols.qty, y, { width: 40, align: 'right' });
    doc.text('YKS.', cols.unit, y, { width: 30 });
    doc.text('A-HINTA', cols.price, y, { width: 55, align: 'right' });
    doc.text('ALV', cols.vat, y, { width: 35, align: 'right' });
    doc.text('NETTO', cols.net, y, { width: M + W - cols.net, align: 'right' });
    y += 11;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor('#999999').stroke();
    y += 6;
    doc.font('Helvetica').fontSize(9).fillColor('#000000');
    for (const line of q.lines) {
      const descHeight = doc.heightOfString(line.description, { width: cols.qty - cols.desc - 8 });
      if (y + descHeight > 700) { doc.addPage(); y = M; }
      doc.text(line.description, cols.desc, y, { width: cols.qty - cols.desc - 8 });
      doc.text(quantityLabel(line.quantityMilli), cols.qty, y, { width: 40, align: 'right' });
      doc.text(line.unit, cols.unit, y, { width: 30 });
      doc.text(euros(line.unitPriceMinor), cols.price, y, { width: 55, align: 'right' });
      doc.text(percentLabel(line.vatRateBp), cols.vat, y, { width: 35, align: 'right' });
      doc.text(euros(line.netMinor), cols.net, y, { width: M + W - cols.net, align: 'right' });
      y += Math.max(descHeight, 12) + 4;
    }
    doc.moveTo(M, y).lineTo(M + W, y).stroke();
    y += 8;

    // Totals, right-aligned; VAT itemized per rate.
    const totX = 330;
    const totW = M + W - totX;
    doc.fontSize(9);
    doc.font('Helvetica').text('Veroton yhteensä', totX, y, { width: totW - 90 });
    doc.text(euros(q.totalNetMinor), totX, y, { width: totW, align: 'right' });
    y += 13;
    for (const entry of q.vatBreakdown) {
      doc.text(`ALV ${percentLabel(entry.vatRateBp)}`, totX, y, { width: totW - 90 });
      doc.text(euros(entry.vatMinor), totX, y, { width: totW, align: 'right' });
      y += 13;
    }
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text('YHTEENSÄ', totX, y, { width: totW - 90 });
    doc.text(euros(q.totalGrossMinor), totX, y, { width: totW, align: 'right' });
    y += 26;

    // Terms box: how the customer accepts, and until when.
    if (y > 660) { doc.addPage(); y = M; }
    const terms = q.validUntil
      ? `Tarjous on voimassa ${finDate(q.validUntil)} asti. Tarjous hyväksytään sähköpostiin lähetetystä linkistä. Hyväksynnän jälkeen työstä tehdään lasku, maksuehto ${q.paymentTermsDays} pv netto.`
      : 'Luonnos. Tarjousta ei ole lähetetty, eikä sillä ole vielä numeroa eikä voimassaoloaikaa.';
    const boxH = doc.heightOfString(terms, { width: W - 20 }) + 30;
    doc.rect(M, y, W, boxH).lineWidth(0.75).strokeColor('#333333').stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555').text('EHDOT', M + 10, y + 8);
    doc.font('Helvetica').fontSize(9).fillColor('#000000').text(terms, M + 10, y + 21, { width: W - 20 });
    y += boxH;

    if (q.notes) {
      y += 10;
      doc.font('Helvetica').fontSize(8).fillColor('#555555').text(q.notes, M, y, { width: W });
    }

    doc.end();
  });
}
