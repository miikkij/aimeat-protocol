/**
 * @file public/views/appcat/stats/model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calculations of the catalogue's Statistics (view.js), from the answer of GET
 *   /v1/apps/visitors for all apps, its answers for the chosen apps and GET /v1/visibility/behaviour.
 *   No drawing, no request and no words here, so a unit test reads it as it is.
 *
 *   Two things hold everywhere. The chosen apps are `sel`, { <owner/filename>: <slot 1-4> }: an app
 *   keeps its slot, and so its colour, while another one is taken out. People from a town known for
 *   its server halls are inside `people` in every answer; `withDc` false takes them out.
 * @structure toggle · chosen · peopleOf · seriesOf · wholeSeries · shaped · dayOfPeak · changeOf ·
 *   levelOf · tableRows · newByDay · publishMarks · countryRows · appCountries ·
 *   dotsOf · dataCentreTowns · kindsOf · deviceRows · aiRows · channelRows · eventRows · aroundEvent ·
 *   campaignPeople · eventDays · changedEvents · trendPct · trendRows · sourceRows · namedRows ·
 *   searchRows · unfound · thinPages · notices · csvTable
 * @usage import { tableRows, changeOf } from '/views/appcat/stats/model.js';
 * @version-history
 *   v1.1.0 — 2026-12-25 — Events, the trend of four weeks, sources and campaigns, and search engines.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tilastosivu-sovelluskatalogiin).
 */

export const PERIODS = [7, 14, 30];
/** The most apps compared at once: the colours the theme has for them. */
export const COMPARED_MAX = 4;

const sum = (list) => (list || []).reduce((a, b) => a + b, 0);

/* ── The choice ── */

/** Take an app into the comparison, on the first free slot, or out of it. Full, nothing changes. */
export function toggle(sel, app) {
  if (app in sel) return Object.fromEntries(Object.entries(sel).filter(([held]) => held !== app));
  const used = new Set(Object.values(sel));
  const slot = [1, 2, 3, 4].find((s) => !used.has(s));
  return slot ? { ...sel, [app]: slot } : sel;
}

/** The chosen apps' rows with their slots, in the slots' order. An app that left the answer is left out. */
export function chosen(report, sel) {
  return report.apps.filter((a) => a.app in sel).map((a) => ({ ...a, slot: sel[a.app] })).sort((a, b) => a.slot - b.slot);
}

/* ── Numbers of one app and of all ── */

/** People of a set of numbers ({ people, data_centre }), with the data centres inside or without them. */
export const peopleOf = (v, withDc) => (v ? v.people - (withDc ? 0 : v.data_centre) : null);

/** One app's days for what is read, or null when its visitors are not measured. */
export function seriesOf(app, metric, withDc) {
  if (metric !== 'people') return app.opens.series;
  if (!app.visitors) return null;
  return app.visitors.people_series.map((n, i) => n - (withDc ? 0 : app.visitors.data_centre_series[i]));
}

export function wholeSeries(report, metric, withDc) {
  if (metric !== 'people') return report.series.opens;
  return report.series.people.map((n, i) => n - (withDc ? 0 : report.series.data_centre[i]));
}

/** A curve as the reader asked for it: the count, its share of the whole's day, or of its own best day. */
export function shaped(values, scale, whole) {
  if (scale === 'share') return values.map((v, i) => (whole[i] ? (v / whole[i]) * 100 : 0));
  if (scale === 'peak') { const top = Math.max(1, ...values); return values.map((v) => (v / top) * 100); }
  return values;
}

export const dayOfPeak = (values) => values.indexOf(Math.max(...values));

/** The last seven full days against the seven before: { fresh } for a new app, { pct }, or {} when nothing compares. */
export function changeOf(app) {
  if (app.new) return { fresh: true };
  const { last7, prev7 } = app.change;
  return prev7 > 0 ? { pct: ((last7 - prev7) / prev7) * 100 } : {};
}

/** How exactly the app's visitors are counted: 'city' | 'region' | 'country' | 'kind' (no place kept) | 'opens'. */
export function levelOf(app) {
  if (!app.measurement.on) return 'opens';
  return app.measurement.geo === 'off' ? 'kind' : app.measurement.geo;
}

/* ── The table ── */

const SORTS = {
  opens: (a) => a.opens.total,
  people: (a, withDc) => peopleOf(a.visitors, withDc) ?? -1,
  // A new app has nothing to compare with, and so stands after every app that has a change.
  change: (a) => changeOf(a).pct ?? -Infinity,
};

export function tableRows(apps, { filter = 'all', sort = 'opens', find = '', withDc = false } = {}) {
  const words = find.trim().toLowerCase();
  const by = SORTS[sort] || SORTS.opens;
  return apps
    .filter((a) => (filter === 'on' ? a.measurement.on : filter === 'off' ? !a.measurement.on : true))
    .filter((a) => !words || a.name.toLowerCase().includes(words) || a.filename.toLowerCase().includes(words))
    .map((a) => ({ a, k: by(a, withDc) }))
    .sort((p, q) => (q.k === p.k ? q.a.opens.total - p.a.opens.total : q.k > p.k ? 1 : -1))
    .map((p) => p.a);
}

/* ── Publishes ── */

/** The days new apps came: [{ at, names }], oldest first. */
export function newByDay(report) {
  const at = new Map(report.day_list.map((d, i) => [d, i]));
  const days = new Map();
  for (const a of report.apps) {
    const first = a.publishes.find((p) => p.first);
    if (!first || !at.has(first.day)) continue;
    const i = at.get(first.day);
    days.set(i, [...(days.get(i) || []), a.name]);
  }
  return [...days].map(([i, names]) => ({ at: i, names })).sort((a, b) => a.at - b.at);
}

/** The chosen apps' publishes as marks on their curves: [{ at, slot, name, version }]. */
export function publishMarks(report, picked) {
  const at = new Map(report.day_list.map((d, i) => [d, i]));
  return picked.flatMap((a) => a.publishes.filter((p) => at.has(p.day))
    .map((p) => ({ at: at.get(p.day), slot: a.slot, name: a.name, version: p.version })));
}

/* ── Places ── */

/** Every country of all measured apps: [{ code, count }], the most first. */
export function countryRows(report, withDc) {
  return report.countries.map((c) => ({ code: c.country, count: peopleOf(c, withDc) }))
    .filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
}

/** One app's people by country, a Map, from its own answer. */
export function appCountries(detail, withDc) {
  const out = new Map((detail?.visitors?.countries || []).map((c) => [c.country, c.people]));
  if (withDc) return out;
  for (const p of detail?.visitors?.places || []) if (p.data_centre) out.set(p.country, Math.max(0, (out.get(p.country) || 0) - p.people));
  return out;
}

/** The chosen apps' places as dots: [{ slot, lat, lon, count, name, city }]. */
export function dotsOf(picked, details, withDc) {
  return picked.flatMap((a) => (details[a.app]?.visitors?.places || [])
    .filter((p) => p.people > 0 && Number.isFinite(p.lat) && Number.isFinite(p.lon) && (withDc || !p.data_centre))
    .map((p) => ({ slot: a.slot, lat: p.lat, lon: p.lon, count: p.people, name: a.name, city: p.city || p.region || p.country })));
}

/** The towns that were told apart: [{ city, count }], the most first. */
export function dataCentreTowns(report) {
  const towns = new Map();
  for (const p of report.places) if (p.data_centre) towns.set(p.city, (towns.get(p.city) || 0) + p.people);
  return [...towns].map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count);
}

/* ── Shares ── */

/** People, likely data centres, AIs and other bots of a set of numbers; null when nothing is measured. */
export const kindsOf = (v, withDc) => (v ? { people: peopleOf(v, withDc), dc: withDc ? 0 : v.data_centre, ai: v.ai, bots: v.bots } : null);

const screensOf = (row) => ({ phone: row?.screens?.phone || 0, tablet: row?.screens?.tablet || 0, desktop: row?.screens?.desktop || 0 });

/** Views by device: { whole, of(app) }, `of` null for an app whose views are not counted. */
export function deviceRows(behaviour) {
  const apps = behaviour?.apps || [];
  const whole = { phone: 0, tablet: 0, desktop: 0 };
  for (const row of apps) { const s = screensOf(row); for (const k of Object.keys(whole)) whole[k] += s[k]; }
  const by = new Map(apps.map((row) => [row.app, screensOf(row)]));
  return { whole, of: (app) => by.get(app.filename) || null };
}

/** AIs by name, asked and crawled added up over the chosen apps, or the whole's: the most first. */
export function aiRows(report, picked, details) {
  const lists = picked.length ? picked.map((a) => details[a.app]?.visitors?.ai_agents || []) : [report.ai_agents];
  const by = new Map();
  for (const ai of lists.flat()) {
    const held = by.get(ai.name) || { name: ai.name, asked: 0, crawled: 0 };
    held.asked += ai.asked;
    held.crawled += ai.crawled;
    by.set(ai.name, held);
  }
  return [...by.values()].filter((r) => r.asked + r.crawled > 0).sort((a, b) => b.asked + b.crawled - a.asked - a.crawled);
}

export const channelRows = (channels) => Object.entries(channels || {}).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);

/* ── Events ── */

/** The days an event is read beside: so many full days before it, and as many from its own day on. */
export const AROUND_DAYS = 3;

/** An event with what the page says beside it: `at` its day's index, `around` the opens a day before and after. */
export function eventRows(report, picked = []) {
  const at = new Map(report.day_list.map((d, i) => [d, i]));
  const chosenFiles = new Set(picked.map((a) => a.filename));
  return report.events.list
    // An event that names no app is about the whole, so it stays when apps are chosen.
    .filter((e) => !picked.length || !e.apps.length || e.apps.some((f) => chosenFiles.has(f)))
    .map((e) => ({ ...e, at: at.get(e.day), around: aroundEvent(report, e), people: campaignPeople(report, e) }));
}

/** Opens a day before the event and from its day on, or null when the window does not hold those full days. */
export function aroundEvent(report, event) {
  const day = report.day_list.indexOf(event.day);
  const lastFull = report.day_list.length - 2;
  if (day < AROUND_DAYS || day + AROUND_DAYS - 1 > lastFull) return null;
  const apps = report.apps.filter((a) => event.apps.includes(a.filename));
  // An app the answer does not list was opened by nobody in 30 days, and has no curve to read.
  if (event.apps.length && !apps.length) return null;
  const series = apps.length ? report.day_list.map((_, i) => sum(apps.map((a) => a.opens.series[i]))) : report.series.opens;
  const mean = (from) => sum(series.slice(from, from + AROUND_DAYS)) / AROUND_DAYS;
  return { before: mean(day - AROUND_DAYS), after: mean(day) };
}

/** People who came with the event's campaign name on their link, or null for an event without one. */
export function campaignPeople(report, event) {
  if (!event.campaign) return null;
  const lists = event.apps.length ? report.apps.filter((a) => event.apps.includes(a.filename)).map((a) => a.sources?.named || []) : [report.sources.named];
  return sum(lists.flat().filter((l) => l.campaign === event.campaign).map((l) => l.people));
}

/** One mark a day for the whole's curve: [{ at, events }], oldest first. */
export function eventDays(rows) {
  const days = new Map();
  for (const e of rows) if (e.at !== undefined) days.set(e.at, [...(days.get(e.at) || []), e]);
  return [...days].map(([at, events]) => ({ at, events })).sort((a, b) => a.at - b.at);
}

/** The lines of the owner's record with one taken out, and `event` in its place or at the end when given. */
export function changedEvents(list, id, event) {
  // A line without an id of its own is known by its place, as the server names it (parseWrittenEvents).
  const mine = (e, i) => id !== null && ((e && typeof e.id === 'string' && e.id.trim()) || `line-${i}`) === id;
  const found = list.some(mine);
  if (!event) return list.filter((e, i) => !mine(e, i));
  return found ? list.map((e, i) => (mine(e, i) ? event : e)) : [...list, event];
}

/* ── Four weeks against four ── */

/** The change of a trend in per cent, or null when the earlier weeks had no opens. */
export const trendPct = (t) => (t && t.prev28 > 0 ? ((t.last28 - t.prev28) / t.prev28) * 100 : null);

/** The whole and the chosen apps: [{ key, slot, name, trend, fresh }]; `fresh` for an app younger than the eight weeks. */
export function trendRows(report, picked, wholeName) {
  return [{ key: 'all', slot: 0, name: wholeName, trend: report.trends.whole, fresh: false },
    ...picked.map((a) => ({ key: a.app, slot: a.slot, name: a.name, app: a.app, trend: a.trend, fresh: !a.trend }))];
}

/* ── Where they came from ── */

/** People by channel for every app, with the chosen apps' own share: the most first, empty ones left out. */
export function sourceRows(report, picked) {
  return channelRows(report.sources.channels).filter((r) => r.count > 0)
    .map((r) => ({ ...r, parts: picked.map((a) => ({ slot: a.slot, n: a.sources?.channels[r.key] || 0, name: a.name })) }));
}

/** The named sources and campaigns: the chosen apps' own added together, or the whole's. */
export function namedRows(report, picked) {
  if (!picked.length) return report.sources.named.map((l) => ({ ...l, parts: [] }));
  const by = new Map();
  for (const a of picked) {
    for (const l of a.sources?.named || []) {
      const key = `${l.source}|${l.campaign}`;
      const held = by.get(key) || { source: l.source, campaign: l.campaign, people: 0, parts: picked.map((p) => ({ slot: p.slot, n: 0, name: p.name })) };
      held.people += l.people;
      held.parts[picked.indexOf(a)].n += l.people;
      by.set(key, held);
    }
  }
  return [...by.values()].sort((a, b) => b.people - a.people);
}

/* ── Search engines ── */

/** Why apps cannot be found, and how many: the states in the order a person can act on them. */
export const SEARCH_STATES = ['on', 'off', 'pending', 'gated', 'blocked', 'hidden'];
export const searchRows = (report) => SEARCH_STATES.map((key) => ({ key, count: report.search[key] })).filter((r) => r.count > 0);

/** The apps people open the most while their owner has not put them into search engines. */
export const unfound = (report) => report.apps.filter((a) => a.search.state === 'off' && a.opens.total > 0)
  .sort((a, b) => b.opens.total - a.opens.total);
/** Found by search engines, with a page that says too little for the sitemap. */
export const thinPages = (report) => report.apps.filter((a) => a.search.state === 'on' && a.search.missing.length);

/* ── What to look at before drawing conclusions ── */

/** A day is a peak for an app when it has this many times the app's other days, and at least so many opens. */
const PEAK_TIMES = 4;
const PEAK_OPENS = 10;
/** The same day a peak for this many apps is one visit to all of them, not a success of each. */
const PEAK_APPS = 3;

/**
 * The same-day peak across apps and the clicks that need a look, the largest first:
 * { kind: 'peak', at, names, opens } · { kind: 'rage' | 'dead', app, name, count, screen, element }.
 */
export function notices(report, behaviour) {
  const out = [];
  const days = new Map();
  for (const a of report.apps) {
    const at = dayOfPeak(a.opens.series);
    const top = a.opens.series[at];
    const others = (a.opens.total - top) / Math.max(1, a.opens.series.length - 1);
    if (top < PEAK_OPENS || top < PEAK_TIMES * others || a.new) continue;
    const held = days.get(at) || { kind: 'peak', at, names: [], opens: 0 };
    held.names.push(a.name);
    held.opens += top;
    days.set(at, held);
  }
  out.push(...[...days.values()].filter((d) => d.names.length >= PEAK_APPS).sort((a, b) => b.opens - a.opens).slice(0, 2));
  const names = new Map(report.apps.map((a) => [a.filename, a]));
  const clicks = [];
  for (const row of behaviour?.apps || []) {
    for (const kind of ['rage', 'dead']) {
      const found = (row.findings || []).filter((f) => f.kind === kind);
      if (!found.length) continue;
      const most = found.reduce((m, f) => (f.count > m.count ? f : m));
      const app = names.get(row.app);
      clicks.push({ kind, app: app?.app || null, filename: row.app, name: app?.name || row.app, count: sum(found.map((f) => f.count)), screen: most.vc, element: most.element });
    }
  }
  return [...out, ...clicks.sort((a, b) => b.count - a.count).slice(0, 6)];
}

/* ── The file ── */

/** One row an app, its opens by day at the end; what is not measured stays empty. */
export function csvTable(report, withDc, words) {
  const heads = [words.app, words.file, words.level, words.opens, words.signedIn, words.anonymous, words.people, words.dc,
    words.ai, words.bots, words.countries, words.last7, words.prev7, words.last28, words.prev28, words.search, ...report.day_list];
  const rows = report.apps.map((a) => {
    const v = a.visitors;
    return [a.name, a.filename, words.levels[levelOf(a)], a.opens.total, a.opens.signed_in, a.opens.anonymous,
      v ? peopleOf(v, withDc) : '', v ? v.data_centre : '', v ? v.ai : '', v ? v.bots : '', v ? v.countries : '',
      a.change.last7, a.change.prev7, a.trend ? a.trend.last28 : '', a.trend ? a.trend.prev28 : '',
      words.states[a.search.state], ...a.opens.series];
  });
  return { heads, rows };
}
