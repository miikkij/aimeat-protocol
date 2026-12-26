/**
 * @file src/services/finance/vouchers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Voucher booking: the single door through which every tosite is created.
 *   Resolves the fiscal year from the booking date (auto-creating a calendar year),
 *   rejects a locked year, claims the sequential voucher number atomically, and keeps
 *   the record append-only — corrections go through reverseVoucher(), never edits.
 * @structure withBooksHeld · bookVoucher · reversalOf · reverseVoucher · attachEvidence · reportSide
 * @usage await bookVoucher(storage, ownerGhii, { date, description, direction, ... });
 * @version-history
 *   2026-12-26 — withBooksHeld is exported: a sale holds the books in its own transaction (security review portion U3).
 *   2026-12-24 — A reversal is dated as the entry it reverses would be today: by the seller of its invoice or by
 *     its company (business-day.ts; Jouni, 2026-12-24).
 *   2026-12-23 — VoucherInput.companyId: the entry goes into the books of that company, and a
 *     reversal into the books of what it reverses (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — A voucher is reversed once: the second reversal answers ALREADY_REVERSED. It booked a
 *     second counter-voucher, so a repeated request left the books wrong. reportSide() says on which side of
 *     the reports a correction counts (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — A booking runs in one transaction with the owner's books held, on a real day; a voucher
 *     is reversed once; the VAT parts of a voucher entered by hand are checked (security review portion
 *     44: F-b460e58002, F-cee4e6a716, F-ebcc76c4c1).
 *   2026-11-19 — VoucherInput.paymentMethod (cash, card, transfer, other), checked and stored; a reversal
 *     carries the original's, so the AML cash rule (services/aml/internal/cash.ts) can pair the two and drop both.
 *   2026-11-13 — fiscalYearForDate comes from fiscal-years.ts, not from invoice-service.ts, which imports
 *     this file (structure programme 2026-11, unit 4).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { VOUCHER_PAYMENT_METHODS, type VoucherRecord, type VoucherSource, type VoucherDirection, type VatBreakdownEntry, type VoucherPaymentMethod } from '../../models/finance-schemas.js';
import { businessDay, isRealDay } from './business-day.js';
import { FinanceError } from './errors.js';
import { fiscalYearForDate } from './fiscal-years.js';
import { ensureVatCodesSeeded } from './vat-codes.js';

export interface VoucherInput {
  organismId?: string | null;
  /** The company whose books the entry goes into; the callers take both ids from company-scope.ts. */
  companyId?: string | null;
  /** Booking date, ISO yyyy-mm-dd. */
  date: string;
  description: string;
  direction: VoucherDirection;
  source: VoucherSource;
  /** Gross amount in cents, always positive; direction carries the sign. */
  amountMinor: number;
  currency?: string;
  vatBreakdown?: VatBreakdownEntry[];
  counterparty?: string | null;
  invoiceId?: string | null;
  trackingCode?: string | null;
  externalRef?: string | null;
  attachments?: string[];
  reversesVoucherId?: string | null;
  /** How the money moved, as the person recorded it. Automatic bookings (Stripe, checkout, invoice) leave it out. */
  paymentMethod?: VoucherPaymentMethod | null;
}

/** How far a voucher's VAT may be from what its rate gives, in cents. */
const VAT_MARGIN_MINOR = 15;

/**
 * The VAT parts of a voucher a person or an agent enters by hand: each code is one of the registry, its
 * rate is the code's, nothing is negative, and the parts with their VAT are the voucher's amount. On an
 * income the VAT is what the rate gives of the net; on an expense it may be less, because VAT that is
 * deducted only in part is entered as the part that is deducted (arvonlisäverolaki 1501/1993, 114 § and
 * 117 §). Rounding is allowed for: fifteen cents or one per cent of the VAT, because a shop rounds per row
 * (voucher-requests.ts allows ten cents of the gross amount, which can be thirteen here). The code's validity is not
 * compared with the voucher's date, because a booking by payment carries the rate of the sale.
 *
 * The parts an invoice brings are computed by the invoice and are not asked again; a reversal carries the
 * original's as they are.
 */
async function assertVatParts(storage: Storage, input: VoucherInput): Promise<void> {
  const parts = input.vatBreakdown ?? [];
  if (parts.length === 0) return;
  await ensureVatCodesSeeded(storage);
  let sum = 0;
  for (const p of parts) {
    const code = await storage.getVatCode(p.vatCodeId);
    if (!code) throw new FinanceError('VAT_CODE_UNKNOWN', 422, `Unknown VAT code: ${p.vatCodeId}`);
    if (p.vatRateBp !== code.rateBp) {
      throw new FinanceError('INVALID_VAT_BREAKDOWN', 422, `The rate of ${code.id} is ${code.rateBp / 100} %, and the breakdown says ${p.vatRateBp / 100} %.`);
    }
    if (p.netMinor < 0 || p.vatMinor < 0) {
      throw new FinanceError('INVALID_VAT_BREAKDOWN', 422, 'The parts of a VAT breakdown are not negative. Money going the other way is a voucher of the other direction, or a reversal.');
    }
    const full = Math.round((p.netMinor * code.rateBp) / 10000);
    const margin = code.rateBp === 0 ? 0 : Math.max(VAT_MARGIN_MINOR, Math.round(full / 100));
    if (p.vatMinor > full + margin || (input.direction === 'income' && p.vatMinor < full - margin)) {
      throw new FinanceError('INVALID_VAT_BREAKDOWN', 422,
        `${code.rateBp / 100} % of a net of ${p.netMinor} cents is ${full} cents, and the breakdown says ${p.vatMinor}.`);
    }
    sum += p.netMinor + p.vatMinor;
  }
  if (sum !== input.amountMinor) {
    throw new FinanceError('INVALID_VAT_BREAKDOWN', 422,
      `The parts of the VAT breakdown come to ${sum} cents, and the voucher is ${input.amountMinor}. Give every part of the amount: net and VAT together. A part without VAT uses a 0 % code (fi-zero or fi-exempt).`);
  }
}

/**
 * Run one booking with this owner's books held: two bookings of the same event, or two reversals of the
 * same voucher, go one after the other, and the second one sees the first. Inside an open transaction the
 * books stay held until it ends (commerce/sale-income.ts, inside the sale's own).
 */
export async function withBooksHeld<T>(storage: Storage, ownerGhii: string, fn: () => Promise<T>): Promise<T> {
  return storage.transaction(async () => {
    await storage.nextFinanceCounter(ownerGhii, 'booking');
    return fn();
  });
}

/** Refuses an entry that cannot be booked, before anything is stored. A dry run asks it too (voucher-requests.ts). */
export async function assertVoucherInput(storage: Storage, input: VoucherInput): Promise<void> {
  if (!isRealDay(input.date)) throw new FinanceError('INVALID_DATE', 400, 'date must be a day in the calendar, yyyy-mm-dd');
  if (!input.description || typeof input.description !== 'string' || !input.description.trim()) {
    throw new FinanceError('INVALID_VOUCHER', 400, 'description is required');
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new FinanceError('INVALID_VOUCHER', 400, 'amountMinor must be a positive integer (cents); direction carries the sign');
  }
  if (input.direction !== 'income' && input.direction !== 'expense' && input.direction !== 'transfer') {
    throw new FinanceError('INVALID_VOUCHER', 400, "direction must be 'income', 'expense' or 'transfer'");
  }
  if (input.direction === 'transfer' && (input.vatBreakdown?.length ?? 0) > 0) {
    throw new FinanceError('INVALID_VOUCHER', 400, 'A transfer voucher carries no VAT breakdown');
  }
  if (input.paymentMethod != null && !(VOUCHER_PAYMENT_METHODS as readonly string[]).includes(input.paymentMethod)) {
    throw new FinanceError('INVALID_VOUCHER', 400, `paymentMethod must be one of ${VOUCHER_PAYMENT_METHODS.join(', ')}`);
  }
  const byHand = (input.source === 'manual' || input.source === 'receipt') && !input.reversesVoucherId;
  if (byHand) await assertVatParts(storage, input);
}

/** Books a voucher. Locked fiscal year → 409. externalRef reuse (webhook retry) returns the existing voucher. */
export async function bookVoucher(storage: Storage, ownerGhii: string, input: VoucherInput): Promise<VoucherRecord> {
  await assertVoucherInput(storage, input);
  return withBooksHeld(storage, ownerGhii, () => writeVoucher(storage, ownerGhii, input));
}

/** The booking itself, with the books held (withBooksHeld). */
async function writeVoucher(storage: Storage, ownerGhii: string, input: VoucherInput): Promise<VoucherRecord> {
  // Idempotency for external events: a Stripe webhook retry must not double-book.
  if (input.externalRef) {
    const existing = await storage.findVoucherByExternalRef(ownerGhii, input.externalRef);
    if (existing) return existing;
  }

  const fiscalYear = await fiscalYearForDate(storage, ownerGhii, input.date, { companyId: input.companyId ?? null, organismId: input.organismId ?? null });
  if (fiscalYear.locked) throw new FinanceError('FISCAL_YEAR_LOCKED', 409, `Fiscal year ${fiscalYear.label} is locked; new vouchers are rejected`);

  const voucherNumber = await storage.nextFinanceCounter(ownerGhii, `voucher:${fiscalYear.id}`);
  const now = new Date().toISOString();
  const record: VoucherRecord = {
    id: randomUUID(), ownerGhii,
    organismId: input.organismId ?? null,
    companyId: input.companyId ?? null,
    fiscalYearId: fiscalYear.id, voucherNumber,
    date: input.date, description: input.description.trim(),
    direction: input.direction, source: input.source,
    amountMinor: input.amountMinor, currency: input.currency ?? 'EUR',
    vatBreakdown: input.vatBreakdown ?? [],
    counterparty: input.counterparty ?? null,
    invoiceId: input.invoiceId ?? null,
    trackingCode: input.trackingCode ?? null,
    externalRef: input.externalRef ?? null,
    attachments: input.attachments ?? [],
    reversesVoucherId: input.reversesVoucherId ?? null,
    paymentMethod: input.paymentMethod ?? null,
    createdAt: now, updatedAt: now,
  };
  await storage.createVoucher(record);
  return record;
}

/** The external reference a reversal carries. It is unique per owner, so two reversals at one moment cannot both be stored. */
const reversalRef = (voucherId: string): string => `reversal:${voucherId}`;

/** The voucher that reverses `original`, when there is one. */
export async function reversalOf(storage: Storage, ownerGhii: string, original: VoucherRecord): Promise<VoucherRecord | undefined> {
  const byRef = await storage.findVoucherByExternalRef(ownerGhii, reversalRef(original.id));
  if (byRef) return byRef;
  // Reversals booked before 2026-12-23 carry no reference.
  return (await storage.listVouchers({ ownerGhii, reversesVoucherId: original.id, limit: 1 }))[0];
}

/**
 * The side of the VAT report and of the profit and loss a voucher counts on, and its sign. A
 * correction lowers what it corrects: a reversed purchase takes away from the purchases and is no
 * sale, and a paid credit note takes away from the sales and is no purchase. A transfer has no side.
 */
export async function reportSide(storage: Pick<Storage, 'getVoucher'>, v: Pick<VoucherRecord, 'direction' | 'source' | 'invoiceId' | 'reversesVoucherId'>): Promise<{ side: 'income' | 'expense'; sign: 1 | -1 } | null> {
  if (v.direction === 'transfer') return null;
  if (v.reversesVoucherId) {
    // The reversal of a credit note's payment gives the sale back. A purchase receipt may name an
    // invoice too, and the reversal keeps no trace of which it was, so the original answers.
    if (v.direction === 'income' && v.invoiceId && (await storage.getVoucher(v.reversesVoucherId))?.source === 'invoice') return { side: 'income', sign: 1 };
    return { side: v.direction === 'income' ? 'expense' : 'income', sign: -1 };
  }
  // Only a credit note books an expense from an invoice (invoice-service.ts markPaid).
  if (v.source === 'invoice' && v.direction === 'expense') return { side: 'income', sign: -1 };
  return { side: v.direction, sign: 1 };
}

/**
 * Books the counter-voucher that reverses an earlier booking (opposite direction, same
 * amount). This is THE correction mechanism — the original row is never touched. A voucher is
 * reversed once: a second reversal would take its amount out of the result twice.
 */
export async function reverseVoucher(storage: Storage, ownerGhii: string, voucherId: string, reason: string): Promise<VoucherRecord> {
  const original = await storage.getVoucher(voucherId);
  if (!original || original.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Voucher not found');
  if (original.reversesVoucherId) throw new FinanceError('INVALID_REVERSAL', 422, 'A reversal voucher cannot itself be reversed');
  const seller = (original.invoiceId ? (await storage.getInvoice(original.invoiceId))?.seller : undefined)
    ?? (original.companyId ? await storage.getCompany(original.companyId) : undefined);
  const date = await businessDay(storage, ownerGhii, { seller });
  return withBooksHeld(storage, ownerGhii, async () => {
    const earlier = await reversalOf(storage, ownerGhii, original);
    if (earlier) {
      throw new FinanceError('ALREADY_REVERSED', 409,
        `Voucher #${original.voucherNumber} was reversed before, with voucher #${earlier.voucherNumber} of ${earlier.date}. If the reversal was a mistake, book the original again as a new voucher.`);
    }
    return bookVoucher(storage, ownerGhii, {
      organismId: original.organismId,
      companyId: original.companyId ?? null,
      date,
      description: `Reversal of voucher #${original.voucherNumber}: ${reason}`,
      direction: original.direction === 'transfer' ? 'transfer' : (original.direction === 'income' ? 'expense' : 'income'),
      source: 'manual',
      amountMinor: original.amountMinor,
      currency: original.currency,
      vatBreakdown: original.vatBreakdown,
      counterparty: original.counterparty,
      invoiceId: original.invoiceId,
      trackingCode: original.trackingCode,
      reversesVoucherId: original.id,
      externalRef: reversalRef(original.id),
      paymentMethod: original.paymentMethod ?? null,
    });
  });
}

/**
 * Adds evidence (storage keys) to a voucher — augments the record, never changes the booking. The list is
 * read and written with the books held, so two receipts attached at the same moment are both kept.
 */
export async function attachEvidence(storage: Storage, ownerGhii: string, voucherId: string, keys: string[]): Promise<VoucherRecord> {
  return withBooksHeld(storage, ownerGhii, async () => {
    const voucher = await storage.getVoucher(voucherId);
    if (!voucher || voucher.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Voucher not found');
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string' || !k.trim())) {
      throw new FinanceError('INVALID_ATTACHMENTS', 400, 'attachments must be storage keys (non-empty strings)');
    }
    const merged = [...new Set([...voucher.attachments, ...keys])];
    if (merged.length > 20) throw new FinanceError('TOO_MANY_ATTACHMENTS', 422, 'A voucher holds at most 20 attachments');
    await storage.setVoucherAttachments(voucherId, merged);
    return { ...voucher, attachments: merged };
  });
}
