/**
 * @file src/services/outbound/invoice-mail.ts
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
 * @structure mailInvoice(deps, ownerGhii, id, principal, by) · requireInvoiceMailApproved
 * @usage const { invoice, waiting_for_owner } = await mailInvoice({ config, storage }, ownerGhii, id, principal, by);
 * @version-history
 *   v1.3.0 — 2026-12-24 — An agent's mail of an invoice the owner approved another way waits for the owner
 *     (Jouni, 2026-12-24).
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
import { emitChange } from '../event-bus.js';
import { originalNumberOf } from '../finance/credit-notes.js';
import { FinanceError } from '../finance/errors.js';
import { requireOwnInvoice } from '../finance/invoice-service.js';
import { sellerCompanyOf } from '../finance/finvoice-operator.js';
import type { SendCaller, WaitingForOwner } from '../finance/send-approval.js';
import { waitsForMethod } from '../finance/send-method.js';
import { ensureContact, sendOutbound, OutboundError } from './outbound-service.js';
import { requireSenderAccount } from './sender-account.js';
import { invoiceMailWords } from '../finance/invoice-mail-words.js';

const noBuyerAddress = (): FinanceError => new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this invoice.');

/**
 * Ask whether an agent may mail this invoice, before a message that attaches it (aimeat_mail_send and
 * POST /v1/outbound/send with invoice_id). When the owner approves each send and has not approved the mail
 * for this invoice, it is put up for approval and the message is refused (send-method.ts). The owner's own
 * message approves nothing: it can go to anybody. An invoice that is absent, another's or a draft is
 * refused by the attachment itself.
 */
export async function requireInvoiceMailApproved(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, invoiceId: string, by: SendCaller,
): Promise<void> {
  if (by.inPerson) return;
  const inv = await deps.storage.getInvoice(invoiceId);
  if (!inv || inv.ownerGhii !== ownerGhii || !inv.invoiceNumber) return;
  const possible = (): void => {
    if (!inv.buyer.email) throw new OutboundError('MISSING_EMAIL', 422, `${noBuyerAddress().message} The owner approves each send and has not approved a mail of it, so the person sends it themselves.`);
  };
  const waiting = await waitsForMethod(deps, ownerGhii, inv, { method: 'email', possible }, by);
  if (!waiting) return;
  emitChange('finance', ownerGhii);
  throw new OutboundError('INVOICE_APPROVAL_REQUIRED', 403, `${waiting.reason} (${waiting.approve_at})`);
}

/**
 * Mail a numbered invoice to the buyer's email address. Refused for a draft and for a buyer without an
 * address. By an agent it waits when the owner approves each send and approved another way (send-method.ts).
 */
export async function mailInvoice(
  deps: { config: AimeatConfig; storage: Storage }, ownerGhii: string, id: string, principal: string, by?: SendCaller,
): Promise<{ invoice: InvoiceRecord; waiting_for_owner?: WaitingForOwner }> {
  const { config, storage } = deps;
  const account = await requireSenderAccount(storage, ownerGhii);
  const inv = await requireOwnInvoice(storage, ownerGhii, id);
  if (!inv.invoiceNumber) throw new FinanceError('NOT_SENT', 409, 'Send the invoice first (draft → sent); the mail carries its number.');
  if (!inv.buyer.email) throw noBuyerAddress();
  const waiting = by ? await waitsForMethod(deps, ownerGhii, inv, { method: 'email', possible: () => {} }, by) : null;
  if (waiting) return { invoice: inv, waiting_for_owner: waiting };
  const contact = await ensureContact(storage, ownerGhii, { name: inv.buyer.name, email: inv.buyer.email }, account);
  const { subject, body } = invoiceMailWords(inv, undefined, { invoiceNumber: await originalNumberOf(storage, inv) });
  // Sent as the company the invoice was made as, so that company's own mail server and name apply.
  const company = await sellerCompanyOf(storage, ownerGhii, inv);
  await sendOutbound(config, storage, ownerGhii, {
    principal, contactId: contact.id, kind: 'invoice', subject, body, invoiceId: inv.id, ...(company ? { companyId: company.id } : {}),
  });
  return { invoice: await requireOwnInvoice(storage, ownerGhii, id) };
}
