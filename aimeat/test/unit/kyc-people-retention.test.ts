/**
 * @file test/unit/kyc-people-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who hears of a suspicion, and how long customer due diligence records are kept (security
 *   review portion 44).
 *
 *   Who hears: F-fe820234d8 (an officer who left, or a new account with the name, kept the role and the
 *   notices), F-f33e4acd15 (the live event of a report went to staff and admins), F-f09995decb (the refusal
 *   to delete an organism counted its suspicion reports).
 *   Kept: F-7d170d07a1 (an end date in the future or long before the facts), F-36efd3362c (a report date
 *   that set the deletion day wrong), F-a0ce6253f3 (a hold set between the list and the delete), coherence
 *   C13 (the settings of a deleted organism stayed). Reads: F-6efa736f1e.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-people-retention.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addAccount, kycFixture, storeList, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { endCustomer, extendHold, listCustomers, openCustomer, readCustomer, updateSettings } from '../../src/services/kyc/cards.js';
import { closeSuspicion, listSuspicions, markSuspicion, readSuspicion, submitSuspicion } from '../../src/services/kyc/reports.js';
import { appendVersion, keys, listHeads, organismsWithKyc, purgeCustomer, readSettings, writeReport, writeSettings } from '../../src/services/kyc/store.js';
import { runKycDaily } from '../../src/services/kyc/jobs.js';
import { deleteOrganismOp } from '../../src/services/organism/operations/delete-op.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

let f: KycFixture;
let events: ChangeEvent[] = [];
const hear = (e: ChangeEvent) => { events.push(e); };
const CARD = { kind: 'person', name: 'Anna Virtanen', birthDate: '1980-02-03', country: 'FI', pep: 'no', purpose: 'Books', sourceOfFunds: 'Salary' };
const SYSTEM = `system@${NODE}`;
const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
  await storeList(f, 'eu-fsf', [{ id: '1', names: ['Xerxes Quastel'] }]);
  events = [];
  onChangeEvent(hear);
});
afterEach(() => { offChangeEvent(hear); });

const heard = (domain: string): string[] => [...new Set(events.filter(e => e.domain === domain).map(e => e.ownerGaii ?? '*'))].sort();
async function mark(customerId?: string): Promise<string> {
  return (await markSuspicion(f.deps, f.bob, f.org, { customerId, observation: 'Cash in small notes three days in a row.' })).id;
}

/** Carol joins and alice names her the second officer. */
async function nameCarol(): Promise<void> {
  const at = new Date(Date.now() - 1000).toISOString();
  await addAccount(f.storage, 'carol', at);
  await f.storage.createMembership({ id: 'm-carol', organismId: f.org, ghii: 'carol', role: 'member', status: 'active', joinedAt: at } as never);
  await updateSettings(f.deps, f.alice, f.org, { officers: [`alice@${NODE}`, `carol@${NODE}`] });
}

describe('who hears of a suspicion', () => {
  it('reaches the officers in force and nobody else, in the bell and live', async () => {
    await nameCarol();
    events = [];
    const id = await mark();
    expect(heard('notifications')).toEqual([`alice@${NODE}`, `carol@${NODE}`]);
    // Bob marked it and is staff: the event would tell him that something happened to a report.
    expect(heard('kyc')).toEqual([`alice@${NODE}`, `carol@${NODE}`]);
    expect((await readSuspicion(f.deps, f.person('carol'), f.org, id)).status).toBe('marked');
  });

  it('is not told to an officer who left, nor read by them, also when they join again', async () => {
    await nameCarol();
    const id = await mark();
    const member = (await f.storage.getMembership(f.org, 'carol'))!;
    await f.storage.updateMembership(member.id, { status: 'left' } as never);
    events = [];
    await mark();
    expect(heard('notifications')).toEqual([`alice@${NODE}`]);
    expect(heard('kyc')).toEqual([`alice@${NODE}`]);
    await expect(readSuspicion(f.deps, f.person('carol'), f.org, id)).rejects.toMatchObject({ status: 403 });

    // Back as a member, she has no role until an admin names her again.
    await f.storage.updateMembership(member.id, { status: 'active', joinedAt: new Date(Date.now() + 5).toISOString() } as never);
    await expect(readSuspicion(f.deps, f.person('carol'), f.org, id)).rejects.toMatchObject({ status: 403 });
    await new Promise(r => setTimeout(r, 15));
    await updateSettings(f.deps, f.alice, f.org, { officers: [`alice@${NODE}`] });
    await updateSettings(f.deps, f.alice, f.org, { officers: [`alice@${NODE}`, `carol@${NODE}`] });
    expect((await readSuspicion(f.deps, f.person('carol'), f.org, id)).id).toBe(id);
  });

  it('is not read by a new account that took an officer\'s name', async () => {
    await nameCarol();
    const id = await mark();
    await f.storage.deleteOwner('carol');
    await addAccount(f.storage, 'carol', new Date(Date.now() + 5000).toISOString());
    await expect(readSuspicion(f.deps, f.person('carol'), f.org, id)).rejects.toMatchObject({ status: 403 });
    events = [];
    await mark();
    expect(heard('notifications')).toEqual([`alice@${NODE}`]);
  });

  it('use kept: a change of a card still reaches staff and admins live', async () => {
    events = [];
    await openCustomer(f.deps, f.bob, f.org, CARD);
    expect(heard('kyc')).toEqual([`alice@${NODE}`, `bob@${NODE}`]);
  });
});

describe('deleting an organism that holds records', () => {
  const remove = () => deleteOrganismOp(f.deps, f.alice, f.org) as Promise<{ ok: boolean; code?: string; message?: string; details?: Record<string, unknown> }>;

  it('says neither that a suspicion exists nor how many', async () => {
    await mark();
    const out = await remove();
    expect(out).toMatchObject({ ok: false, code: 'KYC_RECORDS_RETAINED' });
    expect(Object.keys(out.details!).sort()).toEqual(['archive', 'until']);
    expect(out.details!.until).toBeNull();
    expect(JSON.stringify(out).toLowerCase()).not.toMatch(/suspicion|report/);
    expect(await f.storage.getOrganism(f.org)).not.toBeNull();
  });

  it('takes the settings with it when no record is kept, and the daily run has nothing left to do there', async () => {
    expect((await readSettings(f.storage, NODE, f.org)).officers).toHaveLength(1);
    expect(await remove()).toMatchObject({ ok: true });
    expect(await f.storage.getMemory(SYSTEM, keys.settings(f.org))).toBeNull();
    expect(await organismsWithKyc(f.storage, NODE)).toEqual([]);
  });

  it('does not list an organism for a purge receipt alone', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    await expired(id);
    expect(await purgeCustomer(f.storage, NODE, f.org, id, 'test')).not.toBeNull();
    expect(await organismsWithKyc(f.storage, NODE)).toEqual([f.org]);
    await remove();
    expect(await f.storage.getMemory(SYSTEM, keys.receipt(f.org, id))).not.toBeNull();
    expect(await organismsWithKyc(f.storage, NODE)).toEqual([]);
  });
});

/** The relationship ended six years ago and the card's day has passed. */
async function expired(id: string): Promise<void> {
  await appendVersion(f.storage, NODE, f.org, id, (prev, n) => ({ ...prev!, n, change: 'ended', status: 'ended', endedAt: day(-2200), retainUntil: day(-370) }));
}

describe('the day a record is deleted', () => {
  it('refuses an end of the relationship in the future, unreadable, or long before what the card says', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    for (const bad of [day(30), '2099-01-01', 'soon', day(-800)]) {
      await expect(endCustomer(f.deps, f.alice, f.org, id, undefined, bad), bad).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect((await readCustomer(f.deps, f.alice, f.org, id)).card.status).not.toBe('ended');
  });

  it('use kept: an end some weeks before the card was opened, or today, sets five years from it', async () => {
    const a = await openCustomer(f.deps, f.alice, f.org, CARD);
    const ended = await endCustomer(f.deps, f.alice, f.org, a.id, 'Left', day(-40));
    expect(ended.retainUntil).toBe(`${Number(day(-40).slice(0, 4)) + 5}${day(-40).slice(4)}`);
    const b = await openCustomer(f.deps, f.alice, f.org, CARD);
    expect((await endCustomer(f.deps, f.alice, f.org, b.id)).status).toBe('ended');
  });

  it('refuses a report day in the future or before the suspicion was marked, and takes one between', async () => {
    const id = await mark();
    for (const bad of ['1999-01-01', day(40)]) {
      await expect(submitSuspicion(f.deps, f.alice, f.org, id, { goamlRef: 'G-1', submittedAt: bad }), bad).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect((await readSuspicion(f.deps, f.alice, f.org, id)).status).toBe('marked');
    const sent = await submitSuspicion(f.deps, f.alice, f.org, id, { goamlRef: 'G-1', submittedAt: day(0) });
    expect(sent).toMatchObject({ status: 'submitted', goamlRef: 'G-1' });
    expect(sent.retainUntil!.slice(0, 4)).toBe(String(Number(day(0).slice(0, 4)) + 5));
  });

  it('keeps a card whose hold was set after the purge had read its list', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    await expired(id);
    // The daily run holds the head from before; the officer's hold lands now.
    const held = await extendHold(f.deps, f.alice, f.org, id, day(300), 'The authority asked.');
    expect(held.retainUntil).toBe(day(300));
    expect(await purgeCustomer(f.storage, NODE, f.org, id, 'test')).toBeNull();
    expect((await readCustomer(f.deps, f.alice, f.org, id)).card.holdBasis).toBe('The authority asked.');
  });

  it('keeps the report on a customer while the officer\'s hold on the card stands, and deletes it after', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await mark(id);
    const free = await mark();
    for (const r of [report, free]) {
      await closeSuspicion(f.deps, f.alice, f.org, r, 'No ground.');
      await writeReport(f.storage, NODE, f.org, r, (cur) => ({ ...cur!, retainUntil: day(-3) }));
    }
    await expired(id);
    await extendHold(f.deps, f.alice, f.org, id, day(300), 'The authority asked.');
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ purged: 0, reportsPurged: 1 });
    expect((await listSuspicions(f.deps, f.alice, f.org)).map(r => r.id)).toEqual([report]);
  });

  it('use kept: the daily run deletes a card whose day has passed, every version of it, and leaves a receipt without the name', async () => {
    const { id } = await openCustomer(f.deps, f.alice, f.org, CARD);
    await expired(id);
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ purged: 1 });
    expect(await f.storage.listMemory(SYSTEM, { prefix: `kyc.org.${f.org}.c.` })).toEqual([]);
    const receipt = await f.storage.getMemory(SYSTEM, keys.receipt(f.org, id));
    expect(receipt?.value).toMatchObject({ id, versions: 2 });
    expect(JSON.stringify(receipt?.value)).not.toContain('Virtanen');
  });
});

describe('the customer list', () => {
  it('loads the heads and no version of a card', async () => {
    const a = await openCustomer(f.deps, f.alice, f.org, CARD);
    const b = await openCustomer(f.deps, f.alice, f.org, { ...CARD, name: 'Bertil Aho' });
    for (let i = 0; i < 3; i++) await appendVersion(f.storage, NODE, f.org, a.id, (prev, n) => ({ ...prev!, n, change: 'updated' }));
    await writeSettings(f.storage, NODE, f.org, c => c);
    const loaded: string[] = [];
    const list = f.storage.listMemory.bind(f.storage);
    const byKeys = f.storage.getMemoryByKeys.bind(f.storage);
    f.storage.listMemory = (async (...args: Parameters<typeof list>) => { const rows = await list(...args); loaded.push(...rows.map(r => r.key)); return rows; }) as typeof list;
    f.storage.getMemoryByKeys = (async (...args: Parameters<typeof byKeys>) => { const rows = await byKeys(...args); loaded.push(...rows.map(r => r.key)); return rows; }) as typeof byKeys;
    const heads = await listHeads(f.storage, NODE, f.org);
    expect(heads.map(h => h.id).sort()).toEqual([a.id, b.id].sort());
    expect(loaded.filter(k => k.includes(`${f.org}.c.`) && !k.endsWith('.head'))).toEqual([]);
    expect(await listCustomers(f.deps, f.bob, f.org)).toHaveLength(2);
  });
});
