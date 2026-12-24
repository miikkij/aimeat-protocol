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
 *   A READ takes an optional parameter, defaulting to everything the caller owns, validated against
 *   ownership. A WRITE asks booksForWrite: which organism the row goes to, refused when it is not one
 *   the owner keeps books for. An invoice and a quote ask numberSeriesOf for their number series.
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
 *   resolveInvoiceCompanyScope(storage, ownerGhii, companyId) -> InvoiceCompanyScope ·
 *   booksForWrite and voucherBooksForWrite(storage, ownerGhii, named) · numberSeriesOf(storage, ownerGhii, row)
 * @usage const books = await resolveBooks(storage, owner, req.query.company);
 *        const rows = await storage.listVouchers({ ownerGhii: owner, books, ... });
 * @version-history
 *   v1.3.0 — 2026-12-23 — booksForWrite, voucherBooksForWrite and numberSeriesOf; a company's invoices are
 *     those of its organism and those it sent as itself (security review portion 44: F-8515dc25a2, F-d3ad97413a, C4, C5).
 *   v1.2.0 — 2026-12-23 — Books: every company keeps its own, with or without an organism
 *     (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili). A company that gets an organism keeps its
 *     earlier invoices in its invoice reads, and the books of a deleted company can still be read.
 *   v1.1.0 — 2026-12-06 — resolveInvoiceCompanyScope: an invoice read of a company with no organism
 *     gives the invoices that company sent as itself, not none (the Companies page counted 0).
 *   v1.0.0 — 2026-08-23 — Initial (TARGET-072).
 */
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type { Books, BooksMatch, InvoiceParty, InvoiceRecord, SellerMatch } from '../../models/finance-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { isOrgManager } from '../access-guard.js';
import { FinanceError } from './errors.js';
import { companyItWasSentAs, sellerCompaniesOf } from './finvoice-operator.js';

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

/**
 * The books an invoice belongs to: those of the company it was sent as, which its fiscal year names; a credit
 * note is in the books of the invoice it credits. When the year names no company, the seller block does, and when
 * that fits none of them surely the invoice is in the person's own books, as in its number series.
 */
export async function booksOfInvoice(
  storage: Storage, ownerGhii: string, invoice: Pick<InvoiceRecord, 'seller' | 'organismId'> & Partial<Pick<InvoiceRecord, 'fiscalYearId' | 'creditsInvoiceId'>>,
): Promise<Books> {
  const { fits, surely } = await sellerCompaniesOf(storage, ownerGhii, invoice);
  const seller = surely ?? (fits.length > 1 ? await companyItWasSentAs(storage, invoice, fits) : null);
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

/** How a read of invoices or quotes narrows to one company. Empty: every company's. */
export interface InvoiceCompanyScope { books?: BooksMatch }

const folded = (v: string | null | undefined): string => (v ?? '').trim().toLowerCase();
const present = <T>(v: T | null | undefined): v is T => v !== null && v !== undefined;

/** What the comparison needs of a company; a deleted one is put together from its kept books. */
type NamedCompany = Pick<CompanyRecord, 'id' | 'name' | 'organismId'> & { businessId?: string | null };

/** The owner's companies. An owner has a handful; the limit is the one the e-invoice path reads with. */
const companiesOf = (storage: Storage, ownerGhii: string): Promise<CompanyRecord[]> => storage.listCompanies({ ownerGhii, limit: 200 });

/**
 * How an invoice names this company as its seller: by the business id, or by the name when the company
 * has none. A business id that two of the owner's companies share does not tell them apart, so the name
 * is then compared too. A document that names no business id is from before the company had one, and is
 * the company's by its name when no other company of the owner has that name. One that names the business
 * id of another company of the owner is that company's, also when that company has another name now.
 */
function sellerMatchOf(company: NamedCompany, companies: CompanyRecord[]): SellerMatch {
  const id = folded(company.businessId);
  const others = companies.filter((c) => c.id !== company.id);
  if (!id) {
    const taken = [...new Set(others.filter((c) => folded(c.businessId)).map((c) => c.businessId as string))];
    return { name: company.name, ...(taken.length > 0 ? { notBusinessIds: taken } : {}) };
  }
  return {
    businessId: company.businessId as string,
    ...(others.some((c) => folded(c.businessId) === id) ? { name: company.name } : {}),
    ...(others.some((c) => folded(c.name) === folded(company.name)) ? {} : { nameWithoutId: company.name }),
  };
}

/** The same comparison on a record in memory. */
function sellerFits(seller: Pick<InvoiceParty, 'name' | 'businessId'>, m: SellerMatch): boolean {
  if (m.nameWithoutId !== undefined && !folded(seller.businessId) && folded(seller.name) === folded(m.nameWithoutId)) return true;
  return (m.businessId === undefined || folded(seller.businessId) === folded(m.businessId))
    && !m.notBusinessIds?.some((id) => folded(id) === folded(seller.businessId))
    && (m.name === undefined || folded(seller.name) === folded(m.name));
}

/**
 * One company's invoices or quotes: the rows of its organism, and the rows it sent as itself before it
 * had one (or under an organism it has left), found by the seller. A row that another of the owner's
 * companies keeps in its organism never belongs.
 */
function companyBooks(company: NamedCompany, companies: CompanyRecord[]): BooksMatch {
  return {
    ...(company.organismId ? { organismId: company.organismId } : {}),
    otherOrganismIds: companies.filter((c) => c.id !== company.id).map((c) => c.organismId).filter(present)
      .filter((id) => id !== company.organismId),
    seller: sellerMatchOf(company, companies),
  };
}

/** What a read of one company shows: companyBooks, where only a row of no organism belongs by its seller. */
function shownBooks(company: NamedCompany, companies: CompanyRecord[]): InvoiceCompanyScope {
  const { seller, ...books } = companyBooks(company, companies);
  return { books: { ...books, sellerRowsWithoutOrganism: true, seller: { ...seller, ...(folded(company.businessId) ? {} : { noBusinessId: true }) } } };
}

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
    maybe.set(folded(invoice.seller.businessId || invoice.seller.name), invoice);
  }
  const gone: InvoiceRecord[] = [];
  for (const invoice of maybe.values()) if ((await sellerCompaniesOf(storage, ownerGhii, invoice)).fits.length === 0) gone.push(invoice);
  return gone.length === 1 ? gone[0] : undefined;
}

/** The invoices of a company its owner deleted. Only this owner's own vouchers are asked. */
async function deletedCompanyInvoices(storage: Storage, ownerGhii: string, companyId: string, companies: CompanyRecord[]): Promise<InvoiceCompanyScope> {
  const kept = await storage.listVouchers({ ownerGhii, books: { companyId, organismId: null }, limit: 1000 });
  if (!kept.length) throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  const invoice = await deletedSeller(storage, ownerGhii, [...new Set(kept.flatMap((v) => v.invoiceId ?? []))]);
  if (!invoice) {
    throw new FinanceError('COMPANY_NOT_FOUND', 404, 'This company was deleted, and no paid invoice in its books says which invoices were its own. Read the invoices without a company.');
  }
  const organismId = kept.find((v) => v.organismId)?.organismId ?? null;
  return shownBooks({ id: companyId, name: invoice.seller.name, businessId: invoice.seller.businessId, organismId }, companies);
}

/**
 * The invoices and quotes a `?company=` read is about: those of the company's organism, and those of no
 * organism that name the company as their seller. The invoice list, its exports and the quotes ask this one
 * function. An organism on a row was chosen when the row was made, so a row under an organism the company
 * has left is not shown as the company's; its number still counts in the company's series (numberSeriesOf).
 * Same refusals as resolveCompanyScope. A company the person has deleted has no name or business id left to
 * match by, so they are read from an invoice its kept vouchers name.
 */
export async function resolveInvoiceCompanyScope(storage: Storage, ownerGhii: string, companyId: unknown): Promise<InvoiceCompanyScope> {
  const raw = typeof companyId === 'string' ? companyId.trim() : '';
  if (!raw) return {};
  const companies = await companiesOf(storage, ownerGhii);
  const company = companies.find((c) => c.id === raw) ?? await storage.getCompany(raw);
  if (!company) return deletedCompanyInvoices(storage, ownerGhii, raw, companies);
  if (company.ownerGhii !== ownerGhii) {
    throw new FinanceError('COMPANY_NOT_FOUND', 404, 'No such company');
  }
  return shownBooks(company, companies);
}

// ── Writes: whose books a row goes to ────────────────────────────────────────

/** Whether the owner may keep books for this organism: one of their companies is in it, or they run it. */
async function mayKeepBooksOf(storage: Storage, ownerGhii: string, organismId: string, companies: CompanyRecord[]): Promise<boolean> {
  if (companies.some((c) => c.organismId === organismId)) return true;
  return isOrgManager(storage, organismId, localAccountName(ownerGhii));
}

/**
 * The organism a new invoice, quote, voucher or fiscal year goes to, from the `organism_id` and
 * `company_id` a caller sent: null is the owner's own books. An organism that is no company of the owner
 * and that they do not run is refused, and so is one that is not the named company's. Every write asks
 * this function. Undefined when the caller named neither, so a change keeps the books a draft is in.
 */
export async function booksForWrite(
  storage: Storage, ownerGhii: string, named: { organismId?: string | null; companyId?: string },
): Promise<string | null | undefined> {
  const asked = named.organismId?.trim() || null;
  if (named.companyId) {
    const company = await storage.getCompany(named.companyId);
    if (!company || company.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Company not found');
    if (asked && asked !== company.organismId) {
      throw new FinanceError('BOOKS_MISMATCH', 422,
        'organism_id is not the organism of the company in company_id. Leave organism_id out: the company says whose books this belongs to.');
    }
    return company.organismId;
  }
  if (!asked) return named.organismId === undefined ? undefined : null;
  if (!(await mayKeepBooksOf(storage, ownerGhii, asked, await companiesOf(storage, ownerGhii)))) {
    throw new FinanceError('UNKNOWN_BOOKS', 422,
      'organism_id names no company of yours. Send company_id (aimeat_company_list or GET /v1/companies gives it), or leave both out for your own books.');
  }
  return asked;
}

/**
 * The books a new voucher or fiscal year goes into: the organism booksForWrite allows, and the company
 * whose own books those are. Neither named is the owner's own books.
 */
export async function voucherBooksForWrite(
  storage: Storage, ownerGhii: string, named: { organismId?: string | null; companyId?: string | null },
): Promise<Books> {
  const companyId = named.companyId || undefined;
  const organismId = await booksForWrite(storage, ownerGhii, { organismId: named.organismId, companyId });
  if (companyId) return { companyId, organismId: organismId ?? null };
  return organismId ? booksOfOrganism(storage, ownerGhii, organismId) : { companyId: null, organismId: null };
}

/** The number series a document takes its number from, and the documents that already have numbers in it. */
export interface NumberSeries {
  /** The end of the counter's name: `invoice:<key>` and `quote:<key>`. */
  key: string;
  books: BooksMatch;
  /** The organism the document is kept under. */
  organismId: string | null;
}

/**
 * Whose number series an invoice or a quote belongs to. Numbers run without a gap for each company, by
 * its record and not by its organism: a company that gets an organism later, or changes it, goes on from
 * its last number. The owner's own documents have a series of their own beside the companies'.
 *
 * A draft from before the check of booksForWrite can carry an organism that is nobody's: it goes to the
 * company its seller names, and is refused when there is none, because it would open a series and a
 * fiscal year of its own. The books of an invoice that was sent are known books, whatever became of the
 * company: its credit note names them in `sentIn`, and takes the next number of that organism's documents.
 */
export async function numberSeriesOf(
  storage: Storage, ownerGhii: string, row: { organismId: string | null; seller: InvoiceParty; creditsInvoiceId?: string | null },
  sentIn?: string | null,
): Promise<NumberSeries> {
  const companies = await companiesOf(storage, ownerGhii);
  const fits = (c: CompanyRecord): boolean => sellerFits(row.seller, sellerMatchOf(c, companies));
  const inOrganism = row.organismId ? companies.filter((c) => c.organismId === row.organismId) : [];
  const company = inOrganism.find(fits) ?? inOrganism[0];
  if (company) return { key: `company:${company.id}`, books: companyBooks(company, companies), organismId: row.organismId };
  const known = !!row.organismId && (row.organismId === sentIn || await mayKeepBooksOf(storage, ownerGhii, row.organismId, companies));
  // The seller's own company before the organism: a company that left this organism has one series all the same.
  // A credit note is numbered in the company its invoice was sent as (booksOfInvoice): with no organism always, and
  // with one when its seller fits several companies by now.
  const sentAs = async (): Promise<CompanyRecord | undefined> => {
    const several = row.organismId ? (await sellerCompaniesOf(storage, ownerGhii, row)).fits : [];
    const one = !row.organismId || several.length > 1 ? await companyItWasSentAs(storage, row, companies) : null;
    if (!one || (row.organismId && !several.some((c) => c.id === one.id))) return undefined;
    // Under the name its earlier documents carry, so that a series with no counter yet goes on from them, unless
    // another company has that name now: its documents are not in this series.
    const taken = companies.some((c) => c.id !== one.id && fits(c));
    return fits(one) || taken ? one : { ...one, name: row.seller.name };
  };
  // Of two companies of one name, a document with no organism is of the one that has none (sellerCompaniesOf).
  const bySeller = row.organismId
    ? companies.find(fits) ?? (row.creditsInvoiceId ? await sentAs() : undefined)
    : (row.creditsInvoiceId ? await sentAs() : undefined) ?? companies.find((c) => !c.organismId && fits(c)) ?? companies.find(fits);
  if (bySeller) {
    const organismId = known ? row.organismId : row.organismId ? bySeller.organismId : null;
    return { key: `company:${bySeller.id}`, books: companyBooks(bySeller, companies), organismId };
  }
  if (row.organismId && known) {
    // A credit note of a company that is gone: its number is above every number its seller has shown, and the
    // seller's documents from before it had this organism are not under the organism.
    const books: BooksMatch = sentIn === row.organismId
      ? {
        organismId: row.organismId, otherOrganismIds: companies.map((c) => c.organismId).filter(present),
        seller: folded(row.seller.businessId) ? { businessId: row.seller.businessId, nameWithoutId: row.seller.name } : { name: row.seller.name },
      }
      : { organismId: row.organismId, otherOrganismIds: [] };
    return { key: row.organismId, books, organismId: row.organismId };
  }
  if (row.organismId) {
    throw new FinanceError('UNKNOWN_BOOKS', 422,
      'This draft is kept for a company that is not yours (organism_id). Change the draft to one of your companies with company_id, or make it again for yourself, and send it then.');
  }
  return {
    key: 'own',
    books: { otherOrganismIds: companies.map((c) => c.organismId).filter(present), notSellers: companies.map((c) => sellerMatchOf(c, companies)) },
    organismId: null,
  };
}
