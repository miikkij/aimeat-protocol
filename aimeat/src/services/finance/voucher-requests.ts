/**
 * @file src/services/finance/voucher-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Booking a receipt as a request asks for it: the body check, the company the entry
 *   belongs to, the VAT computed from the gross amounts a receipt prints, the look-alikes already
 *   booked, and the receipt's own file. POST /v1/finance/vouchers and .../attachments
 *   (routes/finance-ledger.ts) and the MCP tool aimeat_finance_voucher (mcp/finance.ts) call these.
 *   The booking itself stays in vouchers.ts, which every other source of vouchers calls too.
 *
 *   A VOUCHER IS NEVER EDITED, so a wrong one leaves two entries in the books for good. Hence
 *   `dry_run`: the same answer with nothing stored, for the person to look at first.
 *
 *   WHOSE BOOKS IS SAID EVERY TIME. A receipt seldom names the company that paid, and an entry with no
 *   company goes into the person's own books, which no report of a company shows. So the answer names the
 *   books, and when no company was given it lists the person's companies to choose from.
 *
 *   LOOK-ALIKES ARE NAMED, NOT REFUSED. Two bus tickets of one price on one day are both real, so the
 *   answer lists the vouchers of the same date, direction and amount and the person decides.
 * @structure VoucherSchema · vatFromGross · bookVoucherRequest · attachFiles
 * @usage const answer = await bookVoucherRequest(storage, ownerGhii, body, principal);
 * @version-history
 *   v1.0.1 — 2026-12-23 — The named books are checked by voucherBooksForWrite, and a dry run refuses what the
 *     booking would refuse (security review portion 44: F-8515dc25a2).
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili). VoucherSchema moved
 *     here from routes/finance-ledger.ts, with company_id, vat and dry_run new.
 */
import { z } from 'zod';
import type { Storage } from '../../storage/interface.js';
import { VOUCHER_PAYMENT_METHODS, type Books, type VatBreakdownEntry, type VoucherRecord } from '../../models/finance-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { localAccountName } from '../../utils/gaii.js';
import { listOwnCompanies } from '../company/company-service.js';
import { requireOwnCompany } from '../company-record/own-company.js';
import { voucherBooksForWrite } from './company-scope.js';
import { yearIn } from './fiscal-years.js';
import { fileRefFor, parseFileRef } from '../file-refs/file-refs.js';
import { FinanceError } from './errors.js';
import { requireVatCode } from './vat-codes.js';
import { assertVoucherInput, attachEvidence, bookVoucher, reversalOf, type VoucherInput } from './vouchers.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VatEntrySchema = z.object({
  vatCodeId: z.string().min(1).max(60),
  vatRateBp: z.number().int().min(0).max(10000),
  netMinor: z.number().int(),
  vatMinor: z.number().int(),
}).strict();

/** One VAT rate of a receipt as the receipt prints it: the gross amount, and the VAT when it is printed. */
const VatGrossSchema = z.object({
  vatCodeId: z.string().min(1).max(60),
  grossMinor: z.number().int().positive(),
  vatMinor: z.number().int().min(0).optional(),
}).strict();

export const VoucherSchema = z.object({
  organism_id: z.string().max(80).nullish(),
  company_id: z.string().max(80).nullish(),
  date: z.string().regex(DATE_RE).max(INPUT_LIMITS.id),
  description: z.string().min(1).max(500),
  direction: z.enum(['income', 'expense']),
  source: z.enum(['receipt', 'manual']),
  amount_minor: z.number().int().positive(),
  currency: z.string().length(3).optional(),
  vat: z.array(VatGrossSchema).min(1).max(10).optional(),
  vat_breakdown: z.array(VatEntrySchema).max(10).optional(),
  counterparty: z.string().max(200).nullish(),
  invoice_id: z.string().max(80).nullish(),
  attachments: z.array(z.string().min(1).max(300)).max(20).optional(),
  payment_method: z.enum(VOUCHER_PAYMENT_METHODS).nullish(),
  dry_run: z.boolean().optional(),
}).strict();
export type VoucherBody = z.infer<typeof VoucherSchema>;

/** A shop rounds the VAT per row, so the printed VAT may differ from the rate's by a few cents. */
const VAT_ROUNDING_MINOR = 10;

/** The VAT breakdown of the gross amounts per VAT code. Together they are the whole voucher. */
export async function vatFromGross(storage: Storage, date: string, amountMinor: number, vat: NonNullable<VoucherBody['vat']>): Promise<VatBreakdownEntry[]> {
  const total = vat.reduce((s, e) => s + e.grossMinor, 0);
  if (total !== amountMinor) {
    throw new FinanceError('VAT_TOTAL_MISMATCH', 400, `The grossMinor amounts in vat add up to ${total}, and amount_minor is ${amountMinor}. Every cent of the voucher belongs to one VAT code; the part with no VAT goes under a zero-rate code.`);
  }
  const byCode = new Map<string, VatBreakdownEntry>();
  for (const e of vat) {
    const code = await requireVatCode(storage, e.vatCodeId, date);
    const computed = Math.round((e.grossMinor * code.rateBp) / (10000 + code.rateBp));
    if (e.vatMinor !== undefined && Math.abs(e.vatMinor - computed) > (code.rateBp === 0 ? 0 : VAT_ROUNDING_MINOR)) {
      throw new FinanceError('VAT_AMOUNT_MISMATCH', 422, `${code.id} on ${e.grossMinor} gives ${computed} of VAT, and vatMinor says ${e.vatMinor}. Read the receipt again: the VAT code or an amount is wrong.`);
    }
    const vatMinor = e.vatMinor ?? computed;
    const entry = byCode.get(code.id) ?? { vatCodeId: code.id, vatRateBp: code.rateBp, netMinor: 0, vatMinor: 0 };
    entry.netMinor += e.grossMinor - vatMinor;
    entry.vatMinor += vatMinor;
    byCode.set(code.id, entry);
  }
  return [...byCode.values()];
}

/**
 * The files as the voucher keeps them, and the ones that do not exist. A bare key is the owner's
 * file, or else the caller's own: that one is kept with its owner in front, because the voucher
 * is read by others, for whom a bare key would name another file. Only files of the owner's account are
 * looked for; one of another account reads as not found, so nobody tests which keys it holds.
 */
async function resolveFiles(storage: Storage, ownerGhii: string, principal: string, keys: string[]): Promise<{ keys: string[]; missing: string[] }> {
  const account = localAccountName(ownerGhii);
  const out: string[] = [];
  const missing: string[] = [];
  for (const raw of keys) {
    const { gaii, key } = parseFileRef(raw, ownerGhii);
    const own = localAccountName(gaii) === account;
    if (own && await storage.getStorageFile(gaii, key)) { out.push(raw); continue; }
    if (own && gaii === ownerGhii && principal !== ownerGhii && await storage.getStorageFile(principal, key)) {
      out.push(fileRefFor(principal, key));
      continue;
    }
    out.push(raw);
    missing.push(raw);
  }
  return { keys: out, missing };
}

/** A voucher that may be this one already booked: what a person needs to recognise it. */
export type LookAlike = Pick<VoucherRecord, 'id' | 'voucherNumber' | 'date' | 'description' | 'counterparty' | 'amountMinor' | 'source' | 'companyId'>;

/**
 * The vouchers of the same date, direction and amount that still count (no reversal, and not reversed),
 * in every book of the person: a receipt already booked to another company is one to notice too.
 */
async function lookAlikes(storage: Storage, ownerGhii: string, b: VoucherBody): Promise<LookAlike[]> {
  const sameDay = await storage.listVouchers({ ownerGhii, direction: b.direction, from: b.date, to: b.date, limit: 1000 });
  const out: LookAlike[] = [];
  for (const v of sameDay) {
    if (v.amountMinor !== b.amount_minor || v.reversesVoucherId || await reversalOf(storage, ownerGhii, v)) continue;
    out.push({ id: v.id, voucherNumber: v.voucherNumber, date: v.date, description: v.description, counterparty: v.counterparty, amountMinor: v.amountMinor, source: v.source, companyId: v.companyId ?? null });
    if (out.length === 10) break;
  }
  return out;
}

/** Whose books an entry goes into. */
export interface VoucherBooks {
  /** Null: the person's own books, or the shared books of an organism that no one company of theirs has. */
  company: { id: string; name: string } | null;
}

/** The books the request names, and the companies to choose from when it names none. */
async function booksFor(storage: Storage, ownerGhii: string, b: VoucherBody): Promise<{ target: Books; books: VoucherBooks; companies_to_choose?: Array<{ id: string; name: string }> }> {
  if (b.company_id) await requireOwnCompany(storage, ownerGhii, b.company_id);
  const target = await voucherBooksForWrite(storage, ownerGhii, { organismId: b.organism_id, companyId: b.company_id });
  if (b.organism_id || b.company_id) {
    const named = target.companyId ? await storage.getCompany(target.companyId) : undefined;
    return { target, books: { company: named ? { id: named.id, name: named.name } : null } };
  }
  const { rows } = await listOwnCompanies(storage, ownerGhii, 1, 50);
  return {
    target, books: { company: null },
    ...(rows.length ? { companies_to_choose: rows.map((c) => ({ id: c.id, name: c.name })) } : {}),
  };
}

export interface VoucherAnswer {
  /** False on a dry run: nothing was stored and no number was taken. */
  booked: boolean;
  /** The stored voucher, or on a dry run what would be stored. */
  voucher: VoucherRecord | Partial<VoucherRecord>;
  books: VoucherBooks;
  /** The person's companies, when the request named none. */
  companies_to_choose?: Array<{ id: string; name: string }>;
  possible_duplicates?: LookAlike[];
  files_not_found?: string[];
}

/** Book a receipt or a manual entry into the books of `ownerGhii`. `principal` is the caller, whose own files may be named. */
export async function bookVoucherRequest(storage: Storage, ownerGhii: string, b: VoucherBody, principal: string): Promise<VoucherAnswer> {
  if (b.vat && b.vat_breakdown) throw new FinanceError('INVALID_VOUCHER', 400, 'Give vat or vat_breakdown, not both');
  const { target, ...where } = await booksFor(storage, ownerGhii, b);
  const vatBreakdown = b.vat ? await vatFromGross(storage, b.date, b.amount_minor, b.vat) : b.vat_breakdown;
  const files = await resolveFiles(storage, ownerGhii, principal, b.attachments ?? []);
  // Read before the write, so that the voucher itself is not among them.
  const duplicates = await lookAlikes(storage, ownerGhii, b);
  const input: VoucherInput = {
    ...target, date: b.date, description: b.description, direction: b.direction, source: b.source,
    amountMinor: b.amount_minor, currency: b.currency, vatBreakdown,
    counterparty: b.counterparty ?? null, invoiceId: b.invoice_id ?? null,
    attachments: files.keys, paymentMethod: b.payment_method ?? null,
  };
  const notes = {
    ...where,
    ...(duplicates.length ? { possible_duplicates: duplicates } : {}),
    ...(files.missing.length ? { files_not_found: files.missing } : {}),
  };
  if (b.dry_run) {
    await assertVoucherInput(storage, input);
    // The year is only read: fiscalYearForDate makes one that is missing, and a dry run stores nothing.
    const year = yearIn(await storage.listFiscalYears(ownerGhii), target, b.date);
    if (year?.locked) throw new FinanceError('FISCAL_YEAR_LOCKED', 409, `Fiscal year ${year.label} is locked; new vouchers are rejected`);
    return { booked: false, voucher: { ...input, currency: b.currency ?? 'EUR', vatBreakdown: vatBreakdown ?? [] }, ...notes };
  }
  return { booked: true, voucher: await bookVoucher(storage, ownerGhii, input), ...notes };
}

/** Attach files to a booked voucher. A file that does not exist is attached as named and reported. */
export async function attachFiles(storage: Storage, ownerGhii: string, voucherId: string, keys: unknown, principal: string): Promise<{ voucher: VoucherRecord; files_not_found?: string[] }> {
  if (!Array.isArray(keys) || keys.length === 0 || keys.some((k) => typeof k !== 'string' || !k.trim() || k.length > 1024)) {
    throw new FinanceError('INVALID_ATTACHMENTS', 400, 'keys must be a non-empty array of storage keys (at most 1024 characters each)');
  }
  if (keys.length > 20) throw new FinanceError('TOO_MANY_ATTACHMENTS', 422, 'A voucher holds at most 20 attachments');
  const files = await resolveFiles(storage, ownerGhii, principal, keys as string[]);
  const voucher = await attachEvidence(storage, ownerGhii, voucherId, files.keys);
  return { voucher, ...(files.missing.length ? { files_not_found: files.missing } : {}) };
}
