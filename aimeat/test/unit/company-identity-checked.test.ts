/**
 * @file test/unit/company-identity-checked.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company detail that does not fit is refused with the field, the limit and the length
 *   that was sent; it was cut to the limit and stored with no word (services/company/company-service.ts).
 *   A value that is already stored stays saveable, and an IBAN written with spaces is accepted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-identity-checked.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8, coherence C6).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import { loadConfig } from '../../src/config.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import type { NewCompanyInput } from '../../src/models/company-schemas.js';
import { createCompany as create, updateCompany } from '../../src/services/company/company-service.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'n1';
const OWNER = `alice@${NODE}`;
/** A company with only the details a test names, as a route passes on what the caller sent. */
const createCompany = (s: Storage, owner: string, input: Partial<NewCompanyInput>) => create(s, owner, input as NewCompanyInput);
const open: SqliteStorage[] = [];
const store = async (): Promise<Storage> => {
  const s = new SqliteStorage(':memory:');
  open.push(s);
  await standingAccount(s as unknown as Storage, OWNER);
  return s as unknown as Storage;
};
afterEach(() => { while (open.length) open.pop()!.close(); });

const TOO_LONG: Array<[keyof NewCompanyInput, string, number]> = [
  ['description', 'description', 500], ['organismId', 'organism_id', 80], ['businessId', 'business_id', 35],
  ['vatId', 'vat_id', 35], ['streetAddress', 'street_address', 70], ['postalCode', 'postal_code', 20],
  ['city', 'city', 70], ['phone', 'phone', 40], ['iban', 'iban', 34], ['bic', 'bic', 11],
  ['einvoiceAddress', 'einvoice_address', 35], ['einvoiceOperator', 'einvoice_operator', 35],
];

type Handler = (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
function tools(storage: Storage): Map<string, Handler> {
  const map = new Map<string, Handler>();
  const mcp = { registerTool: (name: string, _def: unknown, h: Handler) => { map.set(name, h); } };
  registerCompanyTools(mcp as never, storage, { ...loadConfig().config, nodeId: NODE }, () => `claude#${OWNER}`, ['company:write'], (() => ({})) as never);
  return map;
}

describe('a company detail that does not fit is refused, never cut', () => {
  it.each(TOO_LONG)('%s', async (key, wire, max) => {
    const s = await store();
    const long = 'A'.repeat(max + 1);
    const said = new RegExp(`${wire}.*${max}.*${max + 1}`, 's');
    await expect(createCompany(s, OWNER, { name: 'Acme One', [key]: long })).rejects.toMatchObject({ code: 'INVALID_COMPANY', statusCode: 400, message: expect.stringMatching(said) });
    expect(await s.getCompanyBySlug('acme-one')).toBeFalsy();
    const c = await createCompany(s, OWNER, { name: 'Acme Two', [key]: 'A'.repeat(max) });
    expect(c[key as keyof typeof c]).toBe('A'.repeat(max));
    await expect(updateCompany(s, OWNER, c.id, { [key]: long })).rejects.toMatchObject({ code: 'INVALID_COMPANY', message: expect.stringMatching(said) });
    expect((await s.getCompany(c.id))![key as keyof typeof c]).toBe('A'.repeat(max));
  });

  it('a country is its two-letter code, and an address is an email address', async () => {
    const s = await store();
    await expect(createCompany(s, OWNER, { name: 'Acme One', country: 'Finland' })).rejects.toMatchObject({ code: 'INVALID_COMPANY', message: expect.stringMatching(/country.*two-letter/s) });
    await expect(createCompany(s, OWNER, { name: 'Acme One', email: 'not an address' })).rejects.toMatchObject({ code: 'INVALID_COMPANY', message: expect.stringMatching(/email/) });
    const c = await createCompany(s, OWNER, { name: 'Acme One', country: 'FI', email: 'info@acme.example' });
    expect(c).toMatchObject({ country: 'FI', email: 'info@acme.example' });
  });

  it('the tool answers with the same words, and stores nothing', async () => {
    const s = await store();
    const t = tools(s);
    const made = await t.get('aimeat_company_create')!({ name: 'Acme One', country: 'Finland' });
    expect(made.isError).toBe(true);
    expect(made.content[0].text).toMatch(/country.*two-letter/s);
    const c = await createCompany(s, OWNER, { name: 'Acme Two', iban: 'FI2112345600000785' });
    const changed = await t.get('aimeat_company_update')!({ company_id: c.id, id: c.id, iban: 'F'.repeat(60) });
    expect(changed.isError).toBe(true);
    expect(changed.content[0].text).toMatch(/iban.*34/s);
    expect((await s.getCompany(c.id))!.iban).toBe('FI2112345600000785');
  });
});

describe('what keeps working', () => {
  it('an IBAN written with spaces is stored whole', async () => {
    const s = await store();
    const c = await createCompany(s, OWNER, { name: 'Acme One', iban: 'FI21 1234 5600 0007 85' });
    expect(c.iban).toBe('FI21 1234 5600 0007 85');
    // 31 characters without the spaces, 38 with them.
    const spaced = 'MT84 MALT 0110 0001 2345 MTLC AST0 01S';
    expect((await updateCompany(s, OWNER, c.id, { iban: spaced })).iban).toBe(spaced.replace(/\s/g, ''));
  });

  it('an empty value clears the field', async () => {
    const s = await store();
    const c = await createCompany(s, OWNER, { name: 'Acme One', city: 'Turku', country: 'FI', email: 'info@acme.example' });
    const after = await updateCompany(s, OWNER, c.id, { city: '', country: null, email: ' ' });
    expect(after).toMatchObject({ city: null, country: null, email: null });
  });

  it('a value stored before the check can be sent back unchanged with another field', async () => {
    const s = await store();
    const c = await createCompany(s, OWNER, { name: 'Acme One' });
    await s.patchCompany(c.id, { country: 'Fi nland', email: 'old address', updatedAt: new Date().toISOString() });
    const after = await updateCompany(s, OWNER, c.id, { country: 'Fi nland', email: 'old address', city: 'Turku' });
    expect(after).toMatchObject({ country: 'Fi nland', email: 'old address', city: 'Turku' });
  });
});
