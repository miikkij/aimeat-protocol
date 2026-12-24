/**
 * @file test/unit/kyc-report-kept-with-card.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decided suspicion report is kept at least as long as the customer card it names, and
 *   never shorter than its own five years (approved decisions of 2026-12-24, item 14). Before that only
 *   an officer's hold on the card kept it, so a report could be deleted while the relationship was open.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/kyc-report-kept-with-card.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { kycFixture, storeList, NODE, type KycFixture } from '../helpers/kyc-fixture.js';
import { endCustomer, listCustomers, openCustomer, readCustomer } from '../../src/services/kyc/cards.js';
import { closeSuspicion, listSuspicions, markSuspicion, readSuspicion } from '../../src/services/kyc/reports.js';
import { appendVersion, keys, retainedUntil, writeReport } from '../../src/services/kyc/store.js';
import { runKycDaily } from '../../src/services/kyc/jobs.js';

let f: KycFixture;
const SYSTEM = `system@${NODE}`;
const CARD = { kind: 'person', name: 'Carol Example', birthDate: '1980-02-03', country: 'FI', pep: 'no', purpose: 'Books', sourceOfFunds: 'Salary' };
const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
  await storeList(f, 'eu-fsf', [{ id: '1', names: ['Xerxes Quastel'] }]);
});

/** A case the officer closed so long ago that its own day has passed. */
async function decided(customerId: string | undefined, own = day(-3)): Promise<string> {
  const { id } = await markSuspicion(f.deps, f.bob, f.org, { customerId, observation: 'Cash in small notes three days in a row.' });
  await closeSuspicion(f.deps, f.alice, f.org, id, 'No ground.');
  await writeReport(f.storage, NODE, f.org, id, (cur) => ({ ...cur!, retainUntil: own }));
  return id;
}
/** The relationship ended and the card is kept until `until`. */
const ended = (id: string, until: string) =>
  appendVersion(f.storage, NODE, f.org, id, (prev, n) => ({ ...prev!, n, change: 'ended', status: 'ended', endedAt: day(-1000), retainUntil: until }));
const reportIds = async (): Promise<string[]> => (await listSuspicions(f.deps, f.alice, f.org)).map(r => r.id);

describe('a decided suspicion report', () => {
  it('stays while the customer relationship is open, after its own day', async () => {
    const card = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await decided(card.id);
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ reportsPurged: 0 });
    expect(await reportIds()).toEqual([report]);
  });

  it('stays while the ended card is still kept, with no hold', async () => {
    const card = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await decided(card.id);
    await ended(card.id, day(800));
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ purged: 0, reportsPurged: 0 });
    expect(await reportIds()).toEqual([report]);
  });

  it('is never kept shorter than its own day: the card goes first and the report stays', async () => {
    const card = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await decided(card.id, day(200));
    await ended(card.id, day(-10));
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ purged: 1, reportsPurged: 0 });
    expect(await reportIds()).toEqual([report]);
  });

  it('use kept: goes in the same run as the card when both days have passed, and leaves a receipt without its words', async () => {
    const card = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await decided(card.id);
    await ended(card.id, day(-10));
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ purged: 1, reportsPurged: 1 });
    expect(await reportIds()).toEqual([]);
    const receipt = await f.storage.getMemory(SYSTEM, keys.receipt(f.org, report));
    expect(receipt?.value).toMatchObject({ id: report, versions: 1 });
    expect(JSON.stringify(receipt?.value)).not.toMatch(/Cash|Carol|No ground/);
  });

  it('use kept: a report on nobody\'s card goes after its own day', async () => {
    await decided(undefined);
    expect(await runKycDaily(f.storage, f.config)).toMatchObject({ reportsPurged: 1 });
  });

  it('tells the officer the day it is really kept until, and no day while the card is open', async () => {
    const card = await openCustomer(f.deps, f.alice, f.org, CARD);
    const report = await decided(card.id, day(200));
    expect(await readSuspicion(f.deps, f.alice, f.org, report)).toMatchObject({ retainUntil: day(200), keptUntil: null });
    await ended(card.id, day(800));
    expect((await listSuspicions(f.deps, f.alice, f.org))[0]).toMatchObject({ retainUntil: day(200), keptUntil: day(800) });
    await appendVersion(f.storage, NODE, f.org, card.id, (prev, n) => ({ ...prev!, n, retainUntil: day(30) }));
    expect(await readSuspicion(f.deps, f.alice, f.org, report)).toMatchObject({ keptUntil: day(200) });
  });
});

describe('nobody but the officer learns of the report from its retention', () => {
  it('the card, the customer list and the answer about a deletion are the same with and without a report', async () => {
    const withReport = await openCustomer(f.deps, f.alice, f.org, CARD);
    const without = await openCustomer(f.deps, f.alice, f.org, CARD);
    await decided(withReport.id);
    for (const id of [withReport.id, without.id]) await endCustomer(f.deps, f.alice, f.org, id);
    const seen = async (id: string) => {
      const read = await readCustomer(f.deps, f.bob, f.org, id);
      const head = (await listCustomers(f.deps, f.bob, f.org)).find(h => h.id === id)!;
      const blank = (v: unknown) => JSON.stringify(v).replaceAll(id, 'ID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T');
      return [blank(read), blank(head)];
    };
    expect(await seen(withReport.id)).toEqual(await seen(without.id));
    expect(await retainedUntil(f.storage, NODE, f.org)).toEqual({ until: (await readCustomer(f.deps, f.bob, f.org, without.id)).card.retainUntil });
  });
});
