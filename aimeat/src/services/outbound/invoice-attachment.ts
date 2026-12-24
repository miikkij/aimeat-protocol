/**
 * @file src/services/outbound/invoice-attachment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The invoice a customer message carries: who may attach one, and the PDF, the Finvoice
 *   file and the default words it brings (finance/invoice-mail-words.ts, in the invoice's language).
 *
 *   TWO PERMISSIONS FOR TWO THINGS. `outbound:send` allows sending in the owner's name. The attached
 *   PDF and Finvoice file hold the buyer, the amounts and the bank details, which every other read of
 *   an invoice opens on a finance permission, so the attachment needs one as well. Reading is enough
 *   (`finance:read`); `finance:write` is accepted too, because POST /v1/finance/invoices/:id/mail
 *   mails the same two files on it.
 * @structure INVOICE_ATTACH_WORD · mayAttachInvoice(held) · INVOICE_ATTACH_REFUSAL · attachInvoice
 * @usage if (invoiceId && !mayAttachInvoice(scopes)) refuse(INVOICE_ATTACH_WORD);
 * @version-history
 *   v1.0.1 — 2026-12-23 — The PDF, the Finvoice file and the words of a credit note name the invoice it
 *     corrects (security review portion 44: C6).
 *   v1.0.0 — 2026-12-22 — attachInvoice moved out of outbound-service.ts; mayAttachInvoice
 *     is new (security review portion 37, F-b866d463c9).
 */
import type { Storage } from '../../storage/interface.js';
import type { EmailAttachment } from '../email.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { renderInvoicePdf, invoiceSaveName } from '../finance/invoice-pdf.js';
import { originalNumberOf } from '../finance/credit-notes.js';
import { invoiceMailWords } from '../finance/invoice-mail-words.js';
import { buildFinvoiceXml } from '../finance/finvoice.js';
import { requireOwnInvoice } from '../finance/invoice-service.js';
import { OutboundError } from './outbound-error.js';

/** The permission a caller without one is asked to get: the narrowest that opens an invoice. */
export const INVOICE_ATTACH_WORD = 'finance:read';

export const INVOICE_ATTACH_REFUSAL =
  'Attaching an invoice needs the finance:read permission as well as outbound:send, because the message carries the invoice itself. A message without invoice_id needs only outbound:send.';

/** May a caller holding these permissions attach an invoice? The owner in person is asked nothing. */
export function mayAttachInvoice(held: readonly string[]): boolean {
  return scopeIsCovered(held, INVOICE_ATTACH_WORD) || scopeIsCovered(held, 'finance:write');
}

export interface InvoiceAttachment {
  invoiceId: string;
  attachments: EmailAttachment[];
  /** The words the message gets when the caller gave none. */
  subject: string;
  body: string;
}

/**
 * The CALLER's invoice, deliberately, not the company's book. An invoice is finance, which has
 * its own cross-owner rule (finance.accountants); letting a sending permission reach somebody
 * else's invoices would be a second, quieter door into the books.
 */
export async function attachInvoice(storage: Storage, ownerGhii: string, id: string, contactName: string): Promise<InvoiceAttachment> {
  const invoice = await requireOwnInvoice(storage, ownerGhii, id).catch(() => {
    throw new OutboundError('NOT_FOUND', 404, 'Invoice not found');
  });
  if (!invoice.invoiceNumber) throw new OutboundError('NOT_SENT', 409, 'Send the invoice first (draft → sent), then deliver it');
  // A credit note's documents name the invoice it corrects.
  const originalInvoiceNumber = await originalNumberOf(storage, invoice);
  const pdf = await renderInvoicePdf(invoice, { originalInvoiceNumber });
  return {
    invoiceId: invoice.id,
    attachments: [
      // The PDF travels under the name a download of it gets ("Lasku 2026-3 <buyer>.pdf"), so the buyer
      // saves it under a name that says what it is; the Finvoice file keeps its machine name.
      { filename: invoiceSaveName(invoice), content: pdf, contentType: 'application/pdf' },
      { filename: `finvoice-${invoice.invoiceNumber}.xml`, content: Buffer.from(buildFinvoiceXml(invoice, { originalInvoiceNumber }), 'utf-8'), contentType: 'application/xml' },
    ],
    ...invoiceMailWords(invoice, contactName, { invoiceNumber: originalInvoiceNumber }),
  };
}
