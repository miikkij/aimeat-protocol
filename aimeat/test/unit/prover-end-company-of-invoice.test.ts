/**
 * @file test/unit/prover-end-company-of-invoice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invoice of one of the owner's companies stays that company's after the company is renamed: its
 *   mail, its e-invoice account and its payment agree with the list and the books, and the other company's numbers
 *   run on without a gap.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-end-company-of-invoice.test.ts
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
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { markPaid } from '../../src/services/finance/invoice-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { resolveBooks, resolveInvoiceCompanyScope } from '../../src/services/finance/company-scope.js';
import { operatorForInvoice } from '../../src/services/finance/finvoice-operator.js';
import { mailInvoice } from '../../src/services/outbound/invoice-mail.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { encrypt } from '../../src/services/encryption.js';

const NODE = 'unit-prover-end-001';
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false, outboundDailyLimit: 50,
  encryptionKey: 'b'.repeat(64), totpSecretEncryptionKey: null, finvoiceOperator: 'maventa', finvoiceMaventaVendorKey: 'vendor',
} as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(async () => { resetVatSeedCache(); owner = `alice${randomUUID().slice(0, 8)}@${NODE}`; await standingAccount(storage, owner); });

const wait = () => new Promise(r => { setTimeout(r, 5); });
const company = async (name: string, businessId?: string, organismId?: string): Promise<string> => {
  const c = await createCompany(storage, owner, { name, slug: `c-${randomUUID().slice(0, 8)}`, businessId, iban: 'FI2112345600000785' } as never);
  if (organismId) await storage.patchCompany(c.id, { organismId, updatedAt: new Date().toISOString() } as never);
  await wait();
  return c.id;
};
const asCompany = async (companyId: string): Promise<InvoiceRecord> => {
  const made = await draftInvoice({ config, storage }, owner, {
    company_id: companyId, buyer: { name: 'Bob Oy', email: 'bob@example.test', country: 'FI' },
    lines: [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
  }, { contacts: false });
  return (await sendInvoice({ config, storage }, owner, made.invoice.id, { delivery_method: 'manual' })).invoice;
};
const listed = async (id: string) => (await storage.listInvoices({ ownerGhii: owner, ...await resolveInvoiceCompanyScope(storage, owner, id) })).map((i) => i.id);
const booked = async (id: string) => (await storage.listVouchers({ ownerGhii: owner, books: await resolveBooks(storage, owner, id) })).map((v) => v.invoiceId);
/** This company's mail password and e-invoice key do not open, so an invoice that goes out as it is refused. */
const unreadable = async (id: string) => {
  const at = new Date().toISOString(); const other = Buffer.from('a'.repeat(64), 'hex');
  await storage.setCompanySmtp({
    companyId: id, ownerGhii: owner, host: 'mail.example.test', port: 587, secure: false, username: 'alice', passwordEnc: encrypt('salasana', other),
    authMethod: 'password', entraTenantId: null, entraClientId: null, fromAddress: 'alice@example.test', fromName: null, replyTo: null, createdAt: at, updatedAt: at,
  });
  await storage.setCompanyEinvoiceAccount(id, { accountId: 'acc', keyEnc: encrypt('avain', other) });
};
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; message?: string }) => e.code ?? e.message);

describe('two trade names of one business id, and the first is renamed after it sent an invoice', () => {
  it('with an organism of its own: the mail and the e-invoice go out as the company whose list and books have the invoice', async () => {
    const first = await company('Alice Remontti', '1234567-1', 'org-alice');
    const second = await company('Alice Kahvila', '1234567-1');
    const invoice = await asCompany(first);
    await updateCompany(storage, owner, first, { name: 'Alice Rakennus' });
    await unreadable(second);
    await markPaid(storage, owner, invoice.id);
    expect({ listed: await listed(first), booked: await booked(first) }).toEqual({ listed: [invoice.id], booked: [invoice.id] });
    expect({ listed: await listed(second), booked: await booked(second) }).toEqual({ listed: [], booked: [] });
    expect.soft(await codeOf(operatorForInvoice(config, storage, owner, invoice)), 'e-invoice account').not.toBe('EINVOICE_KEY_UNREADABLE');
    expect.soft(await codeOf(mailInvoice({ config, storage }, owner, invoice.id, owner)), 'mail server').not.toBe('SMTP_SECRET_UNREADABLE');
  });

  it('with no organism: the payment does not go into the books of the other company', async () => {
    const first = await company('Alice Remontti', '1234567-1');
    const second = await company('Alice Kahvila', '1234567-1');
    const invoice = await asCompany(first);
    await updateCompany(storage, owner, first, { name: 'Alice Rakennus' });
    await markPaid(storage, owner, invoice.id);
    expect(await listed(second)).toEqual([]);
    expect(await booked(second)).toEqual([]);
  });
});

describe('one name, and the company with the business id is renamed', () => {
  it('the other company goes on from its own last number', async () => {
    const first = await company('Alice Oy', '1234567-1');
    const second = await company('Alice Oy');
    const own = await asCompany(second);
    for (let i = 0; i < 4; i++) await asCompany(first);
    expect(own.invoiceNumber).toMatch(/-1$/);
    await updateCompany(storage, owner, first, { name: 'Alice Rakennus Oy' });
    const next = await asCompany(second);
    expect((await listed(second)).sort()).toEqual([own.id, next.id].sort());
    expect(next.invoiceNumber).toMatch(/-2$/);
  });
});
