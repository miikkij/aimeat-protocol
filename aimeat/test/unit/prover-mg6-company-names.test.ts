/**
 * @file test/unit/prover-mg6-company-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two companies of one owner whose names meet: the number of a credit note after a rename, and an invoice
 *   of a deleted company.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg6-company-names.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCompany, deleteCompany } from '../../src/services/company/company-service.js';
import { createCreditNote, markPaid } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-mg6-001';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050' } as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;
let a: string;
let b: string;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(async () => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@${NODE}`; await standingAccount(storage, owner); });

const company = async (name: string): Promise<string> => {
  const c = await createCompany(storage, owner, { name, slug: `c-${randomUUID().slice(0, 8)}`, iban: 'FI2112345600000785' } as never);
  await new Promise(r => { setTimeout(r, 5); });
  return c.id;
};
/** The two companies, the older one first. */
const two = async (nameA: string, nameB: string, newest: 'a' | 'b') => {
  if (newest === 'a') { b = await company(nameB); a = await company(nameA); } else { a = await company(nameA); b = await company(nameB); }
};
const change = (id: string, patch: Record<string, unknown>) => storage.patchCompany(id, { ...patch, updatedAt: new Date().toISOString() } as never);
const lines = [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
const buyer = { name: 'Bob Oy', email: 'bob@example.test', country: 'FI' };
const send = async (id: string): Promise<InvoiceRecord> => (await sendInvoice({ config, storage }, owner, id, { delivery_method: 'manual' })).invoice;
const invoiceAs = async (company_id: string) => send((await draftInvoice({ config, storage }, owner, { company_id, buyer, lines }, { contacts: false })).invoice.id);
const creditOf = async (i: InvoiceRecord) => send((await createCreditNote(storage, owner, i.id)).id);
const number = (i: InvoiceRecord) => Number(i.invoiceNumber?.slice(5));
const nameOf = (id: string | null | undefined) => (id === a ? 'A' : id === b ? 'B' : String(id));
const booksOf = async (i: InvoiceRecord) => nameOf((await storage.getFiscalYear(i.fiscalYearId!))?.companyId);

describe('the numbers of a company run without a gap', () => {
  it.each([['A keeps its name (control)', 'none'], ['A is renamed and B has always had its old name', 'rename'], ['A and B swap names', 'swap']])('the credit note of an invoice of A, after B sent four: %s', async (_what, how) => {
    await two('Puutarha Alice', how === 'rename' ? 'Puutarha Alice' : 'Taimet Alice', 'a');
    const first = await invoiceAs(a);
    expect({ number: number(first), books: await booksOf(first) }).toEqual({ number: 1, books: 'A' });
    if (how !== 'none') await change(a, { name: how === 'swap' ? 'Taimet Alice' : 'Puutarha Uusi' });
    if (how === 'swap') await change(b, { name: 'Puutarha Alice' });
    for (let i = 0; i < 4; i++) expect(await booksOf(await invoiceAs(b))).toBe('B');
    const note = await creditOf(first);
    expect({ number: number(note), books: await booksOf(note) }).toEqual({ number: 2, books: 'A' });
  });
});

describe('an invoice of a company that was deleted', () => {
  it.each([['another name: not its', 'Taimet Alice', 'null'], ['the same name, as when the owner made it again: its', 'Puutarha Alice', 'B']])('goes to the books of a company with %s', async (_what, nameB, books) => {
    await two('Puutarha Alice', nameB, 'a');
    const paidLater = await invoiceAs(a);
    const credited = await invoiceAs(a);
    expect([await booksOf(paidLater), await booksOf(credited)]).toEqual(['A', 'A']);
    await deleteCompany(storage, owner, a);
    await markPaid(storage, owner, paidLater.id);
    const [paid] = await storage.listVouchers({ ownerGhii: owner });
    const note = await creditOf(credited);
    expect([nameOf(paid?.companyId), await booksOf(note)]).toEqual([books, books]);
  });
});
