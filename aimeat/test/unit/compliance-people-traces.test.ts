/**
 * @file test/unit/compliance-people-traces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the compliance records keep of a person, and what they send to one: the onboarding
 *   reminder, the place a company names, the dates its makers were asked, and what an erased account
 *   leaves in the use-case register.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-people-traces.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { complianceStore, ghii, NODE, type ComplianceStore } from './compliance-apps-fixture.js';
import { buildCompanyAiActStatus, inviteMissingToOnboarding } from '../../src/services/compliance/ai-act-status.js';
import { askMakersForAiAct } from '../../src/services/compliance/ask-makers.js';
import { buildComplianceReport } from '../../src/services/compliance/report.js';
import { USECASES_KEY } from '../../src/services/compliance/register.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { listOwnerNotifications } from '../../src/services/notifications/sweeps.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

const ASKS = 'compliance.makerAsks';
let s: ComplianceStore;
beforeEach(async () => {
  s = await complianceStore();
  await s.person('alice', { roles: ['owner', 'operator'] });
  await s.person('bob');
  await s.person('carol');
});

const inPerson = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'] } as never, NODE, s.storage);
const reminders = async (name: string): Promise<number> =>
  (await listOwnerNotifications(s.storage, ghii(name))).filter(n => n.value.type === 'ai_onboarding_reminder').length;
const deps = () => ({ storage: s.storage, config: s.config });
const remind = async (company: string) => {
  const r = await inviteMissingToOnboarding(deps(), inPerson('bob'), company);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return (r as unknown as { result: { invited: string[]; recently_reminded: string[] } }).result;
};

describe('the onboarding reminder (F-393689b31f)', () => {
  it('reaches a person once, and the second press says so', async () => {
    await s.place('org-1', [['bob', 'creator'], ['carol', 'member']]);
    const company = await createCompany(s.storage, ghii('bob'), { name: 'Garden Works', organismId: 'org-1' } as never);
    expect(await remind(company.id)).toMatchObject({ invited: ['carol'], recently_reminded: [] });
    expect(await remind(company.id)).toMatchObject({ invited: [], recently_reminded: ['carol'] });
    expect(await reminders('carol')).toBe(1);
  });

  it('two presses at the same moment send one, and another company has its own turn', async () => {
    await s.place('org-1', [['bob', 'creator'], ['carol', 'member']]);
    const first = await createCompany(s.storage, ghii('bob'), { name: 'Garden Works', organismId: 'org-1' } as never);
    const second = await createCompany(s.storage, ghii('bob'), { name: 'Tool Rental', organismId: 'org-1' } as never);
    await Promise.all([remind(first.id), remind(first.id)]);
    expect(await reminders('carol')).toBe(1);
    expect((await remind(second.id)).invited).toEqual(['carol']);
  });
});

describe('the AI Act status of a company (F-ff371686bb)', () => {
  it('reads nothing of a place its owner is not in', async () => {
    await s.place('org-2', [['carol', 'creator'], ['alice', 'member']]);
    const company = await createCompany(s.storage, ghii('bob'), { name: 'Garden Works' } as never);
    await s.storage.updateCompany({ ...company, organismId: 'org-2' } as never);
    const status = await buildCompanyAiActStatus(deps(), ghii('bob'), company.id);
    expect(JSON.stringify(status)).not.toMatch(/Place org-2|carol|alice/);
    expect(status.rows.find(r => r.code === 'ai-literacy')!.evidence).toMatchObject({ people: 1 });
    expect(status.rows.find(r => r.code === 'human-oversight')).toMatchObject({ variant: 'leftPlace' });
  });

  it('a member reads the place as before', async () => {
    await s.place('org-2', [['carol', 'creator'], ['bob', 'member']]);
    const company = await createCompany(s.storage, ghii('bob'), { name: 'Garden Works', organismId: 'org-2' } as never);
    const status = await buildCompanyAiActStatus(deps(), ghii('bob'), company.id);
    expect(status.rows.find(r => r.code === 'ai-literacy')!.evidence).toMatchObject({ people: 2, place: 'Place org-2' });
  });
});

describe('the record of which makers were asked (F-ffec79c2ee)', () => {
  it('keeps only the dates that still hold a message back', async () => {
    await s.app('bob', 'mine.html');
    await s.system(ASKS, { 'bob/gone.html': new Date().toISOString(), 'carol/old.html': '2025-01-01T00:00:00Z' });
    expect(await askMakersForAiAct(s.storage, s.config)).toEqual({ asked: 1, makers: 1 });
    expect(Object.keys(await s.systemValue(ASKS))).toEqual(['bob/mine.html']);
    expect(await askMakersForAiAct(s.storage, s.config)).toEqual({ asked: 0, makers: 0 });
  });

  it('one app that cannot be read does not stop the others', async () => {
    await s.app('bob', 'mine.html');
    await s.app('carol', 'odd.html', { map: { held: [null], leaves: 3 } });
    expect((await askMakersForAiAct(s.storage, s.config)).asked).toBeGreaterThanOrEqual(1);
  });
});

describe('an erased account in the compliance records (F-52535c6294)', () => {
  const theirs = {
    id: 'uc-scout', title: 'Scout of bob', ownerGhii: ghii('bob'), purpose: 'Reading', answers: { q: true },
    updatedBy: `scout#${ghii('bob')}`, updatedAt: '2026-01-01T00:00:00Z',
  };
  const other = { id: 'uc-node', title: 'Search', purpose: 'Finding things that bob or anyone keeps', updatedBy: ghii('alice') };

  it('leaves its entries without the name, and the next holder of the name sees none of them', async () => {
    await s.system(USECASES_KEY, { usecases: [theirs, other] });
    await s.system(ASKS, { 'bob/mine.html': new Date().toISOString(), 'carol/hers.html': new Date().toISOString() });
    await s.system('compliance.onboardingReminders', { c1: { bob: new Date().toISOString(), carol: new Date().toISOString() } });
    await eraseOwner(s.storage, NODE, 'bob', s.config);
    const { usecases } = await s.systemValue(USECASES_KEY);
    expect(usecases.map((u: { id: string }) => u.id)).toEqual(['uc-scout', 'uc-node']);
    expect(usecases[0]).toMatchObject({ purpose: 'Reading', answers: { q: true } });
    expect(JSON.stringify(usecases[0])).not.toContain('bob');
    expect(usecases[0].ownerGhii).toBeTruthy();
    expect(usecases[1]).toEqual(other);
    expect(Object.keys(await s.systemValue(ASKS))).toEqual(['carol/hers.html']);
    expect(await s.systemValue('compliance.onboardingReminders')).toEqual({ c1: { carol: expect.any(String) } });

    await s.person('bob');
    const mine = await buildComplianceReport(s.storage, s.config, { ownerGhii: ghii('bob') });
    expect(mine.register.usecases.map(u => u.id)).toEqual(['uc-node']);
  });
});
