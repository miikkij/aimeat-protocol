/**
 * @file test/unit/prover-fn2-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Second proof run on the finance change of security review portion 44, on the fixes of the
 *   first: the VAT of partial credits (a line without a price, one VAT code credited twice), the numbers
 *   the credit notes of a closed company take, and the invoices of two companies with one name.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn2-books.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCreditNote, createDraft, markPaid, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, listInvoicePage, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-fn2-001';
let storage: Storage & { close(): void | Promise<void> };
let owner: string;
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false } as unknown as AimeatConfig;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@${NODE}`; });

const seller = { name: 'Alice Oy', country: 'FI' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const line = (unitPriceMinor: number, quantityMilli = 1000, vatCodeId = 'fi-std-2550') => ({ description: 'Tuoli', quantityMilli, unit: 'kpl', unitPriceMinor, vatCodeId });
type Line = ReturnType<typeof line>;
const sentInvoice = async (lines: Line[]): Promise<InvoiceRecord> => send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines })).id, 'manual');
const credit = async (id: string, lines: Line[]): Promise<InvoiceRecord> => {
  const note = await createCreditNote(storage, owner, id);
  await updateDraft(storage, owner, note.id, { seller, buyer, lines });
  return send(storage, owner, note.id, 'manual');
};

const company = async (businessId: string | null, organismId: string | null): Promise<string> => {
  const at = '2026-01-02T08:00:00.000Z';
  const id = randomUUID();
  await storage.createCompany({
    id, slug: `alice-${id.slice(0, 8)}`, ownerGhii: owner, name: 'Alice Oy', description: null, descriptionProvenanceId: null,
    organismId, frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId, vatId: null, streetAddress: null, postalCode: null, city: null,
    country: 'FI', email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
    status: 'active', createdAt: at, updatedAt: at,
  } as unknown as Parameters<Storage['createCompany']>[0]);
  return id;
};
const asCompany = async (companyId: string): Promise<InvoiceRecord> => {
  const made = await draftInvoice({ config, storage }, owner, { company_id: companyId, buyer, lines: [line(10_000)] }, { contacts: false });
  return (await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' })).invoice;
};

describe('the VAT of partial credits', () => {
  it('a line without a price gets no VAT below zero', async () => {
    const delivery = line(0);
    const inv = await sentInvoice([line(1_010, 2000), delivery]);
    await credit(inv.id, [line(1_010), delivery]);
    const second = await credit(inv.id, [line(1_010), delivery]);
    expect(second.lines.map((l) => l.vatMinor >= 0 && l.grossMinor >= 0)).toEqual([true, true]);
  });

  it('a VAT code that is credited in full is not credited again from what another code has left', async () => {
    const inv = await sentInvoice([line(10_000), line(10_000, 1000, 'fi-red-1350')]);
    await credit(inv.id, [line(10_000)]);
    const again = await credit(inv.id, [line(8_000)]).then(() => 'sent', (e: { code?: string }) => e.code);
    await markPaid(storage, owner, inv.id);
    const [income] = await storage.listVouchers({ ownerGhii: owner, direction: 'income' });
    expect({ again, parts: income.vatBreakdown.filter((v) => v.netMinor < 0 || v.vatMinor < 0) }).toEqual({ again: 'CREDIT_TOO_LARGE', parts: [] });
  });
});

describe('the books of a company', () => {
  it('two credit notes of a closed company have two numbers', async () => {
    const id = await company('1234567-1', null);
    const before = await asCompany(id);
    await storage.patchCompany(id, { organismId: `org-${id}` });
    const after = await asCompany(id);
    await storage.deleteCompany(id);
    const numbers: (string | null)[] = [before.invoiceNumber, after.invoiceNumber];
    for (const inv of [before, after]) numbers.push((await send(storage, owner, (await createCreditNote(storage, owner, inv.id)).id, 'manual')).invoiceNumber);
    expect(numbers.map((n) => n?.split('-')[1])).toEqual(['1', '2', '3', '4']);
  });

  it('an invoice of one company is not in the list of another company with the same name', async () => {
    const [first, second] = [await company('1234567-1', null), await company(null, null)];
    await asCompany(first);
    const of = async (companyId: string): Promise<number> => (await listInvoicePage(storage, owner, { company: companyId })).total;
    expect([await of(first), await of(second)]).toEqual([1, 0]);
  });
});
