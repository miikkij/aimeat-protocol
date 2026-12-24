/**
 * @file src/services/finance/credit-notes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a credit note may take off its invoice, and what the buyer still owes after it.
 *
 *   The credit notes that were SENT for an invoice are what counts: a draft promises nothing. An invoice
 *   can be credited in parts, by the same seller to the same buyer, until nothing is left of it. The
 *   buyer owes what is left, so a reminder, a payment and "mark paid" all ask whatIsLeft().
 *
 *   MONEY IS EXPECTED FROM THE BUYER on an invoice and never on a credit note: moneyExpected() is the one
 *   answer the PDF, the mails and the overdue state share.
 * @structure moneyExpected · sentCreditNotes · creditedByInvoice · whatIsLeft · evenedToWhatIsLeft · assertCreditFits · originalNumberOf
 * @usage const left = await whatIsLeft(storage, invoice); if (left.grossMinor > 0) …
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-2d347a3473, C6).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvoiceParty, InvoiceRecord, VatBreakdownEntry } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';

/** Whether the buyer is asked to pay this document. A credit note gives money back, so it has no due date. */
export function moneyExpected(inv: Pick<InvoiceRecord, 'type'>): boolean {
  return inv.type !== 'credit_note';
}

const euros = (minor: number): string => `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')}`;

/** The credit notes of an invoice that the buyer has got: every one that is no draft. */
export async function sentCreditNotes(storage: Storage, invoice: Pick<InvoiceRecord, 'id' | 'ownerGhii'>): Promise<InvoiceRecord[]> {
  return storage.listInvoices({
    ownerGhii: invoice.ownerGhii, creditsInvoiceId: invoice.id, type: 'credit_note', status: ['sent', 'overdue', 'paid', 'credited'],
  });
}

/** The sum of the sent credit notes of each of the owner's invoices, by the invoice's id, in one read. */
export async function creditedByInvoice(storage: Storage, ownerGhii: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const note of await storage.listInvoices({ ownerGhii, type: 'credit_note', status: ['sent', 'overdue', 'paid', 'credited'] })) {
    if (note.creditsInvoiceId) out.set(note.creditsInvoiceId, (out.get(note.creditsInvoiceId) ?? 0) + note.totalGrossMinor);
  }
  return out;
}

export interface AmountLeft {
  grossMinor: number;
  vatBreakdown: VatBreakdownEntry[];
  creditNotes: InvoiceRecord[];
}

/** What is left of an invoice after its sent credit notes: the sum, and its VAT parts by code. */
export async function whatIsLeft(storage: Storage, invoice: InvoiceRecord): Promise<AmountLeft> {
  const creditNotes = await sentCreditNotes(storage, invoice);
  if (creditNotes.length === 0) return { grossMinor: invoice.totalGrossMinor, vatBreakdown: invoice.vatBreakdown, creditNotes };
  const parts = new Map(invoice.vatBreakdown.map((v) => [v.vatCodeId, { ...v }]));
  let grossMinor = invoice.totalGrossMinor;
  for (const note of creditNotes) {
    grossMinor -= note.totalGrossMinor;
    for (const v of note.vatBreakdown) {
      const part = parts.get(v.vatCodeId) ?? { vatCodeId: v.vatCodeId, vatRateBp: v.vatRateBp, netMinor: 0, vatMinor: 0 };
      part.netMinor -= v.netMinor;
      part.vatMinor -= v.vatMinor;
      parts.set(v.vatCodeId, part);
    }
  }
  return { grossMinor, vatBreakdown: [...parts.values()].filter((v) => v.netMinor !== 0 || v.vatMinor !== 0), creditNotes };
}

/** Put a difference of cents on the lines, largest first: more goes on the first one, less is taken from each one down to 0. */
function spread(lines: InvoiceRecord['lines'], field: 'netMinor' | 'vatMinor', diff: number): void {
  if (diff > 0 && lines[0]) lines[0][field] += diff;
  for (const l of lines) {
    if (diff >= 0) return;
    const taken = Math.min(l[field], -diff);
    l[field] -= taken;
    diff += taken;
  }
}

type Amounts =Pick<InvoiceRecord, 'lines' | 'totalNetMinor' | 'totalVatMinor' | 'totalGrossMinor' | 'vatBreakdown'>;

/**
 * The amounts of a credit note, evened to what its invoice has left. Net and VAT are rounded line by line,
 * so an invoice credited one item, or half an hour, at a time adds up to a cent more or less than it had.
 * Whether a note is the last one of a VAT code is asked from quantity times price before any rounding, over
 * the invoice, its `earlier` credit notes and this one. When nothing remains, the note takes exactly the net
 * and the VAT that are left. When something remains and the rounded sum reaches what is left or is over it, it
 * takes what is left. Any other note is what its writer wrote, and no note takes more VAT than is left. The difference
 * goes on the lines of the code, largest first, and no line goes below 0. The lines of a code the earlier notes used up are 0.
 */
export function evenedToWhatIsLeft(note: Amounts, left: VatBreakdownEntry[], original: Pick<InvoiceRecord, 'lines'>, earlier: Pick<InvoiceRecord, 'lines'>[]): Amounts {
  const exact = (d: Pick<InvoiceRecord, 'lines'>, vatCodeId: string): number =>
    d.lines.filter((l) => l.vatCodeId === vatCodeId).reduce((sum, l) => sum + l.quantityMilli * l.unitPriceMinor, 0);
  const lines = note.lines.map((l) => ({ ...l }));
  const vatBreakdown = note.vatBreakdown.map((entry) => {
    const part = left.find((v) => v.vatCodeId === entry.vatCodeId);
    const ofCode = lines.filter((l) => l.vatCodeId === entry.vatCodeId).sort((a, b) => b.netMinor - a.netMinor);
    if (!ofCode[0]) return entry;
    const remains = [...earlier, note].reduce((sum, d) => sum - exact(d, entry.vatCodeId), exact(original, entry.vatCodeId));
    if (!part || part.netMinor <= 0) {
      // The rounding of the earlier notes used the code up. What the note returns of it is on the invoice, and is 0.
      if (remains < 0) return entry;
      const vatMinor = Math.max(0, part?.vatMinor ?? 0);
      ofCode.forEach((l, i) => Object.assign(l, { netMinor: 0, vatMinor: i ? 0 : vatMinor, grossMinor: i ? 0 : vatMinor }));
      return { ...entry, netMinor: 0, vatMinor };
    }
    if (entry.netMinor > part.netMinor && remains < 0) return entry;
    const last = entry.netMinor >= part.netMinor || remains === 0;
    const netMinor = last ? part.netMinor : entry.netMinor;
    const vatMinor = last ? part.vatMinor : Math.min(entry.vatMinor, Math.max(0, part.vatMinor));
    spread(ofCode, 'netMinor', netMinor - entry.netMinor);
    spread(ofCode, 'vatMinor', vatMinor - entry.vatMinor);
    for (const l of ofCode) l.grossMinor = l.netMinor + l.vatMinor;
    return { ...entry, netMinor, vatMinor };
  });
  const sum = (of: (v: VatBreakdownEntry) => number): number => vatBreakdown.reduce((total, v) => total + of(v), 0);
  const [totalNetMinor, totalVatMinor] = [sum((v) => v.netMinor), sum((v) => v.vatMinor)];
  // Nothing at all is left for this note: it stays as written, and the send refuses it with what is left.
  if (totalNetMinor + totalVatMinor === 0) return note;
  return { lines, vatBreakdown, totalNetMinor, totalVatMinor, totalGrossMinor: totalNetMinor + totalVatMinor };
}

const sameParty = (a: InvoiceParty, b: InvoiceParty): boolean => {
  const fold = (v: string | undefined): string => (v ?? '').trim().toLowerCase();
  return fold(a.name) === fold(b.name) && fold(a.businessId) === fold(b.businessId);
};

/**
 * Refuse a credit note that is not of its invoice, or takes more off it than is left. Asked at the send,
 * with the invoice held (storage.lockInvoice), so of two notes sent together the second sees the first.
 * Answers what is left after the note.
 */
export async function assertCreditFits(storage: Storage, note: InvoiceRecord, original: InvoiceRecord | undefined): Promise<number> {
  if (!original || original.ownerGhii !== note.ownerGhii || original.type !== 'invoice') {
    throw new FinanceError('INVALID_CREDIT_NOTE', 422, 'The invoice this credit note is for was not found.');
  }
  if (original.status === 'draft' || original.status === 'cancelled') {
    throw new FinanceError('INVALID_CREDIT_NOTE', 422, 'The invoice this credit note is for was never sent, so there is nothing to credit.');
  }
  if (!sameParty(note.seller, original.seller) || !sameParty(note.buyer, original.buyer) || note.currency !== original.currency) {
    throw new FinanceError('CREDIT_NOTE_PARTIES', 422,
      `A credit note has the seller, the buyer and the currency of its invoice (${original.invoiceNumber}: ${original.seller.name} to ${original.buyer.name}). Change them back, or make an invoice of its own.`);
  }
  const { grossMinor, vatBreakdown } = await whatIsLeft(storage, original);
  if (note.totalGrossMinor > grossMinor) {
    throw new FinanceError('CREDIT_TOO_LARGE', 409,
      `The credit note is ${euros(note.totalGrossMinor)} ${note.currency}, and ${euros(Math.max(0, grossMinor))} ${note.currency} is left of the invoice ${original.invoiceNumber} (${euros(original.totalGrossMinor)}) after its earlier credit notes. Make it at most that.`);
  }
  // A correction follows its sale at the sale's rate, so what is left is asked for each VAT code too.
  for (const v of note.vatBreakdown) {
    const net = Math.max(0, vatBreakdown.find((p) => p.vatCodeId === v.vatCodeId)?.netMinor ?? 0);
    if (v.netMinor > net) {
      throw new FinanceError('CREDIT_TOO_LARGE', 409,
        `The credit note takes ${euros(v.netMinor)} ${note.currency} without VAT at ${euros(v.vatRateBp)} %, and ${euros(net)} ${note.currency} at that rate is left of the invoice ${original.invoiceNumber} after its earlier credit notes. Make it at most that.`);
    }
  }
  return grossMinor - note.totalGrossMinor;
}

/** The number of the invoice a credit note is for, which its PDF, mail and e-invoice name; null for an invoice. */
export async function originalNumberOf(storage: Storage, inv: Pick<InvoiceRecord, 'type' | 'creditsInvoiceId'>): Promise<string | null> {
  if (inv.type !== 'credit_note' || !inv.creditsInvoiceId) return null;
  return (await storage.getInvoice(inv.creditsInvoiceId))?.invoiceNumber ?? null;
}
