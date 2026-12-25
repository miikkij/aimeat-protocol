/**
 * @file test/unit/app-parties-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person registered to an app is removed while their page saves, and an old unconfirmed
 *   signup is renewed while another person signs up (security review portion 60, F-cefa210cd7 and
 *   F-a7adefeac3). A removed person's collection is not stored and none is left behind, a renewed
 *   signup keeps its place and its link, and the ordinary save and the ordinary clean-up work as before.
 *   On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-parties-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, settledOrWaiting, NODE, type TestStorage } from './erasure-test-kit.js';
import { APP_PARTY_SHARED, type AppPartyRow } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { putPartyData } from '../../src/services/app-parties/data.js';
import type { AppPartyCtx } from '../../src/services/app-parties/service.js';
import { fromPartyRow } from '../../src/services/app-parties/contract.js';

requirePostgresWhenAsked('app-parties-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NOW = '2026-12-25T12:00:00.000Z';
const OLD = '2026-12-01T12:00:00.000Z';
const LATER = '2026-12-25T13:00:00.000Z';
const RULE = { now: NOW, staleBefore: '2026-12-24T12:00:00.000Z' };

function partyRow(ownerGhii: string, appId: string, over: Partial<AppPartyRow> = {}): AppPartyRow {
  const uid = `u-${randomUUID()}`;
  return {
    uid, ownerGhii, appId, name: `ap-${uid.slice(2, 14)}`, emailHash: `h-${uid}`, status: 'active', linkHash: null,
    linkExpiresAt: null, verifiedAt: OLD, pendingSince: OLD, epoch: 0, record: { uid }, createdAt: OLD, updatedAt: OLD, version: 1, ...over,
  };
}

/** An app of alice's with one registered person in it. */
async function appWith(s: TestStorage, over: Partial<AppPartyRow> = {}): Promise<{ appId: string; owner: string; party: AppPartyRow }> {
  const owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
  const appId = `${owner.split('@')[0]}/shop.html`;
  const party = partyRow(owner, appId, over);
  expect((await s.insertAppPartyCapped(party, 10, { now: NOW, staleBefore: null })).outcome).toBe('created');
  return { appId, owner, party };
}

/** Run `step` in a transaction of its own and keep it open until release(). */
function holdOpen(s: TestStorage, step: () => Promise<unknown>): { began: Promise<void>; release: () => void; done: Promise<void> } {
  let started!: () => void;
  let release!: () => void;
  const began = new Promise<void>(r => { started = r; });
  const released = new Promise<void>(r => { release = r; });
  const done = s.transaction(async () => { await step(); started(); await released; });
  return { began, release, done };
}

const save = (s: TestStorage, a: { appId: string; owner: string; party: AppPartyRow }, key: string, value: unknown) =>
  s.putAppPartyData({ appId: a.appId, partyUid: a.party.uid, key, ownerGhii: a.owner, value, bytes: 9, updatedAt: NOW }, 20);

describe.each(names)('app parties at the same moment: %s', which => {
  it('a save that starts after the person was removed stores nothing and says so', async () => {
    const s = storageOf(which);
    const a = await appWith(s);
    expect((await save(s, a, 'cart', { n: 1 })).stored).toBe(true);
    expect(await s.deleteAppParty(a.appId, a.party.uid)).toEqual({ removed: true, data: 1 });
    expect(await save(s, a, 'cart', { n: 2 })).toMatchObject({ stored: false, gone: true });
    expect(await s.getAppPartyData(a.appId, a.party.uid, 'cart')).toBeNull();
    // The request passed the sign-in check before the removal: its answer is the one the next request gets.
    const ctx = { appId: a.appId, ownerGhii: a.owner, party: fromPartyRow(a.party) } as unknown as AppPartyCtx;
    expect(await putPartyData({ storage: s, config: {} as AimeatConfig }, ctx, 'cart', { n: 3 }))
      .toMatchObject({ ok: false, status: 401, code: 'INVALID_PARTY_CREDENTIAL' });
  });

  it('a save beside an open removal leaves no row', async () => {
    const s = storageOf(which);
    const a = await appWith(s);
    const removal = holdOpen(s, () => s.deleteAppParty(a.appId, a.party.uid));
    await removal.began;
    const saving = save(s, a, 'cart', { n: 1 });
    await settledOrWaiting(saving);
    removal.release();
    await removal.done;
    expect((await saving).stored).toBe(false);
    expect(await s.getAppPartyData(a.appId, a.party.uid, 'cart')).toBeNull();
  }, 30_000);

  it.each([
    ['the person', (s: TestStorage, a: { appId: string; party: AppPartyRow }) => s.deleteAppParty(a.appId, a.party.uid)],
    ['the whole app', (s: TestStorage, a: { appId: string }) => s.deleteAppPartiesByApp(a.appId)],
    ['the owner\'s account', (s: TestStorage, a: { owner: string }) => s.deleteAppPartiesByOwner(a.owner)],
  ] as Array<[string, (s: TestStorage, a: { appId: string; owner: string; party: AppPartyRow }) => Promise<unknown>]>)('a removal of %s beside an open save takes the saved row too', async (_what, remove) => {
    const s = storageOf(which);
    const a = await appWith(s);
    const saving = holdOpen(s, () => save(s, a, 'cart', { n: 1 }));
    await saving.began;
    const removing = remove(s, a);
    await settledOrWaiting(removing);
    saving.release();
    await Promise.all([saving.done, removing]);
    expect(await s.getAppParty(a.appId, a.party.uid)).toBeNull();
    expect(await s.getAppPartyData(a.appId, a.party.uid, 'cart')).toBeNull();
  }, 30_000);

  it('a person who is registered saves as before, two saves at once included, and the app shares its own', async () => {
    const s = storageOf(which);
    const a = await appWith(s);
    const both = await Promise.all([save(s, a, 'cart', { n: 1 }), save(s, a, 'notes', { n: 2 })]);
    expect(both).toEqual([{ stored: true, version: 1 }, { stored: true, version: 1 }]);
    expect(await save(s, a, 'cart', { n: 3 })).toEqual({ stored: true, version: 2 });
    expect((await s.getAppPartyData(a.appId, a.party.uid, 'cart'))?.value).toEqual({ n: 3 });
    // The shared collections belong to no person, so they ask for none.
    expect(await s.putAppPartyData({ appId: a.appId, partyUid: APP_PARTY_SHARED, key: 'prices', ownerGhii: a.owner, value: { eur: 5 }, bytes: 9, updatedAt: NOW }, 20))
      .toEqual({ stored: true, version: 1 });
  });

  it('a signup renewed while another person signs up keeps its place and its new link', async () => {
    const s = storageOf(which);
    const pending = { status: 'pending', verifiedAt: null, linkHash: 'old-link', linkExpiresAt: OLD };
    const a = await appWith(s, pending);
    const gone = partyRow(a.owner, a.appId, pending); // the control: nobody renews this one
    expect((await s.insertAppPartyCapped(gone, 10, { now: NOW, staleBefore: null })).outcome).toBe('created');
    const renewed = { ...a.party, linkHash: 'new-link', linkExpiresAt: LATER, pendingSince: NOW };
    const renewing = holdOpen(s, async () => { expect(await s.updateAppParty(renewed, 1)).toBe(true); });
    await renewing.began;
    const signing = s.insertAppPartyCapped(partyRow(a.owner, a.appId), 10, RULE);
    await settledOrWaiting(signing);
    renewing.release();
    await renewing.done;
    const out = await signing;
    expect({ outcome: out.outcome, dropped: out.dropped.map(d => d.uid) }).toEqual({ outcome: 'created', dropped: [gone.uid] });
    expect((await s.findAppParty(a.appId, { linkHash: 'new-link' }))?.uid).toBe(a.party.uid);
    expect(await s.getAppParty(a.appId, gone.uid)).toBeNull();
  }, 30_000);

  it('a renewed signup counts toward the cap of the signup beside it', async () => {
    const s = storageOf(which);
    const a = await appWith(s, { status: 'pending', verifiedAt: null, linkHash: 'old-link', linkExpiresAt: OLD });
    const renewing = holdOpen(s, () => s.updateAppParty({ ...a.party, linkHash: 'new-link', linkExpiresAt: LATER, pendingSince: NOW }, 1));
    await renewing.began;
    const signing = s.insertAppPartyCapped(partyRow(a.owner, a.appId), 1, RULE);
    await settledOrWaiting(signing);
    renewing.release();
    await renewing.done;
    expect(await signing).toEqual({ outcome: 'full', dropped: [] });
    expect(await s.countAppParties(a.appId)).toBe(1);
  }, 30_000);
});
