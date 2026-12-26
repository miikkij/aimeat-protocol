/**
 * @file test/unit/prover-mg4-vat-no-organism.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The VAT status of a seller when two companies of the owner have one name and the one the
 *   document names with company_id has no organism.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg4-vat-no-organism.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { draftInvoice, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { draftQuote } from '../../src/services/quotes/quote-requests.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const OWNER = 'alice@vat-node';
const BUYER = { name: 'Bob Ostaja Oy', email: 'bob@example.test', country: 'FI' };
const REACH = { contacts: false };
const lines = [{ description: 'Pihatyö', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }];
const seller = { name: 'Puutarha Alice', iban: 'FI2112345600000785' };
let storage: Storage;
const deps = () => ({ config: {} as AimeatConfig, storage });
beforeEach(async () => { resetVatSeedCache(); storage = new SqliteStorage(':memory:') as unknown as Storage; await standingAccount(storage, OWNER); });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

async function company(organismId: string | null, vatStatus: string, createdAt: string) {
  const c = await createCompany(storage, OWNER, { name: seller.name, country: 'FI', vatStatus, slug: `puutarha-${organismId ?? 'oma'}` } as never);
  await storage.updateCompany({ ...(await storage.getCompany(c.id))!, organismId } as never);
  // The company list is newest first, so the times are set apart.
  (storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare('UPDATE companies SET createdAt = ? WHERE id = ?').run(createdAt, c.id);
  return (await storage.getCompany(c.id))!;
}
/** The company the document names, without an organism, and a newer one of the same name in an organism. */
async function two(mine: string, other: string) {
  const named = await company(null, mine, '2026-01-01T00:00:00.000Z');
  await company('org-a', other, '2026-02-01T00:00:00.000Z');
  return named.id;
}
const outcome = (p: Promise<any>) => p.then(r => (r.invoice ?? r.quote).seller.vatStatus, (e: any) => `${e.statusCode} ${e.code}`);

describe('two companies of one name, and the one named by company_id has no organism', () => {
  it('in the register: it writes VAT with a seller block of its own', async () => {
    const company_id = await two('registered', 'not_registered');
    expect({
      byCompany: await outcome(draftInvoice(deps(), OWNER, { company_id, buyer: BUYER, lines }, REACH)),
      withBlock: await outcome(draftInvoice(deps(), OWNER, { company_id, seller, buyer: BUYER, lines }, REACH)),
      quote: await outcome(draftQuote(deps(), OWNER, { title: 'Pihatyö', company_id, seller, buyer: BUYER, lines }, REACH)),
    }).toEqual({ byCompany: 'registered', withBlock: 'registered', quote: 'registered' });
  });

  it('outside the register: it writes no VAT because the other company is in it', async () => {
    const company_id = await two('not_registered', 'registered');
    expect({
      byCompany: await outcome(draftInvoice(deps(), OWNER, { company_id, buyer: BUYER, lines }, REACH)),
      withBlock: await outcome(draftInvoice(deps(), OWNER, { company_id, seller, buyer: BUYER, lines }, REACH)),
    }).toEqual({ byCompany: '422 SELLER_NOT_VAT_REGISTERED', withBlock: '422 SELLER_NOT_VAT_REGISTERED' });
  });

  it('a draft made from company_id alone is sent with the VAT status of that company', async () => {
    const company_id = await two('registered', 'not_registered');
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id, buyer: BUYER, lines }, REACH);
    expect(await outcome(sendInvoice(deps(), OWNER, invoice.id, { delivery_method: 'manual' } as never, { inPerson: true, principal: OWNER }))).toBe('registered');
  });
});
