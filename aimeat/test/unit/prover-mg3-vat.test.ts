/**
 * @file test/unit/prover-mg3-vat.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The VAT status of a seller follows the company whose books the document is in, when two
 *   companies of the owner have one name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg3-vat.test.ts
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
import { draftInvoice, patchDraft, replaceDraft } from '../../src/services/finance/invoice-requests.js';
import { draftQuote, patchQuote } from '../../src/services/quotes/quote-requests.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

const OWNER = 'alice@vat-node';
const BUYER = { name: 'Bob Ostaja Oy', email: 'bob@example.test', country: 'FI' };
const REACH = { contacts: false };
const line = (vatCodeId: string) => ({ description: 'Pihatyö', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId });
let storage: Storage;
const deps = () => ({ config: {} as AimeatConfig, storage });
beforeEach(async () => { resetVatSeedCache(); storage = new SqliteStorage(':memory:') as unknown as Storage; await standingAccount(storage, OWNER); });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

/** Two companies of one name in two organisms: the first is outside the VAT register, the second is in it. */
async function two(first: 'registered' | 'not_registered', second: 'registered' | 'not_registered') {
  const make = async (organismId: string, vatStatus: string) => {
    const c = await createCompany(storage, OWNER, { name: 'Puutarha Alice', country: 'FI', vatStatus, slug: `puutarha-${organismId}` } as never);
    const rec = (await storage.getCompany(c.id))!;
    await storage.updateCompany({ ...rec, organismId } as never);
    return (await storage.getCompany(c.id))!;
  };
  return { a: await make('org-a', first), b: await make('org-b', second) };
}
const outcome = (p: Promise<any>) => p.then(r => (r.invoice ?? r.quote).seller.vatStatus, (e: any) => `${e.statusCode} ${e.code}`);

describe('two companies of one name', () => {
  it.each([['registered', 'not_registered'], ['not_registered', 'registered']] as const)('first %s, second %s: the company in the register writes VAT with a seller block of its own', async (one, other) => {
    const { a, b } = await two(one, other);
    const reg = one === 'registered' ? a : b;
    expect(reg.organismId).toBeTruthy();
    const seller = { name: 'Puutarha Alice', iban: 'FI2112345600000785' };
    const body = { seller, buyer: BUYER, lines: [line('fi-std-2550')] };
    expect({
      byCompany: await outcome(draftInvoice(deps(), OWNER, { company_id: reg.id, buyer: BUYER, lines: [line('fi-std-2550')] }, REACH)),
      withBlock: await outcome(draftInvoice(deps(), OWNER, { company_id: reg.id, ...body }, REACH)),
      withOrganism: await outcome(draftInvoice(deps(), OWNER, { organism_id: reg.organismId, ...body }, REACH)),
      quote: await outcome(draftQuote(deps(), OWNER, { title: 'Pihatyö', company_id: reg.id, ...body }, REACH)),
    }).toEqual({ byCompany: 'registered', withBlock: 'registered', withOrganism: 'registered', quote: 'registered' });
  });

  it('a draft that is edited keeps the VAT status of the company whose books it is in', async () => {
    const { b } = await two('not_registered', 'registered');
    const seller = { name: 'Puutarha Alice', iban: 'FI2112345600000785' };
    const lines = [line('fi-std-2550')];
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: b.id, buyer: BUYER, lines }, REACH);
    const { quote } = await draftQuote(deps(), OWNER, { title: 'Pihatyö', company_id: b.id, buyer: BUYER, lines }, REACH);
    expect({
      whole: await outcome(replaceDraft(deps(), OWNER, invoice.id, { seller, buyer: BUYER, lines }, REACH)),
      part: await outcome(patchDraft(deps(), OWNER, invoice.id, { seller }, REACH)),
      quote: await outcome(patchQuote(deps(), OWNER, quote.id, { seller }, REACH)),
    }).toEqual({ whole: 'registered', part: 'registered', quote: 'registered' });
  });
});
