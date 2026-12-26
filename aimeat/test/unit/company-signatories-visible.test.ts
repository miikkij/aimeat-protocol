/**
 * @file test/unit/company-signatories-visible.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may sign for a company is shown by its business id only when the register confirms the company
 *   and its owner has not switched it off (Jouni, 2026-12-24, item 16). The owner is told once, by their own
 *   act, and reads the state at all times. A lookup itself leaves nothing the owner can read: an obliged firm
 *   looks a company up when it opens a customer card, and the time or the number of lookups could tell a
 *   customer of a suspicion (AMLR art. 73). The two registers are stubs; the storage and the services are real.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/company-signatories-visible.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addAccount, kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import type { CompanySignatory, SignatoryProposal } from '../../src/models/company-verification-schemas.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createCompany, updateCompany } from '../../src/services/company/company-service.js';
import { verifyCompany } from '../../src/services/company-verification/checks.js';
import { confirmSignatories } from '../../src/services/company-verification/signatories.js';
import { setSignatoriesShown } from '../../src/services/company-verification/signatories.js';
import { forgetSignatoryLookup, tellSignatoriesShownOnce } from '../../src/services/company-verification/signatory-lookup.js';
import { cardView, verificationWire } from '../../src/services/company-verification/view.js';
import { openCustomer, readCustomer } from '../../src/services/kyc/cards.js';
import { markSuspicion } from '../../src/services/kyc/reports.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import en from '../../locales/en.json' with { type: 'json' };
import fi from '../../locales/fi.json' with { type: 'json' };
import es from '../../locales/es.json' with { type: 'json' };

/** What the trade register answers in a test. */
const register = vi.hoisted(() => ({ answer: { outcome: 'found', registeredName: 'Erin Oy', names: ['Erin Oy'] } as Record<string, unknown> }));
vi.mock('../../src/services/company-verification/internal/registers.js', () => ({
  lookupBusinessId: async () => register.answer, lookupVatNumber: async () => ({ outcome: 'unavailable' }),
}));

const ID = '0112038-9';
const ERIN = `erin@${NODE}`;
let f: KycFixture;
let company: CompanyRecord;

const signatory = (name: string): CompanySignatory => ({
  id: `s-${name}`, name, role: 'managing director', rule: 'alone', account: null, proposedBy: null,
  source: { kind: 'trade-register-extract', storageKey: 'extract.pdf', sha256: 'aa', extractDate: '2026-12-01' },
  confirmedBy: ERIN, confirmedAt: '2026-12-02T08:00:00.000Z',
});
const erin = () => f.person('erin');
const confirmedList = () => f.storage.setCompanyVerification(company.id, { signatories: { list: [signatory('Erin Example')], proposal: null } });
const verify = () => verifyCompany(f.deps, ERIN, company.id);
const names = async (): Promise<string[]> => ((await cardView(f.deps, ID))!.signatories as { name: string }[]).map(s => s.name);
const visibility = async () => ((await verificationWire(f.deps, (await f.storage.getCompany(company.id))!)).signatories as { visibility: Record<string, unknown> }).visibility;
const bell = async (who = ERIN) => (await f.storage.listMemory(who, { prefix: NOTIF_PREFIX })).map(r => r.value as { type: string; title: string; body: string; link: string; i18n: { key: string; vars: Record<string, string> } });

beforeEach(async () => {
  register.answer = { outcome: 'found', registeredName: 'Erin Oy', names: ['Erin Oy'] };
  f = await kycFixture({ companyRegistryLookup: true, baseUrl: 'https://node-kyc.example', rateLimits: { companyRegister: { windowMs: 600_000, max: 1000 } } as never });
  await addAccount(f.storage, 'erin', new Date().toISOString());
  company = await createCompany(f.storage, ERIN, { name: 'Erin Oy', slug: `erin-oy-${Math.random().toString(36).slice(2, 8)}`, businessId: ID } as Parameters<typeof createCompany>[2]);
});

describe('who is named to somebody who knows the business id', () => {
  it('the confirmed signatories, when the register confirms the company', async () => {
    await confirmedList();
    await verify();
    expect(await names()).toEqual(['Erin Example']);
    expect((await cardView(f.deps, ID))!.account_checked).toBe(false);
    expect(await visibility()).toMatchObject({ on: true, visible_now: true, waits_for: null });
  });

  it('nobody, when there is no check, when it failed, and when the register has another name', async () => {
    await confirmedList();
    expect(await names(), 'no check').toEqual([]);
    expect(await visibility()).toMatchObject({ on: true, visible_now: false, waits_for: 'register_check' });
    register.answer = { outcome: 'not_found' };
    await verify();
    expect(await names(), 'not found').toEqual([]);
    register.answer = { outcome: 'unavailable' };
    await verify();
    expect(await names(), 'no answer').toEqual([]);
    register.answer = { outcome: 'found', registeredName: 'Zeno Oy', names: ['Zeno Oy'] };
    await verify();
    expect(await names(), 'another company\'s name').toEqual([]);
    expect(await bell()).toEqual([]);
  });

  it('nobody, when the check belongs to a business id or a name the company has since changed', async () => {
    await confirmedList();
    await verify();
    await updateCompany(f.storage, ERIN, company.id, { businessId: '1234567-1' });
    expect(((await cardView(f.deps, '1234567-1'))!.signatories)).toEqual([]);
    await updateCompany(f.storage, ERIN, company.id, { businessId: ID, name: 'Another Oy' });
    expect(await names()).toEqual([]);
    await updateCompany(f.storage, ERIN, company.id, { name: 'Erin Oy' });
    expect(await names()).toEqual(['Erin Example']);
  });

  it('nobody, when the owner has switched it off; the asker reads the same as when nobody was confirmed', async () => {
    await verify();
    const nobodyConfirmed = await cardView(f.deps, ID);
    await confirmedList();
    await setSignatoriesShown(f.deps, erin(), company.id, false);
    expect(await cardView(f.deps, ID)).toEqual(nobodyConfirmed);
    expect(await visibility()).toMatchObject({ on: false, visible_now: false, waits_for: null });
    await setSignatoriesShown(f.deps, erin(), company.id, true);
    expect(await names()).toEqual(['Erin Example']);
  });

  it('the answer for an unconfirmed company and for a switched-off one has the same parts, and no word of the reason', async () => {
    await confirmedList();
    const unconfirmed = (await cardView(f.deps, ID))!;
    await setSignatoriesShown(f.deps, erin(), company.id, false);
    expect(await cardView(f.deps, ID), 'off on an unconfirmed company').toEqual(unconfirmed);
    await verify();
    const off = (await cardView(f.deps, ID))!;
    expect(Object.keys(off)).toEqual(Object.keys(unconfirmed));
    for (const part of ['signatories', 'rule'] as const) expect(off[part]).toEqual(unconfirmed[part]);
  });
});

describe('the owner\'s switch', () => {
  it('is the owner\'s and their agent\'s, and nobody else\'s', async () => {
    const agent = callerFromAuth({ sub: `helper#erin@${NODE}`, owner: 'erin', roles: ['agent'], scopes: ['company:write'] }, NODE, f.storage);
    await setSignatoriesShown(f.deps, agent, company.id, false);
    expect(await visibility()).toMatchObject({ on: false, changed_by: `helper#erin@${NODE}` });
    await expect(setSignatoriesShown(f.deps, f.bob, company.id, true)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(await visibility()).toMatchObject({ on: false });
  });

  it('stays off when the check is renewed and when a new list is confirmed', async () => {
    await confirmedList();
    await setSignatoriesShown(f.deps, erin(), company.id, false);
    await verify();
    expect(await names()).toEqual([]);
  });

  it('goes with the company', async () => {
    await setSignatoriesShown(f.deps, erin(), company.id, false);
    await forgetSignatoryLookup(f.storage, company);
    expect(await visibility()).toMatchObject({ on: true, changed_at: null });
  });
});

describe('the owner is told once, by their own act', () => {
  it('when the check becomes verified, and not again when it is renewed', async () => {
    await confirmedList();
    await verify();
    const [notice, ...more] = await bell();
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ type: 'company.signatories_visible', i18n: { key: 'company_signatories_visible', vars: { company: 'Erin Oy' } } });
    expect(notice!.link).toContain(`tab=companies&open=${company.id}`);
    await verify();
    register.answer = { outcome: 'not_found' };
    await verify();
    register.answer = { outcome: 'found', registeredName: 'Erin Oy', names: ['Erin Oy'] };
    await verify();
    expect(await bell()).toHaveLength(1);
  });

  it('not when nobody is confirmed yet; then when the first signatories are', async () => {
    await verify();
    expect(await bell()).toEqual([]);
    const proposal = { id: 'p1', storageKey: 'extract.pdf', storageOwner: ERIN, sha256: 'aa', uploadedAt: '2026-12-02T08:00:00.000Z', extractDate: null, businessIdOnExtract: null, businessIdMatches: null, ruleText: null, readBy: null, note: null, entries: [] } as unknown as SignatoryProposal;
    await f.storage.setCompanyVerification(company.id, { signatories: { list: [], proposal } });
    await confirmSignatories(f.deps, erin(), company.id, { proposal_id: 'p1', signatories: [{ name: 'Erin Example', rule: 'alone' }] });
    expect(await bell()).toHaveLength(1);
  });

  it('not when it is switched off already, and not when the owner switches it on', async () => {
    await confirmedList();
    await setSignatoriesShown(f.deps, erin(), company.id, false);
    await verify();
    expect(await bell()).toEqual([]);
    await setSignatoriesShown(f.deps, erin(), company.id, true);
    await verify();
    expect(await bell()).toEqual([]);
  });

  it('a company verified before this version is told once at the start, never at the next one', async () => {
    await confirmedList();
    await f.storage.setCompanyVerification(company.id, { verification: { businessId: { source: 'ytj', value: ID, state: 'verified', checkedAt: '2026-12-02T08:00:00.000Z', attemptedAt: '2026-12-02T08:00:00.000Z', registeredName: 'Erin Oy', nameMatches: true } } });
    expect(await tellSignatoriesShownOnce(f.storage, f.config)).toBe(1);
    expect(await tellSignatoriesShownOnce(f.storage, f.config)).toBeNull();
    await verify();
    expect(await bell()).toHaveLength(1);
  });
});

describe('a lookup leaves nothing the owner can read (AMLR art. 73)', () => {
  /** Everything of erin's: the export with the service records, the bell, the feed, the company as the owner reads it. */
  const everything = async (): Promise<Record<string, unknown>> => {
    const owner = (await f.storage.getOwner('erin'))!;
    const reader = { show: async (records: unknown[]) => records } as never;
    let text = '';
    for await (const piece of sectionsAsJsonObject(ownerExportSections(f.deps, { name: 'erin', owner, reader, memories: true, provenance: true }))) text += piece;
    const exported = JSON.parse(text) as Record<string, unknown>;
    delete exported.exported_at;
    expect(JSON.stringify(exported), 'the export carries the switch\'s record').toContain('company-signatory-lookup.');
    return JSON.parse(JSON.stringify({
      exported, bell: await bell(), feed: await f.storage.listAccountEvents({ ownerGhii: ERIN, limit: 200 }),
      rows: await f.storage.listMemory(`svc:${ERIN}`, {}), wire: await verificationWire(f.deps, (await f.storage.getCompany(company.id))!),
      company: await f.storage.getCompany(company.id),
    })) as Record<string, unknown>;
  };

  it('the owner reads exactly the same before and after a card on the company is opened, read many times and marked', async () => {
    await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
    await confirmedList();
    await verify();
    const now = new Date().toISOString();
    await f.storage.createGHII({ ghii: ERIN, username: 'erin', nodeId: NODE, ownerName: 'erin', displayName: 'erin', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
    const before = await everything();
    const heard: ChangeEvent[] = [];
    const hear = (e: ChangeEvent) => { heard.push(e); };
    onChangeEvent(hear);
    const card = await openCustomer(f.deps, f.alice, f.org, { kind: 'entity', name: 'Erin Oy', businessId: ID, country: 'FI', purpose: 'Books', sourceOfFunds: 'Sales' });
    for (let i = 0; i < 5; i++) {
      const read = await readCustomer(f.deps, i % 2 ? f.alice : f.bob, f.org, card.id);
      expect((read.register!.signatories as { name: string }[]).map(s => s.name)).toEqual(['Erin Example']);
    }
    await markSuspicion(f.deps, f.bob, f.org, { customerId: card.id, observation: 'Cash in small notes three days in a row.' });
    offChangeEvent(hear);
    expect(await everything()).toEqual(before);
    // Nothing was sent to erin's open pages either.
    expect(heard.filter(e => JSON.stringify(e).includes('erin'))).toEqual([]);
  });

  it('no text to the owner names a customer, a card or a suspicion, in any language', async () => {
    await confirmedList();
    await verify();
    const [notice] = await bell();
    const texts = [en, fi, es].flatMap((l) => Object.entries(l as unknown as Record<string, unknown>)
      .filter(([k]) => k.startsWith('companyverify.visible') || k.startsWith('notiftext.company_signatories_visible') || k.startsWith('explain.company.signatoryLookup') || k === 'companyverify.hint').map(([, v]) => String(v)));
    expect(texts.length).toBeGreaterThan(60);
    for (const text of [`${notice!.title} ${notice!.body}`, JSON.stringify(await visibility()), ...texts]) {
      expect(text).not.toMatch(/customer|suspic|laundering|asiakas|epäily|rahanpes|cliente|ficha|sospech|lavado/i);
    }
  });
});
