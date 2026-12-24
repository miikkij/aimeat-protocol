/**
 * @file quote-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of a sales quote (tarjous): what a business offers a customer before
 *   there is an invoice. A quote has its own number series and a date it is valid until; its
 *   parties and lines have the shapes an invoice has (finance-schemas.ts), so an accepted quote
 *   becomes an invoice draft without a conversion of fields.
 *
 *   A QUOTE IS NOT A BOOKKEEPING DOCUMENT. It has no fiscal year, books no voucher and is in no
 *   VAT report, so it is kept in a table of its own (finance_quotes / "FinanceQuote") and no read
 *   of the invoice table can count it as a receivable.
 *
 *   STATES. draft: editable, no number. sent: numbered, mailed to the customer with a one-time
 *   acceptance link, unchangeable. accepted: the customer accepted through the link; `acceptance`
 *   says which address and when, and `invoiceId` names the invoice draft made from it. expired:
 *   the valid-until date passed with no acceptance (applied on read, as an invoice's overdue is).
 *   A send that waits for the owner is not a field of the record: the one store of waiting sends
 *   holds it (services/finance/send-approval.ts), and the quote answer reads it from there.
 * @structure QuoteStatus · QuoteAcceptance · QuoteRecord · QuoteQuery
 * @usage import type { QuoteRecord } from '../models/quote-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 *   v1.1.0 — 2026-12-23 — `lang`: the language a sent quote is written in.
 *   v1.0.1 — 2026-12-06 — `sendRequest` and QuoteSendRequest removed: nothing read or wrote them.
 *   v1.1.0 — 2026-12-23 — QuoteQuery.books: a company's quotes, by its organism or by the seller (security
 *     review portion 44).
 */
import type { BooksMatch, InvoiceParty, InvoiceLine, VatBreakdownEntry } from './finance-schemas.js';

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'expired';

/** How the customer accepted: through the one-time link mailed to `email`, at `at`. */
export interface QuoteAcceptance {
  method: 'link';
  /** The address the link was mailed to. Personal data: shown to the quote's owner only. */
  email: string;
  at: string;
  /** The signing request that holds the sealed statement of the acceptance (services/docsign). */
  requestId: string;
}

export interface QuoteRecord {
  id: string;
  /** Seller owner GHII. Authorization happens in the service (requireOwnQuote). */
  ownerGhii: string;
  /** The company organism the quote is made as, or null for the owner's own name. */
  organismId: string | null;
  status: QuoteStatus;
  /** Sequential number in the quote series, assigned at send. Null while a draft. */
  numberSeq: number | null;
  /** Display number, e.g. "T-0031". Null while a draft. */
  quoteNumber: string | null;
  /** What the quote is for, in a few words ("Kitchen renovation"). Shown in lists and in the mail. */
  title: string;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  lines: InvoiceLine[];
  currency: string;
  totalNetMinor: number;
  totalVatMinor: number;
  totalGrossMinor: number;
  vatBreakdown: VatBreakdownEntry[];
  /** Days the quote stays valid from the day it is sent. */
  validDays: number;
  /** The day it was sent (YYYY-MM-DD). Null while a draft. */
  quoteDate: string | null;
  /** The last day the customer can accept (YYYY-MM-DD). Null while a draft. */
  validUntil: string | null;
  /** Payment terms the invoice made from this quote gets. */
  paymentTermsDays: number;
  sentAt: string | null;
  /**
   * The language the quote was sent in, fixed at send: the acceptance is recorded against the bytes of
   * its PDF, so a later change of the language rule must not touch it. Absent on a draft, and on a
   * quote sent before 2026-12-23, whose PDF is Finnish.
   */
  lang?: 'fi' | 'en' | 'es';
  /** The signing request made at send: its email party is the customer (services/docsign/email-link.ts). */
  signRequestId: string | null;
  /** Whether the mail with the link left this server; false when the mail was refused or failed. */
  mailed: boolean;
  acceptance: QuoteAcceptance | null;
  /** The invoice draft made from the accepted quote. */
  invoiceId: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** The row's version: a write names the version it read (storage.updateQuote). */
  version: number;
}

export interface QuoteQuery {
  ownerGhii: string;
  organismId?: string;
  /** One company's quotes, those from before its organism included. */
  books?: BooksMatch;
  status?: QuoteStatus;
  limit?: number;
  offset?: number;
}
