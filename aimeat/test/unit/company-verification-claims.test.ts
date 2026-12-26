/**
 * @file test/unit/company-verification-claims.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node says about a company's checked details, and on what ground (services/
 *   company-verification/): the name in a statement and on a customer card is compared as it is now;
 *   names in other letters are compared letter by letter; the signed statement says that the account
 *   behind the company is not checked; one business id in its two valid forms is one id, and the kept
 *   company of an erased account is nobody's; the model that reads an extract is called as the caller
 *   who asked; and a signatory's account is the person who was linked, not a later holder of the name.
 *   The registers and the model are stubs; the storage and the services are real.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-verification-claims.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — Trademark signs in a name; a link without a time counts from the confirmation.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addAccount, kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import type { CompanyCheck, CompanySignatory } from '../../src/models/company-verification-schemas.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { verifyCompany } from '../../src/services/company-verification/checks.js';
import { namesMatch } from '../../src/services/company-verification/internal/register-name.js';
import { confirmSignatories, linkSignatoryAccount, proposeSignatories } from '../../src/services/company-verification/signatories.js';
import { issueCompanyStatement } from '../../src/services/company-verification/statement.js';
import { cardView, currentChecks } from '../../src/services/company-verification/view.js';
import { companySigningFor, signatureRefusal } from '../../src/services/docsign/internal/company-signing.js';
import { erasedPartyPseudonym } from '../../src/storage/erased-party.js';

const register = vi.hoisted(() => ({ answer: { outcome: 'found', registeredName: 'Erin Oy', names: ['Erin Oy'] } as Record<string, unknown> }));
vi.mock('../../src/services/company-verification/internal/registers.js', () => ({
  lookupBusinessId: async () => register.answer, lookupVatNumber: async () => ({ outcome: 'unavailable' }),
}));
const asked = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock('../../src/services/ai/completion.js', () => ({
  completeForOwner: async (_s: unknown, _c: unknown, _o: string, opts: Record<string, unknown>) => { asked.calls.push(opts); return { content: '{"signatories":[]}', model: 'stub' }; },
}));

const ID = '0112038-9';
const ERIN = `erin@${NODE}`;
let f: KycFixture;
let company: CompanyRecord;
const make = (owner: string, name: string, businessId: string) =>
  createCompany(f.storage, owner, { name, slug: `c-${Math.random().toString(36).slice(2, 10)}`, businessId } as Parameters<typeof createCompany>[2]);
const signatory = (over: Partial<CompanySignatory> = {}): CompanySignatory => ({
  id: 's1', name: 'Erin Example', role: 'managing director', rule: 'alone', account: null, proposedBy: null,
  source: { kind: 'trade-register-extract', storageKey: 'extract.pdf', sha256: 'aa', extractDate: '2026-12-01' },
  confirmedBy: ERIN, confirmedAt: '2026-12-02T08:00:00.000Z', ...over,
});
const statement = async () => (await issueCompanyStatement(f.deps, ERIN, company.id)).payload as { checks: { name_matches: boolean | null }[]; signing: Record<string, unknown> };

beforeEach(async () => {
  asked.calls.length = 0;
  register.answer = { outcome: 'found', registeredName: 'Erin Oy', names: ['Erin Oy'] };
  f = await kycFixture({ companyRegistryLookup: true, baseUrl: 'https://node-kyc.example', rateLimits: { companyRegister: { windowMs: 600_000, max: 1000 } } as never });
  const key = await generateKeyPair();
  await f.storage.setNodeKey(key.publicKey, key.privateKey);
  await addAccount(f.storage, 'erin', '2026-01-01T00:00:00.000Z');
  company = await make(ERIN, 'Erin Oy', ID);
});

describe('whether the register has the company\'s name', () => {
  it('is said of the name the company has now, in a statement and on a customer card', async () => {
    await verifyCompany(f.deps, ERIN, company.id);
    expect((await statement()).checks[0]!.name_matches).toBe(true);
    await updateCompany(f.storage, ERIN, company.id, { name: 'Another Firm Oy' } as Parameters<typeof updateCompany>[3]);
    expect((await statement()).checks[0]!.name_matches).toBe(false);
    expect(((await cardView(f.deps, ID))!.business_id as { name_matches: boolean }).name_matches).toBe(false);
    // The name is changed back: the check of that name counts again.
    await updateCompany(f.storage, ERIN, company.id, { name: 'ERIN  oy' } as Parameters<typeof updateCompany>[3]);
    expect((await statement()).checks[0]!.name_matches).toBe(true);
  });

  it('is said of another registered name, and not claimed for a check that did not note the name it compared', () => {
    const check: CompanyCheck = { source: 'ytj', value: ID, state: 'verified', checkedAt: '2026-12-02T08:00:00.000Z', attemptedAt: '2026-12-02T08:00:00.000Z', registeredName: 'Erin Holding Oy', nameMatches: true, checkedName: 'Erin Oy' };
    const said = (c: CompanyCheck) => currentChecks(company, { businessId: c }).business_id!.name_matches;
    expect(said(check)).toBe(true);
    expect(said({ ...check, checkedName: undefined })).toBeNull();
    expect(said({ ...check, checkedName: undefined, registeredName: 'Erin Oy' })).toBe(true);
    expect(said({ ...check, nameMatches: false })).toBe(false);
    expect(said({ ...check, nameMatches: null })).toBeNull();
  });

  it('compares the letters of every script, and not case, marks, spaces or punctuation', () => {
    expect(namesMatch('Shop 2000', ['ΑΛΦΑ 2000'])).toBe(false);
    expect(namesMatch('Бета 2000', ['Алфа 2000'])).toBe(false);
    expect(namesMatch('алфа ООД', ['АЛФА ООД'])).toBe(true);
    expect(namesMatch('Søren', ['Sren'])).toBe(false);
    expect(namesMatch('Älykäs-Yritys Oy', ['ÄLYKÄS YRITYS OY'])).toBe(true);
    expect(namesMatch('Alykas Yritys Oy', ['Älykäs Yritys Oy'])).toBe(true);
    expect(namesMatch('...', ['---'])).toBe(false);
  });

  it.each(['Acme™ Oy', 'Acme℠ Oy', 'Acme® Oy', 'Acme\u{1F16A} Oy'])('a trademark sign is no letter of the name: %s', mine => {
    expect(namesMatch(mine, ['ACME OY'])).toBe(true);
    expect(namesMatch('ACME OY', [mine])).toBe(true);
    expect(namesMatch(mine, ['Acmetm Oy', 'Acmesm Oy', 'Acmemc Oy'])).toBe(false);
  });
});

describe('a signed company statement', () => {
  it('says that the account holder named the signatories and that the account is not checked', async () => {
    await verifyCompany(f.deps, ERIN, company.id);
    const p = await statement() as unknown as { account_checked: unknown; account_note: unknown };
    expect(p.account_checked).toBe(false);
    expect(p.account_note).toMatch(/account holder/i);
    expect(p.account_note).toMatch(/not checked/i);
  });
});

describe('one business id in its two valid forms', () => {
  const confirmed = async (c: CompanyRecord, name: string) => f.storage.setCompanyVerification(c.id, {
    verification: { businessId: { source: 'ytj', value: c.businessId!, state: 'verified', checkedAt: '2026-12-02T08:00:00.000Z', attemptedAt: '2026-12-02T08:00:00.000Z', registeredName: 'Erin Oy', nameMatches: true, checkedName: 'Erin Oy' } },
    signatories: { list: [signatory({ name })], proposal: null },
  });

  it('two companies that wrote it differently are two companies with one id', async () => {
    await confirmed(company, 'Erin Example');
    await addAccount(f.storage, 'mallory', '2026-01-01T00:00:00.000Z');
    await confirmed(await make(`mallory@${NODE}`, 'Erin Oy', '112038-9'), 'Mallory Impostor');
    for (const asked of [ID, '112038-9']) {
      const v = await cardView(f.deps, asked);
      expect(v, asked).toMatchObject({ found: true, companies: 2, signatories: [], company_name: null });
      expect(JSON.stringify(v)).not.toContain('Impostor');
    }
  });

  it('one company is found by either form, and an id that is not Finnish by its own text', async () => {
    expect(await cardView(f.deps, '112038-9')).toMatchObject({ found: true, companies: 1, company_name: 'Erin Oy' });
    await make(ERIN, 'Foreign Ltd', 'GB 123');
    expect(await cardView(f.deps, 'GB 123')).toMatchObject({ found: true, companies: 1, company_name: 'Foreign Ltd' });
  });

  it('the kept company of an erased account is not a second company with the id', async () => {
    await confirmed(company, 'Erin Example');
    // Stored as an erasure leaves it: nobody can create a company for an account that is gone.
    const gone: CompanyRecord = { ...company, id: 'co-of-an-erased-account', slug: 'erin-oy-before', ownerGhii: erasedPartyPseudonym() };
    await f.storage.createCompany(gone);
    expect(await cardView(f.deps, ID)).toMatchObject({ found: true, companies: 1, company_name: 'Erin Oy' });
    expect((await f.storage.getCompany(gone.id))?.status).toBe('active');
  });
});

describe('the model that reads an extract', () => {
  it.each([
    ['the owner in person', { sub: 'erin', owner: 'erin', roles: ['owner'], scopes: [] }, { caller: 'owner' }],
    ['an agent', { sub: `helper#${ERIN}`, owner: 'erin', roles: ['agent'], scopes: ['company:write', 'storage:read'] }, { caller: 'agent' }],
    ['an app', { sub: 'erin', owner: 'erin', roles: ['app'], app: 'bob/books.html', scopes: ['company:write', 'storage:read'] }, { caller: 'app', verifiedApp: 'bob/books.html' }],
  ])('is called as %s', async (_who, auth, expected) => {
    const caller = callerFromAuth(auth as never, NODE, f.storage);
    await f.storage.createStorageFile({
      key: 'extract.pdf', ownerGaii: caller.principal, mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4'), sizeBytes: 8, visibility: 'private', tags: [],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    } as never);
    await proposeSignatories(f.deps, caller, company.id, { storage_key: 'extract.pdf' });
    expect(asked.calls).toHaveLength(1);
    expect(asked.calls[0]).toMatchObject(expected);
  });
});

describe('the account a signatory is linked to', () => {
  const erin = () => f.person('erin');
  const CARA = `cara@${NODE}`;
  const request = () => companySigningFor(f.storage, { ownerGhii: ERIN }, { id: company.id, signers: [CARA] }, [CARA]);
  /** The name is registered again by somebody else. */
  const nameTaken = async () => { await f.storage.deleteOwner('cara'); await addAccount(f.storage, 'cara', new Date(Date.now() + 1000).toISOString()); };
  const confirm = async (account: string | null) => {
    await f.storage.setCompanyVerification(company.id, { signatories: { list: [], proposal: { id: 'p1', storageKey: 'x.pdf', storageOwner: ERIN, sha256: 'aa', uploadedAt: '2026-12-01T00:00:00.000Z', extractDate: null, businessIdOnExtract: null, businessIdMatches: null, ruleText: null, readBy: null, note: null, entries: [] } } });
    return confirmSignatories(f.deps, erin(), company.id, { proposal_id: 'p1', signatories: [{ name: 'Cara Chair', rule: 'alone', account }] });
  };
  beforeEach(async () => {
    await addAccount(f.storage, 'cara', '2026-01-01T00:00:00.000Z');
    await f.storage.createGHII({ username: 'cara', nodeId: NODE, ghii: CARA, displayName: 'cara', ownerName: 'cara', verificationLevel: 0, totpEnabled: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as never);
  });

  it.each(['at the confirmation', 'after it'])('named %s, it signs for the company, and a later holder of the name does not', async (when) => {
    const { signatories } = await confirm(when === 'after it' ? null : 'cara');
    if (when === 'after it') await linkSignatoryAccount(f.deps, erin(), company.id, signatories.list[0]!.id, 'cara');
    const signing = await request();
    expect(signing).toMatchObject({ signers: [CARA], rule: 'alone' });
    expect(await signatureRefusal(f.storage, signing, CARA, [])).toBeNull();
    await nameTaken();
    await expect(request()).rejects.toMatchObject({ code: 'NOT_A_SIGNATORY' });
    expect(await signatureRefusal(f.storage, signing, CARA, [])).toMatchObject({ code: 'NOT_A_SIGNATORY' });
  });

  it('an account made after the confirmation and linked then signs, and so does an entry without the time', async () => {
    const { signatories } = await confirm(null);
    await f.storage.deleteOwner('cara');
    await addAccount(f.storage, 'cara', new Date().toISOString());
    await new Promise(r => setTimeout(r, 5));
    await linkSignatoryAccount(f.deps, erin(), company.id, signatories.list[0]!.id, 'cara').catch(async () => {
      await f.storage.createGHII({ username: 'cara', nodeId: NODE, ghii: CARA, displayName: 'cara', ownerName: 'cara', verificationLevel: 0, totpEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never);
      await linkSignatoryAccount(f.deps, erin(), company.id, signatories.list[0]!.id, 'cara');
    });
    expect(await request()).toMatchObject({ signers: [CARA] });
    // From before links carried a time: the confirmation says when the person had the account.
    await f.storage.setCompanyVerification(company.id, { signatories: { list: [signatory({ account: CARA, confirmedAt: new Date().toISOString() })], proposal: null } });
    expect(await request()).toMatchObject({ signers: [CARA] });
  });
});
