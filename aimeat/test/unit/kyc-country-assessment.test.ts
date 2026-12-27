/**
 * @file test/unit/kyc-country-assessment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A country on a customer card and the drafts of the firm's own assessments (security
 *   review portion 44):
 *   - a country written as a name in English, Finnish or Swedish is compared as its code with the firm's
 *     high-risk third countries, and a text that is no country says so (F-71dc9fbd03);
 *   - the DPIA draft is saved on the records' version: an entry saved at the same moment stays, and an
 *     assessment the firm has written in is refused, not replaced (F-4ac85d127c);
 *   - a card that cannot be read is counted as not read.
 *   What must stay: a code works as before, an unedited draft is replaced by a new one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-country-assessment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { putDocItem, readDoc, writeDoc } from '../../src/services/compliance-record/docs.js';
import type { ComplianceDocs } from '../../src/services/compliance-record/docs-schemas.js';
import { dpiaDraft, riskAssessmentDraft, storeDpiaDraft } from '../../src/services/kyc/assessment.js';
import { openCustomer, updateSettings } from '../../src/services/kyc/cards.js';
import { countryCode } from '../../src/services/kyc/internal/country.js';
import { keys } from '../../src/services/kyc/store.js';
import { kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

const person = { kind: 'person', name: 'Bob Example', country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary' };

let f: KycFixture;
beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'], countries: ['IR'] }]);
  await storeList(f, 'un', [{ id: 'y', names: ['Other Person'] }]);
  await updateSettings(f.deps, f.alice, f.org, { highRiskCountries: ['IR', 'KP'] });
});

describe('a country as its code', () => {
  it('reads names in English, Finnish and Swedish, official forms, and either case of a code', () => {
    const cases: Array<[string, string | null]> = [
      ['Iran', 'IR'], ['iran, Islamic Republic of', 'IR'], ['Iran (Islamic Republic of)', 'IR'], ['Pohjois-Korea', 'KP'], ['Nordkorea', 'KP'],
      ['Venäjä', 'RU'], ['Ryssland', 'RU'], ['Suomi', 'FI'], ['fi', 'FI'], ['UK', 'GB'], ['Myanmar', 'MM'], ['Burma', 'MM'], ['Türkiye', 'TR'], ['Turkki', 'TR'],
      ['Côte d\'Ivoire', 'CI'], ['Helsinki', null], ['XX', null], ['Euroopan unioni', null], ['EU', null],
    ];
    for (const [text, code] of cases) expect(countryCode(text), text).toBe(code);
  });

  it('a high-risk country written as a name raises the risk to high and asks for a senior approval', async () => {
    for (const country of ['Iran', 'IRAN ', 'Pohjois-Korea', 'Nordkorea']) {
      const v = await openCustomer(f.deps, f.alice, f.org, { ...person, country });
      expect(v.risk?.level, country).toBe('high');
      expect(v.risk?.reasons.map(r => r.code), country).toContain('high-risk-country');
    }
    const byOwner = await openCustomer(f.deps, f.alice, f.org, { ...person, kind: 'entity', name: 'Bob Example Oy', beneficialOwners: [{ name: 'Carol Example', country: 'Iran' }] });
    expect(byOwner.risk?.reasons.map(r => r.code)).toContain('high-risk-country');
  });

  it('a text that is no country says that it was not compared, and names the text', async () => {
    const v = await openCustomer(f.deps, f.alice, f.org, { ...person, country: 'Narnia' });
    const r = v.risk?.reasons.find(x => x.code === 'country-not-recognised');
    expect(r?.text).toContain('Narnia');
    expect(v.country).toBe('Narnia');
  });

  it('use kept: an ordinary country gives neither reason, as a code or as a name', async () => {
    for (const country of ['FI', 'Finland', 'Suomi']) {
      const codes = (await openCustomer(f.deps, f.alice, f.org, { ...person, country })).risk?.reasons.map(r => r.code) ?? [];
      expect(codes, country).not.toContain('high-risk-country');
      expect(codes, country).not.toContain('country-not-recognised');
    }
  });

  it('a hit says that the country is listed also when one side is a name', async () => {
    const v = await openCustomer(f.deps, f.alice, f.org, { ...person, name: 'Zeno Quastel', country: 'Iran' });
    expect(v.screening.hits[0]?.reasons).toContain('country listed');
  });

  it('the risk assessment counts a name and its code as one country, and says how many cards it could not read', async () => {
    await openCustomer(f.deps, f.alice, f.org, { ...person, country: 'Iran' });
    await openCustomer(f.deps, f.alice, f.org, { ...person, country: 'IR' });
    const broken = await openCustomer(f.deps, f.alice, f.org, person);
    const owner = `system@${NODE}`;
    const rec = (await f.storage.getMemory(owner, keys.version(f.org, broken.id, 1)))!;
    await f.storage.setMemory({ ...rec, value: { broken: true } });
    const d = await riskAssessmentDraft(f.deps, f.alice, f.org);
    expect(d.facts.countries).toEqual([{ country: 'IR', customers: 2, highRisk: true }]);
    expect(d.facts.notRead).toBe(1);
    expect(d.sections[0]!.text).toContain('1 more open card could not be read');
  });
});

describe('the DPIA draft in the records', () => {
  const scope = () => ({ kind: 'organism' as const, organismId: f.org });
  const stored = async () => (await readDoc(f.storage, NODE, 'dpias', scope())).items;
  const by = `alice@${NODE}`;

  it('an entry somebody saves at the same moment stays', async () => {
    const other = { id: 'dpia-other', registerId: 'r1', description: 'Another assessment' };
    // The draft is read and built; before it is written, bob saves another assessment.
    const { setMemoryIfVersion, createMemoryIfAbsent, setMemory } = f.storage;
    let once = true;
    const first = async () => {
      if (!once) return;
      once = false;
      await writeDoc(f.storage, NODE, 'dpias', scope(), { items: [...await stored(), other] } as ComplianceDocs['dpias'], `bob@${NODE}`);
    };
    const isDpia = (r: { key: string }) => r.key.startsWith('compliance.dpias');
    f.storage.createMemoryIfAbsent = async (r) => { if (isDpia(r)) await first(); return createMemoryIfAbsent.call(f.storage, r); };
    f.storage.setMemoryIfVersion = async (r, v) => { if (isDpia(r)) await first(); return setMemoryIfVersion.call(f.storage, r, v); };
    f.storage.setMemory = async (r) => { if (isDpia(r)) await first(); return setMemory.call(f.storage, r); };
    const out = await storeDpiaDraft(f.deps, f.alice, f.org);
    expect((await stored()).map(i => i.id).sort()).toEqual(['dpia-kyc-customer-due-diligence', 'dpia-other']);
    expect(out.items).toBe(2);
  });

  it('a completed or edited assessment is refused and stays as it is', async () => {
    const { item } = await dpiaDraft(f.deps, f.alice, f.org);
    const edits: Array<Record<string, unknown>> = [
      { completedAt: '2026-12-01', residualRisk: 'low' },
      { risks: 'Our own risks' },
      { answerSources: { risks: 'human' } },
    ];
    for (const edit of edits) {
      await writeDoc(f.storage, NODE, 'dpias', scope(), { items: [{ ...item, ...edit }] } as ComplianceDocs['dpias'], by);
      await expect(storeDpiaDraft(f.deps, f.alice, f.org)).rejects.toMatchObject({ status: 409, code: 'DPIA_HAS_ANSWERS' });
      expect((await stored())[0]).toMatchObject(edit);
    }
  });

  it('use kept: an unedited draft is replaced, also after the operator changed the AI setting, and the register a person named stays', async () => {
    expect((await storeDpiaDraft(f.deps, f.alice, f.org)).items).toBe(1);
    await putDocItem(f.storage, NODE, 'dpias', scope(), 'dpia-kyc-customer-due-diligence', (cur) => ({ ...cur, registerId: 'reg-7' }), (d) => d as ComplianceDocs['dpias'], by);
    f.config.kycAi = 'off';
    expect((await storeDpiaDraft(f.deps, f.alice, f.org)).items).toBe(1);
    expect((await stored())[0]).toMatchObject({ registerId: 'reg-7', measures: expect.stringContaining('now "off"') });
  });
});
