/**
 * @file test/unit/finance-seller-vat-draft-edit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A draft made while the company was outside the VAT register is refused at the send after
 *   the company joined it, also when another field of the draft was edited in between; and a draft
 *   credit note keeps its original's seller when it is edited.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-seller-vat-draft-edit.test.ts
 * @version-history
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-23 — Initial: red on the first version of the VAT status, which stored the company's new
 *     status beside the old lines, so the send no longer saw the change.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { draftInvoice, patchDraft } from '../../src/services/finance/invoice-requests.js';
import { createCreditNote, send } from '../../src/services/finance/invoice-service.js';
import { draftQuote, patchQuote } from '../../src/services/quotes/quote-requests.js';
import { markQuoteSent } from '../../src/services/quotes/quote-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { standingAccount } from '../helpers/standing-account.js';

const OWNER = 'alice@vat-node';
const BUYER = { name: 'Bob Ostaja Oy', email: 'bob@example.test', country: 'FI' };
const REACH = { contacts: false };
const line = (vatCodeId: string) => ({ description: 'Pihatyö', quantityMilli: 2000, unit: 'h', unitPriceMinor: 4500, vatCodeId });
let storage: Storage;
const deps = () => ({ config: {} as AimeatConfig, storage });
beforeEach(async () => { resetVatSeedCache(); storage = new SqliteStorage(':memory:') as unknown as Storage; await standingAccount(storage, OWNER); });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

const company = (vatStatus: string) => createCompany(storage, OWNER, {
  name: 'Alice Pihatyöt', businessId: '1234567-1', vatId: 'FI12345671', country: 'FI', iban: 'FI2112345600000785', vatStatus,
} as never);
const setStatus = (id: string, vatStatus: string) => updateCompany(storage, OWNER, id, { vatStatus } as never);

describe('a draft made without VAT, after the company joined the register', () => {
  it('an invoice is refused at the send although its note was edited in between', async () => {
    const c = await company('not_registered');
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: c.id, buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    await setStatus(c.id, 'registered');
    await patchDraft(deps(), OWNER, invoice.id, { notes: 'Kiitos tilauksesta' }, REACH);
    await expect(send(storage, OWNER, invoice.id, 'manual')).rejects.toMatchObject({ code: 'SELLER_VAT_STATUS_CHANGED', statusCode: 409 });
  });

  it('a quote is refused at the send although its title was edited in between', async () => {
    const c = await company('not_registered');
    const { quote } = await draftQuote(deps(), OWNER, { company_id: c.id, title: 'Piha', buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    await setStatus(c.id, 'registered');
    const patched = await patchQuote(deps(), OWNER, quote.id, { title: 'Pihan kevättyöt' }, REACH);
    await expect(markQuoteSent(storage, patched.quote)).rejects.toMatchObject({ code: 'SELLER_VAT_STATUS_CHANGED', statusCode: 409 });
  });
});

describe('an edit that changes what the lines were written for', () => {
  it('refuses a seller in the register when the lines stay, and takes it with new lines', async () => {
    const outside = await company('not_registered');
    const inside = await createCompany(storage, OWNER, { name: 'Alice Remontti Oy', businessId: '2345678-0', country: 'FI', vatStatus: 'registered' } as never);
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: outside.id, buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    await expect(patchDraft(deps(), OWNER, invoice.id, { company_id: inside.id }, REACH))
      .rejects.toMatchObject({ code: 'SELLER_VAT_STATUS_CHANGED', statusCode: 409 });
    const { invoice: moved } = await patchDraft(deps(), OWNER, invoice.id, { company_id: inside.id, lines: [line('fi-std-2550')] }, REACH);
    expect(moved.seller.vatStatus).toBe('registered');
    expect(moved.totalVatMinor).toBe(2295);
  });

  it('new lines after the company joined the register make the draft sendable with VAT', async () => {
    const c = await company('not_registered');
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: c.id, buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    await setStatus(c.id, 'registered');
    await patchDraft(deps(), OWNER, invoice.id, { notes: 'Kiitos' }, REACH);
    await patchDraft(deps(), OWNER, invoice.id, { lines: [line('fi-std-2550')] }, REACH);
    const sent = await send(storage, OWNER, invoice.id, 'manual');
    expect(sent.totalVatMinor).toBe(2295);
    expect(sent.seller.vatStatus).toBe('registered');
  });
});

describe('a draft credit note keeps its original\'s seller when its note is edited', () => {
  it('after the company left the register', async () => {
    const c = await company('registered');
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: c.id, buyer: BUYER, lines: [line('fi-std-2550')] }, REACH);
    const sent = await send(storage, OWNER, invoice.id, 'manual');
    await setStatus(c.id, 'not_registered');
    const credit = await createCreditNote(storage, OWNER, sent.id);
    const edited = await patchDraft(deps(), OWNER, credit.id, { notes: 'Hyvitys: työ peruttiin' }, REACH);
    expect(edited.invoice.seller.vatStatus).toBe('registered');
    expect(edited.invoice.totalVatMinor).toBe(sent.totalVatMinor);
  });

  it('after the company joined the register', async () => {
    const c = await company('not_registered');
    const { invoice } = await draftInvoice(deps(), OWNER, { company_id: c.id, buyer: BUYER, lines: [line('fi-exempt')] }, REACH);
    const sent = await send(storage, OWNER, invoice.id, 'manual');
    await setStatus(c.id, 'registered');
    const credit = await createCreditNote(storage, OWNER, sent.id);
    const edited = await patchDraft(deps(), OWNER, credit.id, { notes: 'Hyvitys: työ peruttiin' }, REACH);
    expect(edited.invoice.seller.vatStatus).toBe('not_registered');
  });
});
