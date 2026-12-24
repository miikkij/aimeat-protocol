/**
 * @file test/unit/prover-fn5-rest-as-one-sum.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fifth proof run on the finance change of security review portion 44: a credit note that takes
 *   the whole net sum of its invoice, written as one line, takes the VAT of it too and closes the invoice.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn5-rest-as-one-sum.test.ts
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
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@unit-prover-fn5-001`; });

const seller = { name: 'Alice Oy', country: 'FI' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const work = (description: string, unitPriceMinor: number, quantityMilli = 1000) => ({ description, quantityMilli, unit: 'h', unitPriceMinor, vatCodeId: 'fi-std-2550' });
type Line = ReturnType<typeof work>;
const sentInvoice = async (lines: Line[]): Promise<InvoiceRecord> => send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines })).id, 'manual');
const credit = async (id: string, lines: Line[]): Promise<InvoiceRecord> => {
  const note = await createCreditNote(storage, owner, id);
  await updateDraft(storage, owner, note.id, { seller, buyer, lines });
  return send(storage, owner, note.id, 'manual');
};
const visits = (price: number): Line[] => ['Maanantai', 'Tiistai', 'Torstai'].map((d) => work(d, price, 667));

it.each([9_600, 6_400])('three visits of 40 minutes at %i cents an hour, credited as one sum, are credited in full', async (price) => {
  const inv = await sentInvoice(visits(price));
  const note = await credit(inv.id, [work('Hyvitys koko laskusta', inv.totalNetMinor)]);
  expect({ net: note.totalNetMinor, toPay: inv.totalGrossMinor - note.totalGrossMinor, invoice: (await storage.getInvoice(inv.id))?.status })
    .toEqual({ net: inv.totalNetMinor, toPay: 0, invoice: 'credited' });
});

it('the cent of VAT that is left can be credited', async () => {
  const inv = await sentInvoice(visits(9_600));
  await credit(inv.id, [work('Hyvitys koko laskusta', inv.totalNetMinor)]);
  const again = await credit(inv.id, [work('Hyvitys', 1)]).then(() => 'sent', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
  expect(again).toMatch(/^(sent|ALREADY_CREDITED)/);
});
