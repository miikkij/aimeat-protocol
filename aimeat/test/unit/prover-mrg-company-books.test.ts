/**
 * @file test/unit/prover-mrg-company-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The payment of a company's invoice goes into the books of the company whose list shows the
 *   invoice, also when two companies of one owner share a business id or a name.
 * @structure asCompany (an invoice made, sent and paid as a company) · one describe
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mrg-company-books.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { markPaid } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { resolveBooks, resolveInvoiceCompanyScope } from '../../src/services/finance/company-scope.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-mrg-001';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false } as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@${NODE}`; });

const company = async (name: string, businessId: string | null): Promise<string> => {
  const at = new Date().toISOString();
  const id = randomUUID();
  await storage.createCompany({
    id, slug: `c-${id.slice(0, 8)}`, ownerGhii: owner, name, description: null, descriptionProvenanceId: null,
    organismId: null, frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId, vatId: null, streetAddress: null, postalCode: null, city: null,
    country: 'FI', email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
    status: 'active', createdAt: at, updatedAt: at,
  } as unknown as Parameters<Storage['createCompany']>[0]);
  return id;
};

/** An invoice made, sent and paid as the company. */
const asCompany = async (companyId: string): Promise<InvoiceRecord> => {
  const made = await draftInvoice({ config, storage }, owner, {
    company_id: companyId, buyer: { name: 'Bob Oy', country: 'FI' },
    lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
  }, { contacts: false });
  const sent = (await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' })).invoice;
  return markPaid(storage, owner, sent.id);
};

/** The invoices the company's list shows, and the invoices whose payment is in the company's books. */
const seen = async (companyId: string): Promise<{ listed: string[]; booked: (string | null)[] }> => ({
  listed: (await storage.listInvoices({ ownerGhii: owner, ...await resolveInvoiceCompanyScope(storage, owner, companyId) })).map((i) => i.id).sort(),
  booked: (await storage.listVouchers({ ownerGhii: owner, books: await resolveBooks(storage, owner, companyId) })).map((v) => v.invoiceId ?? null).sort(),
});

const cases: Array<[string, [string, string | null], [string, string | null]]> = [
  ['two companies with their own business ids', ['Alice Remontti', '1234567-1'], ['Alice Kahvila', '7654321-9']],
  ['two trade names of one business id', ['Alice Remontti', '1234567-1'], ['Alice Kahvila', '1234567-1']],
  ['one name, the first company with a business id', ['Alice Oy', '1234567-1'], ['Alice Oy', null]],
  ['one name, the second company with a business id', ['Alice Oy', null], ['Alice Oy', '1234567-1']],
];

describe('the payment is booked to the company whose list shows the invoice', () => {
  it.each(cases)('%s', async (_what, one, two) => {
    const [first, second] = [await company(...one), await company(...two)];
    const [a, b] = [await asCompany(first), await asCompany(second)];
    expect({ first: await seen(first), second: await seen(second) }).toEqual({
      first: { listed: [a.id], booked: [a.id] }, second: { listed: [b.id], booked: [b.id] },
    });
  });
});
