/**
 * @file test/unit/finance-finnish-day.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The day of an invoice, a voucher and a quote of a seller in Finland whose owner has set no
 *   time zone: Finnish time. A time zone the owner has set comes first, also UTC, and a seller with no
 *   country or in another one keeps the UTC day. The clock stands at 2026-12-31T22:30Z, which is 00:30 on
 *   1 January 2027 in Helsinki.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-finnish-day.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { InvoiceRecord, VoucherRecord } from '../../src/models/finance-schemas.js';
import { createCreditNote, createDraft, markPaid, send } from '../../src/services/finance/invoice-service.js';
import { bookVoucher, reverseVoucher } from '../../src/services/finance/vouchers.js';
import { createQuoteDraft, markQuoteSent } from '../../src/services/quotes/quote-service.js';
import { bookSaleIncome } from '../../src/commerce/sale-income.js';
import { dayReader } from '../../src/services/finance/business-day.js';
import { eachInvoice } from '../../src/services/finance/book-rows.js';
import { invoicesCsv } from '../../src/services/finance/export.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-finnish-day-001';
const NEW_YEAR_IN_HELSINKI = new Date('2026-12-31T22:30:00Z');

let storage: Storage & { close(): void | Promise<void> };
let owner: string;
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => {
  resetVatSeedCache();
  owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
  vi.useFakeTimers({ toFake: ['Date'], now: NEW_YEAR_IN_HELSINKI });
});
afterEach(() => { vi.useRealTimers(); });

const buyer = { name: 'Bob Oy', country: 'FI' };
const lines = [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
const seller = (country?: string) => ({ name: 'Alice Oy', iban: 'FI2112345600000785', ...(country ? { country } : {}) });

const sentInvoice = async (country?: string): Promise<InvoiceRecord> =>
  send(storage, owner, (await createDraft(storage, owner, { seller: seller(country), buyer, lines })).id, 'manual');
const vouchers = (): Promise<VoucherRecord[]> => storage.listVouchers({ ownerGhii: owner, limit: 50 });
const yearOf = async (id: string | null): Promise<string | undefined> => (id ? (await storage.getFiscalYear(id))?.label : undefined);
async function ownerWithZone(timezone: string): Promise<void> {
  const at = new Date().toISOString();
  const name = owner.split('@')[0] as string;
  await storage.createGHII({ ghii: owner, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.updateGHII(owner, { timezone });
}
async function company(country: string | null): Promise<string> {
  const at = new Date().toISOString();
  const id = randomUUID();
  await storage.createCompany({
    id, slug: `c-${id}`, ownerGhii: owner, name: 'Alice Oy', description: null, descriptionProvenanceId: null, organismId: null,
    frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null,
    city: null, country, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
    status: 'active', createdAt: at, updatedAt: at,
  } as unknown as Parameters<Storage['createCompany']>[0]);
  return id;
}
const sale = () => bookSaleIncome(storage, { sellerGhii: owner, payment: `pay-${owner}`, amount: 9_000_000, currency: 'EUR', what: 'Raportti', test: false });

describe('a seller in Finland whose owner has set no time zone', () => {
  it('sends the invoice on 1 January, in the fiscal year 2027, and its payment is booked on the same day', async () => {
    const inv = await sentInvoice('FI');
    expect(inv).toMatchObject({ invoiceDate: '2027-01-01', dueDate: '2027-01-15', invoiceNumber: '2027-1' });
    expect(await yearOf(inv.fiscalYearId)).toBe('2027');
    await markPaid(storage, owner, inv.id);
    const [voucher] = await vouchers();
    expect(voucher.date).toBe('2027-01-01');
    expect(await yearOf(voucher.fiscalYearId)).toBe('2027');
  });

  it('has the same day on the credit note, the reversal, the quote and the paid column of the export', async () => {
    const inv = await sentInvoice('fi');
    await markPaid(storage, owner, inv.id);
    const [paid] = await vouchers();
    const rows: string[] = [];
    for await (const row of invoicesCsv(eachInvoice(storage, { ownerGhii: owner }), await dayReader(storage, owner))) rows.push(row);
    expect(rows[1]?.split(';')[12]).toBe('2027-01-01');
    expect((await reverseVoucher(storage, owner, paid.id, 'virhe')).date).toBe('2027-01-01');
    const other = await sentInvoice('FI');
    expect((await send(storage, owner, (await createCreditNote(storage, owner, other.id)).id, 'manual')).invoiceDate).toBe('2027-01-01');
    const quote = await markQuoteSent(storage, await createQuoteDraft(storage, owner, { title: 'Tarjous', seller: seller('FI'), buyer, lines }));
    expect(quote.quoteDate).toBe('2027-01-01');
  });

  it('has the same day on a sale through the checkout when all companies of the owner are in Finland', async () => {
    await company('FI');
    await sale();
    expect((await vouchers()).map((v) => v.date)).toEqual(['2027-01-01']);
  });
});

describe('USE KEPT', () => {
  it.each([['UTC', '2026-12-31'], ['America/New_York', '2026-12-31'], ['Asia/Tokyo', '2027-01-01']])('a time zone the owner has set comes before the country: %s', async (zone, day) => {
    await ownerWithZone(zone);
    const inv = await sentInvoice('FI');
    await markPaid(storage, owner, inv.id);
    expect([inv.invoiceDate, (await vouchers())[0]?.date]).toEqual([day, day]);
  });

  it.each([[undefined], ['SE']])('a seller whose country is %s keeps the UTC day', async (country) => {
    const inv = await sentInvoice(country);
    await markPaid(storage, owner, inv.id);
    expect([inv.invoiceDate, await yearOf(inv.fiscalYearId), (await vouchers())[0]?.date]).toEqual(['2026-12-31', '2026', '2026-12-31']);
  });

  it('a sale through the checkout keeps the UTC day with no company, and with one that is not in Finland', async () => {
    await sale();
    expect((await vouchers()).map((v) => v.date)).toEqual(['2026-12-31']);
    owner = `bob${randomUUID().slice(0, 8)}@${NODE}`;
    await company('FI');
    await company('SE');
    await sale();
    expect((await vouchers()).map((v) => v.date)).toEqual(['2026-12-31']);
  });

  it('what is stored keeps its date: an invoice sent and a voucher booked before', async () => {
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    const inv = await sentInvoice('FI');
    const booked = await bookVoucher(storage, owner, { date: '2026-12-30', description: 'Kulu', direction: 'expense', source: 'manual', amountMinor: 1000 });
    vi.setSystemTime(NEW_YEAR_IN_HELSINKI);
    expect([(await storage.getInvoice(inv.id))?.invoiceDate, (await storage.getVoucher(booked.id))?.date]).toEqual(['2026-12-30', '2026-12-30']);
  });
});
