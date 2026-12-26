/**
 * @file finance.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository contract for the finance domain: invoices, vouchers, the VAT-code
 *   registry, fiscal years and the atomic number counters behind gapless invoice/voucher
 *   numbering. Implemented by both storage providers (postgres-kysely + sqlite).
 *
 *   Contracts (same discipline as connection.repository.ts):
 *   1. No method here applies authorization — routes compare the record's ownerGhii against
 *      resolveIdentity() and answer 404 identically for "absent" and "not yours".
 *   2. Sequential-number claims are ATOMIC (single-statement upsert-increment), never
 *      read-then-write: two concurrent invoice sends must never share a number.
 *   3. Vouchers are append-only. There is deliberately no updateVoucher/deleteVoucher —
 *      corrections are new vouchers with reversesVoucherId set. Only the attachments
 *      list may grow after creation (added evidence, not a changed booking).
 *
 * @usage Storage interface composes this; providers implement in methods/finance*.ts.
 *
 * @version-history
 *   2026-12-23 — An invoice is written from the state that was read: setInvoiceStatus `from`, the draft
 *     writes only on a draft, lockInvoice inside a transaction, patchInvoiceDelivery. A counter takes a
 *     floor, and highestInvoiceNumber gives it (security review portion 44).
 *   2026-12-23 — listOwnersWithInvoicesPastDue and listInvoicesPastDue per owner, both in pages, in place
 *     of one node-wide list that stopped at a limit; setInvoiceDelivery writes the delivery status alone
 *     (security review portion 43).
 *   2026-12-05 — listInvoicesPastDue, a node-wide read for the payment reminder job (NextGen 2026-12 #10).
 *   2026-11-19 — listVouchersByPaymentMethod and countVouchersWithPaymentMethod, node-wide reads for the
 *     AML cash finding (migration 0133).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1: initial finance repository.
 */

import type {
  BooksMatch,
  InvoiceRecord,
  InvoiceQuery,
  InvoiceStatus,
  VoucherRecord,
  VoucherQuery,
  VoucherPaymentMethod,
  VatCodeRecord,
  FiscalYearRecord,
} from '../../models/finance-schemas.js';

/** Targeted mutation payload for the send/paid transitions (route/service enforces legality). */
export interface InvoiceStatusPatch {
  numberSeq?: number;
  invoiceNumber?: string;
  referenceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  deliveryMethod?: string;
  sentAt?: string;
  deliveryStatus?: string | null;
  operatorMessageId?: string | null;
  finvoiceXmlKey?: string;
  paidAt?: string;
  paidTrackingCode?: string;
  externalRef?: string;
  fiscalYearId?: string;
}

/** What a delivery changes on an invoice. */
export interface InvoiceDeliveryPatch {
  deliveryMethod?: string;
  deliveryStatus?: string | null;
  operatorMessageId?: string | null;
}

export interface FinanceRepository {
  // ── Invoices ──────────────────────────────────────────────────────────────
  createInvoice(row: InvoiceRecord): Promise<void>;
  getInvoice(id: string): Promise<InvoiceRecord | undefined>;
  listInvoices(query: InvoiceQuery): Promise<InvoiceRecord[]>;
  countInvoices(query: InvoiceQuery): Promise<number>;
  /**
   * Inside storage.transaction: the invoice, kept from other writers until the transaction ends. What is
   * decided from it is still true when the transaction writes.
   */
  lockInvoice(id: string): Promise<InvoiceRecord | undefined>;
  /** Full-document update of a DRAFT. False, and nothing written, when the row is no draft any more. */
  updateInvoiceDraft(row: InvoiceRecord): Promise<boolean>;
  /**
   * Status transition + the fields that transition assigns. `from` names the states the row may be in:
   * false, and nothing written, when it is in another one.
   */
  setInvoiceStatus(id: string, status: InvoiceStatus, patch?: InvoiceStatusPatch, from?: InvoiceStatus[]): Promise<boolean>;
  /** Deletes a DRAFT. False when the row is absent or was sent meanwhile. */
  deleteInvoice(id: string): Promise<boolean>;
  /** The highest running number an invoice of these books shows (the part after the year), 0 when none does. */
  highestInvoiceNumber(ownerGhii: string, books: BooksMatch): Promise<number>;
  /** Payment matching: find a sent invoice by its reference number for one owner. */
  findInvoiceByReference(ownerGhii: string, referenceNumber: string): Promise<InvoiceRecord | undefined>;
  /**
   * NODE-WIDE: the owners who have an unpaid invoice (sent or overdue, credit notes left out) whose due
   * date is before `before` (YYYY-MM-DD), each once and in the order of the identity; `after` is the
   * last owner of the page before. For the payment reminder job only
   * (services/payment-reminders/job.ts); never behind an owner's route.
   */
  listOwnersWithInvoicesPastDue(before: string, opts: { limit: number; after?: string }): Promise<string[]>;
  /**
   * One owner's unpaid invoices past their due date (as above), oldest due date first and then by id.
   * `after` is the last invoice of the page before, so a caller reads every page whatever is paid
   * meanwhile.
   */
  listInvoicesPastDue(ownerGhii: string, before: string, opts: { limit: number; after?: { dueDate: string; id: string } }): Promise<InvoiceRecord[]>;
  /**
   * How the delivery of an invoice went, and nothing else: a mail or an operator answers while the
   * invoice may be paid or credited, and the status that change wrote stays.
   */
  setInvoiceDelivery(id: string, deliveryStatus: string): Promise<void>;
  /**
   * The delivery fields of an invoice and no other field. `expected` names the operator message the
   * caller read (null: none): false, and nothing written, when another caller's submission is there now.
   */
  patchInvoiceDelivery(id: string, patch: InvoiceDeliveryPatch, expected?: { operatorMessageId: string | null }): Promise<boolean>;

  // ── Vouchers (append-only) ────────────────────────────────────────────────
  createVoucher(row: VoucherRecord): Promise<void>;
  getVoucher(id: string): Promise<VoucherRecord | undefined>;
  listVouchers(query: VoucherQuery): Promise<VoucherRecord[]>;
  countVouchers(query: VoucherQuery): Promise<number>;
  /** Replaces the attachments list (evidence may be added after booking). */
  setVoucherAttachments(id: string, attachments: string[]): Promise<void>;
  /** Webhook idempotency: has this external event already been booked for this owner? */
  findVoucherByExternalRef(ownerGhii: string, externalRef: string): Promise<VoucherRecord | undefined>;
  /**
   * NODE-WIDE, every owner: the vouchers booked with this payment method, oldest date first. For the
   * operator's compliance report only (services/aml/internal/findings.ts); never behind an owner's route.
   */
  listVouchersByPaymentMethod(paymentMethod: VoucherPaymentMethod, opts: { since: string; limit: number }): Promise<VoucherRecord[]>;
  /** NODE-WIDE: how many vouchers record any payment method at all. */
  countVouchersWithPaymentMethod(): Promise<number>;

  // ── VAT codes (node-global registry) ──────────────────────────────────────
  upsertVatCode(row: VatCodeRecord): Promise<void>;
  getVatCode(id: string): Promise<VatCodeRecord | undefined>;
  listVatCodes(): Promise<VatCodeRecord[]>;

  // ── Fiscal years ──────────────────────────────────────────────────────────
  /** False when a year with this id is already there; nothing is written then. */
  createFiscalYear(row: FiscalYearRecord): Promise<boolean>;
  getFiscalYear(id: string): Promise<FiscalYearRecord | undefined>;
  listFiscalYears(ownerGhii: string): Promise<FiscalYearRecord[]>;
  setFiscalYearLocked(id: string, locked: boolean, lockedAt: string | null): Promise<void>;

  // ── Counters ──────────────────────────────────────────────────────────────
  /**
   * Atomically increments and returns the next value (starting at 1) of a named counter.
   * kind examples: 'invoice' (per owner) or `voucher:${fiscalYearId}`. `floor` is a number already in use:
   * the answer is always above it.
   */
  nextFinanceCounter(ownerGhii: string, kind: string, floor?: number): Promise<number>;
}
