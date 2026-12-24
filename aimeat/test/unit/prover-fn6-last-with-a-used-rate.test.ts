/**
 * @file test/unit/prover-fn6-last-with-a-used-rate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sixth proof run on the finance change of security review portion 44: the last credit note of an
 *   invoice goes out and closes it also when rounding has used up the sum of one of its VAT codes.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn6-last-with-a-used-rate.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { createCreditNote, createDraft, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

let storage: Storage & { close(): void | Promise<void> };
let owner: string;
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@unit-prover-fn6-001`; });

const seller = { name: 'Alice Oy', country: 'FI' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const cable = (quantityMilli: number) => ({ description: 'Kaapeli', quantityMilli, unit: 'm', unitPriceMinor: 101, vatCodeId: 'fi-std-2550' });
const book = { description: 'Kirja', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 2_000, vatCodeId: 'fi-red-1350' };

it('cable of 1,51 m comes back in pieces, and the last centimetre with the book closes the invoice', async () => {
  const inv = await send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines: [cable(1510), book] })).id, 'manual');
  const outcomes: string[] = [];
  for (const lines of [[cable(500)], [cable(500)], [cable(500)], [cable(10), book]]) {
    const note = await createCreditNote(storage, owner, inv.id);
    await updateDraft(storage, owner, note.id, { seller, buyer, lines });
    outcomes.push(await send(storage, owner, note.id, 'manual').then(() => 'sent', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`));
  }
  expect(outcomes).toEqual(['sent', 'sent', 'sent', 'sent']);
  expect((await storage.getInvoice(inv.id))?.status).toBe('credited');
});
