/**
 * @file src/services/finance/invoice-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invoice lifecycle: draft → sent → paid/overdue, credit notes, and the
 *   voucher that a payment books. Routes stay thin; every legality rule lives here.
 *
 *   Rules encoded:
 *   - Only drafts are editable or deletable. numberSeq/reference/dates are assigned on
 *     the draft→sent transition (atomic counter → gapless sequence; a deleted draft
 *     never consumes a number).
 *   - VAT rates are snapshotted per line at SEND time from the code valid on the invoice
 *     date (maksuperusteinen bookkeeping still reports by the invoice's rate snapshot).
 *   - A sent invoice is immutable; corrections are credit notes (type 'credit_note',
 *     INV02 in Finvoice) which flip the original to 'credited' when sent.
 *   - Marking paid books an income voucher automatically (source 'invoice'), inside the
 *     fiscal year of the payment date; a locked year rejects it.
 *   - 'overdue' is a lazy transition applied on read, same discipline as checkout
 *     session expiry.
 *
 *   - Every state change names the state it expects and runs in one transaction with the invoice held:
 *     a paid invoice stays paid, a number is used once and a payment is booked once.
 *
 * @structure computeTotals · draft CRUD · send · markPaid · settleReportedPayment · credit notes · lazy
 *   overdue (the fiscal year a date falls in is resolved in fiscal-years.ts, a document's number series in
 *   company-scope.ts, what is left of a credited invoice in credit-notes.ts)
 * @usage const svc = financeInvoiceService(storage); await svc.send(ownerGhii, id, ...);
 * @version-history
 *   2026-12-24 — A document of a seller in Finland is dated on Finnish time when the owner has set no time
 *     zone: businessDay() gets the seller (business-day.ts; Jouni, 2026-12-24).
 *   2026-12-23 — computeLines takes the seller: one outside the VAT register gets no line with a VAT rate, and a
 *     send reads the company's VAT status again (seller-vat-status.ts).
 *   2026-12-23 — The fiscal year and the payment's voucher go into the books of the company the
 *     invoice was made as (company-scope.ts booksOfInvoice), also when it has no organism.
 *   2026-12-22 — applyOverdue changes a sent invoice only (security review portion 37, F-cb5c614375).
 *   2026-12-23 — Conditional state changes in one transaction; own number series for the owner's invoices
 *     and one that follows the company; a credit note takes at most what is left, keeps the rate of its
 *     sale, and is never overdue; settleReportedPayment; the owner's day (security review portion 44:
 *     F-5d6cd05e3c, F-d3ad97413a, F-2d347a3473, F-0d5144f239, C4, C6, C7, C10).
 *   2026-12-05 — assertParty, assertLines, computeLines, todayIso and addDays are exported: a quote
 *     (services/quotes/quote-service.ts) checks and computes its lines as an invoice does.
 *   2026-12-05 — updateDraft keeps the draft's books when organismId is absent and moves it when one is
 *     given, null included: a draft changed to another company goes to that company's books.
 *   2026-11-13 — fiscalYearForDate moved unchanged to fiscal-years.ts, which both this file and
 *     vouchers.ts import; that ends the import cycle between the two (structure programme 2026-11, unit 4).
 *   v1.1.0 — 2026-08-23 — A fiscal year belongs to ONE set of books, and the invoice number a
 *     company shows is its own (TARGET-072). fiscalYearForDate took organismId and used it only
 *     when creating a year, so a second company's booking found the first company's year for the
 *     same dates and inherited its lock. And the displayed number now comes from a per-company
 *     counter while numberSeq and the payment reference stay owner-level: the law wants gapless
 *     numbering per kirjanpitovelvollinen, and the reference is what the payment webhook matches
 *     on, so restarting it per company would mark the wrong customer paid. Voucher numbering was
 *     already keyed per fiscal year and becomes per-company for free.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type {
  InvoiceRecord, InvoiceLine, InvoiceParty, InvoiceStatus, VatBreakdownEntry,
} from '../../models/finance-schemas.js';
import { addDays, businessDay, utcToday } from './business-day.js';
import { booksOfInvoice, numberSeriesOf } from './company-scope.js';
import { assertCreditFits, evenedToWhatIsLeft, moneyExpected, sentCreditNotes, whatIsLeft } from './credit-notes.js';
import { FinanceError } from './errors.js';
import { ensureVatCodesSeeded, requireVatCode } from './vat-codes.js';
import { finnishReference, rfReference } from './internal/reference-number.js';
import { bookVoucher } from './vouchers.js';
import { fiscalYearForDate } from './fiscal-years.js';
import { assertLinesFitSeller } from './seller-vat.js';
import { sellerAtEdit, sellerAtSend } from './seller-vat-status.js';

/** Line input from the API: amounts are computed here, never trusted from the caller. */
export interface LineInput {
  description: string;
  quantityMilli: number;
  unit: string;
  unitPriceMinor: number;
  vatCodeId: string;
}

export interface DraftInput {
  organismId?: string | null;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  lines: LineInput[];
  currency?: string;
  paymentTermsDays?: number;
  notes?: string | null;
  /** The lines are the draft's own, unchanged by this edit. */
  linesKept?: boolean;
}

export function assertParty(party: InvoiceParty, which: 'seller' | 'buyer'): void {
  if (!party || typeof party.name !== 'string' || party.name.trim().length < 2) {
    throw new FinanceError('INVALID_PARTY', 400, `${which}.name is required (min 2 chars)`);
  }
}

export function assertLines(lines: LineInput[]): void {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new FinanceError('INVALID_LINES', 400, 'At least one invoice line is required');
  }
  for (const l of lines) {
    if (!l.description || typeof l.description !== 'string') throw new FinanceError('INVALID_LINES', 400, 'Line description is required');
    if (!Number.isInteger(l.quantityMilli) || l.quantityMilli <= 0) throw new FinanceError('INVALID_LINES', 400, 'quantityMilli must be a positive integer (thousandths)');
    if (!Number.isInteger(l.unitPriceMinor) || l.unitPriceMinor < 0) throw new FinanceError('INVALID_LINES', 400, 'unitPriceMinor must be a non-negative integer (cents)');
    if (!l.vatCodeId || typeof l.vatCodeId !== 'string') throw new FinanceError('INVALID_LINES', 400, 'Line vatCodeId is required');
    if (typeof l.unit !== 'string' || l.unit.length === 0 || l.unit.length > 10) throw new FinanceError('INVALID_LINES', 400, 'Line unit is required (max 10 chars)');
  }
}

/**
 * Computes line amounts + totals with the VAT rates valid on rateDate. Half-up rounding per line.
 * A seller outside the VAT register is refused a line with a rate above zero.
 */
export async function computeLines(storage: Storage, lines: LineInput[], rateDate: string, seller: Pick<InvoiceParty, 'vatStatus'>): Promise<{
  lines: InvoiceLine[]; totalNetMinor: number; totalVatMinor: number; totalGrossMinor: number; vatBreakdown: VatBreakdownEntry[];
}> {
  const out: InvoiceLine[] = [];
  const byCode = new Map<string, VatBreakdownEntry>();
  for (const l of lines) {
    const code = await requireVatCode(storage, l.vatCodeId, rateDate);
    const netMinor = Math.round((l.quantityMilli * l.unitPriceMinor) / 1000);
    const vatMinor = Math.round((netMinor * code.rateBp) / 10000);
    out.push({
      description: l.description, quantityMilli: l.quantityMilli, unit: l.unit,
      unitPriceMinor: l.unitPriceMinor, vatCodeId: code.id, vatRateBp: code.rateBp,
      netMinor, vatMinor, grossMinor: netMinor + vatMinor,
    });
    const entry = byCode.get(code.id) ?? { vatCodeId: code.id, vatRateBp: code.rateBp, netMinor: 0, vatMinor: 0 };
    entry.netMinor += netMinor;
    entry.vatMinor += vatMinor;
    byCode.set(code.id, entry);
  }
  assertLinesFitSeller(seller, out);
  const totalNetMinor = out.reduce((s, l) => s + l.netMinor, 0);
  const totalVatMinor = out.reduce((s, l) => s + l.vatMinor, 0);
  return { lines: out, totalNetMinor, totalVatMinor, totalGrossMinor: totalNetMinor + totalVatMinor, vatBreakdown: [...byCode.values()] };
}

/** Today in UTC. The day a document is dated is businessDay() (business-day.ts). */
export const todayIso = utcToday;
export { addDays };

const NOT_DRAFT_TEXT = 'Only a draft invoice can be edited; make corrections with a credit note';

/**
 * The day whose VAT rates a draft is computed with: today, and for a credit note the day of the invoice
 * it corrects, because it corrects that sale at the rate the sale had (arvonlisäverolaki 1501/1993, 78 §).
 */
async function rateDayOf(storage: Storage, inv: Pick<InvoiceRecord, 'type' | 'creditsInvoiceId' | 'ownerGhii'>, today: string): Promise<string> {
  if (inv.type !== 'credit_note' || !inv.creditsInvoiceId) return today;
  return (await storage.getInvoice(inv.creditsInvoiceId))?.invoiceDate ?? today;
}

const withoutAmounts = (lines: InvoiceLine[]): LineInput[] => lines.map((l) => ({
  description: l.description, quantityMilli: l.quantityMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, vatCodeId: l.vatCodeId,
}));

/** Fetches an invoice and asserts ownership; absent and not-yours answer identically (404). */
export async function requireOwnInvoice(storage: Storage, ownerGhii: string, id: string): Promise<InvoiceRecord> {
  const inv = await storage.getInvoice(id);
  if (!inv || inv.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Invoice not found');
  return inv;
}

/** Creates an invoice draft (type 'invoice'). Amounts are computed, never taken from the caller. */
export async function createDraft(storage: Storage, ownerGhii: string, input: DraftInput): Promise<InvoiceRecord> {
  assertParty(input.seller, 'seller');
  assertParty(input.buyer, 'buyer');
  assertLines(input.lines);
  const currency = input.currency ?? 'EUR';
  if (currency !== 'EUR') throw new FinanceError('UNSUPPORTED_CURRENCY', 422, 'Only EUR invoices are supported in v1');
  const paymentTermsDays = input.paymentTermsDays ?? 14;
  if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > 120) {
    throw new FinanceError('INVALID_PAYMENT_TERMS', 400, 'paymentTermsDays must be an integer 0-120');
  }
  const computed = await computeLines(storage, input.lines, await businessDay(storage, ownerGhii, { seller: input.seller }), input.seller);
  const now = new Date().toISOString();
  const record: InvoiceRecord = {
    id: randomUUID(), ownerGhii, organismId: input.organismId ?? null,
    type: 'invoice', creditsInvoiceId: null, status: 'draft',
    numberSeq: null, invoiceNumber: null,
    seller: input.seller, buyer: input.buyer,
    lines: computed.lines, currency,
    totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
    totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
    referenceNumber: null, paymentTermsDays,
    invoiceDate: null, dueDate: null, deliveryMethod: null, sentAt: null,
    deliveryStatus: null, operatorMessageId: null, finvoiceXmlKey: null,
    paidAt: null, paidTrackingCode: null, externalRef: null,
    fiscalYearId: null, notes: input.notes ?? null,
    createdAt: now, updatedAt: now,
  };
  await storage.createInvoice(record);
  return record;
}

/** Updates a draft in place. A non-draft invoice is immutable → 409. */
export async function updateDraft(storage: Storage, ownerGhii: string, id: string, input: DraftInput): Promise<InvoiceRecord> {
  const inv = await requireOwnInvoice(storage, ownerGhii, id);
  if (inv.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, NOT_DRAFT_TEXT);
  assertParty(input.seller, 'seller');
  assertParty(input.buyer, 'buyer');
  assertLines(input.lines);
  // A credit note keeps the VAT status of the invoice it mirrors, as at its send.
  const seller = inv.type === 'credit_note'
    ? { ...input.seller, vatStatus: inv.seller.vatStatus }
    : await sellerAtEdit(storage, ownerGhii, inv.seller, input.seller, input.linesKept === true, input.organismId !== undefined ? input.organismId : inv.organismId);
  const computed = await computeLines(storage, input.lines, await rateDayOf(storage, inv, await businessDay(storage, ownerGhii, { seller })), seller);
  const updated: InvoiceRecord = {
    ...inv,
    // Absent keeps the books the draft is in; a value, null included, moves it (null: the owner's own books).
    organismId: input.organismId !== undefined ? input.organismId : inv.organismId,
    seller, buyer: input.buyer,
    lines: computed.lines,
    totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
    totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
    paymentTermsDays: input.paymentTermsDays ?? inv.paymentTermsDays,
    notes: input.notes !== undefined ? input.notes : inv.notes,
    updatedAt: new Date().toISOString(),
  };
  // Sent between the read and this write: the buyer has it, and it stays as they got it.
  if (!(await storage.updateInvoiceDraft(updated))) throw new FinanceError('NOT_DRAFT', 409, NOT_DRAFT_TEXT);
  return updated;
}

/** Deletes a draft. A non-draft invoice is part of the audit trail → 409. */
export async function deleteDraft(storage: Storage, ownerGhii: string, id: string): Promise<void> {
  const inv = await requireOwnInvoice(storage, ownerGhii, id);
  if (inv.status !== 'draft' || !(await storage.deleteInvoice(id))) {
    throw new FinanceError('NOT_DRAFT', 409, 'Only a draft invoice can be deleted');
  }
}

/**
 * The draft→sent transition: recomputes amounts with rates valid on the invoice date,
 * claims the gapless number, derives the display number + payment reference, resolves
 * the fiscal year (locked → 409), and stamps the send. The caller performs the actual
 * delivery (Finvoice operator / email / manual) and passes which method was used.
 *
 * ONE TRANSACTION WITH THE INVOICE HELD. Of two sends of one draft the second finds it sent, an edit or a
 * delete waits, and a send that is refused leaves no number behind. `check` reads the held draft and
 * throws to refuse it: an approval compares what the owner was shown with what is about to go.
 */
export async function send(
  storage: Storage, ownerGhii: string, id: string, deliveryMethod: 'finvoice' | 'email' | 'manual', referenceStyle: 'fi' | 'rf' = 'fi',
  check?: (draft: InvoiceRecord) => void,
): Promise<InvoiceRecord> {
  const asked = await requireOwnInvoice(storage, ownerGhii, id);
  const invoiceDate = await businessDay(storage, ownerGhii, { seller: asked.seller });
  // Seeded before the transaction: its result is kept for the process, and a refused send is undone.
  await ensureVatCodesSeeded(storage);
  return storage.transaction(async () => {
    // The invoice of a credit note is held first, as its own payment does, so the two never wait for each other.
    const original = asked.type === 'credit_note' && asked.creditsInvoiceId ? await storage.lockInvoice(asked.creditsInvoiceId) : undefined;
    const inv = await storage.lockInvoice(id);
    if (!inv) throw new FinanceError('NOT_FOUND', 404, 'Invoice not found');
    if (inv.status !== 'draft') throw new FinanceError('NOT_DRAFT', 409, `Invoice is already ${inv.status}`);
    if (inv.type === 'credit_note' && !inv.creditsInvoiceId) {
      throw new FinanceError('INVALID_CREDIT_NOTE', 422, 'A credit note must reference the invoice it credits');
    }
    check?.(inv);
    return issue(storage, inv, original, { invoiceDate, deliveryMethod, referenceStyle });
  });
}

/** The send itself, with the draft and the invoice it credits held. */
async function issue(
  storage: Storage, draft: InvoiceRecord, original: InvoiceRecord | undefined,
  how: { invoiceDate: string; deliveryMethod: string; referenceStyle: 'fi' | 'rf' },
): Promise<InvoiceRecord> {
  const { invoiceDate, deliveryMethod, referenceStyle } = how;
  const { ownerGhii, id } = draft;
  // A credit note stays in the books of its invoice, and takes its number there.
  const series = original
    ? await numberSeriesOf(storage, ownerGhii, { organismId: original.organismId, seller: draft.seller, creditsInvoiceId: original.id }, original.organismId)
    : await numberSeriesOf(storage, ownerGhii, draft);
  // A credit note mirrors the invoice it credits, so it keeps that invoice's seller as it was.
  const seller = draft.type === 'credit_note' ? draft.seller : await sellerAtSend(storage, ownerGhii, draft.seller, draft.organismId);
  // Re-snapshot rates on the legally operative date.
  const atRates = await computeLines(storage, withoutAmounts(draft.lines), await rateDayOf(storage, draft, invoiceDate), seller);
  const left = original && await whatIsLeft(storage, original);
  const computed = original && left ? evenedToWhatIsLeft(atRates, left.vatBreakdown, original, left.creditNotes) : atRates;
  const inv: InvoiceRecord = {
    ...draft,
    seller,
    organismId: original ? original.organismId : series.organismId,
    lines: computed.lines,
    totalNetMinor: computed.totalNetMinor, totalVatMinor: computed.totalVatMinor,
    totalGrossMinor: computed.totalGrossMinor, vatBreakdown: computed.vatBreakdown,
    updatedAt: new Date().toISOString(),
  };
  const leftAfter = inv.type === 'credit_note' ? await assertCreditFits(storage, inv, original) : null;
  const fiscalYear = await fiscalYearForDate(storage, ownerGhii, invoiceDate, await booksOfInvoice(storage, ownerGhii, inv));
  if (fiscalYear.locked) throw new FinanceError('FISCAL_YEAR_LOCKED', 409, `Fiscal year ${fiscalYear.label} is locked`);
  await storage.updateInvoiceDraft(inv);

  // TWO NUMBERS, AND THEY ANSWER DIFFERENT QUESTIONS.
  //
  // `numberSeq` stays OWNER-level and never restarts. The payment reference is derived from it and
  // nothing else, and findInvoiceByReference is how the payment webhook decides which invoice was
  // just paid — so two companies whose numbering both restarted at 1 would mint the same viite and
  // the wrong customer would be marked paid. It also carries the unique index
  // (ownerGhii, numberSeq), which a restart would collide on.
  //
  // `invoiceNumber` is what the law is actually about: gapless numbering per kirjanpitovelvollinen,
  // which is the COMPANY, and the owner for the invoices they send as themselves. So the displayed
  // number comes from a counter of its own for each (company-scope.ts numberSeriesOf). The counter
  // table is keyed (ownerGhii, kind) and kind is free text, so this needs no column and no
  // migration, and it is atomic by the same INSERT ... ON CONFLICT statement as every other counter.
  // EACH SERIES STARTS AT 1, and two companies both having an invoice number 1 is correct rather
  // than a collision: they are different accounting entities, and the invoice carries the seller's
  // business id. Uniqueness is required WITHIN a series. The counter never answers a number the
  // series has shown already: a company that gets an organism, or invoiced before its series had a
  // counter, goes on from its last number.
  const numberSeq = await storage.nextFinanceCounter(ownerGhii, 'invoice');
  const displaySeq = await storage.nextFinanceCounter(
    ownerGhii, `invoice:${series.key}`, await storage.highestInvoiceNumber(ownerGhii, series.books));
  const invoiceNumber = `${invoiceDate.slice(0, 4)}-${displaySeq}`;
  // Base '1' + zero-padded seq keeps the viite free of leading zeros and unique per seller.
  const base = `1${String(numberSeq).padStart(6, '0')}`;
  const referenceNumber = referenceStyle === 'rf' ? rfReference(base) : finnishReference(base);
  const dueDate = addDays(invoiceDate, inv.paymentTermsDays);
  const won = await storage.setInvoiceStatus(id, 'sent', {
    numberSeq, invoiceNumber, referenceNumber, invoiceDate, dueDate,
    deliveryMethod, sentAt: new Date().toISOString(), deliveryStatus: 'pending',
    fiscalYearId: fiscalYear.id,
  }, ['draft']);
  if (!won) throw new FinanceError('NOT_DRAFT', 409, 'The invoice was sent meanwhile');

  // An invoice credited in full stops being collectible; one credited in part is collected for the rest.
  if (original && leftAfter === 0) {
    await storage.setInvoiceStatus(original.id, 'credited', {}, ['sent', 'overdue', 'paid']);
  }

  const sent = await storage.getInvoice(id);
  if (!sent) throw new FinanceError('NOT_FOUND', 404, 'Invoice disappeared during send');
  return sent;
}

export interface PaidOptions { paidAt?: string; trackingCode?: string; externalRef?: string }

/**
 * Marks a sent/overdue invoice paid and books the income voucher (source 'invoice') in one transaction
 * with the invoice held, so a payment is booked once. Idempotent on repeat calls: an already-paid invoice
 * returns as-is without a second voucher.
 *
 * What is booked is what the buyer owed: the sum less the credit notes they got before they paid, which
 * are settled with it. A credit note is marked paid when its money went back, and that needs money that
 * came in: the credit note of an invoice nobody paid has nothing to return, and books nothing.
 */
export async function markPaid(storage: Storage, ownerGhii: string, id: string, opts?: PaidOptions): Promise<InvoiceRecord> {
  const { seller } = await requireOwnInvoice(storage, ownerGhii, id);
  const paidAt = opts?.paidAt ?? new Date().toISOString();
  const date = await businessDay(storage, ownerGhii, { seller, instant: paidAt });
  return storage.transaction(async () => {
    const inv = await storage.lockInvoice(id);
    if (!inv) throw new FinanceError('NOT_FOUND', 404, 'Invoice not found');
    if (inv.status === 'paid') return inv;
    if (inv.status !== 'sent' && inv.status !== 'overdue') {
      throw new FinanceError('NOT_PAYABLE', 409, `A ${inv.status} invoice cannot be marked paid`);
    }
    const credit = inv.type === 'credit_note';
    if (credit) await assertMoneyCameIn(storage, inv);
    const left = credit ? { grossMinor: inv.totalGrossMinor, vatBreakdown: inv.vatBreakdown, creditNotes: [] } : await whatIsLeft(storage, inv);
    await bookVoucher(storage, ownerGhii, {
      ...await booksOfInvoice(storage, ownerGhii, inv),
      date,
      description: `${credit ? 'Credit note' : 'Invoice'} ${inv.invoiceNumber} — ${inv.buyer.name}`,
      direction: credit ? 'expense' : 'income',
      source: 'invoice',
      amountMinor: left.grossMinor,
      currency: inv.currency,
      vatBreakdown: left.vatBreakdown,
      counterparty: inv.buyer.name,
      invoiceId: inv.id,
      trackingCode: opts?.trackingCode ?? null,
      externalRef: opts?.externalRef ?? null,
    });
    await storage.setInvoiceStatus(id, 'paid', {
      paidAt,
      ...(opts?.trackingCode ? { paidTrackingCode: opts.trackingCode } : {}),
      ...(opts?.externalRef ? { externalRef: opts.externalRef } : {}),
    }, ['sent', 'overdue']);
    // The buyer took these off what they paid, so no money goes back for them any more.
    for (const note of left.creditNotes) await storage.setInvoiceStatus(note.id, 'paid', { paidAt }, ['sent', 'overdue']);
    const paid = await storage.getInvoice(id);
    if (!paid) throw new FinanceError('NOT_FOUND', 404, 'Invoice disappeared during payment');
    return paid;
  });
}

async function assertMoneyCameIn(storage: Storage, note: InvoiceRecord): Promise<void> {
  const original = note.creditsInvoiceId ? await storage.getInvoice(note.creditsInvoiceId) : undefined;
  if (original?.paidAt) return;
  throw new FinanceError('NOT_PAYABLE', 409,
    `The invoice ${original?.invoiceNumber ?? 'of this credit note'} was never paid, so there is no money to return for this credit note and nothing to book. The credit note has already ended that part of the invoice.`);
}

/** What a payment that names an invoice did to it (settleReportedPayment). */
export type ReportedPayment =
  | { kind: 'paid' | 'linked' | 'seen' | 'second' | 'other_sum'; invoice: InvoiceRecord }
  | { kind: 'none' };

/**
 * A payment the provider reports with an invoice's reference. ONE PAYMENT, ONE INCOME:
 * - an open invoice of the same sum is paid with it ('paid'), booked on the day of the payment;
 * - an open invoice of another sum stays open ('other_sum'), and the caller books the money;
 * - an invoice marked paid by hand, with the same sum and no payment named, was paid by this one: its id
 *   is written on the invoice and nothing more is booked ('linked');
 * - this payment again changes nothing ('seen');
 * - another payment for a paid invoice is money of its own ('second'), which the caller books.
 */
export async function settleReportedPayment(
  storage: Storage, ownerGhii: string, reference: string,
  p: { payment: string | null; eventId: string; amountMinor: number; currency: string; paidAt: string },
): Promise<ReportedPayment> {
  const named = await storage.findInvoiceByReference(ownerGhii, reference);
  if (!named || named.type === 'credit_note') return { kind: 'none' };
  await ensureVatCodesSeeded(storage);
  return storage.transaction(async (): Promise<ReportedPayment> => {
    const inv = await storage.lockInvoice(named.id);
    if (!inv) return { kind: 'none' };
    // A paid invoice was paid with its sum less the notes settled with it; a note sent later is not one.
    const owed = inv.paidAt
      ? inv.totalGrossMinor - (await sentCreditNotes(storage, inv)).filter((n) => n.paidAt === inv.paidAt).reduce((s, n) => s + n.totalGrossMinor, 0)
      : (await whatIsLeft(storage, inv)).grossMinor;
    const sameSum = inv.currency.toUpperCase() === p.currency.toUpperCase() && owed === p.amountMinor;
    if (inv.status === 'sent' || inv.status === 'overdue') {
      if (!sameSum) return { kind: 'other_sum', invoice: inv };
      return { kind: 'paid', invoice: await markPaid(storage, ownerGhii, inv.id, { paidAt: p.paidAt, trackingCode: p.payment ?? undefined, externalRef: p.eventId }) };
    }
    // Credited, but paid before that, is the same question as paid.
    if (!inv.paidAt) return { kind: 'none' };
    if ((p.payment && inv.paidTrackingCode === p.payment) || inv.externalRef === p.eventId) return { kind: 'seen', invoice: inv };
    if (inv.status === 'paid' && !inv.paidTrackingCode && sameSum && p.payment) {
      await storage.setInvoiceStatus(inv.id, 'paid', { paidTrackingCode: p.payment, ...(inv.externalRef ? {} : { externalRef: p.eventId }) }, ['paid']);
      return { kind: 'linked', invoice: { ...inv, paidTrackingCode: p.payment } };
    }
    return { kind: 'second', invoice: inv };
  });
}

/** Creates a credit-note DRAFT mirroring the original's lines; sending it credits the original. */
export async function createCreditNote(storage: Storage, ownerGhii: string, originalId: string): Promise<InvoiceRecord> {
  const original = await requireOwnInvoice(storage, ownerGhii, originalId);
  if (original.status === 'draft') throw new FinanceError('NOT_SENT', 409, 'A draft needs no credit note — edit or delete it');
  if (original.status === 'credited') throw new FinanceError('ALREADY_CREDITED', 409, 'Invoice is already credited');
  if (original.type === 'credit_note') throw new FinanceError('INVALID_CREDIT_NOTE', 422, 'A credit note cannot credit another credit note');
  if ((await whatIsLeft(storage, original)).grossMinor <= 0) {
    throw new FinanceError('ALREADY_CREDITED', 409, 'The credit notes of this invoice already cover its whole sum');
  }
  const now = new Date().toISOString();
  const record: InvoiceRecord = {
    ...original,
    id: randomUUID(),
    type: 'credit_note', creditsInvoiceId: original.id, status: 'draft',
    numberSeq: null, invoiceNumber: null, referenceNumber: null,
    invoiceDate: null, dueDate: null, deliveryMethod: null, sentAt: null,
    deliveryStatus: null, operatorMessageId: null, finvoiceXmlKey: null,
    paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null,
    notes: `Credit note for invoice ${original.invoiceNumber}`,
    createdAt: now, updatedAt: now,
  };
  await storage.createInvoice(record);
  return record;
}

/**
 * The buyer got this invoice by mail. An invoice the e-invoice operator has keeps the operator's word on
 * its delivery; one the operator turned down is delivered by the mail instead.
 */
export async function invoiceMailed(storage: Storage, id: string): Promise<void> {
  const inv = await storage.getInvoice(id);
  if (!inv?.operatorMessageId) return storage.setInvoiceDelivery(id, 'delivered');
  if (inv.deliveryStatus === 'rejected') {
    await storage.patchInvoiceDelivery(id, { deliveryStatus: 'delivered', deliveryMethod: 'email' }, { operatorMessageId: inv.operatorMessageId });
  }
}

/**
 * Lazy sent→overdue transition applied on read (persisted, same idea as session expiry). Written only
 * while the invoice is still sent: a payment that was recorded after this read stays, and its row is the
 * answer. A credit note asks nobody to pay, so it is never overdue; one that was marked so is sent again.
 */
export async function applyOverdue(storage: Storage, inv: InvoiceRecord): Promise<InvoiceRecord> {
  const move = async (from: InvoiceStatus, to: InvoiceStatus): Promise<InvoiceRecord> => (
    await storage.setInvoiceStatus(inv.id, to, {}, [from]) ? { ...inv, status: to } : (await storage.getInvoice(inv.id)) ?? inv);
  if (!moneyExpected(inv)) return inv.status === 'overdue' ? move('overdue', 'sent') : inv;
  // The UTC day is at most a day from the owner's; their own day is read only when it can decide.
  if (inv.status !== 'sent' || !inv.dueDate || inv.dueDate > todayIso()) return inv;
  return inv.dueDate < await businessDay(storage, inv.ownerGhii, { seller: inv.seller }) ? move('sent', 'overdue') : inv;
}
