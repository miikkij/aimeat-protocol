/**
 * @file src/services/finance/invoice-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Mails a sent invoice to its buyer: the PDF and the e-invoice file as attachments,
 *   through the outbound mail service (services/outbound/outbound-service.ts sendOutbound), so the
 *   send allowance, the sending company's own mail server and the outbound log all apply. POST
 *   /v1/finance/invoices/:id/mail and the Invoices section of the Profit & loss page call it.
 *
 *   The outbound service addresses a contact, so the buyer is kept as a contact of the owner's
 *   (ensureContact: found by the email address, or created with the buyer's name). The words of the
 *   mail are Finnish for a Finnish seller and English otherwise; the invoice itself is the attachment.
 * @structure invoiceMailWords(inv) · mailInvoice(deps, ownerGhii, id, principal)
 * @usage const { invoice } = await mailInvoice({ config, storage }, ownerGhii, id, principal);
 * @version-history
 *   v1.0.1 — 2026-12-23 — The due date is written as the mail's language does (22.12.2026, 22 December 2026).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { requireOwnInvoice } from './invoice-service.js';
import { sellerCompanyOf } from './finvoice-operator.js';
import { ensureContact, sendOutbound } from '../outbound/outbound-service.js';
import { calendarDayText } from '../../utils/calendar-day.js';

function euros(minor: number): string {
  return `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')} €`;
}

/** The subject and body of the mail. Exported for its test. */
export function invoiceMailWords(inv: InvoiceRecord): { subject: string; body: string } {
  const credit = inv.type === 'credit_note';
  if ((inv.seller.country ?? 'FI').toUpperCase() === 'FI') {
    return {
      subject: `${credit ? 'Hyvityslasku' : 'Lasku'} ${inv.invoiceNumber}: ${inv.seller.name}`,
      body: `Hei,\n\nliitteenä on ${credit ? 'hyvityslasku' : 'lasku'} ${inv.invoiceNumber}.\n\nSumma: ${euros(inv.totalGrossMinor)}\nEräpäivä: ${calendarDayText(inv.dueDate ?? '', 'fi')}\nViitenumero: ${inv.referenceNumber}\n\n${credit ? 'Hyvityslasku' : 'Lasku'} on liitteenä PDF-tiedostona ja verkkolaskutiedostona.\n\n${inv.seller.name}`,
    };
  }
  return {
    subject: `${credit ? 'Credit note' : 'Invoice'} ${inv.invoiceNumber}: ${inv.seller.name}`,
    body: `Hello,\n\nplease find ${credit ? 'credit note' : 'invoice'} ${inv.invoiceNumber} attached.\n\nTotal: ${euros(inv.totalGrossMinor)}\nDue date: ${calendarDayText(inv.dueDate ?? '', 'en')}\nPayment reference: ${inv.referenceNumber}\n\nThe invoice is attached as a PDF and as an e-invoice file.\n\n${inv.seller.name}`,
  };
}

/** Mail a numbered invoice to the buyer's email address. Refused for a draft and for a buyer without an address. */
export async function mailInvoice(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, id: string, principal: string,
): Promise<{ invoice: InvoiceRecord }> {
  const { config, storage } = deps;
  const inv = await requireOwnInvoice(storage, ownerGhii, id);
  if (!inv.invoiceNumber) throw new FinanceError('NOT_SENT', 409, 'Send the invoice first (draft → sent); the mail carries its number.');
  if (!inv.buyer.email) throw new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this invoice.');
  const contact = await ensureContact(storage, ownerGhii, { name: inv.buyer.name, email: inv.buyer.email });
  const { subject, body } = invoiceMailWords(inv);
  // Sent as the company the invoice was made as, so that company's own mail server and name apply.
  const company = await sellerCompanyOf(storage, ownerGhii, inv);
  await sendOutbound(config, storage, ownerGhii, {
    principal, contactId: contact.id, kind: 'invoice', subject, body, invoiceId: inv.id, ...(company ? { companyId: company.id } : {}),
  });
  return { invoice: await requireOwnInvoice(storage, ownerGhii, id) };
}
