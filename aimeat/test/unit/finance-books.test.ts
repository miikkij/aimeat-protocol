/**
 * @file test/unit/finance-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 44, the books: whose books a row goes to and which number it takes
 *   (F-8515dc25a2, F-d3ad97413a), fiscal years (F-b460e58002, F-12ea7b0667), reports and exports that hold
 *   every row (F-cbf6ddec86, F-398ba346f3, F-b3ef4f2140), one company's own VAT (F-7a5cf4f070), the day of
 *   the business (F-0d5144f239), a sum for each currency, and the Finvoice document (F-8af503587c).
 *
 *   The real routes on a storage of the test, with the caller's session put on the request. Runs on SQLite
 *   in memory, and on PostgreSQL too when DATABASE_URL is set (owners carry a run tag).
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-books.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-25 — A seller's name in capitals with Å, Ä and Ö is the same seller (security review portion 60).
 *   v1.0.1 — 2026-12-24 — The UTC day with no time zone set is tested with a seller in Sweden: a seller in
 *     Finland has Finnish time (finance-finnish-day.test.ts; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord, VoucherRecord } from '../../src/models/finance-schemas.js';
import { financeRouter } from '../../src/routes/finance.js';
import { financeLedgerRouter } from '../../src/routes/finance-ledger.js';
import { fiscalYearForDate } from '../../src/services/finance/fiscal-years.js';
import { buildFinvoiceXml } from '../../src/services/finance/finvoice.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

requirePostgresWhenAsked('finance-books');

const NODE = 'unit-books-001';
type TestStorage = Storage & { close(): void | Promise<void> };
type Body = Record<string, any>;
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

/** The names and the contents of a store-only ZIP. */
function unzip(zip: Buffer): Array<{ name: string; text: string }> {
  const out: Array<{ name: string; text: string }> = [];
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const name = zip.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    out.push({ name, text: zip.subarray(at + 30 + nameLength, at + 30 + nameLength + size).toString('utf8') });
    at += 30 + nameLength + size;
  }
  return out;
}

describe.each(names)('%s: the books', provider => {
  let storage: TestStorage;
  let name: string;
  let owner: string;
  let config: AimeatConfig;
  let server: Server;
  let base: string;
  /** Who calls: the owner in person, or an agent of theirs. */
  let session: Record<string, unknown>;

  beforeAll(async () => {
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = session as unknown as typeof req.auth; next(); });
    app.use(financeRouter(config, providers.get(provider)!));
    app.use(financeLedgerRouter(config, providers.get(provider)!));
    server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));

  beforeEach(() => {
    resetVatSeedCache();
    storage = providers.get(provider)!;
    name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    session = { sub: name, owner: name, roles: ['owner'], scopes: ['*'], type: 'owner', exp: Math.floor(Date.now() / 1000) + 3600 };
  });

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; data: Body; bytes: Buffer }> => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const bytes = Buffer.from(await res.arrayBuffer());
    let data: Body = {};
    if ((res.headers.get('content-type') ?? '').includes('json')) { const j = JSON.parse(bytes.toString('utf8')); data = j.data ?? j.error ?? {}; }
    return { status: res.status, data, bytes };
  };
  const refused = async (method: string, path: string, body?: unknown) => { const r = await call(method, path, body); return { status: r.status, code: r.data.code }; };

  /** A company of the owner, with an organism of its own unless told otherwise. */
  const company = async (label: string, organismId: string | null = `org-${label}-${name}`, businessId: string | null = null): Promise<{ id: string; organismId: string | null; name: string }> => {
    const now = new Date().toISOString();
    const row = {
      id: randomUUID(), slug: `${label}-${name}`.toLowerCase(), ownerGhii: owner, name: `${label} Oy`, description: null, descriptionProvenanceId: null,
      organismId, frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId, vatId: null, streetAddress: null, postalCode: null, city: null,
      country: 'FI', email: null, phone: null, iban: 'FI2112345600000785', bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
      status: 'active', createdAt: now, updatedAt: now,
    };
    await storage.createCompany(row as unknown as Parameters<Storage['createCompany']>[0]);
    return row;
  };
  const LINES = [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
  const BUYER = { name: 'Bob Oy', country: 'FI' };
  const invoice = async (of: Body = {}): Promise<Body> => {
    const made = await call('POST', '/v1/finance/invoices', { ...(of.company_id ? {} : { seller: { name: 'Alice Remontti', country: 'FI', iban: 'FI2112345600000785' } }), buyer: BUYER, lines: LINES, ...of });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const sent = await call('POST', `/v1/finance/invoices/${made.data.invoice.id}/send`, { delivery_method: 'manual' });
    expect(sent.status, JSON.stringify(sent.data)).toBe(200);
    return sent.data.invoice;
  };
  const voucher = (of: Body = {}) => call('POST', '/v1/finance/vouchers', {
    date: '2026-06-15', description: 'Myynti', direction: 'income', source: 'manual', amount_minor: 12_550,
    vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10_000, vatMinor: 2_550 }], ...of,
  });
  const report = async (query = '') => (await call('GET', `/v1/finance/pnl?from=2026-01&to=2026-12${query}`)).data.report as Body;

  describe('whose books a row goes to', () => {
    it('ATTACK: an organism that is nobody\'s is refused for an invoice, a voucher and a fiscal year', async () => {
      const odd = { organism_id: 'org-made-up' };
      expect(await refused('POST', '/v1/finance/invoices', { seller: { name: 'Alice' }, buyer: BUYER, lines: LINES, ...odd })).toEqual({ status: 422, code: 'UNKNOWN_BOOKS' });
      expect(await refused('POST', '/v1/finance/vouchers', { date: '2026-06-15', description: 'x', direction: 'income', source: 'manual', amount_minor: 100, ...odd })).toEqual({ status: 422, code: 'UNKNOWN_BOOKS' });
      expect(await refused('POST', '/v1/finance/fiscal-years', { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31', ...odd })).toEqual({ status: 422, code: 'UNKNOWN_BOOKS' });
      expect(await storage.countInvoices({ ownerGhii: owner })).toBe(0);
      expect(await storage.listVouchers({ ownerGhii: owner })).toHaveLength(0);
      expect(await storage.listFiscalYears(owner)).toHaveLength(0);
    });

    it('a seller written in capitals, Å, Ä and Ö included, is the same seller, and another name is not', async () => {
      for (const seller of ['ÅÄKKÖSET OY', 'Ååkköset Oy']) await call('POST', '/v1/finance/invoices', { seller: { name: seller, country: 'FI' }, buyer: BUYER, lines: LINES });
      const of = (seller: string) => storage.countInvoices({ ownerGhii: owner, books: { otherOrganismIds: [], seller: { name: seller } } });
      expect(await of('Åäkköset Oy')).toBe(1);
      expect(await of(' åäkköset oy ')).toBe(1);
      expect(await of('Akkoset Oy')).toBe(0);
    });

    it('ATTACK: a company that gets an organism goes on from its last number', async () => {
      const acme = await company('Acme', null, '1234567-1');
      const first = await invoice({ company_id: acme.id });
      await storage.patchCompany(acme.id, { organismId: `org-late-${name}` });
      const second = await invoice({ company_id: acme.id });
      expect([first.invoiceNumber, second.invoiceNumber].map((n) => n.split('-')[1])).toEqual(['1', '2']);
    });

    it('USE KEPT: two companies have a number 1 each, company_id books a voucher, and old rows with an unknown company are read', async () => {
      const [acme, beta] = [await company('Acme'), await company('Beta')];
      expect((await invoice({ company_id: acme.id })).invoiceNumber.split('-')[1]).toBe('1');
      expect((await invoice({ company_id: beta.id })).invoiceNumber.split('-')[1]).toBe('1');
      const v = await voucher({ company_id: beta.id });
      expect(v).toMatchObject({ status: 201, data: { voucher: { organismId: beta.organismId } } });
      expect((await voucher({ organism_id: beta.organismId })).status).toBe(201);
      const old = { ...(v.data.voucher as VoucherRecord), id: randomUUID(), organismId: 'org-of-old-times', voucherNumber: 900 };
      await storage.createVoucher(old);
      expect((await call('GET', `/v1/finance/vouchers/${old.id}`)).data.voucher.organismId).toBe('org-of-old-times');
    });

    it('ATTACK: one company\'s result is shown with its own VAT', async () => {
      const [acme, beta] = [await company('Acme'), await company('Beta')];
      await voucher({ company_id: acme.id });
      await voucher({ company_id: beta.id, amount_minor: 125_500, vat_breakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 100_000, vatMinor: 25_500 }] });
      expect(await report(`&company=${acme.id}`)).toMatchObject({ resultMinor: 10_000, vatPayableMinor: 2_550, aiCostScope: 'account' });
      expect(await report()).toMatchObject({ resultMinor: 110_000, vatPayableMinor: 28_050 });
    });
  });

  describe('fiscal years', () => {
    it('ATTACK: a day that does not exist opens no year', async () => {
      await call('POST', '/v1/finance/fiscal-years', { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' });
      expect(await refused('POST', '/v1/finance/vouchers', { date: '2026-12-99', description: 'x', direction: 'expense', source: 'manual', amount_minor: 100 })).toEqual({ status: 400, code: 'INVALID_DATE' });
      expect(await refused('POST', '/v1/finance/fiscal-years', { label: '2027', start_date: '2027-02-30', end_date: '2027-12-31' })).toEqual({ status: 400, code: 'INVALID_FISCAL_YEAR' });
      expect(await storage.listFiscalYears(owner)).toHaveLength(1);
    });

    it('ATTACK: a booking after a locked year that ends in June does not open a year over it', async () => {
      const made = await call('POST', '/v1/finance/fiscal-years', { label: '2026/27', start_date: '2026-07-01', end_date: '2027-06-30' });
      expect((await call('POST', `/v1/finance/fiscal-years/${made.data.fiscal_year.id}/lock`, { locked: true })).status).toBe(200);
      expect((await voucher({ date: '2027-08-15' })).status).toBe(201);
      expect(await refused('POST', '/v1/finance/vouchers', { date: '2027-03-15', description: 'x', direction: 'expense', source: 'manual', amount_minor: 100 })).toEqual({ status: 409, code: 'FISCAL_YEAR_LOCKED' });
      const next = (await storage.listFiscalYears(owner)).find((y) => !y.locked)!;
      expect(next).toMatchObject({ startDate: '2027-07-01', endDate: '2028-06-30', label: '2027/28' });
    });

    it('ATTACK: two first bookings make one year, and their voucher numbers are 1 and 2', async () => {
      const both = await Promise.all([voucher(), voucher({ date: '2026-07-01' })]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      expect(await storage.listFiscalYears(owner)).toHaveLength(1);
      expect(both.map((r) => r.data.voucher.voucherNumber).sort()).toEqual([1, 2]);
      const more = await Promise.all([1, 2, 3].map(() => fiscalYearForDate(storage, owner, '2031-05-05', { companyId: null, organismId: null })));
      expect(new Set(more.map((y) => y.id)).size).toBe(1);
    });

    it('USE KEPT: the owner locks a year and opens it again, and an agent does neither', async () => {
      const id = (await call('POST', '/v1/finance/fiscal-years', { label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' })).data.fiscal_year.id;
      const lock = `/v1/finance/fiscal-years/${id}/lock`;
      expect((await call('POST', lock, { locked: true })).data.fiscal_year.locked).toBe(true);
      expect((await call('POST', lock, { locked: false })).data.fiscal_year.locked).toBe(false);
      expect((await call('POST', lock, { locked: true })).status).toBe(200);
      session = { ...session, sub: `claude#${owner}`, roles: ['agent'], type: 'agent', scopes: ['finance:write', 'finance:read'] };
      expect(await refused('POST', lock, { locked: false })).toEqual({ status: 403, code: 'ACCESS_DENIED' });
      expect((await storage.getFiscalYear(id))?.locked).toBe(true);
    });

    it('USE KEPT: the first booking needs no year, and a year of a second company runs beside it', async () => {
      const acme = await company('Acme');
      expect((await voucher()).status).toBe(201);
      expect((await voucher({ company_id: acme.id })).data.voucher.voucherNumber).toBe(1);
      expect((await storage.listFiscalYears(owner)).map((y) => [y.organismId, y.label])).toEqual(expect.arrayContaining([[null, '2026'], [acme.organismId, '2026']]));
      expect(await refused('POST', '/v1/finance/fiscal-years', { label: 'again', start_date: '2026-06-01', end_date: '2027-05-31' })).toEqual({ status: 409, code: 'FISCAL_YEAR_OVERLAP' });
    });
  });

  describe('the day where the business is', () => {
    it('ATTACK: an invoice sent at 00:30 on 1 January in Helsinki is an invoice of 1 January', async () => {
      const at = new Date().toISOString();
      await storage.createGHII({ ghii: owner, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
      await storage.updateGHII(owner, { timezone: 'Europe/Helsinki' });
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T22:30:00Z') });
      try {
        const inv = await invoice();
        expect(inv).toMatchObject({ invoiceDate: '2027-01-01', invoiceNumber: '2027-1', dueDate: '2027-01-15' });
      } finally { vi.useRealTimers(); }
    });

    it('USE KEPT: with no time zone chosen the day of a seller outside Finland is the UTC day, as before', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T22:30:00Z') });
      try { expect((await invoice({ seller: { name: 'Alice Remontti', country: 'SE', iban: 'FI2112345600000785' } })).invoiceDate).toBe('2026-12-31'); } finally { vi.useRealTimers(); }
    });
  });

  describe('a report and an export hold every row', () => {
    /** Rows of a voucher as storage keeps it: more than one read, and past the limit the reports stopped at. */
    const many = async (n: number, of: Partial<VoucherRecord> = {}): Promise<void> => {
      const first = (await voucher()).data.voucher as VoucherRecord;
      for (let i = 0; i < n - 1; i++) {
        await storage.createVoucher({ ...first, id: randomUUID(), voucherNumber: i + 2, amountMinor: 100, vatBreakdown: [], ...of });
      }
    };

    it.runIf(provider === 'sqlite')('ATTACK: 10 050 vouchers are in the result and in the CSV', async () => {
      await many(10_050);
      expect(await report()).toMatchObject({ voucherCount: 10_050, resultMinor: 10_000 + 10_049 * 100 });
      const csv = (await call('GET', '/v1/finance/export/vouchers.csv')).bytes.toString('utf8');
      expect(csv.trim().split('\r\n')).toHaveLength(10_051);
    }, 120_000);

    it('every voucher once over the end of a page, the lowest number first', async () => {
      await many(1_003);
      const csv = (await call('GET', '/v1/finance/export/vouchers.csv')).bytes.toString('utf8').trim().split('\r\n').slice(1);
      expect(csv.map((r) => Number(r.split(';')[0]))).toEqual(Array.from({ length: 1_003 }, (_, i) => i + 1));
      expect((await report()).voucherCount).toBe(1_003);
    }, 60_000);

    it('ATTACK: two companies\' invoice 1 are two files, and an invoice without a Finvoice is named with the reason', async () => {
      const [acme, beta] = [await company('Acme'), await company('Beta')];
      const a = await invoice({ company_id: acme.id });
      const b = await invoice({ company_id: beta.id });
      const c = await invoice();
      const bare = await storage.getInvoice(c.id) as InvoiceRecord;
      await storage.createInvoice({ ...bare, id: randomUUID(), numberSeq: 990, invoiceNumber: '2026-990', referenceNumber: null, status: 'sent' });
      const files = unzip((await call('GET', '/v1/finance/export/finvoice.zip')).bytes);
      const xmls = files.filter((f) => f.name.endsWith('.xml'));
      expect(new Set(files.map((f) => f.name)).size).toBe(files.length);
      expect(xmls).toHaveLength(3);
      expect([a, b, c].map((i) => xmls.filter((f) => f.text.includes(`<SellerOrganisationName>${i.seller.name}<`)).length)).toEqual([1, 1, 1]);
      const missing = files.at(-1)!;
      expect(missing.name).toBe('puuttuvat-laskut.txt');
      expect(missing.text).toContain('2026-990');
    });

    it('USE KEPT: the exports keep their columns in their places, and the period narrows them', async () => {
      await voucher();
      await voucher({ date: '2026-09-01', description: '=cmd', amount_minor: 100, vat_breakdown: undefined });
      const rows = (await call('GET', '/v1/finance/export/vouchers.csv?from=2026-09-01')).bytes.toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(rows[0].split(';').slice(0, 7)).toEqual(['tositenumero', 'paivays', 'selite', 'suunta', 'lahde', 'summa_eur', 'valuutta']);
      expect(rows).toHaveLength(2);
      expect(rows[1].split(';').slice(0, 7)).toEqual(['2', '2026-09-01', "'=cmd", 'tulo', 'manual', '1,00', 'EUR']);
    });
  });

  describe('several currencies', () => {
    it('ATTACK: euros and dollars are never one sum, in the result, in the VAT report and in the CSV', async () => {
      await voucher();
      await voucher({ currency: 'USD', amount_minor: 7_000, vat_breakdown: undefined });
      await voucher({ currency: 'USD', direction: 'expense', amount_minor: 2_000, vat_breakdown: undefined });
      const r = await report();
      expect(r).toMatchObject({ currency: 'EUR', totalIncomeMinor: 10_000, resultMinor: 10_000 });
      expect(r.byCurrency).toEqual([
        expect.objectContaining({ currency: 'EUR', totalIncomeMinor: 10_000, totalExpenseMinor: 0, resultMinor: 10_000, vatPayableMinor: 2_550 }),
        expect.objectContaining({ currency: 'USD', totalIncomeMinor: 7_000, totalExpenseMinor: 2_000, resultMinor: 5_000, vatPayableMinor: 0 }),
      ]);
      const vat = (await call('GET', '/v1/finance/vat-report?from=2026-01&to=2026-12')).data.report;
      expect(vat.byCurrency.map((c: Body) => c.currency)).toEqual(['EUR', 'USD']);
      expect(vat.vatPayableMinor).toBe(2_550);
      const csv = (await call('GET', '/v1/finance/export/vouchers.csv')).bytes.toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n').map((l) => l.split(';'));
      const [eur, own] = [csv[0].indexOf('summa_eur'), csv[0].indexOf('summa_valuutassa')];
      expect(csv.slice(1).map((l) => [l[eur], l[own]])).toEqual([['125,50', '125,50'], ['', '70,00'], ['', '20,00']]);
    });

    it('USE KEPT: a period with one currency reads as before, whichever currency it is', async () => {
      await voucher({ currency: 'USD', amount_minor: 7_000, vat_breakdown: undefined });
      const r = await report();
      expect(r).toMatchObject({ currency: 'USD', totalIncomeMinor: 7_000, resultMinor: 7_000, voucherCount: 1 });
      expect(r.byCurrency).toHaveLength(1);
      expect((await call('GET', '/v1/finance/pnl?from=2025-01&to=2025-12')).data.report).toMatchObject({ currency: 'EUR', resultMinor: 0, income: [], expenses: [], voucherCount: 0 });
      expect(await refused('GET', '/v1/finance/pnl?from=2026-13&to=2026-13')).toEqual({ status: 400, code: 'INVALID_PERIOD' });
    });
  });

  describe('the Finvoice document', () => {
    it('ATTACK: control characters in a text do not make a document nobody can read', async () => {
      const inv = await invoice({ buyer: { name: 'Bob\u0007 Oy', country: 'FI' }, lines: [{ ...LINES[0], description: 'Ty\u000bö <1 & 2>' }] });
      const stored = await storage.getInvoice(inv.id) as InvoiceRecord;
      // middleware/input-junk.ts refuses NUL and a lone surrogate in a request; the builder drops them from any record.
      const xml = buildFinvoiceXml({ ...stored, buyer: { ...stored.buyer, name: `${stored.buyer.name}\u0000` }, lines: stored.lines.map((l) => ({ ...l, description: `${l.description}\ud800` })) });
      // eslint-disable-next-line no-control-regex -- the characters XML 1.0 has no place for are what is looked for
      expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/);
      expect(() => encodeURIComponent(xml)).not.toThrow(); // it throws on a lone surrogate
      expect(xml).toContain('Työ &lt;1 &amp; 2&gt;');
      expect(xml).toContain('Bob Oy');
    });

    it('USE KEPT: a credit note names the invoice it is for', async () => {
      const inv = await invoice();
      const note = (await call('POST', `/v1/finance/invoices/${inv.id}/credit-note`, {})).data.invoice;
      await call('POST', `/v1/finance/invoices/${note.id}/send`, { delivery_method: 'manual' });
      const xml = (await call('GET', `/v1/finance/invoices/${note.id}/finvoice.xml`)).bytes.toString('utf8');
      expect(xml).toContain(`<OriginalInvoiceNumber>${inv.invoiceNumber}</OriginalInvoiceNumber>`);
    });
  });
});
