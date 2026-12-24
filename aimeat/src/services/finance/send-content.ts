/**
 * @file src/services/finance/send-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an approval of a send is about: the content of an invoice or a quote draft as a hash,
 *   and a hash of each part of it, so a refusal can name what changed.
 *
 *   A read answers the hash (`content_hash`), the send names it, and the draft is compared inside the
 *   transaction that sends it. A send the owner approves without a hash is compared with what the agent
 *   asked to send (send-approval.ts keeps that content beside the request). A draft that changed is not
 *   sent: the refusal names the parts, and the same send with the new hash goes out.
 *
 *   The computed VAT amounts are left out of the hash: they are computed again on the day of the send.
 * @structure DraftContent · invoiceContent · quoteContent · changedParts · assertShown
 * @usage assertShown('invoice', invoiceContent(draft), { hash: body.content_hash, asked: request?.content });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-4a7cf9aab4).
 */
import type { InvoiceLine, InvoiceParty, InvoiceRecord } from '../../models/finance-schemas.js';
import type { QuoteRecord } from '../../models/quote-schemas.js';
import { FinanceError } from './errors.js';
import { sameAsShown, shownContentHash } from './shown-content.js';

/** The parts of a draft a change is named by, and how a refusal says them. */
const PART_NAMES = {
  seller: 'the seller', bank: 'the bank account', buyer: 'the buyer', lines: 'the lines', terms: 'the payment terms',
  notes: 'the notes', books: 'the company whose books it is in', title: 'the title', validity: 'how long it is valid',
} as const;
export type ContentPart = keyof typeof PART_NAMES;

export interface DraftContent {
  hash: string;
  parts: Partial<Record<ContentPart, string>>;
  totalGrossMinor: number;
}

const bankOf = (p: InvoiceParty): unknown => ({ iban: p.iban ?? null, bic: p.bic ?? null });
const withoutBank = (p: InvoiceParty): unknown => {
  const rest: Partial<InvoiceParty> = { ...p };
  delete rest.iban;
  delete rest.bic;
  return rest;
};
const linesOf = (lines: InvoiceLine[]): unknown => lines.map((l) => ({
  description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, vatCodeId: l.vatCodeId,
}));

function contentOf(kind: string, parts: Partial<Record<ContentPart, unknown>>, totalGrossMinor: number): DraftContent {
  const hashes: Partial<Record<ContentPart, string>> = {};
  for (const [name, value] of Object.entries(parts)) hashes[name as ContentPart] = shownContentHash(`${kind}:${name}`, value ?? null);
  return { hash: shownContentHash(kind, hashes), parts: hashes, totalGrossMinor };
}

export function invoiceContent(inv: InvoiceRecord): DraftContent {
  return contentOf('invoice', {
    seller: withoutBank(inv.seller), bank: bankOf(inv.seller), buyer: inv.buyer, lines: linesOf(inv.lines),
    terms: { days: inv.paymentTermsDays, currency: inv.currency, credits: inv.creditsInvoiceId }, notes: inv.notes, books: inv.organismId,
  }, inv.totalGrossMinor);
}

export function quoteContent(q: QuoteRecord): DraftContent {
  return contentOf('quote', {
    seller: withoutBank(q.seller), bank: bankOf(q.seller), buyer: q.buyer, lines: linesOf(q.lines),
    terms: { days: q.paymentTermsDays, currency: q.currency }, notes: q.notes, books: q.organismId,
    title: q.title, validity: q.validDays,
  }, q.totalGrossMinor);
}

/** The parts of a draft that are not what they were. */
export function changedParts(before: DraftContent, now: DraftContent): ContentPart[] {
  return (Object.keys(PART_NAMES) as ContentPart[]).filter((p) => before.parts[p] !== now.parts[p]);
}

const euros = (minor: number): string => `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')} €`;

/**
 * Refuse a send of something else than what was shown: 409 INVOICE_CHANGED or QUOTE_CHANGED, naming what
 * changed when it is known. `hash` is what the caller was shown; `asked` is the content of the waiting
 * request, compared when the owner approves it without naming a hash.
 */
export function assertShown(kind: 'invoice' | 'quote', now: DraftContent, shown: { hash?: string; asked?: DraftContent }): void {
  const { hash, asked } = shown;
  if (hash !== undefined ? sameAsShown(now.hash, hash) : !asked || asked.hash === now.hash) return;
  const known = asked && (hash === undefined || asked.hash === hash) ? asked : undefined;
  const what = known ? changedParts(known, now).map((p) => PART_NAMES[p]).join(', ') : '';
  const sum = known && known.totalGrossMinor !== now.totalGrossMinor
    ? ` The sum was ${euros(known.totalGrossMinor)} and is now ${euros(now.totalGrossMinor)}.` : '';
  throw new FinanceError(kind === 'invoice' ? 'INVOICE_CHANGED' : 'QUOTE_CHANGED', 409,
    `The ${kind} was not sent: it changed after it was ${hash === undefined ? 'put up for approval' : 'shown'}${what ? ` (${what})` : ''}.${sum} Look at it as it is now, and send it with content_hash ${now.hash}.`);
}
