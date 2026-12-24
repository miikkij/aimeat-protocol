/**
 * @file finance-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Record types for the generic finance domain: sales invoices, accounting
 *   vouchers, the VAT-code registry and fiscal years. This is NOT a bookkeeping program —
 *   the goal is a complete, VAT-itemized audit trail (tositeketju) and clean export for an
 *   accountant. Corrections are made with credit notes and reversal vouchers, never by
 *   mutating a sent invoice or a booked voucher (KPL audit-trail requirement).
 *
 *   Naming note: the record type `InvoiceRecord` here is a Finnish sales invoice
 *   (myyntilasku, Finvoice 3.0). It is DISTINCT from the `io.aimeat.invoice` payment
 *   handler in src/commerce/, which is a "settle offline" payment RAIL. Tables are
 *   prefixed Finance* / finance_* to keep the two apart.
 *
 *   Money is integer minor units (cents) everywhere; quantities are integer thousandths;
 *   VAT rates are basis points (2550 = 25.5 %). Rates live in the FinanceVatCode registry
 *   with validity windows — never hardcoded (the reduced rate changed 14 % → 13.5 % on
 *   2026-01-01, which is exactly why).
 *
 * @structure
 *   - InvoiceParty / InvoiceLine / VatBreakdownEntry — jsonb value shapes
 *   - InvoiceRecord — myyntilasku, immutable after leaving 'draft'
 *   - VoucherRecord — tosite, append-only, sequential number per owner+fiscal year
 *   - VatCodeRecord — node-global VAT registry with validity windows
 *   - FiscalYearRecord — tilikausi with a lock that rejects new bookings
 *   - Query types for the repository layer
 *
 * @usage import type { InvoiceRecord, ... } from '../models/finance-schemas.js';
 *
 * @version-history
 *   2026-12-23 — VatStatus, and InvoiceParty.vatStatus: a seller outside the VAT register shows no VAT.
 *   2026-12-23 — Books, and companyId on a voucher and a fiscal year: every company of an account
 *     keeps its own books, with or without an organism (migration 0176, wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 *   2026-12-23 — BooksMatch and InvoiceQuery.books, creditsInvoiceId and after; VoucherQuery.reversesVoucherId
 *     and after; BooksMatch replaces InvoiceQuery.seller, sellerBusinessId and sellerName (security review portion 44).
 *   2026-12-22 — VoucherQuery.trackingCode: the vouchers of one payment (commerce/sale-income.ts).
 *   2026-12-06 — InvoiceQuery.sellerBusinessId and sellerName: the invoices a company with no organism
 *     sent as itself.
 *   2026-12-05 — InvoiceParty.peppolId: the party's Peppol participant id (NextGen 2026-12 #5).
 *   2026-11-19 — VoucherRecord.paymentMethod (cash, card, transfer, other): the bookkeeping can tell a cash
 *     payment from others, which AMLR 2024/1624 art. 80 limits (migration 0133).
 *   v1.1.0 — 2026-10-11 — VoucherSource drops 'morsel': a morsel is pacing, never a booking.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1: initial finance domain.
 */

/** How an invoice may be delivered to the buyer. */
export type InvoiceDeliveryMethod = 'finvoice' | 'email' | 'manual';

/**
 * Invoice lifecycle. Numbers and dates are assigned on the draft→sent transition so the
 * invoice-number sequence stays gapless (deleted drafts never consume a number). After
 * 'sent' the document is immutable; money-state moves sent→paid/overdue and corrections
 * go through a credit note (type 'credit_note', creditsInvoiceId set), which flips the
 * original to 'credited'.
 */
export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'credited' | 'cancelled';

export type InvoiceType = 'invoice' | 'credit_note';

/** Delivery outcome reported by the e-invoice operator (or the email door). */
export type InvoiceDeliveryStatus = 'pending' | 'delivered' | 'rejected';

/** Whether a seller is in the VAT register. */
export const VAT_STATUSES = ['registered', 'not_registered'] as const;
export type VatStatus = typeof VAT_STATUSES[number];

/**
 * Party snapshot embedded in the invoice. A snapshot, not a contact reference: the
 * bookkeeping record must show the party as it was at invoice time even if the contact
 * is edited or deleted later.
 */
export interface InvoiceParty {
  /** Display / legal name. */
  name: string;
  /** Finnish business id (Y-tunnus), e.g. "3323553-5". */
  businessId?: string;
  /** EU VAT id, e.g. "FI33235535". */
  vatId?: string;
  /** Seller only: whether it is in the VAT register. Absent when it has not said (services/finance/seller-vat.ts). */
  vatStatus?: VatStatus;
  /** Contact id in the owner's contact book (buyer only; sellers have no contact). */
  contactId?: string;
  email?: string;
  streetAddress?: string;
  postalCode?: string;
  city?: string;
  /** ISO 3166-1 alpha-2, default FI. */
  country?: string;
  /** E-invoicing address (verkkolaskuosoite / OVT), e.g. "003733235535". */
  einvoiceAddress?: string;
  /** E-invoice operator id (välittäjätunnus), e.g. "003721291126" (Maventa). */
  einvoiceOperator?: string;
  /** Peppol participant id: scheme, colon, identifier, e.g. "0216:003733235535" (utils/peppol-id.ts). */
  peppolId?: string;
  /** Seller bank account for payment (IBAN) — seller side only. */
  iban?: string;
  bic?: string;
}

/** One invoice line. All derived amounts are precomputed and stored (audit trail). */
export interface InvoiceLine {
  description: string;
  /** Quantity in thousandths: 1500 = 1.5 units. */
  quantityMilli: number;
  /** Unit label shown on the invoice, e.g. "h", "kpl", "pcs". */
  unit: string;
  /** Net unit price in minor units (cents). */
  unitPriceMinor: number;
  /** FinanceVatCode id applied to this line. */
  vatCodeId: string;
  /** VAT rate snapshot in basis points (2550 = 25.5 %) at invoice time. */
  vatRateBp: number;
  /** Line net = round(quantityMilli * unitPriceMinor / 1000), cents. */
  netMinor: number;
  /** Line VAT = round(netMinor * vatRateBp / 10000), cents. */
  vatMinor: number;
  /** netMinor + vatMinor, cents. */
  grossMinor: number;
}

/**
 * One set of books. A company's own when `companyId` is set, an organism's shared books when only
 * `organismId` is, and the person's own when neither is. Resolved by services/finance/company-scope.ts.
 *
 * A row booked before migration 0176 has no companyId, so the books of a company with an organism also
 * hold the rows of that organism that name no company.
 */
export interface Books {
  companyId: string | null;
  organismId: string | null;
}

/** Per-VAT-code totals, used on both invoices and vouchers. */
export interface VatBreakdownEntry {
  vatCodeId: string;
  vatRateBp: number;
  netMinor: number;
  vatMinor: number;
}

/**
 * A sales invoice (myyntilasku). Owned by the seller GHII; optionally grouped under an
 * organism so an accountant role scoped to the organism can read it.
 */
export interface InvoiceRecord {
  id: string;
  /** Seller owner GHII (resolveIdentity output). Authorization happens in the route. */
  ownerGhii: string;
  /** Optional grouping to the company organism. Plain column, no FK. */
  organismId: string | null;
  type: InvoiceType;
  /** For credit notes: the invoice this credits. */
  creditsInvoiceId: string | null;
  status: InvoiceStatus;
  /** Sequential number per owner, assigned at send. Null while draft. */
  numberSeq: number | null;
  /** Display number, e.g. "2026-14". Null while draft. */
  invoiceNumber: string | null;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  lines: InvoiceLine[];
  /** ISO 4217; v1 always EUR. */
  currency: string;
  totalNetMinor: number;
  totalVatMinor: number;
  totalGrossMinor: number;
  vatBreakdown: VatBreakdownEntry[];
  /** Finnish reference (viitenumero) or RF creditor reference. Assigned at send. */
  referenceNumber: string | null;
  paymentTermsDays: number;
  /** Invoice date (ISO date), set at send. */
  invoiceDate: string | null;
  dueDate: string | null;
  deliveryMethod: InvoiceDeliveryMethod | null;
  sentAt: string | null;
  deliveryStatus: InvoiceDeliveryStatus | null;
  /** Operator-side message id for delivery status callbacks. */
  operatorMessageId: string | null;
  /** Storage key of the generated Finvoice 3.0 XML. */
  finvoiceXmlKey: string | null;
  paidAt: string | null;
  /** Commerce trackingCode when payment arrived through the checkout/wallet rails. */
  paidTrackingCode: string | null;
  /** External payment reference (e.g. a bank archive id or Stripe id). */
  externalRef: string | null;
  fiscalYearId: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where a voucher came from. Money only: a morsel is pacing, not a price, and never a booking
 * (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). The 'morsel' source is
 * gone; no code path ever wrote it (POST /v1/finance/vouchers takes receipt or manual).
 */
export type VoucherSource = 'stripe' | 'checkout' | 'invoice' | 'receipt' | 'manual';

/**
 * 'transfer' is money moving between the company's own balances (e.g. a Stripe payout to
 * the bank account): it needs a voucher for the audit trail but is neither revenue nor
 * cost — the VAT report and P&L skip it, which is what prevents double counting.
 */
export type VoucherDirection = 'income' | 'expense' | 'transfer';

/**
 * How the money moved, as the person who booked the voucher recorded it. Only a person's own
 * booking (POST /v1/finance/vouchers) sets it; the Stripe, checkout and invoice paths leave it null
 * because none of them is ever cash. 'cash' is what AMLR 2024/1624 art. 80 limits.
 */
export const VOUCHER_PAYMENT_METHODS = ['cash', 'card', 'transfer', 'other'] as const;
export type VoucherPaymentMethod = typeof VOUCHER_PAYMENT_METHODS[number];

/**
 * An accounting voucher (tosite). Append-only: once created it is never edited or
 * deleted; a mistake is corrected with a new voucher whose reversesVoucherId points
 * back. Attachments (receipt images) may be added after creation — that augments the
 * evidence, it does not change the booking.
 */
export interface VoucherRecord {
  id: string;
  ownerGhii: string;
  organismId: string | null;
  /** The company whose books it is in; null in an organism's shared books and in the person's own. */
  companyId?: string | null;
  fiscalYearId: string;
  /** Sequential per owner + fiscal year, claimed atomically at create. */
  voucherNumber: number;
  /** Booking date (ISO date). Must fall inside the fiscal year. */
  date: string;
  description: string;
  direction: VoucherDirection;
  source: VoucherSource;
  /** Gross amount in minor units (cents), always positive; direction carries the sign. */
  amountMinor: number;
  currency: string;
  vatBreakdown: VatBreakdownEntry[];
  /** Free-text counterparty (payer/payee) when there is no contact. */
  counterparty: string | null;
  invoiceId: string | null;
  /** Commerce trackingCode — the universal join key to checkout/wallet/payables. */
  trackingCode: string | null;
  /** External system reference (Stripe charge/payout id, bank archive id). Used for webhook idempotency. */
  externalRef: string | null;
  /** Storage keys of attached evidence (receipt images, PDFs). */
  attachments: string[];
  /** Set when this voucher reverses an earlier one. */
  reversesVoucherId: string | null;
  /** How the money moved, when the person recorded it; null on every automatic booking. */
  paymentMethod?: VoucherPaymentMethod | null;
  createdAt: string;
  updatedAt: string;
}

export type VatCategory = 'standard' | 'reduced' | 'zero' | 'exempt' | 'reverse_charge';

/**
 * Node-global VAT code. Seeded with the Finnish registry (see services/finance/vat-codes.ts)
 * and extensible by the operator. Validity windows make rate changes data, not code.
 */
export interface VatCodeRecord {
  /** Stable id, e.g. "fi-std-2550". */
  id: string;
  countryCode: string;
  category: VatCategory;
  /** Rate in basis points: 2550 = 25.5 %. */
  rateBp: number;
  label: { en: string; fi: string };
  /** ISO date this code becomes valid. */
  validFrom: string;
  /** ISO date after which the code no longer applies; null = open-ended. */
  validTo: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A fiscal year (tilikausi). Locking is the accountant's period close: a locked year
 * rejects new vouchers and any invoice send dated inside it.
 */
export interface FiscalYearRecord {
  id: string;
  ownerGhii: string;
  organismId: string | null;
  /** The company whose year it is; null in an organism's shared books and in the person's own. */
  companyId?: string | null;
  /** Display label, e.g. "2026". */
  label: string;
  /** ISO date, inclusive. */
  startDate: string;
  /** ISO date, inclusive. */
  endDate: string;
  locked: boolean;
  lockedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A seller as an invoice names it; a field that is absent is not compared. Compared without case and surrounding spaces. */
export interface SellerMatch {
  businessId?: string;
  name?: string;
  /** Beside `businessId`: a row that names no business id matches by this name (sent before the company had one). */
  nameWithoutId?: string;
  /** Beside `name`: a row that names one of these business ids does not match (another company of that name). */
  notBusinessIds?: string[];
  /** Beside `name`: only a row that names no business id matches. */
  noBusinessId?: boolean;
}

/**
 * The rows of one set of books when some rows carry no organism (services/finance/company-scope.ts
 * works it out). A row belongs when its organism is `organismId`; a row whose organism is absent, or is
 * none of `otherOrganismIds`, belongs by its seller: `seller` must match, or none of `notSellers` may.
 */
export interface BooksMatch {
  organismId?: string;
  /** The organisms of the owner's other companies: their rows never belong. */
  otherOrganismIds: string[];
  /** A row belongs by its seller only when it carries no organism: what a read of one company shows. */
  sellerRowsWithoutOrganism?: boolean;
  seller?: SellerMatch;
  notSellers?: SellerMatch[];
}

/** Repository query narrowing for invoices. */
export interface InvoiceQuery {
  ownerGhii: string;
  organismId?: string;
  /** One company's rows, those from before its organism included. */
  books?: BooksMatch;
  /** The credit notes of one invoice. */
  creditsInvoiceId?: string;
  /** The last row of the page before: a page then starts after it, whatever is added meanwhile. */
  after?: { createdAt: string; id: string };
  status?: InvoiceStatus | InvoiceStatus[];
  type?: InvoiceType;
  buyerContactId?: string;
  /** invoiceDate >= from (ISO date). */
  from?: string;
  /** invoiceDate <= to (ISO date). */
  to?: string;
  limit?: number;
  offset?: number;
}

/** Repository query narrowing for vouchers. */
export interface VoucherQuery {
  ownerGhii: string;
  /** One set of books; absent means every book of the owner. */
  books?: Books;
  fiscalYearId?: string;
  source?: VoucherSource;
  direction?: VoucherDirection;
  /** The payment the vouchers name. */
  trackingCode?: string;
  /** The reversal of one voucher. */
  reversesVoucherId?: string;
  /** The last row of the page before: a page then starts after it, whatever is booked meanwhile. */
  after?: { voucherNumber: number; id: string };
  /** The lowest voucher number first (the default is the highest first). `after` follows the same order. */
  ascending?: boolean;
  /** date >= from (ISO date). */
  from?: string;
  /** date <= to (ISO date). */
  to?: string;
  limit?: number;
  offset?: number;
}

/** Fields a caller may set when creating an invoice draft (the rest is computed/assigned). */
export type NewInvoiceDraft = Pick<
  InvoiceRecord,
  'ownerGhii' | 'organismId' | 'type' | 'creditsInvoiceId' | 'seller' | 'buyer' | 'currency' | 'paymentTermsDays' | 'notes'
> & { lines: Omit<InvoiceLine, 'netMinor' | 'vatMinor' | 'grossMinor' | 'vatRateBp'>[] };
