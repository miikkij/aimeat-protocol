/**
 * @file test/unit/prover-mg5-company-gets-organism.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two companies of one name without a business id and without an organism: when the one that sent an
 *   invoice gets an organism, the invoice, its credit note and its payment stay that company's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg5-company-gets-organism.test.ts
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
import { createCompany } from '../../src/services/company/company-service.js';
import { createCreditNote, markPaid } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { sellerCompanyOf } from '../../src/services/finance/finvoice-operator.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const NODE = 'unit-prover-mg5-001';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050' } as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;
let other: string;
let sender: string;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(async () => {
  resetVatSeedCache();
  owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
  await standingAccount(storage, owner);
  other = await company();
  sender = await company();
});

const company = async (): Promise<string> => {
  const c = await createCompany(storage, owner, { name: 'Puutarha Alice', slug: `c-${randomUUID().slice(0, 8)}`, iban: 'FI2112345600000785' } as never);
  await new Promise(r => { setTimeout(r, 5); });
  return c.id;
};
const draft = async (): Promise<InvoiceRecord> => (await draftInvoice({ config, storage }, owner, {
  company_id: sender, buyer: { name: 'Bob Oy', email: 'bob@example.test', country: 'FI' },
  lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
}, { contacts: false })).invoice;
const send = async (id: string): Promise<InvoiceRecord> => (await sendInvoice({ config, storage }, owner, id, { delivery_method: 'manual' })).invoice;
const getsOrganism = () => storage.patchCompany(sender, { organismId: 'org-alice', updatedAt: new Date().toISOString() } as never);
const yearCompany = async (i: InvoiceRecord) => (await storage.getFiscalYear(i.fiscalYearId!))?.companyId;
const nameOf = (id: string | null | undefined) => (id === sender ? 'the sender' : id === other ? 'the other company' : String(id));

describe.each([['its old name is another company of the owner', true], ['no company has its old name', false]])('the company that sent an invoice is renamed: %s', (_what, both) => {
  it('its payment and its credit note stay in the books and the series it was sent in', async () => {
    if (!both) await storage.patchCompany(other, { name: 'Taimitarha Alice', updatedAt: new Date().toISOString() } as never);
    const invoice = await send((await draft()).id);
    await storage.patchCompany(sender, { name: 'Puutarha Uusi', updatedAt: new Date().toISOString() } as never);
    const note = await send((await createCreditNote(storage, owner, invoice.id)).id);
    expect({ number: note.invoiceNumber?.slice(5), books: nameOf(await yearCompany(note)) }).toEqual({ number: '2', books: 'the sender' });
    const second = await send((await draft()).id);
    await storage.patchCompany(sender, { name: 'Puutarha Uusin', updatedAt: new Date().toISOString() } as never);
    await markPaid(storage, owner, second.id);
    const [paid] = await storage.listVouchers({ ownerGhii: owner });
    expect(nameOf(paid?.companyId)).toBe('the sender');
  });
});

describe('the company that sent an invoice gets an organism', () => {
  it.each([['before (control)', false], ['after', true]])('the payment of the invoice is booked in the books it was sent in: %s', async (_when, later) => {
    const invoice = await send((await draft()).id);
    expect(nameOf(await yearCompany(invoice))).toBe('the sender');
    if (later) await getsOrganism();
    await markPaid(storage, owner, invoice.id);
    const [paid] = await storage.listVouchers({ ownerGhii: owner });
    expect(nameOf(paid?.companyId)).toBe('the sender');
  });

  it.each([['before (control)', false], ['after', true]])('the credit note goes on in the series and the books of its invoice: %s', async (_when, later) => {
    const invoice = await send((await draft()).id);
    if (later) await getsOrganism();
    const note = await send((await createCreditNote(storage, owner, invoice.id)).id);
    expect({ number: note.invoiceNumber?.slice(5), books: nameOf(await yearCompany(note)) }).toEqual({ number: '2', books: 'the sender' });
  });

  it.each([['before (control)', false], ['after', true]])('the invoice, its mail and its reminder go out as the sender: %s', async (_when, later) => {
    const invoice = await send((await draft()).id);
    if (later) await getsOrganism();
    expect(nameOf((await sellerCompanyOf(storage, owner, invoice))?.id)).toBe('the sender');
  });
});
