/**
 * @file test/unit/app-statistics.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The statistics of all of one owner's apps (services/app/statistics.ts) at the size an
 *   account can have: 360 apps, 40 of them measured. The totals cover every app whatever the page,
 *   the numbers of one app are the ones its own report gives, another owner's apps are never in the
 *   answer, a quiet app and a new one are told apart, a visit from a data-centre town is counted
 *   apart, and the opens are read whole when a query reaches its row limit. The storage reads behind
 *   it (listAppPublishes, UsageRollupFilter.appIds) are checked on SQLite and, when DATABASE_URL is
 *   set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-statistics.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { dayNDaysAgo } from '../../src/services/usage/usage-read.js';
import { pageStreamId } from '../../src/services/signals/page-views.js';
import { saveStream, readReport, readReports, listStreams } from '../../src/services/signals/signal-service.js';
import { emptyDay, emptyMonth, monthKey, monthOf, type SignalMonthRecord } from '../../src/models/signal-schemas.js';
import { readAppVisitors } from '../../src/services/app/visitors.js';
import { readAppStatistics, readOpens } from '../../src/services/app/statistics.js';
import { isDataCentrePlace } from '../../src/services/app/data-centre-places.js';
import type { UsageRollupDelta } from '../../src/storage/interface.js';

requirePostgresWhenAsked('app-statistics');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'app-statistics';
const APPS = 360;
const MEASURED = 40;
const OPENED = 200;
const file = (i: number): string => `app-${String(i).padStart(3, '0')}.html`;
/** An instant inside the UTC day `days` before today. */
const at = (days: number): string => `${dayNDaysAgo(days)}T00:00:01.000Z`;

beforeAll(() => { setThisNodeId(NODE); });
afterAll(() => { setThisNodeId(null); });

const app = (owner: string, filename: string, versionNumber: number, createdAt: string) => ({
  ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber,
  manifest: { name: `Name of ${filename}`, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
  mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt,
});

const opens = (appId: string, visitor: string, daysAgo: number, calls: number): UsageRollupDelta => ({
  cut: 'call.app.visitor', grain: 'day', bucket: dayNDaysAgo(daysAgo),
  ownerGhii: visitor, actorGaii: '', appId, model: '', provider: '', surface: 'app', outcome: '', coordinate: '', counterpartyGhii: '',
  calls, errors: 0, refusals: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, unpricedCalls: 0, chargedUnits: 0,
  durationMsSum: 0, durationMsMax: 0, answerCharsSum: 0, answerCharsMax: 0, answersOverBudget: 0, actorsSeen: visitor ? 1 : 0,
});

const HELSINKI = 'FI|Uusimaa|Helsinki';
const COUNCIL_BLUFFS = 'US|Iowa|Council Bluffs';

/** A month record for each month the days fall in: 3 people (1 from a data-centre town), 2 AIs, 1 bot per day. */
async function measure(s: TestStorage, owner: string, filename: string, daysAgo: number[]): Promise<void> {
  const ghii = `${owner}@${NODE}`;
  const streamId = pageStreamId(filename);
  await saveStream(s, ghii, { streamId, channel: 'page', perSubject: false, geo: 'city' });
  const months = new Map<string, SignalMonthRecord>();
  for (const d of daysAgo) {
    const day = dayNDaysAgo(d);
    const rec = months.get(monthOf(day)) ?? emptyMonth(streamId, monthOf(day), at(0));
    rec.places = {
      [HELSINKI]: { country: 'FI', region: 'Uusimaa', city: 'Helsinki', lat: 60.2, lon: 24.9 },
      [COUNCIL_BLUFFS]: { country: 'US', region: 'Iowa', city: 'Council Bluffs', lat: 41.3, lon: -95.9 },
    };
    rec.days[day] = {
      ...emptyDay(), total: 6, classes: { human: 3, ai: 2, bot: 1 }, aiAgents: { 'chatgpt:asked': 1, chatgpt: 1 },
      countries: { FI: 2, US: 1 }, places: { [HELSINKI]: 2, [COUNCIL_BLUFFS]: 1 },
    };
    months.set(rec.month, rec);
  }
  for (const [month, rec] of months) {
    await s.setMemory({
      key: monthKey(streamId, month), ownerGaii: ghii, value: rec as unknown as Record<string, unknown>,
      visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at(0), updatedAt: at(0),
    } as Parameters<TestStorage['setMemory']>[0]);
  }
}

describe.each(names)('the statistics of all of an owner\'s apps: %s', (which) => {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`;
  const bob = `bob${tag}`;
  const ghii = `${alice}@${NODE}`;
  const read = (over: Partial<Parameters<typeof readAppStatistics>[1]> = {}) =>
    readAppStatistics(storageOf(which), { ownerGhii: ghii, days: 30, geoAvailable: true, ...over });

  beforeAll(async () => {
    const s = storageOf(which);
    for (const name of [alice, bob]) {
      await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at(200) });
      await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
        verificationLevel: 0, totpEnabled: false, createdAt: at(200), updatedAt: at(200) });
    }
    // Everything was first published long ago, except the last app: yesterday.
    for (let i = 0; i < APPS; i++) await s.createApp(app(alice, file(i), 1, at(i === APPS - 1 ? 1 : 100)));
    await s.createApp(app(alice, file(0), 2, at(5)));
    await s.createApp(app(alice, file(0), 3, at(5)));
    await s.createApp(app(bob, file(0), 1, at(2)));

    const deltas: UsageRollupDelta[] = [opens(`${bob}/${file(0)}`, '', 1, 999)];
    for (let i = 0; i < OPENED; i++) {
      deltas.push(opens(`${alice}/${file(i)}`, '', 3, i + 1), opens(`${alice}/${file(i)}`, `carol@${NODE}`, 10, 1));
    }
    // Opened last outside the window of a week, and last outside the thirty days.
    deltas.push(opens(`${alice}/${file(OPENED)}`, '', 20, 4), opens(`${alice}/${file(OPENED + 1)}`, '', 31, 7));
    await s.advanceUsageRollup({ stream: 'call', deltas, lastTs: at(0), lastId: `fixture-${tag}` });
    for (let i = 0; i < MEASURED; i++) await measure(s, alice, file(i), [1, 2, 25, 50]);
    await measure(s, bob, file(0), [1]);
  }, 120_000);

  it('adds up every app whatever the page is, and answers one page of the apps', async () => {
    const first = await read();
    const opened = (OPENED * (OPENED + 1)) / 2 + OPENED + 4;
    expect(first.totals).toMatchObject({ apps: APPS, measured_apps: MEASURED, opens: opened, signed_in: OPENED, anonymous: opened - OPENED });
    expect(first.day_list).toHaveLength(31);
    expect(first.series.opens).toHaveLength(31);
    expect(first.series.opens.reduce((a, b) => a + b, 0)).toBe(opened);
    expect(first.apps).toHaveLength(50);
    expect(first.apps[0].filename).toBe(file(OPENED - 1));
    expect(first.apps_total).toBe(OPENED + 2); // the opened ones, the one opened 20 days ago, the new one
    expect(first.next_offset).toBe(50);

    const second = await read({ offset: 50 });
    expect(second.totals).toEqual(first.totals);
    const seen = new Set([...first.apps, ...second.apps].map((a) => a.filename));
    expect(seen.size).toBe(100);
    expect(JSON.stringify(first).length).toBeLessThan(60_000);
  });

  it('counts people, AIs, bots and places of the measured apps, and a data-centre town apart', async () => {
    const r = await read({ limit: 500 });
    const days = 3; // of the four measured days, the one 50 days ago is outside the window
    expect(r.totals).toMatchObject({ people: 3 * days * MEASURED, data_centre: days * MEASURED, ai: 2 * days * MEASURED, bots: days * MEASURED, countries: 2 });
    expect(r.countries).toEqual([
      { country: 'FI', people: 2 * days * MEASURED, data_centre: 0 },
      { country: 'US', people: days * MEASURED, data_centre: days * MEASURED },
    ]);
    expect(r.places.map((p) => [p.city, p.people, p.data_centre])).toEqual([
      ['Helsinki', 2 * days * MEASURED, false], ['Council Bluffs', days * MEASURED, true]]);
    expect(r.ai_agents).toEqual([{ name: 'chatgpt', asked: days * MEASURED, crawled: days * MEASURED }]);
    expect(r.series.people[r.day_list.length - 2]).toBe(3 * MEASURED);
    expect(r.series.data_centre[r.day_list.length - 2]).toBe(MEASURED);
    expect(r.apps.find((a) => a.filename === file(MEASURED))?.visitors).toBeNull();
    expect((await read({ days: 90 })).totals.people).toBe(3 * 4 * MEASURED);
  });

  it('gives an app the numbers its own report gives', async () => {
    const row = (await read({ limit: 500 })).apps.find((a) => a.filename === file(0));
    const own = await readAppVisitors(storageOf(which), { app: { owner: alice, filename: file(0) }, days: 30, geoAvailable: true });
    expect(row?.opens).toMatchObject({ total: own.opens.total, signed_in: own.opens.signed_in, anonymous: own.opens.anonymous });
    expect(row?.visitors).toMatchObject({ people: own.visitors?.humans, ai: own.visitors?.ai, bots: own.visitors?.bots, countries: own.visitors?.countries.length });
    expect(own.visitors?.places.map((p) => p.data_centre)).toEqual([false, true]);
    expect(row?.measurement).toEqual({ on: true, geo: 'city' });
  });

  it('compares the last seven full days with the seven before them, whatever the window is', async () => {
    for (const days of [0, 7, 30]) {
      const row = (await read({ days, limit: 500 })).apps.find((a) => a.filename === file(4));
      expect(row?.change).toEqual({ last7: 5, prev7: 1 });
    }
  });

  it('tells a quiet app from a new one, and names when an app was published', async () => {
    const r = await read({ limit: 500 });
    // Everything never opened, less the new one; the app last opened 31 days ago is quiet too.
    expect(r.quiet.total).toBe(APPS - OPENED - 2);
    const quiet = new Set(r.quiet.apps.map((q) => q.filename));
    expect(quiet.has(file(OPENED + 1))).toBe(true);
    expect(quiet.has(file(OPENED))).toBe(false);
    expect(quiet.has(file(APPS - 1))).toBe(false);
    const fresh = r.apps.filter((a) => a.new).map((a) => a.filename);
    expect(fresh).toEqual([file(APPS - 1)]);
    expect(r.apps.find((a) => a.filename === file(0))?.publishes).toEqual([{ day: dayNDaysAgo(5), version: 3, first: false }]);
    expect(r.apps.find((a) => a.filename === file(APPS - 1))?.publishes.map((p) => p.first)).toEqual([true]);
    // The same whichever window is asked for.
    expect((await read({ days: 7, limit: 500 })).quiet.total).toBe(r.quiet.total);
  });

  it('never holds another owner\'s app or number, and never names a visitor', async () => {
    const text = JSON.stringify(await read({ limit: 500 }));
    expect(text).not.toContain(bob);
    expect(text).not.toContain('carol');
    const his = await readAppStatistics(storageOf(which), { ownerGhii: `${bob}@${NODE}`, days: 30, geoAvailable: true });
    expect(his.totals).toMatchObject({ apps: 1, opens: 999, people: 3 });
  });

  it('reads the opens whole when one query reaches its row limit', async () => {
    const s = storageOf(which);
    const ids = Array.from({ length: 20 }, (_, i) => `${alice}/${file(i)}`);
    const days = Array.from({ length: 31 }, (_, i) => dayNDaysAgo(30 - i));
    const all = await readOpens(s, ids, days);
    expect(all).toHaveLength(40);
    const cut = await readOpens(s, ids, days, 7);
    const key = (r: { appId: string; bucket: string; calls: number }) => `${r.appId} ${r.bucket} ${r.calls}`;
    expect(cut.map(key).sort()).toEqual(all.map(key).sort());
    expect(await readOpens(s, [], days)).toEqual([]);
    expect(await s.queryUsageRollup({ cut: 'call.app.visitor', appIds: [] })).toEqual([]);
  });

  it('sums many streams as it sums one', async () => {
    const s = storageOf(which);
    const window = { fromDay: dayNDaysAgo(30), toDay: dayNDaysAgo(0) };
    const streams = await listStreams(s, ghii);
    const many = await readReports(s, ghii, streams, window);
    expect(many.size).toBe(MEASURED);
    const one = pageStreamId(file(7));
    expect(many.get(one)).toEqual(await readReport(s, ghii, one, window));
  });

  it('lists the publishes of one owner since a time, the newest first, no more than asked', async () => {
    const s = storageOf(which);
    const list = await s.listAppPublishes(alice, at(30), 100);
    expect(list.map((p) => [p.filename, p.versionNumber]).sort()).toEqual([[file(0), 2], [file(0), 3], [file(APPS - 1), 1]]);
    expect(list[0].filename).toBe(file(APPS - 1));
    expect(await s.listAppPublishes(alice, at(300), 10)).toHaveLength(10);
  });
});

describe('the data-centre towns', () => {
  it('knows a server town by country, city and, where another town has the name, region', () => {
    expect(isDataCentrePlace({ country: 'US', region: 'Iowa', city: 'Council Bluffs' })).toBe(true);
    expect(isDataCentrePlace({ country: 'SE', region: 'Gävleborg', city: 'Gävle' })).toBe(true);
    expect(isDataCentrePlace({ country: 'US', region: 'Washington', city: 'Quincy' })).toBe(true);
    expect(isDataCentrePlace({ country: 'US', region: 'Massachusetts', city: 'Quincy' })).toBe(false);
    expect(isDataCentrePlace({ country: 'NL', region: 'North Holland', city: 'Amsterdam' })).toBe(false);
    expect(isDataCentrePlace({ country: 'US', region: 'Iowa', city: null })).toBe(false);
  });
});
