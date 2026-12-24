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
 *   mail are invoice-mail-words.ts, in the language of the invoice, which is the attachment.
 * @structure mailInvoice(deps, ownerGhii, id, principal)
 * @usage const { invoice } = await mailInvoice({ config, storage }, ownerGhii, id, principal);
 * @version-history
 *   v1.2.0 — 2026-12-23 — A credit note's mail names the invoice it corrects and asks for no payment
 *     (security review portion 44: C6).
 *   v1.1.1 — 2026-12-24 — The buyer's contact is saved for the account that asked, or not at all (security
 *     review portion 51, change-prover).
 *   v1.1.0 — 2026-12-23 — The words moved to invoice-mail-words.ts, with Spanish.
 *   v1.0.1 — 2026-12-23 — The due date is written as the mail's language does (22.12.2026, 22 December 2026).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceRecord } from '../../models/finance-schemas.js';
import { originalNumberOf } from './credit-notes.js';
import { FinanceError } from './errors.js';
import { requireOwnInvoice } from './invoice-service.js';
import { sellerCompanyOf } from './finvoice-operator.js';
import { ensureContact, sendOutbound } from '../outbound/outbound-service.js';
import { requireSenderAccount } from '../outbound/sender-account.js';
import { invoiceMailWords } from './invoice-mail-words.js';

/** Mail a numbered invoice to the buyer's email address. Refused for a draft and for a buyer without an address. */
export async function mailInvoice(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, id: string, principal: string,
): Promise<{ invoice: InvoiceRecord }> {
  const { config, storage } = deps;
  const account = await requireSenderAccount(storage, ownerGhii);
  const inv = await requireOwnInvoice(storage, ownerGhii, id);
  if (!inv.invoiceNumber) throw new FinanceError('NOT_SENT', 409, 'Send the invoice first (draft → sent); the mail carries its number.');
  if (!inv.buyer.email) throw new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this invoice.');
  const contact = await ensureContact(storage, ownerGhii, { name: inv.buyer.name, email: inv.buyer.email }, account);
  const { subject, body } = invoiceMailWords(inv, undefined, { invoiceNumber: await originalNumberOf(storage, inv) });
  // Sent as the company the invoice was made as, so that company's own mail server and name apply.
  const company = await sellerCompanyOf(storage, ownerGhii, inv);
  await sendOutbound(config, storage, ownerGhii, {
    principal, contactId: contact.id, kind: 'invoice', subject, body, invoiceId: inv.id, ...(company ? { companyId: company.id } : {}),
  });
  return { invoice: await requireOwnInvoice(storage, ownerGhii, id) };
}
