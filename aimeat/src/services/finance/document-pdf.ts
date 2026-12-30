/**
 * @file src/services/finance/document-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The A4 layout an invoice and a quote share (pdfkit), and the Finnish formats of their
 *   numbers. A conventional Finnish business document: the seller and the document's title and number
 *   at the top, the dates and terms at the right, the receiver, an optional subject line, the line
 *   table, the totals with VAT itemized per rate, and a closing box: the payment box of an invoice
 *   (IBAN, BIC, reference, due date, amount, where a payer's eye looks for it) or the terms box of a
 *   quote. Standard Helvetica covers ä/ö (WinAnsi).
 *
 *   ONE LAYOUT. invoice-pdf.ts and quotes/internal/quote-pdf.ts drew the same page twice, line for line; they
 *   now say what goes on the page and this file draws it, in the same order with the same fonts, so a
 *   document renders to the same bytes it did before (a quote's acceptance is recorded against them).
 * @structure euros · percentLabel · quantityLabel · finDate · localDay · DocumentPdf · renderDocumentPdf
 * @usage const pdf = await renderDocumentPdf({ info, heading: 'LASKU', number, seller, meta, ... });
 * @version-history
 *   2026-12-23 — A seller outside the VAT register gets a page with no VAT column, no VAT rows and no VAT
 *     number, and one line that says why. Every other page keeps its bytes.
 *   v1.2.0 — 2026-12-23 — The layout's own words in Spanish too.
 *   v1.1.0 — 2026-12-23 — The layout's own words in English too (`lang`). Without it the page is
 *     Finnish and its bytes are unchanged.
 *   v1.1.0 — 2026-12-23 — The text box takes a title, for a credit note; without one the bytes are as before.
 *   v1.0.0 — 2026-12-06 — Initial: the layout and the formats moved out of invoice-pdf.ts and
 *     quotes/internal/quote-pdf.ts, unchanged.
 */
import PDFDocument from 'pdfkit';
import type { DocumentLang } from './seller-language.js';
import { outsideVatRegister, NO_VAT_NOTE } from './seller-vat.js';
import type { InvoiceParty, InvoiceLine, VatBreakdownEntry } from '../../models/finance-schemas.js';
import { trimEndOf } from '../../utils/trim-end.js';

export function euros(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${whole},${String(abs % 100).padStart(2, '0')} €`;
}

export function percentLabel(rateBp: number): string {
  const whole = Math.floor(rateBp / 100);
  const frac = rateBp % 100;
  return frac === 0 ? `${whole} %` : `${whole},${String(frac).padStart(2, '0').replace(/0$/, '')} %`;
}

export function quantityLabel(quantityMilli: number): string {
  const whole = Math.floor(quantityMilli / 1000);
  const frac = quantityMilli % 1000;
  return frac === 0 ? String(whole) : `${whole},${trimEndOf(String(frac).padStart(3, '0'), '0')}`;
}

export function finDate(isoDate: string | null): string {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-');
  return `${Number(d)}.${Number(m)}.${y}`;
}

/** A day as YYYY-MM-DD in the node's own time zone: the form a file name sorts by. */
export function localDay(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

const M = 50;          // page margin
const W = 495;         // usable width (A4 595 − 2×50)

/** The words of the shared layout. */
const LAYOUT_WORDS = {
  fi: {
    businessId: 'Y-tunnus', vatId: 'ALV-tunnus', description: 'SELITE', quantity: 'MÄÄRÄ', unit: 'YKS.', unitPrice: 'A-HINTA',
    vat: 'ALV', net: 'NETTO', sum: 'SUMMA', totalNet: 'Veroton yhteensä', total: 'YHTEENSÄ', payment: 'MAKSUTIEDOT', terms: 'EHDOT',
  },
  en: {
    businessId: 'Business ID', vatId: 'VAT ID', description: 'DESCRIPTION', quantity: 'QTY', unit: 'UNIT', unitPrice: 'UNIT PRICE',
    vat: 'VAT', net: 'NET', sum: 'AMOUNT', totalNet: 'Total excl. VAT', total: 'TOTAL', payment: 'PAYMENT DETAILS', terms: 'TERMS',
  },
  es: {
    businessId: 'Identificación fiscal', vatId: 'N.º de IVA', description: 'DESCRIPCIÓN', quantity: 'CANT.', unit: 'UND.', unitPrice: 'PRECIO',
    vat: 'IVA', net: 'NETO', sum: 'IMPORTE', totalNet: 'Total sin IVA', total: 'TOTAL', payment: 'DATOS DE PAGO', terms: 'CONDICIONES',
  },
} as const satisfies Record<DocumentLang, unknown>;

/** What goes on the page. Everything else is the shared layout. */
export interface DocumentPdf {
  /** The language of the layout's own words; Finnish without one. */
  lang?: DocumentLang;
  info: { Title: string; CreationDate?: Date };
  /** The document's title at the top right ("LASKU", "TARJOUS") and its number under it. */
  heading: string;
  number: string;
  seller: InvoiceParty;
  /** The rows at the right of the head: dates and terms. */
  meta: Array<[string, string]>;
  /** The label over the receiver ("LASKUN SAAJA"). */
  receiverLabel: string;
  buyer: InvoiceParty;
  /** A subject line between the receiver and the line table (a quote's title). */
  subject?: string;
  lines: Array<Pick<InvoiceLine, 'description' | 'quantityMilli' | 'unit' | 'unitPriceMinor' | 'vatRateBp' | 'netMinor'>>;
  totalNetMinor: number;
  vatBreakdown: Array<Pick<VatBreakdownEntry, 'vatRateBp' | 'vatMinor'>>;
  totalGrossMinor: number;
  /** The closing box: an invoice's payment rows, or text under a title (a quote's terms, EHDOT; what a credit note returns). */
  box: { kind: 'payment'; rows: Array<[string, string]>; iban: boolean; bic: boolean } | { kind: 'terms'; text: string; title?: string };
  notes: string | null;
}

/** Renders the document as an A4 PDF. */
export function renderDocumentPdf(d: DocumentPdf): Promise<Buffer> {
  const lang = d.lang ?? 'fi';
  const words = LAYOUT_WORDS[lang];
  const noVat = outsideVatRegister(d.seller);
  return new Promise((resolvePdf, rejectPdf) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, info: d.info });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)));
    doc.on('error', rejectPdf);

    // Header: seller name left, document title and number right.
    doc.font('Helvetica-Bold').fontSize(16).text(d.seller.name, M, M);
    doc.fontSize(14).text(d.heading, M, M, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).text(d.number, M, M + 18, { width: W, align: 'right' });
    let y = M + 30;
    doc.fontSize(8).fillColor('#555555');
    const sellerMeta = [
      d.seller.businessId ? `${words.businessId} ${d.seller.businessId}` : null,
      d.seller.vatId && !noVat ? `${words.vatId} ${d.seller.vatId}` : null,
      [d.seller.streetAddress, d.seller.postalCode, d.seller.city].filter(Boolean).join(', ') || null,
      d.seller.email ?? null,
    ].filter(Boolean) as string[];
    for (const line of sellerMeta) { doc.text(line, M, y); y += 11; }
    doc.fillColor('#000000');

    // Meta block right: dates and terms.
    const metaX = 330;
    let metaY = M + 34;
    doc.fontSize(9);
    for (const [label, value] of d.meta) {
      doc.font('Helvetica').text(label, metaX, metaY, { width: 110 });
      doc.font('Helvetica-Bold').text(value, metaX + 115, metaY, { width: W + M - metaX - 115, align: 'right' });
      metaY += 14;
    }

    // Receiver block.
    y = Math.max(y, metaY) + 18;
    doc.font('Helvetica').fontSize(8).fillColor('#555555').text(d.receiverLabel, M, y);
    y += 12;
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(10).text(d.buyer.name, M, y);
    y += 13;
    doc.font('Helvetica').fontSize(9);
    const buyerMeta = [
      d.buyer.businessId ? `${words.businessId} ${d.buyer.businessId}` : null,
      [d.buyer.streetAddress, d.buyer.postalCode, d.buyer.city].filter(Boolean).join(', ') || null,
      d.buyer.email ?? null,
    ].filter(Boolean) as string[];
    for (const line of buyerMeta) { doc.text(line, M, y); y += 12; }

    // The subject, when the document has one; then the line table.
    if (d.subject !== undefined) {
      y += 14;
      doc.font('Helvetica-Bold').fontSize(12).text(d.subject, M, y, { width: W });
      y += doc.heightOfString(d.subject, { width: W }) + 10;
    } else {
      y += 16;
    }
    const cols = { desc: M, qty: 300, unit: 345, price: 380, vat: 440, net: 480 };
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555');
    doc.text(words.description, cols.desc, y, { width: cols.qty - cols.desc - 8 });
    doc.text(words.quantity, cols.qty, y, { width: 40, align: 'right' });
    doc.text(words.unit, cols.unit, y, { width: 30 });
    doc.text(words.unitPrice, cols.price, y, { width: 55, align: 'right' });
    if (!noVat) doc.text(words.vat, cols.vat, y, { width: 35, align: 'right' });
    doc.text(noVat ? words.sum : words.net, cols.net, y, { width: M + W - cols.net, align: 'right' });
    y += 11;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor('#999999').stroke();
    y += 6;
    doc.font('Helvetica').fontSize(9).fillColor('#000000');
    for (const line of d.lines) {
      const descHeight = doc.heightOfString(line.description, { width: cols.qty - cols.desc - 8 });
      if (y + descHeight > 700) { doc.addPage(); y = M; }
      doc.text(line.description, cols.desc, y, { width: cols.qty - cols.desc - 8 });
      doc.text(quantityLabel(line.quantityMilli), cols.qty, y, { width: 40, align: 'right' });
      doc.text(line.unit, cols.unit, y, { width: 30 });
      doc.text(euros(line.unitPriceMinor), cols.price, y, { width: 55, align: 'right' });
      if (!noVat) doc.text(percentLabel(line.vatRateBp), cols.vat, y, { width: 35, align: 'right' });
      doc.text(euros(line.netMinor), cols.net, y, { width: M + W - cols.net, align: 'right' });
      y += Math.max(descHeight, 12) + 4;
    }
    doc.moveTo(M, y).lineTo(M + W, y).stroke();
    y += 8;

    // Totals, right-aligned; VAT itemized per rate, or no VAT at all for a seller outside the register.
    const totX = 330;
    const totW = M + W - totX;
    doc.fontSize(9);
    if (!noVat) {
      doc.font('Helvetica').text(words.totalNet, totX, y, { width: totW - 90 });
      doc.text(euros(d.totalNetMinor), totX, y, { width: totW, align: 'right' });
      y += 13;
    }
    for (const entry of noVat ? [] : d.vatBreakdown) {
      doc.text(`${words.vat} ${percentLabel(entry.vatRateBp)}`, totX, y, { width: totW - 90 });
      doc.text(euros(entry.vatMinor), totX, y, { width: totW, align: 'right' });
      y += 13;
    }
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(words.total, totX, y, { width: totW - 90 });
    doc.text(euros(d.totalGrossMinor), totX, y, { width: totW, align: 'right' });
    if (noVat) {
      y += 17;
      doc.font('Helvetica').fontSize(8).fillColor('#555555').text(NO_VAT_NOTE[lang], totX, y, { width: totW, align: 'right' });
      doc.fillColor('#000000');
    }
    y += 26;

    if (d.box.kind === 'payment') {
      // Payment box, where a payer's eye looks for it.
      if (y > 640) { doc.addPage(); y = M; }
      const boxH = 16 + (d.box.iban ? 15 : 0) + (d.box.bic ? 15 : 0) + 45;
      doc.rect(M, y, W, boxH).lineWidth(0.75).strokeColor('#333333').stroke();
      let py = y + 8;
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555').text(words.payment, M + 10, py);
      py += 13;
      doc.fillColor('#000000').fontSize(9);
      for (const [label, value] of d.box.rows) {
        doc.font('Helvetica').text(label, M + 10, py, { width: 100 });
        doc.font('Helvetica-Bold').text(value, M + 115, py);
        py += 15;
      }
      if (d.notes) {
        py += 10;
        doc.font('Helvetica').fontSize(8).fillColor('#555555').text(d.notes, M, py, { width: W });
      }
    } else {
      // Terms box: how the customer accepts, and until when.
      if (y > 660) { doc.addPage(); y = M; }
      const boxH = doc.heightOfString(d.box.text, { width: W - 20 }) + 30;
      doc.rect(M, y, W, boxH).lineWidth(0.75).strokeColor('#333333').stroke();
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#555555').text(d.box.title ?? words.terms, M + 10, y + 8);
      doc.font('Helvetica').fontSize(9).fillColor('#000000').text(d.box.text, M + 10, y + 21, { width: W - 20 });
      y += boxH;
      if (d.notes) {
        y += 10;
        doc.font('Helvetica').fontSize(8).fillColor('#555555').text(d.notes, M, y, { width: W });
      }
    }

    doc.end();
  });
}
