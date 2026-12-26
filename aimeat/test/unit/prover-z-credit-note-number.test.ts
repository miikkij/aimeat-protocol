/**
 * @file test/unit/prover-z-credit-note-number.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credit note of a renamed company's invoice is in that company's books, so its number is one of that
 *   company's series: no later document in those books has the same number.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-z-credit-note-number.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { createCreditNote, markPaid } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { resolveBooks } from '../../src/services/finance/company-scope.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-fin-001';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false } as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(async () => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@${NODE}`; await standingAccount(storage, owner); });

const company = async (name: string): Promise<string> => {
  const c = await createCompany(storage, owner, { name, slug: `c-${randomUUID().slice(0, 8)}`, businessId: '1234567-1' } as never);
  await new Promise(r => { setTimeout(r, 5); });
  return c.id;
};
const booked = async (id: string) => (await storage.listVouchers({ ownerGhii: owner, books: await resolveBooks(storage, owner, id) })).map((v) => v.invoiceId).sort();

/** The numbers of the documents whose money is in the company's books. */
const numbersIn = async (id: string) => Promise.all((await booked(id)).map(async (i) => (await storage.getInvoice(i!))!.invoiceNumber));
const asCompany = async (id: string) => {
  const made = await draftInvoice({ config, storage }, owner, {
    company_id: id, buyer: { name: 'Bob Oy', country: 'FI' },
    lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
  }, { contacts: false });
  await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
  return markPaid(storage, owner, made.invoice.id);
};

describe('two trade names of one business id, and the first is renamed', () => {
  it('the credit note of its earlier invoice and its next invoice have two numbers', async () => {
    const first = await company('Alice Remontti');
    await company('Alice Kahvila');
    const invoice = await asCompany(first);
    await updateCompany(storage, owner, first, { name: 'Alice Rakennus' });
    const note = await createCreditNote(storage, owner, invoice.id);
    await sendInvoice({ config, storage }, owner, note.id, { delivery_method: 'manual' });
    await markPaid(storage, owner, note.id);
    await asCompany(first);
    const year = invoice.invoiceNumber!.split('-')[0];
    expect((await numbersIn(first)).sort()).toEqual([1, 2, 3].map((n) => `${year}-${n}`));
  });
});
