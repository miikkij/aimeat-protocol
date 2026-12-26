/**
 * @file test/unit/prover-fm3-einvoice-key-unreadable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, prover of fix FM, round 3: when a company's stored e-invoice
 *   account key does not open (AIMEAT_ENCRYPTION_KEY was changed), the e-invoice is one delivery that would
 *   not work, with its reason. A draft that was stored and an invoice that was sent another way are answered
 *   as stored and sent, not with "Nothing was sent".
 *
 *   SQLite in memory; the operator is never reached.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fm3-einvoice-key-unreadable.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { setCompanyEinvoiceAccount } from '../../src/services/company/company-einvoice-account.js';
import { draftInvoice, readInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';

const NODE = 'unit-einv-001';
const owner = `alice@${NODE}`;
const config = (key: string) => ({
  nodeId: NODE, baseUrl: 'http://localhost:40050', finvoiceOperator: 'maventa', finvoiceMaventaVendorKey: 'vendor',
  finvoiceMaventaCompanyId: null, finvoiceOperatorApiKey: null, encryptionKey: key.repeat(64), totpSecretEncryptionKey: null,
}) as unknown as AimeatConfig;
const body = {
  seller: { name: 'Alice Remontti', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
  lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }],
};

let storage: Storage & { close(): void | Promise<void> };
beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  await standingAccount(storage, owner);
  const company = await createCompany(storage, owner, { name: 'Alice Remontti', slug: 'alice-remontti' } as never);
  await setCompanyEinvoiceAccount(config('a'), storage, owner, company.id, { accountId: 'acc-1', key: 'operator-key' });
});
afterAll(async () => { await storage.close(); });

const outcome = (p: Promise<unknown>) => p.then((v) => v, (e: { code?: string; message?: string }) => ({ error: e.code, message: e.message }));
const unready = { delivery: { finvoice: { ready: false, code: 'EINVOICE_KEY_UNREADABLE' }, manual: { ready: true } } };

it('a new draft is answered as stored', async () => {
  const answer = await outcome(draftInvoice({ config: config('b'), storage }, owner, body as never, { contacts: false }));
  // The draft is in the books whatever the answer says.
  expect(await storage.countInvoices({ ownerGhii: owner, status: ['draft'] })).toBe(1);
  expect(answer).toMatchObject({ invoice: { status: 'draft' }, ...unready });
});

it('an invoice sent for the person to deliver is answered as sent, and can be read', async () => {
  const { invoice } = await draftInvoice({ config: config('a'), storage }, owner, body as never, { contacts: false });
  const deps = { config: config('b'), storage };
  const answer = await outcome(sendInvoice(deps, owner, invoice.id, { delivery_method: 'manual' } as never, { inPerson: true, principal: owner }));
  // It has its number: it was sent.
  expect(await storage.getInvoice(invoice.id)).toMatchObject({ status: 'sent', invoiceNumber: expect.any(String) });
  expect.soft(answer).toMatchObject({ invoice: { status: 'sent' }, ...unready });
  expect.soft(await outcome(readInvoice(deps, owner, invoice.id))).toMatchObject({ invoice: { status: 'sent' }, ...unready });
});
