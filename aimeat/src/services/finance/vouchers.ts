/**
 * @file src/services/finance/vouchers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Voucher booking: the single door through which every tosite is created.
 *   Resolves the fiscal year from the booking date (auto-creating a calendar year),
 *   rejects a locked year, claims the sequential voucher number atomically, and keeps
 *   the record append-only — corrections go through reverseVoucher(), never edits.
 * @structure bookVoucher · reversalOf · reverseVoucher · attachEvidence · reportSide
 * @usage await bookVoucher(storage, ownerGhii, { date, description, direction, ... });
 * @version-history
 *   2026-12-23 — VoucherInput.companyId: the entry goes into the books of that company, and a
 *     reversal into the books of what it reverses (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — A voucher is reversed once: the second reversal answers ALREADY_REVERSED. It booked a
 *     second counter-voucher, so a repeated request left the books wrong. reportSide() says on which side of
 *     the reports a correction counts (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-11-19 — VoucherInput.paymentMethod (cash, card, transfer, other), checked and stored; a reversal
 *     carries the original's, so the AML cash rule (services/aml/cash.ts) can pair the two and drop both.
 *   2026-11-13 — fiscalYearForDate comes from fiscal-years.ts, not from invoice-service.ts, which imports
 *     this file (structure programme 2026-11, unit 4).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { VOUCHER_PAYMENT_METHODS, type VoucherRecord, type VoucherSource, type VoucherDirection, type VatBreakdownEntry, type VoucherPaymentMethod } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { fiscalYearForDate } from './fiscal-years.js';
import { isUniqueViolation } from '../agent-tasks/commission-dedupe.js';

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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Books a voucher. Locked fiscal year → 409. externalRef reuse (webhook retry) returns the existing voucher. */
export async function bookVoucher(storage: Storage, ownerGhii: string, input: VoucherInput): Promise<VoucherRecord> {
  if (!DATE_RE.test(input.date)) throw new FinanceError('INVALID_DATE', 400, 'date must be yyyy-mm-dd');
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
  // Reversals booked before 2026-12-23 carry no reference. One is dated the day it is made, so never before the original was.
  const later = await storage.listVouchers({ ownerGhii, from: original.createdAt.slice(0, 10), limit: 10000 });
  return later.find((v) => v.reversesVoucherId === original.id);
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
 * amount). This is THE correction mechanism — the original row is never touched.
 */
export async function reverseVoucher(storage: Storage, ownerGhii: string, voucherId: string, reason: string): Promise<VoucherRecord> {
  const original = await storage.getVoucher(voucherId);
  if (!original || original.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Voucher not found');
  if (original.reversesVoucherId) throw new FinanceError('INVALID_REVERSAL', 422, 'A reversal voucher cannot itself be reversed');
  const refuse = (by: VoucherRecord | undefined): never => {
    throw new FinanceError('ALREADY_REVERSED', 409, `Voucher #${original.voucherNumber} is already reversed${by ? ` by voucher #${by.voucherNumber} of ${by.date}` : ''}`);
  };
  const earlier = await reversalOf(storage, ownerGhii, original);
  if (earlier) refuse(earlier);
  const input: VoucherInput = {
    organismId: original.organismId,
    companyId: original.companyId ?? null,
    date: new Date().toISOString().slice(0, 10),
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
  };
  try {
    return await bookVoucher(storage, ownerGhii, input);
  } catch (e) {
    // Another reversal of the same voucher was stored between the read and this write.
    if (isUniqueViolation(e)) refuse(await reversalOf(storage, ownerGhii, original));
    throw e;
  }
}

/** Adds evidence (storage keys) to a voucher — augments the record, never changes the booking. */
export async function attachEvidence(storage: Storage, ownerGhii: string, voucherId: string, keys: string[]): Promise<VoucherRecord> {
  const voucher = await storage.getVoucher(voucherId);
  if (!voucher || voucher.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Voucher not found');
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string' || !k.trim())) {
    throw new FinanceError('INVALID_ATTACHMENTS', 400, 'attachments must be storage keys (non-empty strings)');
  }
  const merged = [...new Set([...voucher.attachments, ...keys])];
  if (merged.length > 20) throw new FinanceError('TOO_MANY_ATTACHMENTS', 422, 'A voucher holds at most 20 attachments');
  await storage.setVoucherAttachments(voucherId, merged);
  return { ...voucher, attachments: merged };
}
