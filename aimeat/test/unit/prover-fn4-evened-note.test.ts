/**
 * @file test/unit/prover-fn4-evened-note.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fourth proof run on the finance change of security review portion 44: a credit note evened to
 *   what its invoice has left. A small item the buyer keeps is not credited with the rest, and an invoice
 *   credited in equal parts is closed however many parts there are. The record has the note's amounts
 *   positive, and the Finvoice document has them negative.
 *
 *   The services on a SQLite storage in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fn4-evened-note.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — The row sum in the Finvoice document has the minus of a credit note (Finvoice 3.0
 *     Implementation Guidelines 2.6, sections 10.5 and 14). The amount is the same.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCreditNote, createDraft, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { buildFinvoiceXml } from '../../src/services/finance/finvoice.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

let storage: Storage & { close(): void | Promise<void> };
let owner: string;
beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(() => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@unit-prover-fn4-001`; });

const seller = { name: 'Alice Oy', country: 'FI', iban: 'FI2112345600000785' };
const buyer = { name: 'Bob Oy', country: 'FI' };
const item = (description: string, unitPriceMinor: number, quantityMilli = 1000) => ({ description, quantityMilli, unit: 'kpl', unitPriceMinor, vatCodeId: 'fi-std-2550' });
type Item = ReturnType<typeof item>;
const sentInvoice = async (lines: Item[]): Promise<InvoiceRecord> => send(storage, owner, (await createDraft(storage, owner, { seller, buyer, lines })).id, 'manual');
/** The draft as the person sees it, and the note as it went out. */
const credit = async (id: string, lines: Item[]): Promise<{ shown: InvoiceRecord; sent: InvoiceRecord }> => {
  const note = await createCreditNote(storage, owner, id);
  const shown = await updateDraft(storage, owner, note.id, { seller, buyer, lines });
  return { shown, sent: await send(storage, owner, note.id, 'manual') };
};

it('five boards come back and the bag of 0,10 stays with the buyer: the note is the five boards', async () => {
  const boards = [item('Lauta 1', 235, 3_610), item('Lauta 2', 345, 2_410), item('Lauta 3', 455, 1_810), item('Lauta 4', 565, 4_210), item('Lauta 5', 675, 5_110)];
  const inv = await sentInvoice([...boards, item('Kassi', 10)]);
  const { shown, sent } = await credit(inv.id, boards);
  const rows = buildFinvoiceXml(sent, { originalInvoiceNumber: inv.invoiceNumber }).split('<InvoiceRow>').slice(1).map((r) => /<RowVatExcludedAmount[^>]*>([^<]*)</.exec(r)?.[1]);
  expect({ net: sent.totalNetMinor, lastRow: rows.at(-1), invoice: (await storage.getInvoice(inv.id))?.status })
    .toEqual({ net: shown.totalNetMinor, lastRow: '-34,49', invoice: 'sent' });
});

it('two metres of tape at 1,01 credited half a metre at a time are credited in full', async () => {
  const inv = await sentInvoice([item('Teippi', 101, 2000)]);
  const parts: string[] = [];
  for (let i = 0; i < 4; i++) parts.push(await credit(inv.id, [item('Teippi', 101, 500)]).then(() => 'sent', (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`));
  expect(parts).toEqual(['sent', 'sent', 'sent', 'sent']);
  expect((await storage.getInvoice(inv.id))?.status).toBe('credited');
});
