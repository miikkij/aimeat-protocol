/**
 * @file test/unit/kyc-officer-named.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two approved decisions of 2026-12-24 about the compliance officers. Item 17: an administrator who
 *   names themselves an officer is let in, the other officers are told, and the act is in the log also when
 *   there is no other officer. Item 18: a suspicion marked while no officer's role is in force is taken, and
 *   the person who marks it is told before anything is saved that nobody handles it yet. Nobody but an
 *   officer learns from either that a suspicion exists (AMLR art. 73).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/kyc-officer-named.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addAccount, kycFixture, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { readSettingsFor, updateSettings } from '../../src/services/kyc/cards.js';
import { listSuspicions, markSuspicion } from '../../src/services/kyc/reports.js';
import { kycOrganismsOf } from '../../src/services/kyc/overview.js';
import { runKycDaily } from '../../src/services/kyc/jobs.js';
import { listReports, readSettings } from '../../src/services/kyc/store.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

let f: KycFixture;
let events: ChangeEvent[] = [];
const hear = (e: ChangeEvent) => { events.push(e); };
const g = (name: string) => `${name}@${NODE}`;
const SEEN = 'Cash in small notes three days in a row.';

/** The bell of one account: every stored notice, whole. */
const bell = async (name: string) => (await f.storage.listMemory(g(name), { prefix: NOTIF_PREFIX })).map(r => r.value as { type: string; title: string; body?: string; link?: string; i18n?: { key: string; vars?: Record<string, string> } });

beforeEach(async () => {
  f = await kycFixture();
  const at = new Date(Date.now() - 1000).toISOString();
  for (const name of ['carol', 'dave']) await addAccount(f.storage, name, at);
  await f.storage.createMembership({ id: 'm-carol', organismId: f.org, ghii: 'carol', role: 'admin', status: 'active', joinedAt: at } as never);
  await f.storage.createMembership({ id: 'm-dave', organismId: f.org, ghii: 'dave', role: 'member', status: 'active', joinedAt: at } as never);
  events = [];
  onChangeEvent(hear);
});
afterEach(() => { offChangeEvent(hear); });

describe('an administrator names themselves a compliance officer', () => {
  it('is let in, and the officers in force are told who did it', async () => {
    await updateSettings(f.deps, f.alice, f.org, { officers: [g('alice'), g('dave')] });
    events = [];
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('alice'), g('dave'), g('carol')] });
    expect((await readSettingsFor(f.deps, f.person('carol'), f.org)).role).toBe('officer');
    for (const who of ['alice', 'dave']) {
      const [notice, ...more] = await bell(who);
      expect(more).toEqual([]);
      expect(notice).toMatchObject({ type: 'kyc.officer', i18n: { key: 'kyc_officer_self_named', vars: { name: 'carol' } } });
      expect(notice.link).toContain('tab=kyc');
    }
    expect(await bell('carol')).toEqual([]);
    expect(await bell('bob')).toEqual([]);
    expect([...new Set(events.filter(e => e.domain === 'notifications').map(e => e.ownerGaii))].sort()).toEqual([g('alice'), g('dave')]);
  });

  it('tells an officer who is taken off in the same change', async () => {
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('carol')] });
    expect((await bell('alice')).map(n => n.i18n?.key)).toEqual(['kyc_officer_self_named']);
  });

  it('is in the log with the day also when there is no other officer', async () => {
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [] });
    const before = new Date().toISOString();
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('carol')] });
    const after = new Date().toISOString();
    const log = (await readSettings(f.storage, NODE, f.org)).selfNamed;
    expect(log).toHaveLength(1);
    expect(log![0]).toMatchObject({ ghii: g('carol') });
    expect([before, log![0].at, after].sort()).toEqual([before, log![0].at, after]);
    // The next change of the settings keeps the line, and another admin reads it.
    await updateSettings(f.deps, f.person('carol'), f.org, { staff: [g('dave')] });
    expect((await readSettingsFor(f.deps, f.alice, f.org)).settings.selfNamed).toEqual(log);
  });

  it('cannot be written or removed by the caller', async () => {
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('alice'), g('carol')] });
    await updateSettings(f.deps, f.person('carol'), f.org, { selfNamed: [] } as never);
    expect((await readSettings(f.storage, NODE, f.org)).selfNamed).toHaveLength(1);
  });

  it('says nothing of a suspicion, in the notice or in the log', async () => {
    await markSuspicion(f.deps, f.bob, f.org, { observation: SEEN });
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('alice'), g('carol')] });
    const notice = (await bell('alice')).find(n => n.type === 'kyc.officer');
    expect(JSON.stringify(notice)).not.toMatch(/suspic|report|cash/i);
    expect(JSON.stringify((await readSettings(f.storage, NODE, f.org)).selfNamed)).not.toMatch(/suspic|report|cash/i);
  });

  it('use kept: naming somebody else, and a change by a person who is an officer already, tell nobody and log nothing', async () => {
    await updateSettings(f.deps, f.alice, f.org, { officers: [g('alice'), g('dave')] });
    await updateSettings(f.deps, f.alice, f.org, { officers: [g('alice')], staff: [g('bob'), g('carol')] });
    for (const who of ['alice', 'bob', 'carol', 'dave']) expect(await bell(who), who).toEqual([]);
    expect((await readSettings(f.storage, NODE, f.org)).selfNamed ?? []).toEqual([]);
  });

  it('the log forgets the name of an account that is gone', async () => {
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('alice'), g('carol')] });
    await f.storage.deleteOwner('carol');
    await runKycDaily(f.storage, f.config);
    const after = await readSettings(f.storage, NODE, f.org);
    expect(after.officers).toEqual([g('alice')]);
    expect(after.selfNamed).toEqual([]);
  });
});

describe('a suspicion marked while no officer handles it', () => {
  const officerGone = async () => {
    const m = (await f.storage.getMembership(f.org, 'alice'))!;
    await f.storage.updateMembership(m.id, { status: 'left' } as never);
  };

  it('is not saved at the first call: the person who marks it is told first that nobody handles it', async () => {
    await officerGone();
    const err = await markSuspicion(f.deps, f.bob, f.org, { observation: SEEN }).then(() => null, (e: { status: number; code: string; message: string }) => e);
    expect(err).toMatchObject({ status: 409, code: 'KYC_NO_OFFICER' });
    expect(err!.message).toMatch(/nothing was saved/i);
    expect(err!.message).toMatch(/without_officer/);
    // The answer tells the one who asked; it repeats nothing they saw.
    expect(err!.message).not.toContain('Cash');
    expect(await listReports(f.storage, NODE, f.org)).toEqual([]);
  });

  it('is saved when they send it all the same, tells nobody else, and waits for the officer who is named later', async () => {
    await officerGone();
    events = [];
    const out = await markSuspicion(f.deps, f.bob, f.org, { observation: SEEN, withoutOfficer: true });
    expect(out).toEqual({ id: expect.any(String), received: true });
    for (const who of ['alice', 'bob', 'carol', 'dave']) expect(await bell(who), who).toEqual([]);
    expect(events.filter(e => e.domain === 'kyc' || e.domain === 'notifications')).toEqual([]);
    await updateSettings(f.deps, f.person('carol'), f.org, { officers: [g('carol')] });
    expect((await listSuspicions(f.deps, f.person('carol'), f.org)).map(r => [r.id, r.observation])).toEqual([[out.id, SEEN]]);
  });

  it('a wrong mark is refused for its own reason first', async () => {
    await officerGone();
    await expect(markSuspicion(f.deps, f.bob, f.org, { observation: 'x' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(markSuspicion(f.deps, f.bob, f.org, { observation: SEEN, customerId: 'c-none' })).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' });
  });

  it('use kept: with an officer in force one call saves it and the answer is the same, with the flag or without', async () => {
    for (const input of [{ observation: SEEN }, { observation: SEEN, withoutOfficer: true }]) {
      expect(await markSuspicion(f.deps, f.bob, f.org, input)).toEqual({ id: expect.any(String), received: true });
    }
    expect((await bell('alice')).map(n => n.type)).toEqual(['kyc.suspicion', 'kyc.suspicion']);
  });

  it('the page knows before the form is sent, and the answer is the same whether a suspicion exists or not', async () => {
    expect((await kycOrganismsOf(f.deps, f.bob)).organisms).toEqual([expect.objectContaining({ role: 'staff', officerInForce: true })]);
    await officerGone();
    const before = await kycOrganismsOf(f.deps, f.bob);
    expect(before.organisms).toEqual([expect.objectContaining({ role: 'staff', officerInForce: false })]);
    await markSuspicion(f.deps, f.bob, f.org, { observation: SEEN, withoutOfficer: true });
    expect(await kycOrganismsOf(f.deps, f.bob)).toEqual(before);
    // A member with no role in the due diligence gets no word of it.
    expect((await kycOrganismsOf(f.deps, f.person('dave'))).organisms[0]).not.toHaveProperty('officerInForce');
  });
});
