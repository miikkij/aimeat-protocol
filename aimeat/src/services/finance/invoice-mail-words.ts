/**
 * @file src/services/finance/invoice-mail-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The subject and body of the mail an invoice or a credit note travels in, in the
 *   language of the invoice itself (seller-language.ts). The invoice's own mail (invoice-mail.ts) and
 *   a send through the outbound service that names an invoice and no text of its own
 *   (services/outbound/outbound-service.ts) read the same words.
 *
 *   A credit note gives money back, so the mail that carries one names the invoice it corrects and the
 *   sum it returns, and asks for no payment. The caller says which invoice that is (`credits`).
 * @structure invoiceMailWords(inv, greet?, credits?)
 * @usage const { subject, body } = invoiceMailWords(inv, contact.name, { invoiceNumber: '2026-3' });
 * @version-history
 *   v1.1.0 — 2026-12-23 — A credit note's mail names the invoice it corrects and asks for no payment
 *     (security review portion 44: C6).
 *   v1.0.0 — 2026-12-23 — Moved from invoice-mail.ts, with Spanish. The English mail of a credit note says
 *     that the credit note is attached. The outbound service's own Finnish text is gone: it was sent
 *     to every seller's customers.
 */
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { moneyExpected } from './credit-notes.js';
import { euros } from './document-pdf.js';
import { sellerLang } from './seller-language.js';

/** A credit note's mail: the invoice it corrects and the sum it returns, and nothing to pay. */
function creditMailWords(inv: InvoiceRecord, name: string, original: string | null): { subject: string; body: string } {
  const lang = sellerLang(inv.seller);
  const total = euros(inv.totalGrossMinor);
  if (lang === 'fi') {
    return {
      subject: `Hyvityslasku ${inv.invoiceNumber}: ${inv.seller.name}`,
      body: `Hei${name},\n\nliitteenä on hyvityslasku ${inv.invoiceNumber}.${original ? ` Se hyvittää laskua ${original}.` : ''}\n\nHyvitettävä summa: ${total}\n\nHyvityslaskua ei makseta. Hyvityslasku on liitteenä PDF-tiedostona ja verkkolaskutiedostona.\n\n${inv.seller.name}`,
    };
  }
  if (lang === 'es') {
    return {
      subject: `Nota de crédito ${inv.invoiceNumber}: ${inv.seller.name}`,
      body: `Hola${name}:\n\nAdjuntamos la nota de crédito ${inv.invoiceNumber}.${original ? ` Corrige la factura ${original}.` : ''}\n\nImporte abonado: ${total}\n\nNo hay nada que pagar. La nota de crédito va adjunta en PDF y como archivo de factura electrónica.\n\n${inv.seller.name}`,
    };
  }
  return {
    subject: `Credit note ${inv.invoiceNumber}: ${inv.seller.name}`,
    body: `Hello${name},\n\nplease find credit note ${inv.invoiceNumber} attached.${original ? ` It credits invoice ${original}.` : ''}\n\nCredited: ${total}\n\nThere is nothing to pay. The credit note is attached as a PDF and as an e-invoice file.\n\n${inv.seller.name}`,
  };
}

/**
 * The subject and body of the mail. `greet` is the receiver's name, when the mail says it. Every mail that
 * leaves passes `credits`, the invoice a credit note corrects (null: not known); it changes no other mail.
 */
export function invoiceMailWords(inv: InvoiceRecord, greet?: string, credits?: { invoiceNumber: string | null }): { subject: string; body: string } {
  const credit = inv.type === 'credit_note';
  const lang = sellerLang(inv.seller);
  const name = greet?.trim() ? ` ${greet.trim()}` : '';
  if (credits && !moneyExpected(inv)) return creditMailWords(inv, name, credits.invoiceNumber);
  const total = euros(inv.totalGrossMinor);
  const due = calendarDayText(inv.dueDate ?? '', lang);
  if (lang === 'fi') {
    return {
      subject: `${credit ? 'Hyvityslasku' : 'Lasku'} ${inv.invoiceNumber}: ${inv.seller.name}`,
      body: `Hei${name},\n\nliitteenä on ${credit ? 'hyvityslasku' : 'lasku'} ${inv.invoiceNumber}.\n\nSumma: ${total}\nEräpäivä: ${due}\nViitenumero: ${inv.referenceNumber}\n\n${credit ? 'Hyvityslasku' : 'Lasku'} on liitteenä PDF-tiedostona ja verkkolaskutiedostona.\n\n${inv.seller.name}`,
    };
  }
  if (lang === 'es') {
    const kind = credit ? 'nota de crédito' : 'factura';
    return {
      subject: `${credit ? 'Nota de crédito' : 'Factura'} ${inv.invoiceNumber}: ${inv.seller.name}`,
      body: `Hola${name}:\n\nAdjuntamos la ${kind} ${inv.invoiceNumber}.\n\nTotal: ${total}\nFecha de vencimiento: ${due}\nReferencia de pago: ${inv.referenceNumber}\n\nLa ${kind} va adjunta en PDF y como archivo de factura electrónica.\n\n${inv.seller.name}`,
    };
  }
  const kind = credit ? 'credit note' : 'invoice';
  return {
    subject: `${credit ? 'Credit note' : 'Invoice'} ${inv.invoiceNumber}: ${inv.seller.name}`,
    body: `Hello${name},\n\nplease find ${kind} ${inv.invoiceNumber} attached.\n\nTotal: ${total}\nDue date: ${due}\nPayment reference: ${inv.referenceNumber}\n\nThe ${kind} is attached as a PDF and as an e-invoice file.\n\n${inv.seller.name}`,
  };
}
