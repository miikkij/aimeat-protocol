/**
 * @file test/unit/finance-company-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's books on both storage providers, in the cases a request over HTTP does not reach
 *   reliably: receipts booked at the same moment to a company with no fiscal year yet share one year and
 *   one number series; a company that gets an organism keeps the invoices it sent before it; and the books
 *   of a deleted company can still be read by its owner and by nobody else.
 *   The path over HTTP and MCP is test/e2e-finance-company-books.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-company-books.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   v1.0.0 — 2026-12-23 — Initial (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { standingAccount } from '../helpers/standing-account.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCompany, deleteCompany } from '../../src/services/company/company-service.js';
import { bookVoucher } from '../../src/services/finance/vouchers.js';
import { resolveBooks, resolveInvoiceCompanyScope } from '../../src/services/finance/company-scope.js';

requirePostgresWhenAsked('finance-company-books');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const TODAY = new Date().toISOString().slice(0, 10);
const owner = (): string => `alice${randomUUID().slice(0, 8)}@test-node`;
const book = (s: Storage, who: string, companyId: string | null, organismId: string | null = null) => bookVoucher(s, who, {
  companyId, organismId, date: TODAY, description: 'Jauhot', direction: 'expense', source: 'receipt', amountMinor: 1255,
});

let seq = 0;
const company = async (s: Storage, who: string, name: string) => (await standingAccount(s, who), createCompany(s, who, {
  name, slug: `books-${randomUUID().slice(0, 12)}`, description: null, organismId: null, businessId: null, vatId: null, streetAddress: null, postalCode: null,
  city: null, country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null, vatStatus: null,
}));

/** A sent invoice whose seller block is as given. */
async function invoice(s: Storage, who: string, seller: { name: string; businessId?: string }, organismId: string | null = null): Promise<string> {
  const id = randomUUID(), at = new Date().toISOString();
  await s.createInvoice({
    id, ownerGhii: who, organismId, type: 'invoice', creditsInvoiceId: null, status: 'sent', numberSeq: ++seq, invoiceNumber: `2026-${seq}`,
    seller, buyer: { name: 'Asiakas Oy' }, lines: [], currency: 'EUR', totalNetMinor: 0, totalVatMinor: 0, totalGrossMinor: 0,
    vatBreakdown: [], referenceNumber: null, paymentTermsDays: 14, invoiceDate: TODAY, dueDate: TODAY, deliveryMethod: null,
    deliveryStatus: null, operatorMessageId: null, paidAt: null, paymentRef: null, fiscalYearId: null, notes: null, createdAt: at, updatedAt: at,
  } as unknown as InvoiceRecord);
  return id;
}

describe.each(names)('a company\'s books on %s', (provider) => {
  it('receipts booked at once to a new company get one fiscal year and their own numbers', async () => {
    const s = storageOf(provider), alice = owner();
    await book(s, alice, null); // her own year is there already, and is not the company's
    const c = await company(s, alice, 'Leipomo Oy');
    const vouchers = await Promise.all([1, 2, 3, 4].map(() => book(s, alice, c.id)));
    const years = (await s.listFiscalYears(alice)).filter((y) => y.companyId === c.id);
    expect(years).toHaveLength(1);
    expect(vouchers.map((v) => v.voucherNumber).sort()).toEqual([1, 2, 3, 4]);
    // Closing that one year closes the company's books, and only them.
    await s.setFiscalYearLocked(years[0]!.id, true, new Date().toISOString());
    await expect(book(s, alice, c.id)).rejects.toMatchObject({ code: 'FISCAL_YEAR_LOCKED' });
    expect((await book(s, alice, null)).voucherNumber).toBe(2);
  });

  it('a company that gets an organism keeps the invoices it sent before it, and gets the organism\'s', async () => {
    const s = storageOf(provider), alice = owner(), org = `org-${randomUUID().slice(0, 8)}`;
    const c = await company(s, alice, 'Korjaamo Oy');
    const before = await invoice(s, alice, { name: ' korjaamo oy ' });
    const other = await invoice(s, alice, { name: 'Leipomo Oy' });
    const sameName = await invoice(s, alice, { name: 'Korjaamo Oy', businessId: '7654321-9' }); // another business
    const elsewhere = await invoice(s, alice, { name: 'Korjaamo Oy' }, 'org-other');
    const list = async () => {
      const q = { ownerGhii: alice, ...await resolveInvoiceCompanyScope(s, alice, c.id) };
      const ids = (await s.listInvoices(q)).map((i) => i.id);
      expect(await s.countInvoices(q)).toBe(ids.length);
      return ids;
    };
    expect(await list()).toContain(before);
    await s.updateCompany({ ...(await s.getCompany(c.id))!, organismId: org });
    const shared = await invoice(s, alice, { name: 'Jokin' }, org);
    expect((await list()).sort()).toEqual([before, shared].sort());
    for (const id of [other, sameName, elsewhere]) expect(await list()).not.toContain(id);
    // An invoice made before the company had its business id is still its own.
    await s.updateCompany({ ...(await s.getCompany(c.id))!, businessId: '1234567-1' });
    const withId = await invoice(s, alice, { name: 'Korjaamo', businessId: '1234567-1' });
    expect((await list()).sort()).toEqual([before, shared, withId].sort());
  });

  it('the books of a deleted company are read by its owner, and by nobody else', async () => {
    const s = storageOf(provider), alice = owner(), bob = owner();
    const c = await company(s, alice, 'Lopetettu Oy');
    const v = await book(s, alice, c.id);
    await book(s, alice, null);
    await expect(resolveBooks(s, bob, c.id)).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    await deleteCompany(s, alice, c.id);
    const books = await resolveBooks(s, alice, c.id);
    expect((await s.listVouchers({ ownerGhii: alice, books })).map((x) => x.id)).toEqual([v.id]);
    await expect(resolveBooks(s, bob, c.id)).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    await expect(resolveBooks(s, alice, randomUUID())).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
  });

  it('the invoices of a deleted company are told apart by one its books name, for its owner alone', async () => {
    const s = storageOf(provider), alice = owner(), bob = owner();
    const c = await company(s, alice, 'Lopetettu Oy');
    const paid = await invoice(s, alice, { name: 'Lopetettu Oy' }), unpaid = await invoice(s, alice, { name: 'Lopetettu Oy' });
    await invoice(s, alice, { name: 'Leipomo Oy' });
    await book(s, alice, c.id);
    await deleteCompany(s, alice, c.id);
    // Without a paid invoice in its books nothing says which ones were its own, and that is refused, not an empty list.
    await expect(resolveInvoiceCompanyScope(s, alice, c.id)).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    await bookVoucher(s, alice, { companyId: c.id, organismId: null, date: TODAY, description: 'Lasku', direction: 'income', source: 'invoice', amountMinor: 1255, invoiceId: paid });
    const rows = await s.listInvoices({ ownerGhii: alice, ...await resolveInvoiceCompanyScope(s, alice, c.id) });
    expect(rows.map((i) => i.id).sort()).toEqual([paid, unpaid].sort());
    await expect(resolveInvoiceCompanyScope(s, bob, c.id)).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
  });

  it('another company\'s invoice booked for the organism never stands for the deleted company', async () => {
    const s = storageOf(provider), alice = owner(), org = randomUUID();
    const c = await company(s, alice, 'Lopetettu Oy');
    await s.updateCompany({ ...(await s.getCompany(c.id))!, organismId: org });
    await company(s, alice, 'Leipomo Oy');
    const list = async () => (await s.listInvoices({ ownerGhii: alice, ...await resolveInvoiceCompanyScope(s, alice, c.id) })).map((i) => i.id).sort();
    const pay = (invoiceId: string) => bookVoucher(s, alice, { companyId: c.id, organismId: org, date: TODAY, description: 'Lasku', direction: 'income', source: 'invoice', amountMinor: 1255, invoiceId });
    await invoice(s, alice, { name: 'Lopetettu Oy' });
    await invoice(s, alice, { name: 'Leipomo Oy' });
    await pay(await invoice(s, alice, { name: 'Leipomo Oy' }, org));
    const own = await invoice(s, alice, { name: 'Lopetettu Oy' }, org);
    const before = await list();
    await deleteCompany(s, alice, c.id);
    // Only the bakery's invoice is paid here: whose the books were is not known, and that is refused.
    await expect(list()).rejects.toMatchObject({ code: 'COMPANY_NOT_FOUND' });
    await pay(own);
    expect(await list()).toEqual(before);
  });
});
