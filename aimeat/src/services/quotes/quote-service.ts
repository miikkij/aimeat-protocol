/**
 * @file src/services/quotes/quote-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lifecycle of a sales quote: draft → sent → accepted or expired, and the invoice
 *   draft an accepted quote becomes. Routes and the MCP tool stay thin; every rule is here.
 *
 *   Rules encoded:
 *   - Only a draft is editable or deletable. The number, the date and the valid-until date are
 *     assigned on the draft→sent transition, from the quote counter of the books the quote is in
 *     (`quote:own` for the owner's own name, `quote:company:<id>` for a company), so a deleted draft
 *     consumes no number. The display number is T-0001, T-0002, …: its own series, never the
 *     invoice series.
 *   - VAT rates are snapshotted per line at send time from the code valid that day, as on an
 *     invoice, so the sum the customer accepts is the sum that was computed.
 *   - A sent quote never changes. `expired` is a lazy transition applied on read when the
 *     valid-until date has passed, the same discipline as an invoice's `overdue`.
 *   - Acceptance moves sent → accepted once: the row is replaced on its version, so a second
 *     acceptance of the same quote finds it already accepted, and one that meets another write is
 *     tried again, because the customer's acceptance is sealed by then. The invoice draft is made after
 *     that, with the quote's parties, lines and payment terms; it is an ordinary invoice draft
 *     (services/finance/invoice-service.ts createDraft) and is sent by the invoice rules.
 *   - Absent and not-yours answer identically (404), so quote ids cannot be enumerated.
 * @structure QuoteDraftInput · requireOwnQuote · applyExpiry · createQuoteDraft · updateQuoteDraft ·
 *   deleteQuoteDraft · markQuoteSent · saveQuote · stampQuote · quoteAcceptable · markQuoteAccepted ·
 *   invoiceDraftFromQuote · quoteNumberOf
 * @usage const q = await createQuoteDraft(storage, ownerGhii, { title, seller, buyer, lines });
 * @version-history
 *   2026-12-24 — A quote of a seller in Finland is dated, and expires, on Finnish time when the owner has set no
 *     time zone (finance/business-day.ts; Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — An acceptance is not lost to another write, a draft is deleted on the version that
 *     was read, the number series follows the company, and the days are the seller's (security review
 *     portion 44: F-7ad71dea87, F-f7c595603f, F-d3ad97413a, F-0d5144f239).
 *   2026-12-23 — A quote's lines follow the seller's VAT status, read from its company again at the send.
 *   v1.2.0 — 2026-12-23 — A send fixes the quote's language on the record, and the note on the invoice
 *     draft is in the invoice's language.
 *   v1.1.1 — 2026-12-06 — A new quote row no longer carries `sendRequest: null`.
 *   v1.1.0 — 2026-12-06 — A quote's waiting send is kept with the invoices' (services/finance/send-approval.ts),
 *     not on the row: the send and the delete of a draft clear it there.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { InvoiceParty, InvoiceRecord } from '../../models/finance-schemas.js';
import type { QuoteRecord, QuoteAcceptance } from '../../models/quote-schemas.js';
import { FinanceError } from '../finance/errors.js';
import { businessDay } from '../finance/business-day.js';
import { numberSeriesOf } from '../finance/company-scope.js';
import { clearSendRequest } from '../finance/send-approval.js';
import { sellerLang } from '../finance/seller-language.js';
import { sellerAtEdit, sellerAtSend } from '../finance/seller-vat-status.js';
import { QUOTE_WORDS } from './internal/quote-words.js';
import { ensureVatCodesSeeded } from '../finance/vat-codes.js';
import {
  assertParty, assertLines, computeLines, createDraft, todayIso, addDays, type LineInput,
} from '../finance/invoice-service.js';

export interface QuoteDraftInput {
  organismId?: string | null;
  title: string;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  lines: LineInput[];
  validDays?: number;
  paymentTermsDays?: number;
  notes?: string | null;
}

const DEFAULT_VALID_DAYS = 14;

function assertTerms(validDays: number, paymentTermsDays: number): void {
  if (!Number.isInteger(validDays) || validDays < 1 || validDays > 365) {
    throw new FinanceError('INVALID_VALIDITY', 400, 'valid_days must be an integer 1-365');
  }
  if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > 120) {
    throw new FinanceError('INVALID_PAYMENT_TERMS', 400, 'payment_terms_days must be an integer 0-120');
  }
}

function assertTitle(title: string): string {
  const t = String(title ?? '').trim();
  if (t.length < 2 || t.length > 140) throw new FinanceError('INVALID_TITLE', 400, 'title says what the quote is for, in 2 to 140 characters');
  return t;
}

/** The quote's lines as a draft body carries them: without the computed amounts. */
export const quoteLineInputs = (q: Pick<QuoteRecord, 'lines'>): LineInput[] => q.lines.map((l) => ({
  description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, vatCodeId: l.vatCodeId,
}));

/** Fetches a quote and asserts ownership; absent and not-yours answer identically (404). */
export async function requireOwnQuote(storage: Storage, ownerGhii: string, id: string): Promise<QuoteRecord> {
  const q = await storage.getQuote(id);
  if (!q || q.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Quote not found');
  return q;
}

/** Replace the row on the version that was read. A row that moved meanwhile is refused (409). */
export async function saveQuote(storage: Storage, q: QuoteRecord, patch: Partial<QuoteRecord>): Promise<QuoteRecord> {
  const next: QuoteRecord = { ...q, ...patch, updatedAt: new Date().toISOString() };
  if (!(await storage.updateQuote(next, q.version))) {
    throw new FinanceError('QUOTE_CHANGED', 409, 'The quote changed meanwhile. Read it again.');
  }
  return { ...next, version: q.version + 1 };
}

/** How often a change of a quote is tried again after another write took the version. */
const ATTEMPTS = 8;

/**
 * Write a field of a sent quote beside whatever else changes it: read again and tried again when another
 * write took the version. `change` sees the row as it is, and answers null when nothing is left to write.
 */
export async function stampQuote(storage: Storage, id: string, change: (now: QuoteRecord) => Partial<QuoteRecord> | null): Promise<QuoteRecord> {
  for (let i = 0; i < ATTEMPTS; i++) {
    const now = await storage.getQuote(id);
    if (!now) throw new FinanceError('NOT_FOUND', 404, 'Quote not found');
    const patch = change(now);
    if (!patch) return now;
    const next: QuoteRecord = { ...now, ...patch, updatedAt: new Date().toISOString() };
    if (await storage.updateQuote(next, now.version)) return { ...next, version: now.version + 1 };
  }
  throw new FinanceError('QUOTE_CHANGED', 409, 'The quote changed meanwhile. Read it again.');
}

/** Lazy sent→expired transition applied on read (persisted, as an invoice's overdue is). */
export async function applyExpiry(storage: Storage, q: QuoteRecord): Promise<QuoteRecord> {
  // The UTC day is at most a day from the owner's; their own day is read only when it can decide.
  if (q.status !== 'sent' || !q.validUntil || q.validUntil > todayIso()) return q;
  if (q.validUntil >= await businessDay(storage, q.ownerGhii, { seller: q.seller })) return q;
  const next: QuoteRecord = { ...q, status: 'expired', updatedAt: new Date().toISOString() };
  // An acceptance that lands at the same moment wins the version; then the stored row is the truth.
  if (await storage.updateQuote(next, q.version)) return { ...next, version: q.version + 1 };
  return (await storage.getQuote(q.id)) ?? next;
}

/** Creates a quote draft. Amounts are computed, never taken from the caller. */
export async function createQuoteDraft(storage: Storage, ownerGhii: string, input: QuoteDraftInput): Promise<QuoteRecord> {
  const title = assertTitle(input.title);
  assertParty(input.seller, 'seller');
  assertParty(input.buyer, 'buyer');
  assertLines(input.lines);
  const validDays = input.validDays ?? DEFAULT_VALID_DAYS;
  const paymentTermsDays = input.paymentTermsDays ?? 14;
  assertTerms(validDays, paymentTermsDays);
  const computed = await computeLines(storage, input.lines, await businessDay(storage, ownerGhii, { seller: input.seller }), input.seller);
  const now = new Date().toISOString();
  const record: QuoteRecord = {
    id: randomUUID(), ownerGhii, organismId: input.organismId ?? null, status: 'draft',
    numberSeq: null, quoteNumber: null, title,
    seller: input.seller, buyer: input.buyer, lines: computed.lines, currency: 'EUR',
    totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
    totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
    validDays, quoteDate: null, validUntil: null, paymentTermsDays,
    sentAt: null, signRequestId: null, mailed: false, acceptance: null, invoiceId: null,
    notes: input.notes ?? null, createdAt: now, updatedAt: now, version: 1,
  };
  await storage.createQuote(record);
  return record;
}

/** Updates a draft in place: the fields given change, the rest stays. A sent quote never changes (409). */
export async function updateQuoteDraft(storage: Storage, ownerGhii: string, id: string, patch: Partial<QuoteDraftInput>): Promise<QuoteRecord> {
  const q = await requireOwnQuote(storage, ownerGhii, id);
  if (q.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, 'Only a draft quote can be edited; a sent quote stays as the customer got it. Make a new quote instead.');
  const seller = await sellerAtEdit(storage, ownerGhii, q.seller, patch.seller ?? q.seller, !patch.lines, patch.organismId !== undefined ? patch.organismId : q.organismId);
  const buyer = patch.buyer ?? q.buyer;
  assertParty(seller, 'seller');
  assertParty(buyer, 'buyer');
  const lines = patch.lines ?? quoteLineInputs(q);
  assertLines(lines);
  const validDays = patch.validDays ?? q.validDays;
  const paymentTermsDays = patch.paymentTermsDays ?? q.paymentTermsDays;
  assertTerms(validDays, paymentTermsDays);
  const computed = await computeLines(storage, lines, await businessDay(storage, ownerGhii, { seller }), seller);
  return saveQuote(storage, q, {
    ...(patch.organismId !== undefined ? { organismId: patch.organismId } : {}),
    title: patch.title !== undefined ? assertTitle(patch.title) : q.title,
    seller, buyer, lines: computed.lines,
    totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
    totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
    validDays, paymentTermsDays,
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
  });
}

/** Deletes a draft. A sent quote is what the customer holds and stays (409). */
export async function deleteQuoteDraft(storage: Storage, ownerGhii: string, id: string): Promise<void> {
  const q = await requireOwnQuote(storage, ownerGhii, id);
  if (q.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, 'Only a draft quote can be deleted');
  // On the version that was read: a send or a change in between keeps the quote.
  if (!(await storage.deleteQuote(id, q.version))) {
    throw new FinanceError('QUOTE_CHANGED', 409, 'The quote changed meanwhile and was not deleted. Read it again.');
  }
  // A send that waited for the owner goes with its draft (services/finance/send-approval.ts).
  await clearSendRequest(storage, ownerGhii, 'quote', id);
}

/** T-0031: the quote series' display number. */
export const quoteNumberOf = (seq: number): string => `T-${String(seq).padStart(4, '0')}`;

/**
 * The draft→sent transition: re-snapshots the VAT rates on today's date, claims the next number of
 * the quote series of these books (company-scope.ts numberSeriesOf, as an invoice's), and stamps the
 * dates. One transaction on the version that was read, so a quote that changed or was sent meanwhile is
 * refused and takes no number. The caller makes the acceptance link and mails it afterwards
 * (quote-requests.ts sendQuote).
 */
export async function markQuoteSent(storage: Storage, q: QuoteRecord): Promise<QuoteRecord> {
  if (q.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, `The quote is already ${q.status}`);
  const quoteDate = await businessDay(storage, q.ownerGhii, { seller: q.seller });
  await ensureVatCodesSeeded(storage);
  const sent = await storage.transaction(async () => {
    const series = await numberSeriesOf(storage, q.ownerGhii, q);
    const seller = await sellerAtSend(storage, q.ownerGhii, q.seller, q.organismId);
    const computed = await computeLines(storage, quoteLineInputs(q), quoteDate, seller);
    const numberSeq = await storage.nextFinanceCounter(
      q.ownerGhii, `quote:${series.key}`, await storage.highestQuoteNumber(q.ownerGhii, series.books));
    return saveQuote(storage, q, {
      status: 'sent', numberSeq, quoteNumber: quoteNumberOf(numberSeq), seller, organismId: series.organismId,
      lines: computed.lines, totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
      totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
      quoteDate, validUntil: addDays(quoteDate, q.validDays), sentAt: new Date().toISOString(),
      lang: sellerLang(seller),
    });
  });
  // A send that waited for the owner is done (services/finance/send-approval.ts).
  await clearSendRequest(storage, q.ownerGhii, 'quote', q.id);
  return sent;
}

/** Whether a quote can be accepted now: sent, and its valid-until date has not passed where its seller is. */
export async function quoteAcceptable(storage: Storage, q: QuoteRecord | undefined): Promise<boolean> {
  return !!q && q.status === 'sent' && !!q.validUntil && q.validUntil >= await businessDay(storage, q.ownerGhii, { seller: q.seller });
}

/**
 * sent → accepted, once: `fresh` says whether this call did it. Whether the quote could be accepted was
 * asked before the customer's acceptance was sealed (quoteAcceptable), so the acceptance is not given up
 * here: when another write takes the version (the mail's result), the row is read again, and a quote the
 * lazy expiry closed in between is accepted. A quote accepted through another request is refused.
 */
export async function markQuoteAccepted(storage: Storage, id: string, acceptance: QuoteAcceptance): Promise<{ quote: QuoteRecord; fresh: boolean }> {
  let fresh = false;
  const quote = await stampQuote(storage, id, (now) => {
    fresh = false;
    if (now.status === 'accepted' && now.acceptance?.requestId === acceptance.requestId) return null;
    if (now.status !== 'sent' && now.status !== 'expired') {
      throw new FinanceError('NOT_ACCEPTABLE', 409, 'The quote can no longer be accepted.');
    }
    fresh = true;
    return { status: 'accepted', acceptance };
  });
  return { quote, fresh };
}

/**
 * The invoice draft of an accepted quote: the quote's parties, lines and payment terms, with a note
 * that names the quote. One per quote: a second call answers the draft that exists. A draft the
 * owner deleted is made again.
 */
export async function invoiceDraftFromQuote(storage: Storage, ownerGhii: string, id: string): Promise<{ quote: QuoteRecord; invoice: InvoiceRecord; created: boolean }> {
  const q = await requireOwnQuote(storage, ownerGhii, id);
  if (q.status !== 'accepted') throw new FinanceError('NOT_ACCEPTED', 409, 'An invoice is made from an accepted quote. This quote is ' + q.status + '.');
  if (q.invoiceId) {
    const existing = await storage.getInvoice(q.invoiceId);
    if (existing && existing.ownerGhii === ownerGhii) return { quote: q, invoice: existing, created: false };
  }
  const invoice = await createDraft(storage, ownerGhii, {
    organismId: q.organismId, seller: q.seller, buyer: q.buyer, lines: quoteLineInputs(q),
    paymentTermsDays: q.paymentTermsDays, notes: `${QUOTE_WORDS[sellerLang(q.seller)].quote} ${q.quoteNumber}: ${q.title}`,
  });
  let quote: QuoteRecord;
  try {
    // The link the quote had when it was read is the one replaced: another call's draft stays.
    quote = await stampQuote(storage, q.id, (now) => (now.invoiceId === q.invoiceId ? { invoiceId: invoice.id } : null));
  } catch (e) {
    await storage.deleteInvoice(invoice.id);
    throw e;
  }
  if (quote.invoiceId === invoice.id) return { quote, invoice, created: true };
  // Another call linked its draft first: this one's draft would be a second invoice for the same quote.
  await storage.deleteInvoice(invoice.id);
  const linked = quote.invoiceId ? await storage.getInvoice(quote.invoiceId) : undefined;
  if (!linked) throw new FinanceError('QUOTE_CHANGED', 409, 'The quote changed meanwhile. Read it again.');
  return { quote, invoice: linked, created: false };
}
