/**
 * @file src/services/quotes/quote-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The quote operations as a request arrives: the body schemas, and one function per
 *   operation that resolves the seller and the buyer as an invoice does, calls the lifecycle rules
 *   (quote-service.ts), and for a send makes the customer's acceptance link and mails it. The REST
 *   routes (routes/finance-quotes.ts) and the MCP tool aimeat_finance_invoice with kind "quote"
 *   (mcp/finance.ts) both call these.
 *
 *   SENDING. A quote is sent by email to the buyer's address, with its PDF and a one-time link the
 *   customer accepts it through (services/docsign/email-link.ts). The link stops working at the end
 *   of the quote's last valid day. A buyer without an email address is refused while the quote is
 *   still a draft. A send by anything but the owner in person waits for the owner unless the owner
 *   allowed their agents to send (the same setting as an invoice, services/finance/send-approval.ts):
 *   the request is kept on the quote and the owner is told.
 *
 *   A MAIL THAT DID NOT LEAVE. The quote has its number by then, as a sent invoice has: the answer
 *   says the mail failed (`mail`), `mailed` stays as it was, and mailQuote sends it again with a new
 *   link. The link the customer holds opens the quote until that mail has left.
 *
 *   ACCEPTANCE. quoteAcceptedByLink runs after the signing service sealed the customer's
 *   acceptance: the quote becomes accepted, an invoice draft is made from it, and the owner is told.
 *
 *   WHO SEES THE CUSTOMER'S ADDRESS. The owner's own reads carry the buyer and the acceptance. The
 *   offer view the link's holder gets (quoteOfferView) is what the customer already holds: the
 *   seller, the lines and the sums, never the owner's account or another customer.
 * @structure schemas · draftQuote · patchQuote · listQuotePage · readQuote · sendQuote · mailQuote ·
 *   declineQuoteSend · quoteToInvoice · quoteOfferView · quoteAcceptableByLink · quoteAcceptedByLink · quoteSummary
 * @usage const answer = await sendQuote({ config, storage }, ownerGhii, id, { inPerson, principal });
 * @version-history
 *   2026-12-24 — A seller block means the company of the organism the quote goes under.
 *   v1.3.0 — 2026-12-23 — A send names what was shown (content_hash) and a changed draft is not sent; a read
 *     finishes an acceptance the row missed; a quote whose link failed is mailed with a new one; the
 *     customer's link works until the next mail has left (security review portion 44: F-4a7cf9aab4,
 *     F-7ad71dea87, F-dbc27c2243, F-7417ed2473).
 *   v1.2.3 — 2026-12-24 — A send and a mail again are made for the account that asked: a contact, a log row
 *     and the acceptance request of an account erased meanwhile are not kept, and the refusal of the
 *     signing service is answered with its own code (security review portion 51, change-prover).
 *   2026-12-23 — The mail and the customer's view of a seller outside the VAT register say nothing of VAT.
 *   v1.2.2 — 2026-12-23 — The mail of a seller in a Spanish-speaking country is in Spanish.
 *   v1.2.1 — 2026-12-23 — The owner's notification of an acceptance is written in their language, and
 *     the English mail writes the last valid day in words.
 *   v1.2.0 — 2026-12-06 — A quote's waiting send is filed, read and declined through the one service of
 *     invoices and quotes (services/finance/send-approval.ts, kind "quote"), not kept on the quote's row.
 *   v1.1.1 — 2026-12-06 — An agent's send waits only when the owner chose to approve each send
 *     (the invoice setting sendWaitsForOwner, off by default).
 *   v1.1.0 — 2026-12-06 — The mail attachment, the signing request's document and the link holder's
 *     download carry the name the owner's download has (quoteSaveName); they said "tarjous-<n>.pdf".
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { z } from 'zod';
import type { InvoiceRecord, InvoiceStatus } from '../../models/finance-schemas.js';
import type { QuoteRecord, QuoteStatus } from '../../models/quote-schemas.js';
import { FinanceError } from '../finance/errors.js';
import {
  PartySchema, SellerSchema, LineSchema, ShownHash, resolveSeller, resolveBuyer, movedBooks, type FinanceDeps, type DraftReach, type SendCaller,
} from '../finance/invoice-requests.js';
import { readFinanceSettings } from '../finance/finance-settings.js';
import { fileSendRequest, clearSendRequest, listSendRequests, sendRequestView, type SendRequest, type SendRequestView } from '../finance/send-approval.js';
import { assertShown, quoteContent } from '../finance/send-content.js';
import { booksForWrite, resolveInvoiceCompanyScope } from '../finance/company-scope.js';
import { sellerCompanyOf } from '../finance/finvoice-operator.js';
import { euros, finDate } from '../finance/invoice-pdf.js';
import { ensureContact, sendOutbound, OutboundError } from '../outbound/outbound-service.js';
import { ACCOUNT_GONE, requireSenderAccount } from '../outbound/sender-account.js';
import { checkedEmail, confirmSigningLink, createAcceptanceRequest, mintSigningLink, type OpenedLink } from '../docsign/email-link.js';
import { documentHash, emailIdentity, readRequestRecord, DocsignError, type DocSignRecord } from '../docsign/records.js';
import { sha256Hex } from '../docsign/statement.js';
import { sendLocalizedNotice, type NoticeText } from '../notifications/localized-notice.js';
import { calendarDayText } from '../../utils/calendar-day.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import type { LineInput } from '../finance/invoice-service.js';
import {
  createQuoteDraft, updateQuoteDraft, requireOwnQuote, applyExpiry, markQuoteSent, stampQuote,
  markQuoteAccepted, invoiceDraftFromQuote, quoteAcceptable,
} from './quote-service.js';
import { renderQuotePdf, quoteSaveName } from './internal/quote-pdf.js';
import { sellerLang } from '../finance/seller-language.js';
import { outsideVatRegister } from '../finance/seller-vat.js';

// ── Body schemas ─────────────────────────────────────────────────────────────

const QUOTE_FIELDS = {
  organism_id: z.string().max(80).nullish(),
  /** The company the quote is made as: its registered details become the seller. */
  company_id: z.string().max(80).optional(),
  seller: SellerSchema.optional(),
  buyer: PartySchema.optional(),
  /** Instead of `buyer`: a name looked up among the owner's earlier invoices and contacts. */
  buyer_name: z.string().min(2).max(140).optional(),
  /** What the quote is for, in a few words. */
  title: z.string().min(2).max(140).optional(),
  lines: z.array(LineSchema).min(1).max(200).optional(),
  /** Days the quote stays valid from the day it is sent (default 14). */
  valid_days: z.number().int().min(1).max(365).optional(),
  payment_terms_days: z.number().int().min(0).max(120).optional(),
  notes: z.string().max(2000).nullish(),
};

/** POST /v1/finance/quotes. */
export const QuoteDraftSchema = z.object(QUOTE_FIELDS).strict();
/** PATCH /v1/finance/quotes/:id: only the fields sent change. */
export const QuoteChangeSchema = z.object(QUOTE_FIELDS).strict();

/**
 * POST /v1/finance/quotes/:id/send. `content_hash` is the draft the person was shown: a draft that changed
 * since is not sent (409 QUOTE_CHANGED). Another field is ignored, as every field was before this one.
 */
export const QuoteSendSchema = z.object({ content_hash: ShownHash.optional() });

export type QuoteDraftBody = z.infer<typeof QuoteDraftSchema>;
export type QuoteSendBody = z.infer<typeof QuoteSendSchema>;

// ── Views ────────────────────────────────────────────────────────────────────

/** The invoice made from a quote, as a quote's own answers name it. */
export interface QuoteInvoiceRef { id: string; status: InvoiceStatus; invoiceNumber: string | null }

/** One line of a quote list. */
export interface QuoteSummary {
  id: string; status: QuoteStatus; quoteNumber: string | null; title: string; buyerName: string;
  /** Whether the buyer has an email address: a quote is sent to it. */
  buyerHasEmail: boolean;
  totalGrossMinor: number; currency: string;
  quoteDate: string | null; validUntil: string | null; mailed: boolean;
  /** When and through which address the customer accepted. For the quote's owner only. */
  acceptedAt: string | null; acceptedEmail: string | null;
  invoice: QuoteInvoiceRef | null;
  /** A send of this draft that waits for the owner (services/finance/send-approval.ts). */
  sendRequest: SendRequestView | null;
  /** For a draft: what a send names as `content_hash`, so what goes out is this draft and no later one. */
  contentHash?: string;
}

async function invoiceRef(storage: FinanceDeps['storage'], q: QuoteRecord): Promise<QuoteInvoiceRef | null> {
  if (!q.invoiceId) return null;
  const inv = await storage.getInvoice(q.invoiceId);
  return inv && inv.ownerGhii === q.ownerGhii ? { id: inv.id, status: inv.status, invoiceNumber: inv.invoiceNumber } : null;
}

/** `waiting`: the owner's waiting quote sends by quote id (listSendRequests), read once for a page of quotes. */
export async function quoteSummary(storage: FinanceDeps['storage'], q: QuoteRecord, waiting?: Record<string, SendRequest>): Promise<QuoteSummary> {
  const requests = waiting ?? (q.status === 'draft' ? await listSendRequests(storage, q.ownerGhii, 'quote') : {});
  const content = q.status === 'draft' ? quoteContent(q) : undefined;
  const asked = requests[q.id];
  return {
    id: q.id, status: q.status, quoteNumber: q.quoteNumber, title: q.title, buyerName: q.buyer.name,
    buyerHasEmail: !!q.buyer.email, totalGrossMinor: q.totalGrossMinor, currency: q.currency,
    quoteDate: q.quoteDate, validUntil: q.validUntil, mailed: q.mailed,
    acceptedAt: q.acceptance?.at ?? null, acceptedEmail: q.acceptance?.email ?? null,
    invoice: await invoiceRef(storage, q), sendRequest: content && asked ? sendRequestView(asked, content) : null,
    ...(content ? { contentHash: content.hash } : {}),
  };
}

export interface QuoteAnswer {
  quote: QuoteRecord;
  invoice: QuoteInvoiceRef | null;
  /** The hash of a draft's content: a send that names it goes out only when the draft is still this one. */
  content_hash?: string;
}

const answerOf = (quote: QuoteRecord, invoice: QuoteInvoiceRef | null = null): QuoteAnswer => ({
  quote, invoice, ...(quote.status === 'draft' ? { content_hash: quoteContent(quote).hash } : {}),
});

/**
 * What the holder of the acceptance link is shown: the offer as the customer already has it in the
 * PDF. No account name, no internal id but the quote's number, and no other party's data.
 */
export function quoteOfferView(q: QuoteRecord) {
  const s = q.seller;
  return {
    number: q.quoteNumber, title: q.title, status: q.status,
    seller: {
      name: s.name, ...(s.businessId ? { businessId: s.businessId } : {}),
      // The page the customer opens shows no VAT when the seller is not in the VAT register.
      ...(s.vatStatus ? { vatStatus: s.vatStatus } : {}),
      ...(s.streetAddress ? { streetAddress: s.streetAddress } : {}), ...(s.postalCode ? { postalCode: s.postalCode } : {}),
      ...(s.city ? { city: s.city } : {}), ...(s.email ? { email: s.email } : {}),
    },
    buyerName: q.buyer.name,
    lines: q.lines.map((l) => ({
      description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor,
      vatRateBp: l.vatRateBp, netMinor: l.netMinor,
    })),
    totalNetMinor: q.totalNetMinor, totalVatMinor: q.totalVatMinor, totalGrossMinor: q.totalGrossMinor,
    vatBreakdown: q.vatBreakdown.map((v) => ({ vatRateBp: v.vatRateBp, vatMinor: v.vatMinor })),
    currency: q.currency, quoteDate: q.quoteDate, validUntil: q.validUntil, paymentTermsDays: q.paymentTermsDays,
    notes: q.notes,
  };
}

// ── Draft operations ─────────────────────────────────────────────────────────

/** Create a quote draft: the seller from the company or the block, the buyer from the block or by name. */
export async function draftQuote(deps: FinanceDeps, ownerGhii: string, b: QuoteDraftBody, reach: DraftReach): Promise<QuoteAnswer & { buyer_from?: 'invoice' | 'contact' }> {
  const { storage } = deps;
  if (!b.lines) throw new FinanceError('INVALID_LINES', 400, 'At least one quote line is required');
  if (!b.title) throw new FinanceError('INVALID_TITLE', 400, 'title says what the quote is for, in 2 to 140 characters');
  const organismId = await booksForWrite(storage, ownerGhii, { organismId: b.organism_id, companyId: b.company_id });
  const seller = await resolveSeller(storage, ownerGhii, b.company_id, b.seller, organismId);
  const { buyer, from } = await resolveBuyer(storage, ownerGhii, b, reach);
  const quote = await createQuoteDraft(storage, ownerGhii, {
    organismId: organismId ?? null, title: b.title, seller, buyer, lines: b.lines as LineInput[],
    validDays: b.valid_days, paymentTermsDays: b.payment_terms_days, notes: b.notes ?? null,
  });
  return { ...answerOf(quote), ...(from ? { buyer_from: from } : {}) };
}

/** PATCH: only the fields sent change. Refused on a sent quote (409 NOT_DRAFT). */
export async function patchQuote(deps: FinanceDeps, ownerGhii: string, id: string, b: QuoteDraftBody, reach: DraftReach): Promise<QuoteAnswer> {
  const { storage } = deps;
  const current = await requireOwnQuote(storage, ownerGhii, id);
  const moved = await movedBooks(storage, ownerGhii, b);
  const seller = b.seller || b.company_id ? await resolveSeller(storage, ownerGhii, b.company_id, b.seller, { ...current, ...moved }.organismId) : undefined;
  const buyer = b.buyer || b.buyer_name ? (await resolveBuyer(storage, ownerGhii, b, reach)).buyer : undefined;
  const quote = await updateQuoteDraft(storage, ownerGhii, id, {
    ...moved, ...(seller ? { seller } : {}), ...(buyer ? { buyer } : {}),
    ...(b.title !== undefined ? { title: b.title } : {}),
    ...(b.lines ? { lines: b.lines as LineInput[] } : {}),
    ...(b.valid_days !== undefined ? { validDays: b.valid_days } : {}),
    ...(b.payment_terms_days !== undefined ? { paymentTermsDays: b.payment_terms_days } : {}),
    ...(b.notes !== undefined ? { notes: b.notes } : {}),
  });
  return answerOf(quote);
}

// ── Reads ────────────────────────────────────────────────────────────────────

const STATUSES: readonly QuoteStatus[] = ['draft', 'sent', 'accepted', 'expired'];
const whole = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : parseInt(typeof v === 'string' ? v : '', 10);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

/**
 * A sent quote whose customer has accepted: the acceptance is sealed in the signing request, and the
 * quote's own row may have missed it when the node stopped between the two writes. Finished here, so the
 * acceptance counts. Any other quote comes back as it is.
 */
async function finishAcceptance(deps: FinanceDeps, q: QuoteRecord): Promise<QuoteRecord> {
  if ((q.status !== 'sent' && q.status !== 'expired') || !q.signRequestId) return q;
  const rec = await readRequestRecord(deps, q.signRequestId);
  const party = Object.keys(rec?.signatures ?? {})[0];
  if (!rec || !party || rec.subject?.id !== q.id) return q;
  return (await quoteAcceptedByLink(deps, rec, { party, email: party.replace(/^email:/, '') })).quote;
}

/** One page of the owner's quotes, newest first, one line each, with the lazy expiry applied. */
export async function listQuotePage(deps: FinanceDeps, ownerGhii: string, query: Record<string, unknown>): Promise<{
  quotes: QuoteSummary[]; total: number; page: number; per_page: number;
}> {
  const { storage } = deps;
  const page = Math.max(1, whole(query.page, 1));
  const perPage = Math.min(200, Math.max(1, whole(query.per_page, 50)));
  const status = STATUSES.find((s) => s === query.status);
  const q = { ownerGhii, ...(await resolveInvoiceCompanyScope(storage, ownerGhii, query.company)), status };
  const [rows, total] = await Promise.all([
    storage.listQuotes({ ...q, limit: perPage, offset: (page - 1) * perPage }),
    storage.countQuotes(q),
  ]);
  const quotes: QuoteSummary[] = [];
  const waiting = await listSendRequests(storage, ownerGhii, 'quote');
  for (const row of rows) {
    const now = row.status === 'sent' ? await finishAcceptance(deps, row) : row;
    quotes.push(await quoteSummary(storage, await applyExpiry(storage, now), waiting));
  }
  return { quotes, total, page, per_page: perPage };
}

/** One quote of the owner, in full, with the lazy expiry applied. */
export async function readQuote(deps: FinanceDeps, ownerGhii: string, id: string): Promise<QuoteAnswer> {
  const quote = await applyExpiry(deps.storage, await finishAcceptance(deps, await requireOwnQuote(deps.storage, ownerGhii, id)));
  return answerOf(quote, await invoiceRef(deps.storage, quote));
}

// ── Send ─────────────────────────────────────────────────────────────────────

/** How the mail with the acceptance link went. */
export interface QuoteMail { sent: boolean; to: string; code?: string; message?: string }

export interface QuoteSendAnswer extends QuoteAnswer {
  /** Present when the quote was sent in this call: whether the mail left. */
  mail?: QuoteMail;
  /** The send was not carried out: it waits for the owner, who sends or declines it. */
  waiting_for_owner?: { reason: string; approve_at: string; request: SendRequestView };
}

function mailWords(q: QuoteRecord, link: string): { subject: string; body: string } {
  const lang = q.lang ?? sellerLang(q.seller);
  const noVat = outsideVatRegister(q.seller);
  if (lang === 'fi') {
    return {
      subject: `Tarjous ${q.quoteNumber}: ${q.title}`,
      body: `Hei,\n\nliitteenä on tarjous ${q.quoteNumber}: ${q.title}.\n\nSumma: ${euros(q.totalGrossMinor)}${noVat ? '' : ' (sis. ALV)'}\nVoimassa: ${finDate(q.validUntil)} asti\n\nVoit lukea ja hyväksyä tarjouksen tästä linkistä:\n${link}\n\nLinkki on tarkoitettu vain sinulle ja toimii yhden kerran. Hyväksyntä kirjataan tälle sähköpostiosoitteelle.\n\n${q.seller.name}`,
    };
  }
  if (lang === 'es') {
    return {
      subject: `Cotización ${q.quoteNumber}: ${q.title}`,
      body: `Hola:\n\nAdjuntamos la cotización ${q.quoteNumber}: ${q.title}.\n\nTotal: ${euros(q.totalGrossMinor)}${noVat ? '' : ' (IVA incluido)'}\nVálida hasta: ${calendarDayText(q.validUntil ?? '', 'es')}\n\nPuedes leer y aceptar la cotización en este enlace:\n${link}\n\nEl enlace es solo para ti y funciona una vez. La aceptación se registra para esta dirección de correo.\n\n${q.seller.name}`,
    };
  }
  return {
    subject: `Quote ${q.quoteNumber}: ${q.title}`,
    body: `Hello,\n\nplease find quote ${q.quoteNumber} attached: ${q.title}.\n\nTotal: ${euros(q.totalGrossMinor)}${noVat ? '' : ' (incl. VAT)'}\nValid until: ${calendarDayText(q.validUntil ?? '', 'en')}\n\nYou can read and accept the quote through this link:\n${link}\n\nThe link is for you only and works once. The acceptance is recorded for this email address.\n\n${q.seller.name}`,
  };
}

/** The address the acceptance link opens. The token is after #, so it reaches no server log. */
const linkAddress = (deps: FinanceDeps, requestId: string, token: string): string =>
  `${deps.config.baseUrl}/v1/sign-link?request=${encodeURIComponent(requestId)}#t=${token}`;

/** When the acceptance link stops working: the end of the quote's last valid day (UTC, as the dates are). */
const linkEnd = (q: QuoteRecord): string => `${q.validUntil}T23:59:59.999Z`;

/** A refusal of the signing or the mail service as this service's own error, which the routes answer. */
function asFinanceError(e: unknown): unknown {
  if (e instanceof DocsignError) return new FinanceError(e.code, e.status, e.message);
  if (e instanceof OutboundError) return new FinanceError(e.code, e.statusCode, e.message);
  return e;
}

/** The seller's account, read before the quote: what a send stores is stored for this account or not at all. */
const sellerAccount = (deps: FinanceDeps, ownerGhii: string): Promise<string> =>
  requireSenderAccount(deps.storage, ownerGhii).catch((e: unknown) => { throw asFinanceError(e); });

/** Mail the quote's PDF and the link. A failure is answered, never thrown: the quote is sent either way. */
async function mailLink(deps: FinanceDeps, q: QuoteRecord, account: string, pdf: Buffer, token: string, principal: string): Promise<QuoteMail> {
  const to = q.buyer.email as string;
  try {
    const contact = await ensureContact(deps.storage, q.ownerGhii, { name: q.buyer.name, email: to }, account);
    const { subject, body } = mailWords(q, linkAddress(deps, q.signRequestId as string, token));
    // Sent as the company the quote was made as, so that company's own mail server and name apply.
    const company = await sellerCompanyOf(deps.storage, q.ownerGhii, q);
    await sendOutbound(deps.config, deps.storage, q.ownerGhii, {
      principal, contactId: contact.id, kind: 'transactional', subject, body,
      attachments: [{ filename: quoteSaveName(q), content: pdf, contentType: 'application/pdf' }],
      ...(company ? { companyId: company.id } : {}),
    });
    return { sent: true, to };
  } catch (e) {
    if (!(e instanceof OutboundError)) throw e;
    return { sent: false, to, code: e.code, message: e.message };
  }
}

/**
 * The link the next mail carries. A sent quote with no acceptance request gets one (making it can fail
 * after the quote has its number); a quote that has one gets a new link in it, and the link the customer
 * holds opens the quote until the new one has left.
 */
async function acceptanceLink(deps: FinanceDeps, q: QuoteRecord, account: string, pdf: Buffer): Promise<{ quote: QuoteRecord; token: string; hash: string }> {
  const email = q.buyer.email as string;
  if (!q.signRequestId) {
    const made = await createAcceptanceRequest(deps, q.ownerGhii, {
      title: `${q.quoteNumber}: ${q.title}`,
      document: { sha256: documentHash(pdf), name: quoteSaveName(q), size: pdf.length, mediaType: 'application/pdf' },
      email, name: q.buyer.name, expiresAt: linkEnd(q), subject: { kind: 'quote', id: q.id },
    }, account);
    const quote = await stampQuote(deps.storage, q.id, (now) => (now.signRequestId ? null : { signRequestId: made.request.id }));
    if (quote.signRequestId === made.request.id) return { quote, token: made.token, hash: sha256Hex(made.token) };
    // Another call made the request first: its link is the one that opens the quote.
    q = quote;
  }
  const { token, link } = await mintSigningLink(deps, q.signRequestId as string, emailIdentity(email), linkEnd(q), { keepEarlier: true });
  return { quote: q, token, hash: link.hash };
}

/** Mail the link and write how it went: only a mail that left ends the link the customer had. */
async function mailAndNote(
  deps: FinanceDeps, l: { quote: QuoteRecord; token: string; hash: string }, account: string, pdf: Buffer, principal: string,
): Promise<QuoteSendAnswer> {
  const { quote } = l;
  const mail = await mailLink(deps, quote, account, pdf, l.token, principal);
  if (!mail.sent) return { quote, invoice: null, mail };
  await confirmSigningLink(deps, quote.signRequestId as string, emailIdentity(quote.buyer.email as string), { hash: l.hash });
  return { quote: await stampQuote(deps.storage, quote.id, (now) => (now.mailed ? null : { mailed: true })), invoice: null, mail };
}

/**
 * Draft → sent: the number and the dates, the acceptance request with its one-time link, and the
 * mail to the buyer. Refused while still a draft when the buyer has no email address a mail can go to.
 */
export async function sendQuote(deps: FinanceDeps, ownerGhii: string, id: string, by: SendCaller, b: QuoteSendBody = {}): Promise<QuoteSendAnswer> {
  const { storage } = deps;
  const account = await sellerAccount(deps, ownerGhii);
  const draft = await requireOwnQuote(storage, ownerGhii, id);
  if (draft.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, `The quote is already ${draft.status}`);
  if (!draft.buyer.email) {
    throw new FinanceError('MISSING_EMAIL', 422, 'The buyer has no email address (buyer.email) on this quote. A quote is sent by email, with the link the customer accepts it through.');
  }
  // The signing service asks more of an address than the draft does: asked here, before the number is given.
  try { checkedEmail(draft.buyer.email); } catch (e) { throw asFinanceError(e); }
  const content = quoteContent(draft);
  // An agent's send waits for the owner when the owner chose to approve each send (the invoice setting).
  if (!by.inPerson && (await readFinanceSettings(storage, ownerGhii)).sendWaitsForOwner) {
    assertShown('quote', content, { hash: b.content_hash });
    // The one store of waiting sends, invoices' and quotes' alike (services/finance/send-approval.ts).
    const request = sendRequestView(await fileSendRequest(deps, ownerGhii,
      { kind: 'quote', id: draft.id, buyerName: draft.buyer.name, totalGrossMinor: draft.totalGrossMinor, title: draft.title, content }, {}, by.principal), content);
    return {
      ...answerOf(draft),
      waiting_for_owner: {
        reason: 'The quote is not sent. Its owner approves each send: they have been told, and they send or decline it on the Profit & loss page, Quotes. Tell the person it waits for them there. The owner chose to approve each send their agents ask for, and can turn that off on the same page, under Invoices.',
        approve_at: '/v1/profile?tab=pnl#pnl-quotes', request,
      },
    };
  }
  // The owner approving a waiting send approves what was put up for approval, or what they were shown. The
  // send replaces the draft on the version that was compared here.
  const asked = by.inPerson ? (await listSendRequests(storage, ownerGhii, 'quote'))[id]?.content : undefined;
  assertShown('quote', content, { hash: b.content_hash, asked });
  const quote = await markQuoteSent(storage, draft);
  const pdf = await renderQuotePdf(quote);
  let link: Awaited<ReturnType<typeof acceptanceLink>>;
  try {
    link = await acceptanceLink(deps, quote, account, pdf);
  } catch (e) {
    // The quote has its number: the answer says its mail did not go, and mailQuote makes what is missing.
    // An account erased meanwhile has no quote to mail later, so its refusal is the answer.
    if (!(e instanceof DocsignError) || e.code === ACCOUNT_GONE) throw asFinanceError(e);
    return { quote, invoice: null, mail: { sent: false, to: draft.buyer.email, code: e.code, message: e.message } };
  }
  return mailAndNote(deps, link, account, pdf, by.principal);
}

/** Mail a sent quote again, with a new link: the earlier link stops working when the new mail has left. */
export async function mailQuote(deps: FinanceDeps, ownerGhii: string, id: string, principal: string): Promise<QuoteSendAnswer> {
  const { storage } = deps;
  const account = await sellerAccount(deps, ownerGhii);
  const quote = await applyExpiry(storage, await finishAcceptance(deps, await requireOwnQuote(storage, ownerGhii, id)));
  if (quote.status !== 'sent') {
    throw new FinanceError('NOT_SENT', 409, quote.status === 'draft' ? 'Send the quote first.' : `The quote is ${quote.status}; its link is not mailed again.`);
  }
  const pdf = await renderQuotePdf(quote);
  let link: Awaited<ReturnType<typeof acceptanceLink>>;
  try {
    link = await acceptanceLink(deps, quote, account, pdf);
  } catch (e) { throw asFinanceError(e); }
  return mailAndNote(deps, link, account, pdf, principal);
}

/** The owner declines a send that waits for them; the draft stays. True when there was one. */
export async function declineQuoteSend(deps: FinanceDeps, ownerGhii: string, id: string): Promise<boolean> {
  await requireOwnQuote(deps.storage, ownerGhii, id);
  return clearSendRequest(deps.storage, ownerGhii, 'quote', id);
}

/** The invoice draft of an accepted quote: made now, or the one that exists. */
export async function quoteToInvoice(deps: FinanceDeps, ownerGhii: string, id: string): Promise<{ quote: QuoteRecord; invoice: InvoiceRecord; created: boolean }> {
  return invoiceDraftFromQuote(deps.storage, ownerGhii, id);
}

/** The quote's PDF, for its owner. A draft renders as a preview. */
export async function quotePdf(deps: FinanceDeps, ownerGhii: string, id: string): Promise<{ pdf: Buffer; name: string }> {
  const q = await requireOwnQuote(deps.storage, ownerGhii, id);
  // The owner saves the file: its name says what it is (quoteSaveName), the same name the mail
  // attachment and the signing request carry.
  return { pdf: await renderQuotePdf(q), name: quoteSaveName(q) };
}

// ── Acceptance through the link ──────────────────────────────────────────────

/** The quote a signing request is about, when the link's holder may still accept it; else undefined. */
export async function quoteAcceptableByLink(deps: FinanceDeps, rec: Pick<DocSignRecord, 'id' | 'subject'>): Promise<QuoteRecord | undefined> {
  if (rec.subject?.kind !== 'quote') return undefined;
  const q = await deps.storage.getQuote(rec.subject.id);
  return q && q.signRequestId === rec.id && await quoteAcceptable(deps.storage, q) ? q : undefined;
}

/** The quote's PDF for the link's holder: the same bytes the acceptance is recorded against. */
export async function quotePdfByLink(deps: FinanceDeps, rec: Pick<DocSignRecord, 'id' | 'subject'>): Promise<{ pdf: Buffer; name: string } | null> {
  const q = await quoteAcceptableByLink(deps, rec);
  return q ? { pdf: await renderQuotePdf(q), name: quoteSaveName(q) } : null;
}

/** The owner's notification of an accepted quote, with the names the Profit & loss page has in each language. */
export const ACCEPTED_NOTICES: Record<'invoice_made' | 'no_invoice', NoticeText> = {
  invoice_made: {
    en: { title: '{buyer} accepted quote {number}: {title}', body: 'Accepted through the email link ({email}). An invoice draft of {sum} is ready: open Profit & loss, Invoices, to send it.' },
    fi: { title: '{buyer} hyväksyi tarjouksen {number}: {title}', body: 'Asiakas hyväksyi tarjouksen sähköpostin linkistä ({email}). Laskuluonnos on valmis, summa {sum}. Lähetä se Tuloslaskelma-sivun kohdassa Laskut.' },
    es: { title: '{buyer} aceptó la cotización {number}: {title}', body: 'La aceptó con el enlace del correo ({email}). El borrador de la factura por {sum} está listo: abre Pérdidas y ganancias, Facturas, para enviarlo.' },
  },
  no_invoice: {
    en: { title: '{buyer} accepted quote {number}: {title}', body: 'Accepted through the email link ({email}). Open Profit & loss, Quotes, to make the invoice.' },
    fi: { title: '{buyer} hyväksyi tarjouksen {number}: {title}', body: 'Asiakas hyväksyi tarjouksen sähköpostin linkistä ({email}). Tee lasku Tuloslaskelma-sivun kohdassa Tarjoukset.' },
    es: { title: '{buyer} aceptó la cotización {number}: {title}', body: 'La aceptó con el enlace del correo ({email}). Abre Pérdidas y ganancias, Cotizaciones, para hacer la factura.' },
  },
};

/**
 * After the signing service sealed the acceptance: the quote becomes accepted, an invoice draft is
 * made from it, and the owner is told. The acceptance is stored first; a failure to make the draft
 * or to tell the owner is logged, and the owner makes the draft from the accepted quote. A second call
 * for the same acceptance (a read that finishes it, finishAcceptance) changes nothing.
 */
export async function quoteAcceptedByLink(deps: FinanceDeps, rec: DocSignRecord, opened: Pick<OpenedLink, 'party' | 'email'>): Promise<{ quote: QuoteRecord; invoiceMade: boolean }> {
  const { storage } = deps;
  const signedAt = rec.signatures[opened.party]?.statement.signedAt ?? new Date().toISOString();
  const { quote, fresh } = await markQuoteAccepted(storage, rec.subject?.id ?? '', { method: 'link', email: opened.email, at: signedAt, requestId: rec.id });
  if (!fresh) return { quote, invoiceMade: !!quote.invoiceId };
  let invoiceMade = false;
  let accepted = quote;
  try {
    const made = await invoiceDraftFromQuote(storage, quote.ownerGhii, quote.id);
    accepted = made.quote;
    invoiceMade = true;
  } catch (e) {
    logger.warn(`[quotes] quote ${quote.id} was accepted, and its invoice draft was not made: ${e instanceof Error ? e.message : String(e)}`);
  }
  await sendLocalizedNotice(
    storage, quote.ownerGhii,
    { type: 'finance_quote_accepted', link: invoiceMade ? '/v1/profile?tab=pnl#pnl-invoices' : '/v1/profile?tab=pnl#pnl-quotes' },
    ACCEPTED_NOTICES[invoiceMade ? 'invoice_made' : 'no_invoice'],
    { buyer: quote.buyer.name, number: quote.quoteNumber ?? '', title: quote.title, email: opened.email, sum: euros(quote.totalGrossMinor) },
  );
  emitChange('finance', quote.ownerGhii);
  return { quote: accepted, invoiceMade };
}
