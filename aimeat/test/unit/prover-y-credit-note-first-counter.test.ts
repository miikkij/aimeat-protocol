/**
 * @file test/unit/prover-y-credit-note-first-counter.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credit note of a renamed company's invoice does not take a number that company has shown, also when
 *   its invoices are from before the company had a counter of its own (invoice-service.ts issue).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-y-credit-note-first-counter.test.ts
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

const asCompany = async (id: string) => {
  const made = await draftInvoice({ config, storage }, owner, {
    company_id: id, buyer: { name: 'Bob Oy', country: 'FI' },
    lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
  }, { contacts: false });
  await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
  return markPaid(storage, owner, made.invoice.id);
};

describe('two trade names of one business id, with invoices from before each company had a counter', () => {
  it('the credit note after a rename goes on from the company' + "'" + 's last number', async () => {
    const first = await company('Alice Remontti');
    await company('Alice Kahvila');
    const one = await asCompany(first);
    const two = await asCompany(first);
    expect([one, two].map((i) => i.invoiceNumber?.split('-')[1])).toEqual(['1', '2']);
    // The version before this one numbered them from the owner's one counter, and kept none per company.
    (storage as unknown as { db: { prepare(q: string): { run(...a: unknown[]): unknown } } }).db.prepare("DELETE FROM finance_counters WHERE ownerGhii = ? AND kind LIKE 'invoice:%'").run(owner);
    await updateCompany(storage, owner, first, { name: 'Alice Rakennus' });
    const note = await createCreditNote(storage, owner, one.id);
    const sent = (await sendInvoice({ config, storage }, owner, note.id, { delivery_method: 'manual' })).invoice;
    expect(sent.invoiceNumber?.split('-')[1]).toBe('3');
  });
});
