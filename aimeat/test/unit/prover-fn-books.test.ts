/**
 * @file test/unit/prover-fn-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run on the finance change of security review portion 44: books that were stored before
 *   the change (a fiscal year with a day that does not exist, a credit note of an invoice whose company is
 *   gone, a company that got its business id after its first invoices), and an invoice credited one unit at
 *   a time.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn-books.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord, VoucherRecord } from '../../src/models/finance-schemas.js';
import { applyOverdue, createCreditNote, createDraft, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, patchDraft, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { bookVoucher } from '../../src/services/finance/vouchers.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-fn-001';
let storage: Storage & { close(): void | Promise<void> };
let name: string;
let owner: string;
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false } as unknown as AimeatConfig;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => {
  resetVatSeedCache();
  name = `alice${randomUUID().slice(0, 8)}`;
  owner = `${name}@${NODE}`;
});

const outcome = (p: Promise<unknown>) => p.then(() => 'done', (e: { code?: string; message?: string }) => `${e.code ?? 'no code'}: ${e.message}`);
const seller = { name: 'Alice Oy', country: 'FI' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const line = (minor: number, quantityMilli = 1000) => ({ description: 'Tuoli', quantityMilli, unit: 'kpl', unitPriceMinor: minor, vatCodeId: 'fi-std-2550' });
const reach = { contacts: false };

const year = (startDate: string, endDate: string) => {
  const at = '2026-01-02T08:00:00.000Z';
  return storage.createFiscalYear({ id: randomUUID(), ownerGhii: owner, organismId: null, label: 'old', startDate, endDate, locked: false, lockedAt: null, createdAt: at, updatedAt: at });
};
const book = (date: string): Promise<VoucherRecord> => bookVoucher(storage, owner, { date, description: 'Myynti', direction: 'income', source: 'manual', amountMinor: 1_000 });

const company = async (businessId: string | null, organismId: string | null): Promise<string> => {
  const at = '2026-01-02T08:00:00.000Z';
  const row = {
    id: randomUUID(), slug: `alice-${name}`, ownerGhii: owner, name: 'Alice Oy', description: null, descriptionProvenanceId: null,
    organismId, frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId, vatId: null, streetAddress: null, postalCode: null, city: null,
    country: 'FI', email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
    status: 'active', createdAt: at, updatedAt: at,
  };
  await storage.createCompany(row as unknown as Parameters<Storage['createCompany']>[0]);
  return row.id;
};

describe('a fiscal year stored before the check of its days', () => {
  it('a year that ends on 2026-06-31: two bookings on 1 July go to one year that holds the day', async () => {
    await year('2025-07-01', '2026-06-31');
    const [a, b] = [await book('2026-07-01'), await book('2026-07-01')];
    const of = (await storage.getFiscalYear(a.fiscalYearId))!;
    expect({ holdsTheDay: of.startDate <= '2026-07-01' && '2026-07-01' <= of.endDate, years: (await storage.listFiscalYears(owner)).length, numbers: [a.voucherNumber, b.voucherNumber] })
      .toEqual({ holdsTheDay: true, years: 2, numbers: [1, 2] });
  });

  it('a year that ends on 2026-12-99: a booking of the next year is made', async () => {
    await year('2026-01-01', '2026-12-99');
    expect(await outcome(book('2027-01-15'))).toBe('done');
  });
});

describe('a credit note', () => {
  it('of an invoice whose company and organism are gone is sent', async () => {
    const id = await company('1234567-1', `org-${name}`);
    const made = await draftInvoice({ config, storage }, owner, { company_id: id, buyer, lines: [line(10_000)] }, reach);
    const { invoice } = await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
    await storage.deleteCompany(id);
    const note = await createCreditNote(storage, owner, invoice.id);
    const first = await outcome(send(storage, owner, note.id, 'manual'));
    // The way out the refusal names: the note goes to the owner's own books.
    if (first !== 'done') await patchDraft({ config, storage }, owner, note.id, { organism_id: null }, reach);
    const second = first === 'done' ? 'done' : await outcome(send(storage, owner, note.id, 'manual'));
    expect([first, second]).toContain('done');
    expect((await storage.getInvoice(invoice.id))?.status).toBe('credited');
  });

  it('of an invoice from the organism the company has left takes the company\'s next number', async () => {
    const id = await company('1234567-1', `org-${name}`);
    const sent = async (): Promise<InvoiceRecord> => {
      const made = await draftInvoice({ config, storage }, owner, { company_id: id, buyer, lines: [line(10_000)] }, reach);
      return (await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' })).invoice;
    };
    const first = await sent();
    await storage.patchCompany(id, { organismId: `org2-${name}` });
    await sent();
    const note = await send(storage, owner, (await createCreditNote(storage, owner, first.id)).id, 'manual');
    expect([note.invoiceNumber?.split('-')[1], note.organismId]).toEqual(['3', `org-${name}`]);
  });

  it('for each of two chairs credits the invoice of two chairs in full', async () => {
    const inv = await send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines: [line(1_010, 2000)] })).id, 'manual');
    const one = async (): Promise<string> => {
      const note = await createCreditNote(storage, owner, inv.id);
      await updateDraft(storage, owner, note.id, { seller, buyer, lines: [line(1_010)] });
      return outcome(send(storage, owner, note.id, 'manual'));
    };
    expect([await one(), await one()]).toEqual(['done', 'done']);
    expect((await applyOverdue(storage, (await storage.getInvoice(inv.id))!)).status).toBe('credited');
  });
});

describe('the number series of a company with invoices from before its counter', () => {
  it('goes on from the last number when the company got its business id after those invoices', async () => {
    const id = await company(null, null);
    // An invoice as it was stored before the change: the owner's one counter gave both numbers.
    const draft = await createDraft(storage, owner, { seller, buyer, lines: [line(10_000)] });
    const thisYear = new Date().getUTCFullYear();
    for (let n = 1; n <= 3; n++) {
      const numberSeq = await storage.nextFinanceCounter(owner, 'invoice');
      const old: InvoiceRecord = {
        ...draft, id: randomUUID(), status: 'sent', numberSeq, invoiceNumber: `${thisYear}-${numberSeq}`, referenceNumber: `10000${n}`,
        invoiceDate: `${thisYear}-03-0${n}`, dueDate: `${thisYear}-12-31`, sentAt: `${thisYear}-03-0${n}T08:00:00.000Z`,
      };
      await storage.createInvoice(old);
    }
    await storage.patchCompany(id, { businessId: '1234567-1' });
    const made = await draftInvoice({ config, storage }, owner, { company_id: id, buyer, lines: [line(10_000)] }, reach);
    const { invoice } = await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
    expect(invoice.invoiceNumber).toBe(`${thisYear}-4`);
  });
});
