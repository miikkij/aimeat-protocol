/**
 * @file src/services/finance/company-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which company's books a finance READ is about: `?company=<id>` resolved to the
 *   organism id the finance records are already stamped with.
 *
 *   WHY THE KEY IS THE ORGANISM AND NOT THE COMPANY. Every finance record already carries a
 *   nullable `organismId`, on all three types and in both storage providers, and InvoiceQuery and
 *   VoucherQuery already filter on it. What was missing was anything that FILLED the filter in: no
 *   route ever passed it. `companyId` appears on no finance record at all, so keying on the company
 *   would have meant a column, a migration and a backfill to reach a filter that was already
 *   sitting there working.
 *
 *   READS ONLY, deliberately, and the same shape as resolveFinanceOwner beside it: an optional
 *   parameter, defaulting to everything the caller owns, validated against ownership, refused with
 *   403 rather than 404 when it is somebody else's. A mutation keeps taking its company from the
 *   record it is writing, because letting a query parameter decide which books an entry lands in is
 *   how an entry lands in the wrong ones.
 *
 *   ABSENT MEANS EVERYTHING, not "the ones with no company". An owner who has never split their
 *   companies sees exactly what they saw before, and one who has still gets a whole-account view
 *   when they ask for no company in particular.
 *   IT TAKES THE VALUE, NOT THE REQUEST. A service that reads `req.query` cannot be called by an
 *   MCP tool, and the door that cannot call it calls nothing instead — which is how a correct
 *   ownership check ends up enforced on one surface and absent on the other. Each door pulls its
 *   own parameter and hands the string over.
 *
 *   SINCE 2026-12-23 A VOUCHER AND A FISCAL YEAR CARRY THE COMPANY TOO (`companyId`, migration 0176).
 *   Keyed on the organism alone, every company with no organism booked into the person's own books, so
 *   two companies of one person shared one ledger and one VAT report. resolveBooks and booksOf* below are
 *   what vouchers, years, reports and exports use. An invoice needs no column: its seller block says which
 *   company it was made as. resolveCompanyScope stays for the outbound send log, which holds organisms.
 * @structure inBooks · booksOfCompany · booksOfOrganism · booksOfInvoice · resolveBooks ·
 *   resolveCompanyScope(storage, ownerGhii, companyId) -> string | undefined ·
 *   resolveInvoiceCompanyScope(storage, ownerGhii, companyId) -> InvoiceCompanyScope
 * @usage const books = await resolveBooks(storage, owner, req.query.company);
 *        const rows = await storage.listVouchers({ ownerGhii: owner, books, ... });
 * @version-history
 *   v1.2.0 — 2026-12-23 — Books: every company keeps its own, with or without an organism
 *     (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili). A company that gets an organism keeps its
 *     earlier invoices in its invoice reads, and the books of a deleted company can still be read.
 *   v1.1.0 — 2026-12-06 — resolveInvoiceCompanyScope: an invoice read of a company with no organism
 *     gives the invoices that company sent as itself, not none (the Companies page counted 0).
 *   v1.0.0 — 2026-08-23 — Initial (TARGET-072).
 */
import type { Storage } from '../../storage/interface.js';
import type { Books, InvoiceRecord } from '../../models/finance-schemas.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { FinanceError } from './errors.js';
import { sellerCompanyOf } from './finvoice-operator.js';

/** The value of `?company=` that names the person's own books: entries of no company and no organism. */
export const OWN_BOOKS = 'own';

/**
 * Whether a voucher or a fiscal year is in these books. A row that names a company is in that company's
 * books alone. A row that names none is in the books of its organism, which a company with that organism
 * reads as its own: every row booked before the company was recorded is one of those. The voucher
 * queries of both storage providers hold the same rule in SQL.
 */
export function inBooks(row: { companyId?: string | null; organismId?: string | null }, books: Books): boolean {
  if (row.companyId) return row.companyId === books.companyId;
  if (books.companyId && !books.organismId) return false;
  return (row.organismId ?? null) === books.organismId;
}

/** A company's own books. The organism stays in them, so that what was booked to it before is found. */
export function booksOfCompany(company: Pick<CompanyRecord, 'id' | 'organismId'>): Books {
  return { companyId: company.id, organismId: company.organismId ?? null };
}

/** The books an organism names: those of the person's one company with that organism, or its shared books. */
export async function booksOfOrganism(storage: Storage, ownerGhii: string, organismId: string): Promise<Books> {
  const own = await storage.listCompanies({ ownerGhii, organismId, limit: 2, offset: 0 });
  return { companyId: own.length === 1 ? own[0].id : null, organismId };
}

/** The books an invoice belongs to: those of the company it was made as, which its seller block names. */
export async function booksOfInvoice(storage: Storage, ownerGhii: string, invoice: Pick<InvoiceRecord, 'seller' | 'organismId'>): Promise<Books> {
  const seller = await sellerCompanyOf(storage, ownerGhii, invoice);
  const company = seller ? await storage.getCompany(seller.id) : undefined;
  // An organism on the invoice was chosen when it was made, and wins over a seller that keeps other books.
  if (invoice.organismId && company?.organismId !== invoice.organismId) return booksOfOrganism(storage, ownerGhii, invoice.organismId);
  return company ? booksOfCompany(company) : { companyId: null, organismId: null };
}

/**
 * The books a read is about: `?company=<id>` is that company's, `?company=own` the person's own, and
 * absent is every book (undefined). Refuses as resolveCompanyScope does, except that the books of a company
 * the person has deleted stay readable: the law keeps its vouchers, so its reports must still come out.
 */
export async function resolveBooks(storage: Storage, ownerGhii: string, companyId: unknown): Promise<Books | undefined> {
  const raw = typeof companyId === 'string' ? companyId.trim() : '';
  if (!raw) return undefined;
  if (raw === OWN_BOOKS) return { companyId: null, organismId: null };
  const company = await storage.getCompany(raw);
  if (company?.ownerGhii === ownerGhii) return booksOfCompany(company);
  // Only this owner's own vouchers are asked, so another owner's company answers as an unknown id does.
  const [kept] = company ? [] : await storage.listVouchers({ ownerGhii, books: { companyId: raw, organismId: null }, limit: 1 });
  if (!kept) throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  return { companyId: raw, organismId: kept.organismId };
}

/**
 * The organism whose books this read is about, or undefined for all of them.
 *
 * Throws FinanceError 403 when the company is not this owner's, and 404 when no such company
 * exists — the same two answers the company registry gives everywhere else, so a caller probing
 * ids learns nothing here it could not learn there.
 *
 * A company that exists, is theirs, and has NO organism yet is a real state rather than an error:
 * it has no books of its own, so the scope it names is empty. Answering with an id that matches
 * nothing is the honest result, and it is what `NO_BOOKS` below produces.
 */
export async function resolveCompanyScope(
  storage: Storage,
  ownerGhii: string,
  companyId: unknown,
): Promise<string | undefined> {
  const raw = typeof companyId === 'string' ? companyId.trim() : '';
  if (!raw) return undefined;

  const company = await storage.getCompany(raw);
  // Absent and not-yours answer the same way everywhere else in the company registry, and this
  // door does not become the one that tells a stranger which ids exist.
  if (!company || company.ownerGhii !== ownerGhii) {
    throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  }
  // A sentinel rather than undefined: undefined means "every book this owner has", and a company
  // with no organism has none of its own. Returning undefined here would quietly widen a scoped
  // read into a whole-account one, which is the failure this whole target exists to prevent.
  return company.organismId ?? 'no-books';
}

/** How an invoice read narrows to one company: the invoices it sent as itself, and its organism's. */
export type InvoiceCompanyScope = { organismId?: string; seller?: { businessId?: string | null; name: string } };

/**
 * The seller a deleted company sent its invoices as, read from the paid invoices in its books. One with no
 * organism is there because the company sent it (booksOfInvoice). One with an organism may be another
 * company's, booked here for the organism, so it counts only when no company the owner still has is its
 * seller, and when all such invoices name one seller. Otherwise undefined: nothing says it for sure.
 */
async function deletedSeller(storage: Storage, ownerGhii: string, invoiceIds: string[]): Promise<InvoiceRecord | undefined> {
  const maybe = new Map<string, InvoiceRecord>();
  for (const id of invoiceIds) {
    const invoice = await storage.getInvoice(id);
    if (!invoice || invoice.ownerGhii !== ownerGhii) continue;
    if (!invoice.organismId) return invoice;
    maybe.set((invoice.seller.businessId || invoice.seller.name).trim().toLowerCase(), invoice);
  }
  const gone: InvoiceRecord[] = [];
  for (const invoice of maybe.values()) if (!await sellerCompanyOf(storage, ownerGhii, invoice)) gone.push(invoice);
  return gone.length === 1 ? gone[0] : undefined;
}

/** The invoices of a company its owner deleted. Only this owner's own vouchers are asked. */
async function deletedCompanyInvoices(storage: Storage, ownerGhii: string, companyId: string): Promise<InvoiceCompanyScope> {
  const kept = await storage.listVouchers({ ownerGhii, books: { companyId, organismId: null }, limit: 1000 });
  if (!kept.length) throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  const invoice = await deletedSeller(storage, ownerGhii, [...new Set(kept.flatMap((v) => v.invoiceId ?? []))]);
  if (!invoice) {
    throw new FinanceError('COMPANY_NOT_FOUND', 404, 'This company was deleted, and no paid invoice in its books says which invoices were its own. Read the invoices without a company.');
  }
  const organismId = kept.find((v) => v.organismId)?.organismId;
  return { ...(organismId ? { organismId } : {}), seller: { businessId: invoice.seller.businessId, name: invoice.seller.name } };
}

/**
 * The invoices a `?company=` read is about: the ones whose seller block is this company, matched as
 * finvoice-operator.ts sellerCompanyOf matches it, which also decides whose books the payment goes into.
 * A company with an organism has that organism's invoices too, and keeps those it sent before it got the
 * organism. Same refusals as resolveCompanyScope. A company the person has deleted has no name or business
 * id left to match by, so they are read from an invoice its kept vouchers name.
 */
export async function resolveInvoiceCompanyScope(storage: Storage, ownerGhii: string, companyId: unknown): Promise<InvoiceCompanyScope> {
  const raw = typeof companyId === 'string' ? companyId.trim() : '';
  if (!raw) return {};
  const company = await storage.getCompany(raw);
  if (!company) return deletedCompanyInvoices(storage, ownerGhii, raw);
  if (company.ownerGhii !== ownerGhii) {
    throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  }
  return { ...(company.organismId ? { organismId: company.organismId } : {}), seller: { businessId: company.businessId, name: company.name } };
}
