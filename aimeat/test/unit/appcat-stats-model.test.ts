/**
 * @file test/unit/appcat-stats-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calculations of the app catalogue's Statistics (public/views/appcat/stats/model.js):
 *   an app keeps its colour while another one is taken out, a fifth app is refused, the visits from a
 *   data-centre town leave the people in every reading at once (figures, curve, countries, dots,
 *   shares), a new app and an app with nothing to compare with have no change, the notices need a real
 *   peak on the same day in several apps, and the file leaves empty what was not measured.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appcat-stats-model.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — Events, the trend, sources and campaigns, and search engines.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
import {
  aiRows, appCountries, aroundEvent, campaignPeople, changedEvents, changeOf, channelRows, chosen, countryRows, csvTable,
  dataCentreTowns, deviceRows, dotsOf, eventDays, eventRows, kindsOf, levelOf, namedRows, newByDay, notices, peopleOf,
  publishMarks, searchRows, seriesOf, shaped, sourceRows, tableRows, thinPages, toggle, trendPct, trendRows, unfound, wholeSeries,
  // @ts-expect-error a browser module under public/ with no declaration file
} from '../../public/views/appcat/stats/model.js';

const DAYS = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05'];

interface Given {
  opens: number[]; geo?: string; people?: number[]; dc?: number[]; ai?: number; bots?: number;
  isNew?: boolean; change?: [number, number]; publishes?: Array<{ day: string; version: number; first: boolean }>;
}
const total = (list: number[]): number => list.reduce((a, b) => a + b, 0);

/** One app's row as GET /v1/apps/visitors answers it. */
function app(name: string, g: Given) {
  const measured = !!g.people;
  const dc = g.dc ?? DAYS.map(() => 0);
  return {
    app: `alice/${name}.html`, filename: `${name}.html`, name: name[0].toUpperCase() + name.slice(1), new: !!g.isNew,
    measurement: { on: measured, geo: g.geo ?? 'off' },
    opens: { total: total(g.opens), signed_in: 0, anonymous: total(g.opens), series: g.opens },
    visitors: measured ? { people: total(g.people!), data_centre: total(dc), ai: g.ai ?? 0, bots: g.bots ?? 0, countries: 1, people_series: g.people!, data_centre_series: dc } : null,
    change: { last7: g.change?.[0] ?? 0, prev7: g.change?.[1] ?? 0 }, publishes: g.publishes ?? [],
  };
}

const planner = app('planner', { opens: [2, 2, 40, 2, 2], geo: 'city', people: [1, 1, 20, 1, 1], dc: [0, 0, 6, 0, 0], ai: 3, bots: 4, change: [30, 20], publishes: [{ day: DAYS[1], version: 4, first: false }] });
const orders = app('orders', { opens: [1, 1, 30, 1, 1], change: [5, 10], publishes: [{ day: DAYS[0], version: 1, first: true }, { day: DAYS[3], version: 2, first: false }] });
const ferries = app('ferries', { opens: [0, 1, 20, 0, 1], geo: 'off', people: [0, 1, 2, 0, 0], change: [4, 0] });
const fresh = app('fresh', { opens: [0, 0, 90, 0, 0], isNew: true, change: [90, 0] });
const REPORT = {
  day_list: DAYS, apps: [fresh, planner, orders, ferries],
  series: { opens: [3, 4, 180, 3, 4], people: [1, 2, 22, 1, 1], data_centre: [0, 0, 6, 0, 0] },
  countries: [{ country: 'US', people: 9, data_centre: 6 }, { country: 'FI', people: 18, data_centre: 0 }, { country: 'BE', people: 2, data_centre: 2 }],
  places: [{ country: 'US', region: 'Iowa', city: 'Council Bluffs', people: 6, data_centre: true }, { country: 'FI', region: 'Uusimaa', city: 'Helsinki', people: 18, data_centre: false }],
  ai_agents: [{ name: 'claude', asked: 2, crawled: 1 }],
};
const DETAILS = { [planner.app]: { visitors: {
  countries: [{ country: 'US', people: 7 }, { country: 'FI', people: 17 }],
  places: [
    { country: 'US', region: 'Iowa', city: 'Council Bluffs', lat: 41.3, lon: -95.9, people: 6, data_centre: true },
    { country: 'FI', region: 'Uusimaa', city: 'Helsinki', lat: 60.2, lon: 24.9, people: 17, data_centre: false },
    { country: 'US', region: null, city: null, lat: null, lon: null, people: 1, data_centre: false },
  ],
  ai_agents: [{ name: 'claude', asked: 2, crawled: 0 }, { name: 'gemini', asked: 0, crawled: 9 }],
} } };

describe('the chosen apps', () => {
  it('an app keeps its colour while another is taken out, and the freed one goes to the next', () => {
    let sel: Record<string, number> = {};
    for (const a of ['a', 'b', 'c']) sel = toggle(sel, a);
    expect(sel).toEqual({ a: 1, b: 2, c: 3 });
    sel = toggle(sel, 'b');
    expect(sel).toEqual({ a: 1, c: 3 });
    expect(toggle(sel, 'd')).toEqual({ a: 1, c: 3, d: 2 });
  });

  it('a fifth app changes nothing', () => {
    const four = { a: 1, b: 2, c: 3, d: 4 };
    expect(toggle(four, 'e')).toBe(four);
  });

  it('come in the order of their colours, and one that left the answer is left out', () => {
    const got = chosen(REPORT, { [orders.app]: 2, [planner.app]: 1, 'alice/gone.html': 3 });
    expect(got.map((a: { app: string }) => a.app)).toEqual([planner.app, orders.app]);
  });
});

describe('visits from a data centre', () => {
  it('leave the people in the figures, the curves, the countries, the dots and the shares', () => {
    expect([peopleOf(planner.visitors, false), peopleOf(planner.visitors, true)]).toEqual([18, 24]);
    expect(seriesOf(planner, 'people', false)).toEqual([1, 1, 14, 1, 1]);
    expect(wholeSeries(REPORT, 'people', false)).toEqual([1, 2, 16, 1, 1]);
    // Belgium held nothing else, so it leaves the list.
    expect(countryRows(REPORT, false)).toEqual([{ code: 'FI', count: 18 }, { code: 'US', count: 3 }]);
    expect(countryRows(REPORT, true)[1]).toEqual({ code: 'US', count: 9 });
    expect(Object.fromEntries(appCountries(DETAILS[planner.app], false))).toEqual({ US: 1, FI: 17 });
    const dots = (withDc: boolean) => dotsOf([{ ...planner, slot: 1 }], DETAILS, withDc).map((d: { city: string }) => d.city);
    expect(dots(false)).toEqual(['Helsinki']);
    expect(dots(true)).toEqual(['Council Bluffs', 'Helsinki']);
    expect(kindsOf(planner.visitors, false)).toEqual({ people: 18, dc: 6, ai: 3, bots: 4 });
    expect(kindsOf(planner.visitors, true)).toEqual({ people: 24, dc: 0, ai: 3, bots: 4 });
    expect(dataCentreTowns(REPORT)).toEqual([{ city: 'Council Bluffs', count: 6 }]);
  });
});

describe('an app whose visitors are not measured', () => {
  it('has no people, no curve of people and no shares, and is never a zero', () => {
    expect(peopleOf(orders.visitors, false)).toBeNull();
    expect(seriesOf(orders, 'people', false)).toBeNull();
    expect(kindsOf(orders.visitors, false)).toBeNull();
    expect(seriesOf(orders, 'opens', false)).toEqual(orders.opens.series);
  });

  it('is told apart from one that keeps no place', () => {
    expect([levelOf(planner), levelOf(orders), levelOf(ferries)]).toEqual(['city', 'opens', 'kind']);
  });
});

describe('the curves', () => {
  it('are a share of the whole\'s day, or of the app\'s own best day', () => {
    expect(shaped([5, 0, 1], 'share', [10, 0, 4])).toEqual([50, 0, 25]);
    expect(shaped([5, 0, 10], 'peak', [])).toEqual([50, 0, 100]);
    expect(shaped([0, 0], 'peak', [])).toEqual([0, 0]);
  });

  it('carry the first publishes of new apps on the whole, and every publish of a chosen app on its own', () => {
    expect(newByDay(REPORT)).toEqual([{ at: 0, names: ['Orders'] }]);
    expect(publishMarks(REPORT, [{ ...orders, slot: 2 }])).toEqual([
      { at: 0, slot: 2, name: 'Orders', version: 1 }, { at: 3, slot: 2, name: 'Orders', version: 2 }]);
  });
});

describe('the table', () => {
  const names = (o: object) => tableRows(REPORT.apps, o).map((a: { name: string }) => a.name);

  it('a new app and an app with nothing before it have no change', () => {
    expect(changeOf(fresh)).toEqual({ fresh: true });
    expect(changeOf(ferries)).toEqual({});
    expect(changeOf(planner)).toEqual({ pct: 50 });
  });

  it('is ordered by opens, people or change, with what has no number last', () => {
    expect(names({})).toEqual(['Fresh', 'Planner', 'Orders', 'Ferries']);
    expect(names({ sort: 'people' })).toEqual(['Planner', 'Ferries', 'Fresh', 'Orders']);
    expect(names({ sort: 'change' })).toEqual(['Planner', 'Orders', 'Fresh', 'Ferries']);
  });

  it('is filtered by measurement and found by name or file', () => {
    expect(names({ filter: 'on' })).toEqual(['Planner', 'Ferries']);
    expect(names({ filter: 'off' })).toEqual(['Fresh', 'Orders']);
    expect(names({ find: ' ORDERS.html ' })).toEqual(['Orders']);
  });
});

describe('the shares', () => {
  const behaviour = { apps: [
    { app: 'planner.html', screens: { phone: 3, desktop: 7 }, findings: [{ kind: 'dead', count: 4, vc: 'phone', element: 'button#a' }, { kind: 'dead', count: 9, vc: 'desktop', element: 'button#b' }] },
    { app: 'orders.html', screens: { tablet: 2 }, findings: [] },
  ] };

  it('devices add up to the whole, and an app without views has none', () => {
    const rows = deviceRows(behaviour);
    expect(rows.whole).toEqual({ phone: 3, tablet: 2, desktop: 7 });
    expect(rows.of(planner)).toEqual({ phone: 3, tablet: 0, desktop: 7 });
    expect(rows.of(ferries)).toBeNull();
  });

  it('AIs are the whole\'s with nothing chosen, and the chosen apps\' otherwise', () => {
    expect(aiRows(REPORT, [], {})).toEqual([{ name: 'claude', asked: 2, crawled: 1 }]);
    expect(aiRows(REPORT, [planner], DETAILS).map((r: { name: string }) => r.name)).toEqual(['gemini', 'claude']);
  });

  it('the ways come the most first', () => {
    expect(channelRows({ direct: 2, search: 5 })).toEqual([{ key: 'search', count: 5 }, { key: 'direct', count: 2 }]);
  });

  it('a peak needs three apps on one day, a new app is not one of them, and an app\'s clicks are one line', () => {
    const got = notices(REPORT, behaviour);
    expect(got[0]).toEqual({ kind: 'peak', at: 2, names: ['Planner', 'Orders', 'Ferries'], opens: 90 });
    expect(got.slice(1)).toEqual([{ kind: 'dead', app: planner.app, filename: 'planner.html', name: 'Planner', count: 13, screen: 'desktop', element: 'button#b' }]);
    expect(notices({ ...REPORT, apps: [fresh, planner, orders] }, null)).toEqual([]);
  });
});

describe('events', () => {
  const NINE = Array.from({ length: 9 }, (_, i) => `2026-10-0${i + 1}`);
  const busy = { ...app('busy', { opens: [1, 1, 1, 10, 10, 10, 1, 1, 50] }), sources: { channels: {}, named: [{ source: 'linkedin', campaign: 'spring', people: 7 }, { source: 'x', campaign: 'autumn', people: 2 }] } };
  const event = (id: string, day: string, over: object = {}) => ({ id, kind: 'written', day, where: 'linkedin', message: 'Hi', url: null, apps: [] as string[], campaign: null, reach: null, ...over });
  const report = (list: object[]) => ({
    day_list: NINE, apps: [busy], series: { opens: [2, 2, 2, 20, 20, 20, 2, 2, 99] }, events: { list },
    sources: { named: [{ source: 'linkedin', campaign: 'spring', people: 11 }] },
  });

  it('compare the full days before with the ones from the event\'s day, of its own app or of the whole', () => {
    const own = event('a', NINE[3], { apps: ['busy.html'] });
    expect(aroundEvent(report([]), own)).toEqual({ before: 1, after: 10 });
    expect(aroundEvent(report([]), event('b', NINE[3]))).toEqual({ before: 2, after: 20 });
  });

  it('have no comparison when a day is missing or not over yet, or when the app has no curve', () => {
    expect(aroundEvent(report([]), event('a', NINE[2]))).toBeNull();
    expect(aroundEvent(report([]), event('a', NINE[5]))).toEqual({ before: 14, after: 8 });
    // Its third day would be today.
    expect(aroundEvent(report([]), event('a', NINE[6]))).toBeNull();
    expect(aroundEvent(report([]), event('a', NINE[3], { apps: ['gone.html'] }))).toBeNull();
  });

  it('count the people of their own campaign and nobody else\'s', () => {
    expect(campaignPeople(report([]), event('a', NINE[3], { campaign: 'spring' }))).toBe(11);
    expect(campaignPeople(report([]), event('a', NINE[3], { campaign: 'spring', apps: ['busy.html'] }))).toBe(7);
    expect(campaignPeople(report([]), event('a', NINE[3]))).toBeNull();
  });

  it('about another app leave the list when apps are chosen, and the ones about all apps stay', () => {
    const list = [event('a', NINE[3], { apps: ['busy.html'] }), event('b', NINE[3], { apps: ['other.html'] }), event('c', NINE[4])];
    const ids = (picked: object[]) => eventRows(report(list), picked).map((e: { id: string }) => e.id);
    expect(ids([])).toEqual(['a', 'b', 'c']);
    expect(ids([{ ...busy, slot: 1 }])).toEqual(['a', 'c']);
    expect(eventDays(eventRows(report(list))).map((d: { at: number; events: object[] }) => [d.at, d.events.length])).toEqual([[3, 2], [4, 1]]);
  });

  it('are corrected and removed in the owner\'s record without touching another line, also one with no id', () => {
    const list = [{ id: 'a', day: 'x' }, { day: 'y' }, { id: 'c', day: 'z' }];
    expect(changedEvents(list, null, { id: 'n' })).toEqual([...list, { id: 'n' }]);
    expect(changedEvents(list, 'line-1', null)).toEqual([list[0], list[2]]);
    expect(changedEvents(list, 'c', { id: 'c', day: 'w' })).toEqual([list[0], list[1], { id: 'c', day: 'w' }]);
    // Someone else removed the line while the person corrected it: the correction is kept.
    expect(changedEvents(list, 'gone', { id: 'gone' })).toEqual([...list, { id: 'gone' }]);
  });
});

describe('the trend, the sources and the search engines', () => {
  const REST = {
    ...REPORT,
    apps: [
      { ...planner, trend: { last28: 30, prev28: 20 }, sources: { channels: { social: 4, direct: 1 }, named: [{ source: 'linkedin', campaign: 'spring', people: 4 }] }, search: { state: 'on', missing: ['words'] } },
      { ...orders, trend: null, sources: null, search: { state: 'off', missing: [] } },
      { ...ferries, trend: { last28: 5, prev28: 0 }, sources: { channels: { social: 1 }, named: [{ source: 'linkedin', campaign: 'spring', people: 1 }, { source: 'x', campaign: null, people: 9 }] }, search: { state: 'gated', missing: [] } },
    ],
    trends: { days: 28, whole: { last28: 100, prev28: 80 }, risers: [], fallers: [] },
    sources: { channels: { social: 5, direct: 1, ai: 0 }, named: [{ source: 'x', campaign: null, people: 9 }] },
    search: { on: 1, off: 1, pending: 0, blocked: 0, hidden: 0, gated: 1 },
  };
  const slotted = (i: number, slot: number) => ({ ...REST.apps[i], slot });

  it('a trend has no per cent without earlier opens, and an app younger than the periods is new', () => {
    expect([trendPct({ last28: 30, prev28: 20 }), trendPct({ last28: 5, prev28: 0 }), trendPct(null)]).toEqual([50, null, null]);
    expect(trendRows(REST, [slotted(1, 1)], 'All').map((r: { name: string; fresh: boolean }) => [r.name, r.fresh])).toEqual([['All', false], ['Orders', true]]);
  });

  it('the ways carry the chosen apps\' own part, and an app that is not measured has none', () => {
    expect(sourceRows(REST, [slotted(0, 1), slotted(1, 2)])).toEqual([
      { key: 'social', count: 5, parts: [{ slot: 1, n: 4, name: 'Planner' }, { slot: 2, n: 0, name: 'Orders' }] },
      { key: 'direct', count: 1, parts: [{ slot: 1, n: 1, name: 'Planner' }, { slot: 2, n: 0, name: 'Orders' }] },
    ]);
  });

  it('the named sources are the whole\'s, or the chosen apps\' added together', () => {
    expect(namedRows(REST, [])).toEqual([{ source: 'x', campaign: null, people: 9, parts: [] }]);
    expect(namedRows(REST, [slotted(0, 1), slotted(2, 2)]).map((l: { source: string; people: number }) => [l.source, l.people])).toEqual([['x', 9], ['linkedin', 5]]);
    // An app that nobody came to from a source says 0 there, so each app's figure stays in its own column.
    for (const l of namedRows(REST, [slotted(0, 1), slotted(2, 2)])) {
      expect(l.parts.map((p: { slot: number }) => p.slot)).toEqual([1, 2]);
      expect(total(l.parts.map((p: { n: number }) => p.n))).toBe(l.people);
    }
  });

  it('search engines: the states that hold apps, the used apps that are off, and the thin pages', () => {
    expect(searchRows(REST).map((r: { key: string }) => r.key)).toEqual(['on', 'off', 'gated']);
    expect(unfound(REST).map((a: { name: string }) => a.name)).toEqual(['Orders']);
    expect(thinPages(REST).map((a: { name: string }) => a.name)).toEqual(['Planner']);
  });
});

it('the file has a row an app and a column a day, and leaves empty what was not measured', () => {
  const words = { levels: { city: 'City', opens: 'Opens only', kind: 'Visitor type' }, states: { off: 'Not in search engines' } };
  const withMore = { ...REPORT, apps: REPORT.apps.map((a) => ({ ...a, trend: a === planner ? { last28: 30, prev28: 20 } : null, search: { state: 'off', missing: [] } })) };
  const { heads, rows } = csvTable(withMore, false, words);
  expect(heads).toHaveLength(16 + DAYS.length);
  expect(rows[1].slice(13, 16)).toEqual([30, 20, 'Not in search engines']);
  expect(rows[2].slice(13, 16)).toEqual(['', '', 'Not in search engines']);
  for (const r of rows) expect(r).toHaveLength(heads.length);
  expect(rows[1].slice(2, 11)).toEqual(['City', 48, 0, 48, 18, 6, 3, 4, 1]);
  expect(rows[2].slice(2, 11)).toEqual(['Opens only', 34, 0, 34, '', '', '', '', '']);
});
