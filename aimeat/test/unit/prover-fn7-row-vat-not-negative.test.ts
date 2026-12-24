/**
 * @file test/unit/prover-fn7-row-vat-not-negative.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Seventh proof run on the finance change of security review portion 44: a credit note that is
 *   evened to the VAT its invoice has left has no row with negative VAT, in the record and in the e-invoice.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn7-row-vat-not-negative.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { createCreditNote, createDraft, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { buildFinvoiceXml } from '../../src/services/finance/finvoice.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

let storage: Storage & { close(): void | Promise<void> };
let owner: string;
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@unit-prover-fn7-001`; });

const seller = { name: 'Alice Oy', country: 'FI', iban: 'FI2112345600000785' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const washers = (description: string, pieces: number) => ({ description, quantityMilli: pieces * 1000, unit: 'kpl', unitPriceMinor: 10, vatCodeId: 'fi-std-2550' });

it('ten washers invoiced on one row and credited size by size: no row has negative VAT', async () => {
  const inv = await send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines: [washers('Aluslevyt', 10)] })).id, 'manual');
  const note = await createCreditNote(storage, owner, inv.id);
  await updateDraft(storage, owner, note.id, { seller, buyer, lines: Array.from({ length: 10 }, (_, i) => washers(`Aluslevy M${i + 3}`, 1)) });
  const sent = await send(storage, owner, note.id, 'manual');
  const rows = [...buildFinvoiceXml(sent, { originalInvoiceNumber: inv.invoiceNumber }).matchAll(/<RowVatAmount[^>]*>([^<]*)</g)].map((m) => m[1]);
  expect(sent.totalVatMinor).toBe(inv.totalVatMinor);
  expect(rows.filter((r) => r?.includes('-'))).toEqual([]);
  expect(sent.lines.filter((l) => l.vatMinor < 0).map((l) => l.vatMinor)).toEqual([]);
});
