/**
 * @file test/unit/prover-fin-credit-note-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A credit note is booked, and numbered, where its invoice was, also when the company was renamed between the
 *   two and another company of the owner has the same business id.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fin-credit-note-books.test.ts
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

describe('two trade names of one business id', () => {
  it.each([['the first', 0], ['the second', 1]] as const)('%s is renamed after its invoice was paid: the money returned is booked where the income was', async (_what, i) => {
    const ids = [await company('Alice Remontti'), await company('Alice Kahvila')];
    const made = await draftInvoice({ config, storage }, owner, {
      company_id: ids[i], buyer: { name: 'Bob Oy', country: 'FI' },
      lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
    }, { contacts: false });
    await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
    await markPaid(storage, owner, made.invoice.id);
    expect(await booked(ids[i])).toEqual([made.invoice.id]);
    await updateCompany(storage, owner, ids[i], { name: 'Alice Rakennus' });
    const note = await createCreditNote(storage, owner, made.invoice.id);
    const sentNote = (await sendInvoice({ config, storage }, owner, note.id, { delivery_method: 'manual' })).invoice;
    expect.soft(sentNote.invoiceNumber, 'the number of the credit note').toMatch(/-2$/);
    await markPaid(storage, owner, note.id);
    expect(await booked(ids[i])).toEqual([made.invoice.id, note.id].sort());
  });

  it('a payment that comes after the rename is booked to the company that sent the invoice', async () => {
    const ids = [await company('Alice Remontti'), await company('Alice Kahvila')];
    const made = await draftInvoice({ config, storage }, owner, {
      company_id: ids[0], buyer: { name: 'Bob Oy', country: 'FI' },
      lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
    }, { contacts: false });
    await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' });
    await updateCompany(storage, owner, ids[0], { name: 'Alice Rakennus' });
    await markPaid(storage, owner, made.invoice.id);
    expect([await booked(ids[0]), await booked(ids[1])]).toEqual([[made.invoice.id], []]);
  });
});
