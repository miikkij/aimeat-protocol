/**
 * @file test/unit/prover-fn3-credit-rest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Third proof run on the finance change of security review portion 44: an invoice credited by
 *   hours whose price does not divide into whole cents.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn3-credit-rest.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCreditNote, createDraft, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

let storage: Storage & { close(): void | Promise<void> };
let owner: string;
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@unit-prover-fn3-001`; });

const seller = { name: 'Alice Oy', country: 'FI' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const hours = (unitPriceMinor: number, quantityMilli: number) => ({ description: 'Työ', quantityMilli, unit: 'h', unitPriceMinor, vatCodeId: 'fi-std-2550' });
const sentInvoice = async (line: ReturnType<typeof hours>): Promise<InvoiceRecord> => send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines: [line] })).id, 'manual');
const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
const credit = async (id: string, line: ReturnType<typeof hours>): Promise<string> => {
  const note = await createCreditNote(storage, owner, id);
  await updateDraft(storage, owner, note.id, { seller, buyer, lines: [line] });
  return outcome(send(storage, owner, note.id, 'manual'));
};

it('an hour of 10,01 credited in three parts that round down leaves no cent to pay', async () => {
  const inv = await sentInvoice(hours(1_001, 1000));
  const parts = [await credit(inv.id, hours(1_001, 300)), await credit(inv.id, hours(1_001, 300)), await credit(inv.id, hours(1_001, 400))];
  expect(parts).toEqual(['sent', 'sent', 'sent']);
  expect((await storage.getInvoice(inv.id))?.status).toBe('credited');
});

it('a part that is no rounding away from the rest stays as it was written', async () => {
  const inv = await sentInvoice(hours(10_000, 1000));
  expect(await credit(inv.id, hours(9_900, 1000))).toBe('sent');
  expect((await storage.getInvoice(inv.id))?.status).toBe('sent');
});

it('a cent over or under that no rounding made is what the writer wrote', async () => {
  const over = await sentInvoice(hours(20_000, 1000));
  expect(await credit(over.id, hours(20_001, 1000))).toMatch(/^CREDIT_TOO_LARGE/);
  const under = await sentInvoice(hours(20_000, 1000));
  expect(await credit(under.id, hours(19_999, 1000))).toBe('sent');
  expect((await storage.getInvoice(under.id))?.status).toBe('sent');
});

it('an hour of 99,99 credited in two halves is credited in full', async () => {
  const inv = await sentInvoice(hours(9_999, 1000));
  expect([await credit(inv.id, hours(9_999, 500)), await credit(inv.id, hours(9_999, 500))]).toEqual(['sent', 'sent']);
  expect((await storage.getInvoice(inv.id))?.status).toBe('credited');
});
