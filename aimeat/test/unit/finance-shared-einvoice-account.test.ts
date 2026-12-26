/**
 * @file test/unit/finance-shared-einvoice-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's setting commerce.finvoice_shared_account_confirmed_only. On: the server's own
 *   e-invoice account carries an invoice only when its seller is a company a public register confirmed and
 *   the sender is one of its confirmed signatories; a company with an account of its own is not asked. Off,
 *   as it is at first: every invoice goes as before.
 *
 *   The services on a SQLite storage in memory with the mock operator. The two registers are stand-ins.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-shared-einvoice-account.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

/** What the registers know: a Finnish business id, and a VAT number, each with the names it has there. */
const register = vi.hoisted(() => ({ ytj: new Map<string, string[]>(), vies: new Map<string, string[]>() }));
vi.mock('../../src/services/company-verification/internal/registers.js', () => {
  const answer = (names: string[] | undefined) => (names ? { outcome: 'found', registeredName: names[0] ?? null, names } : { outcome: 'not_found' });
  return {
    lookupBusinessId: async (_c: unknown, id: string) => answer(register.ytj.get(id)),
    lookupVatNumber: async (_c: unknown, vat: { countryCode: string; number: string }) => answer(register.vies.get(vat.countryCode + vat.number)),
  };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CompanySignatory } from '../../src/models/company-verification-schemas.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { verifyCompany } from '../../src/services/company-verification/checks.js';
import { deliverInvoice, deliveryOptions, draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { refreshDeliveryStatus } from '../../src/services/finance/finvoice-operator.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { standingAccount } from '../helpers/standing-account.js';
import { encrypt } from '../../src/services/encryption.js';

const NODE = 'unit-shared-einvoice-001';
const ALICE_ID = '1234567-1';
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false, outboundDailyLimit: 50, companyRegistryLookup: true,
  encryptionKey: 'b'.repeat(64), totpSecretEncryptionKey: null, finvoiceOperator: 'mock', finvoiceSharedAccountConfirmedOnly: true,
} as unknown as AimeatConfig;
let storage: Storage & { close(): void | Promise<void> };
let owner: string;
let deps: { config: AimeatConfig; storage: Storage };

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; }, 60_000);
afterAll(async () => { await storage.close(); });
beforeEach(async () => {
  resetVatSeedCache();
  register.ytj.clear();
  register.vies.clear();
  owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
  await standingAccount(storage, owner);
  config.finvoiceOperator = 'mock';
  config.finvoiceSharedAccountConfirmedOnly = true;
  deps = { config, storage };
});

const company = async (of: Record<string, unknown> = {}): Promise<string> =>
  (await createCompany(storage, owner, { name: 'Alice Oy', slug: `c-${randomUUID().slice(0, 8)}`, businessId: ALICE_ID, country: 'FI', iban: 'FI2112345600000785', ...of } as never)).id;
const signatory = (account: string | null): CompanySignatory => ({
  id: randomUUID(), name: 'Alice Example', role: null, rule: 'together', account, proposedBy: null, confirmedBy: owner, confirmedAt: new Date().toISOString(),
  source: { kind: 'trade-register-extract', storageKey: 'extract.pdf', sha256: 'a'.repeat(64), extractDate: null },
});
const signsFor = (id: string, account: string | null = owner) => storage.setCompanyVerification(id, { signatories: { list: [signatory(account)], proposal: null } });
/** A company the register knows by its name, with the owner on its confirmed list. */
const confirmed = async (of: Record<string, unknown> = {}): Promise<string> => {
  register.ytj.set(ALICE_ID, ['Alice Oy', 'Alice Kahvila']);
  const id = await company(of);
  await verifyCompany(deps, owner, id);
  await signsFor(id);
  return id;
};
const buyer = { name: 'Bob Oy', country: 'FI', einvoiceAddress: '003700000001', email: 'bob@example.test' };
const lines = [{ description: 'Tuoli', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
const draft = async (of: Record<string, unknown>): Promise<string> => (await draftInvoice(deps, owner, { buyer, lines, ...of } as never, { contacts: false })).invoice.id;
interface Refused { code?: string; statusCode?: number; message: string }
const sending = async (id: string, delivery_method = 'finvoice'): Promise<string | Refused> =>
  sendInvoice(deps, owner, id, { delivery_method } as never).then((r) => r.invoice.status, (e: Refused) => ({ code: e.code, statusCode: e.statusCode, message: e.message }));
const seller = (of: Record<string, unknown> = {}) => ({ name: 'Alice Oy', businessId: ALICE_ID, country: 'FI', iban: 'FI2112345600000785', ...of });

describe('with the setting on, through the server\'s own account', () => {
  it('ATTACK: another company\'s name and business id typed on the invoice are refused, and the draft stays a draft', async () => {
    const id = await draft({ seller: seller({ name: 'Carol Oy' }) });
    const r = await sending(id) as Refused;
    expect(r).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED', statusCode: 403 });
    expect(r.message).toContain('/v1/profile?tab=companies');
    expect(r.message).toMatch(/by email/);
    expect(await storage.getInvoice(id)).toMatchObject({ status: 'draft', invoiceNumber: null });
  });

  it('ATTACK: a company nobody checked is refused, and so is one whose business id has another name in the register', async () => {
    const id = await company();
    expect(await sending(await draft({ company_id: id }))).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
    register.ytj.set(ALICE_ID, ['Carol Oy']);
    await verifyCompany(deps, owner, id);
    await signsFor(id);
    expect(await sending(await draft({ company_id: id }))).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
  });

  it('ATTACK: a confirmed company that takes another name or business id afterwards is not confirmed under it', async () => {
    const id = await confirmed();
    await updateCompany(storage, owner, id, { name: 'Carol Oy' });
    expect(await sending(await draft({ company_id: id }))).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
    await updateCompany(storage, owner, id, { name: 'Alice Oy', businessId: '7654321-0' });
    expect(await sending(await draft({ company_id: id }))).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
  });

  it('ATTACK: a confirmed company\'s invoice with the VAT number of another company is refused', async () => {
    await confirmed();
    expect(await sending(await draft({ seller: seller({ vatId: 'FI76543210' }) }))).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
    expect(await sending(await draft({ seller: seller({ vatId: 'FI12345671' }) }))).toBe('sent');
  });

  it('a sender who is not on the confirmed list is refused, and the answer says who can add them', async () => {
    const id = await confirmed();
    await signsFor(id, `bob@${NODE}`);
    const r = await sending(await draft({ company_id: id })) as Refused;
    expect(r).toMatchObject({ code: 'EINVOICE_SENDER_NOT_SIGNATORY', statusCode: 403 });
    expect(r.message).toMatch(/signator/);
  });

  it('a confirmed company goes out when a confirmed signatory sends it, also under a trade name the register has', async () => {
    const id = await confirmed();
    expect(await sending(await draft({ company_id: id }))).toBe('sent');
    const trade = await confirmed({ name: 'Alice Kahvila' });
    expect(await sending(await draft({ company_id: trade }))).toBe('sent');
  });

  it('a company of another country is confirmed by its VAT number', async () => {
    register.vies.set('SE123456789001', ['Alice AB']);
    const id = await company({ name: 'Alice AB', businessId: null, vatId: 'SE123456789001', country: 'SE' });
    await verifyCompany(deps, owner, id);
    await signsFor(id);
    expect(await sending(await draft({ company_id: id }))).toBe('sent');
  });

  it('an invoice sent by hand before is refused at the delivery too, and the page is told why', async () => {
    const id = await company();
    const invoice = (await sendInvoice(deps, owner, await draft({ company_id: id }), { delivery_method: 'manual' } as never)).invoice;
    await expect(deliverInvoice(deps, owner, invoice.id, {})).rejects.toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
    expect((await deliveryOptions(deps, owner, invoice)).finvoice).toMatchObject({ code: 'EINVOICE_SELLER_NOT_CONFIRMED' });
  });

  it('says that the register checks are off when the operator switched them off', async () => {
    config.companyRegistryLookup = false;
    try {
      expect((await sending(await draft({ company_id: await company() })) as Refused).message).toMatch(/register checks are off/);
    } finally { config.companyRegistryLookup = true; }
  });
});

describe('USE KEPT', () => {
  it('with the setting off every invoice goes as before, whoever the seller is', async () => {
    config.finvoiceSharedAccountConfirmedOnly = false;
    expect(await sending(await draft({ seller: seller({ name: 'Carol Oy' }) }))).toBe('sent');
    expect(await sending(await draft({ company_id: await company() }))).toBe('sent');
  });

  it('a company with an e-invoice account of its own is not asked', async () => {
    Object.assign(config, { finvoiceOperator: 'maventa', finvoiceMaventaVendorKey: 'vendor' });
    const id = await company();
    await storage.setCompanyEinvoiceAccount(id, { accountId: 'acc', keyEnc: encrypt('avain', Buffer.from('b'.repeat(64), 'hex')) });
    const invoice = (await sendInvoice(deps, owner, await draft({ company_id: id }), { delivery_method: 'manual' } as never)).invoice;
    expect((await deliveryOptions(deps, owner, invoice)).finvoice).toEqual({ ready: true });
  });

  it('the setting takes no other way of sending away, and an earlier delivery is still followed', async () => {
    const id = await company();
    expect(await sending(await draft({ company_id: id }), 'manual')).toBe('sent');
    config.finvoiceSharedAccountConfirmedOnly = false;
    const sent = (await sendInvoice(deps, owner, await draft({ company_id: id }), { delivery_method: 'finvoice' } as never)).invoice;
    config.finvoiceSharedAccountConfirmedOnly = true;
    expect((await refreshDeliveryStatus(config, storage, sent)).deliveryStatus).toBe('delivered');
  });
});
