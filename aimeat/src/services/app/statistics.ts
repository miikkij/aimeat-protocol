/**
 * @file src/services/app/statistics.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How all of one owner's apps are used, in one answer: the whole and each app beside it,
 *   day by day, from the two sources visitors.ts reads for one app. `GET /v1/apps/visitors` without
 *   an app, `aimeat_app_manage` action `visitors` without a filename, and the Statistics page of the
 *   App Catalog all read this function.
 *
 *   WHAT IS COUNTED FOR WHICH APP. Opens are counted for every app. People, AIs, bots and places are
 *   counted for the apps whose owner switched measurement on, so an app without it has `visitors:
 *   null`, and the totals of people cover the measured apps only (`totals.measured_apps`).
 *
 *   THE WINDOW AND THE FIXED PERIODS. The caller names a window of at most STATISTICS_DAYS_MAX days.
 *   Three facts do not follow it: `change` compares the last seven full days with the seven before
 *   them, `trend` the last four full weeks with the four before them, and `quiet` lists the apps
 *   nobody opened in thirty days. The opens are therefore always read for at least eight weeks.
 *
 *   BESIDE THE NUMBERS: where the people came from (visibility/app-sources.ts, counted for every app),
 *   what was published or written down on those days (statistics-events.ts, the posts only for a
 *   caller that may read them), and whether a search engine can find each app (statistics-parts.ts).
 *
 *   SIZE. An account can hold hundreds of apps. Everything is read in batches, never per app: the
 *   apps in pages, the opens in one query over all the ids (split only when an answer reaches the
 *   row limit, because the rows come oldest first and a cut would lose the newest days), the
 *   measured months in batches of streams. A series is a plain array beside `day_list`, so a row of
 *   thirty days is short. `apps` and `quiet.apps` come in pages; every total covers all apps.
 *
 *   COUNTS, NEVER IDENTITIES, as in visitors.ts: the visitor's identity stays in this function.
 * @structure STATISTICS_DAYS_MAX · readOpens · readAppStatistics(storage, args)
 * @usage const stats = await readAppStatistics(storage, config, { ownerGhii, days: 30, limit: 50, offset: 0, postHolders, readsAs, reader });
 * @version-history
 *   v1.1.1 — 2026-12-29 — `readsAs` can hold a caller to the public records (security review portion 90, D-3).
 *   v1.1.0 — 2026-12-25 — Sources and campaigns per app, events, four-week trends and search state
 *     (wish-tilastosivu-l-hteet-tapahtumat-trendit-hakun-kyvyys-ja-analy).
 *   v1.0.0 — 2026-12-24 — Initial: the Statistics page of the App Catalog (wish-tilastosivu-sovelluskatalogiin).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppSummaryRecord, UsageRollupRow } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { queryUsageRollupLive, usageComputedThrough, dayNDaysAgo } from '../usage/usage-read.js';
import { pageStreamId } from '../signals/page-views.js';
import { listStreams, readReports, type SignalReport } from '../signals/signal-service.js';
import { UNKNOWN_COUNTRY, type SignalGeoLevel, type SignalPlace } from '../../models/signal-schemas.js';
import { isDataCentrePlace } from './internal/data-centre-places.js';
import { foldAiAgents } from './visitors.js';
import { readAppSources } from '../visibility/app-sources.js';
import { flushVisibility, nodeCountsVisibility } from '../visibility/visibility-counter.js';
import { getVisibilitySettings } from '../visibility/visibility-settings.js';
import type { ContentReader } from '../classification/reader.js';
import type { OwnerRecordReader } from '../owner-scope/scope-read.js';
import { readStatisticsEvents, STATISTICS_EVENTS_KEY, type StatisticsEvents } from './internal/statistics-events.js';
import {
  TREND_DAYS, TREND_FLOOR, appSourcesView, searchCounts, searchOf, sourcesOf, trendsOf,
  type AppSearch, type AppSourcesView, type SearchCounts, type SourcesWhole, type Trend, type Trends,
} from './internal/statistics-parts.js';

/** The widest window. Every app carries one number per day, so a year of hundreds of apps is not one answer. */
export const STATISTICS_DAYS_MAX = 90;
/** An app nobody opened in this many days is quiet. */
export const QUIET_DAYS = 30;
/** An app first published in this many days is new, and its change is not a comparison. */
export const NEW_DAYS = 14;
export const STATISTICS_LIMIT_DEFAULT = 50;
export const STATISTICS_LIMIT_MAX = 500;

const APP_PAGE = 500;
/** The most rows one rollup query answers (queryUsageRollup). */
const ROW_LIMIT = 50_000;
/** The most publishes read. Beyond it the oldest are left out. */
const PUBLISH_LIMIT = 5_000;
/** The most places the whole answers, the most visited first. */
const PLACE_LIMIT = 500;

export interface AppStatisticsRow {
  /** `owner/filename`. */
  app: string;
  filename: string;
  name: string;
  /** The app was first published inside the last NEW_DAYS days. */
  new: boolean;
  measurement: { on: boolean; geo: SignalGeoLevel };
  opens: { total: number; signed_in: number; anonymous: number; series: number[] };
  /** Null when the app's visitors are not measured. */
  visitors: null | {
    people: number;
    /** How many of `people` came from a data-centre town. 0 unless a place is kept by city. */
    data_centre: number;
    ai: number;
    bots: number;
    countries: number;
    people_series: number[];
    data_centre_series: number[];
  };
  /** Opens in the last seven full days, and in the seven before them. */
  change: { last7: number; prev7: number };
  /** Opens in the last four full weeks, and in the four before them. Null for an app that is newer than that. */
  trend: Trend | null;
  /** Where its people came from. Counted for every app; null when nobody was counted in the window. */
  sources: AppSourcesView | null;
  /** Whether a search engine can find it. */
  search: AppSearch;
  /** The days inside the window the app was published on, with the newest version of that day. `first`: its first day. */
  publishes: Array<{ day: string; version: number; first: boolean }>;
}

export interface AppStatistics {
  days: number;
  from: string;
  to: string;
  /** Every day of the window, oldest first. Each series holds one number per entry. The last day is today, so it is not full. */
  day_list: string[];
  /** Opens after this instant may not be in the numbers yet. */
  computed_through: string | null;
  totals: {
    apps: number;
    measured_apps: number;
    opens: number;
    signed_in: number;
    anonymous: number;
    people: number;
    data_centre: number;
    ai: number;
    bots: number;
    countries: number;
  };
  series: { opens: number[]; people: number[]; data_centre: number[]; ai: number[]; bots: number[] };
  /** People by country, `ZZ` for a place that could not be told. `data_centre` of them came from a data-centre town. */
  countries: Array<{ country: string; people: number; data_centre: number }>;
  places: Array<SignalPlace & { people: number; data_centre: boolean }>;
  places_total: number;
  ai_agents: Array<{ name: string; asked: number; crawled: number }>;
  /** Four weeks against four: the whole, and the apps that rose and fell the most. */
  trends: Trends;
  /** Where the people of all apps came from. */
  sources: SourcesWhole;
  /** How many apps a search engine can find, and why it cannot find the rest. */
  search: SearchCounts;
  /** Posts and written events inside the window, the newest first. An event is not a cause. */
  events: StatisticsEvents & {
    /** The memory key of the owner's written events, for adding one. */
    key: string;
  };
  /** The apps that are not quiet, the most opened first, one page of them. */
  apps: AppStatisticsRow[];
  apps_total: number;
  /** The `offset` of the next page, while `apps` or `quiet.apps` has more. */
  next_offset: number | null;
  /** The apps nobody opened in QUIET_DAYS days, the most opened ever first. */
  quiet: {
    days: number;
    total: number;
    apps: Array<{ app: string; filename: string; name: string; lifetime: number; published: string }>;
  };
  measurement: { geo_available: boolean; geo_attribution: string };
  unknown_country: string;
  reading: Record<string, string>;
}

const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);
/** The last four full weeks of a series that ends today, and the four before them. */
const fourWeeks = (total: number[]): Trend => ({
  last28: sum(total.slice(-(TREND_DAYS + 1), -1)), prev28: sum(total.slice(-(2 * TREND_DAYS + 1), -(TREND_DAYS + 1))),
});

/** Every app of the account, parked and hidden ones too: they are the owner's own. */
async function ownApps(storage: Storage, ownerGhii: string): Promise<AppSummaryRecord[]> {
  const out: AppSummaryRecord[] = [];
  for (let offset = 0; ; offset += APP_PAGE) {
    const { apps } = await storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: APP_PAGE, offset });
    out.push(...apps);
    if (apps.length < APP_PAGE) return out;
  }
}

/** The opens of these apps. A range whose rows reach the limit is read again in two halves. */
export async function readOpens(storage: Storage, ids: string[], days: string[], rowLimit = ROW_LIMIT): Promise<UsageRollupRow[]> {
  if (!ids.length || !days.length) return [];
  const rows = await queryUsageRollupLive(storage, {
    cut: 'call.app.visitor', grain: 'day', from: days[0], to: days[days.length - 1], appIds: ids, limit: rowLimit,
  }, 'call');
  if (rows.length < rowLimit) return rows;
  const halves = <T>(list: T[]): [T[], T[]] => [list.slice(0, list.length >> 1), list.slice(list.length >> 1)];
  if (days.length > 1) {
    const [a, b] = halves(days);
    return [...await readOpens(storage, ids, a, rowLimit), ...await readOpens(storage, ids, b, rowLimit)];
  }
  if (ids.length > 1) {
    const [a, b] = halves(ids);
    return [...await readOpens(storage, a, days, rowLimit), ...await readOpens(storage, b, days, rowLimit)];
  }
  return rows;
}

/** The numbers of the measured apps added together: per day, by country, by place, by AI. */
function wholeOf(reports: SignalReport[], dayAt: Map<string, number>): {
  series: Pick<AppStatistics['series'], 'people' | 'data_centre' | 'ai' | 'bots'>;
  countries: AppStatistics['countries']; places: AppStatistics['places']; aiAgents: Record<string, number>;
} {
  const zeros = (): number[] => new Array<number>(dayAt.size).fill(0);
  const series = { people: zeros(), data_centre: zeros(), ai: zeros(), bots: zeros() };
  const countries = new Map<string, { people: number; data_centre: number }>();
  const places = new Map<string, SignalPlace & { people: number; data_centre: boolean }>();
  const aiAgents: Record<string, number> = {};
  const country = (cc: string): { people: number; data_centre: number } => {
    const held = countries.get(cc) ?? { people: 0, data_centre: 0 };
    countries.set(cc, held);
    return held;
  };
  for (const rep of reports) {
    for (const [day, c] of Object.entries(rep.days)) {
      const i = dayAt.get(day);
      if (i === undefined) continue;
      series.people[i] += c.classes.human ?? 0;
      series.data_centre[i] += c.markedPeople ?? 0;
      series.ai[i] += c.classes.ai ?? 0;
      series.bots[i] += c.classes.bot ?? 0;
    }
    for (const [cc, n] of Object.entries(rep.totals.countries)) country(cc).people += n;
    for (const [key, n] of Object.entries(rep.totals.places)) {
      const place = rep.places[key];
      if (!place) continue;
      const held = places.get(key) ?? { ...place, people: 0, data_centre: isDataCentrePlace(place) };
      held.people += n;
      places.set(key, held);
      if (held.data_centre) country(place.country).data_centre += n;
    }
    for (const [name, n] of Object.entries(rep.totals.aiAgents)) aiAgents[name] = (aiAgents[name] ?? 0) + n;
  }
  return {
    series, aiAgents,
    countries: [...countries].map(([cc, v]) => ({ country: cc, ...v })).sort((a, b) => b.people - a.people),
    places: [...places.values()].sort((a, b) => b.people - a.people),
  };
}

const READING = {
  opens: 'Counted for every app. One open is one load of the app by a browser; a program that loads it is counted too.',
  people: 'Only the apps whose visitors are measured. A program that does not say what it is counts as a person.',
  data_centre: 'People whose network is in a town known for its server halls. They are more likely programs, and they are inside `people`. Known only for an app that keeps the city.',
  change: 'Opens in the last seven full days against the seven days before them. A new app has nothing to compare with.',
  trend: `Opens in the last ${TREND_DAYS} full days against the ${TREND_DAYS} days before them. An app published inside those eight weeks has none, and an app with under ${TREND_FLOOR} opens in both periods is not named as a riser or a faller.`,
  sources: 'People of every app by the page or link that sent them, counted from `sources.since` on; the days before it are unknown and not zero. A name is an AI, a search engine, a social network, or what the link\'s author wrote in utm_source; the campaign is utm_campaign. `direct` is everybody whose browser did not say where they came from, so it also holds people who came from an app or a message.',
  search: 'Whether a search engine may show the app, not whether it does. `on` with something in `missing`: the app can be found at its address, and the node does not point search engines at it because its page has no description or too few words.',
  events: 'What was published through the connected accounts, and what the owner or their AI wrote down. An event and a change on the same day is a coincidence until something else supports it, such as the event\'s own campaign among the sources.',
  publishes: 'From the versions the node still keeps: the newest fifty of an app, and always its first.',
  place: 'Where the network is, which is not always where the person is: a VPN or a mobile carrier moves a person to another city or country.',
};

export async function readAppStatistics(storage: Storage, config: AimeatConfig, args: {
  /** The account whose apps are read: the caller's own, resolved from the session. */
  ownerGhii: string;
  days: number;
  limit?: number;
  offset?: number;
  /** Whose published posts the caller may read (connectionHoldersOf), or null when it may read none. */
  postHolders: readonly string[] | null;
  /** Who asks, and which of the owner's records they read (ownerRecordReaderOf). */
  readsAs: OwnerRecordReader;
  /** Who the answer goes to: the owner's written events pass the classification reader. */
  reader: ContentReader;
}): Promise<AppStatistics> {
  const days = Math.min(Math.max(0, Math.floor(args.days)), STATISTICS_DAYS_MAX);
  const limit = Math.min(Math.max(1, Math.floor(args.limit ?? STATISTICS_LIMIT_DEFAULT)), STATISTICS_LIMIT_MAX);
  const offset = Math.max(0, Math.floor(args.offset ?? 0));
  const owner = localAccountName(args.ownerGhii);

  // `read` is the window or the eight weeks of the trend, whichever is longer; `dayList` is the window at its end.
  const back = Math.max(days, QUIET_DAYS, 2 * TREND_DAYS);
  const read = Array.from({ length: back + 1 }, (_, i) => dayNDaysAgo(back - i));
  const dayList = read.slice(back - days);
  const skip = back - days;
  const readAt = new Map(read.map((d, i) => [d, i]));
  const dayAt = new Map(dayList.map((d, i) => [d, i]));

  const apps = await ownApps(storage, args.ownerGhii);
  const idOf = (filename: string): string => `${owner}/${filename}`;
  const filenames = new Set(apps.map((a) => a.filename));
  // What this process counted and has not merged yet belongs in the answer.
  await flushVisibility(storage, args.ownerGhii);
  const [sources, visibility, events] = await Promise.all([
    readAppSources(storage, args.ownerGhii, dayList[0], dayList[dayList.length - 1]),
    getVisibilitySettings(storage, args.ownerGhii),
    readStatisticsEvents(storage, config, {
      ownerGhii: args.ownerGhii, filenames, from: dayList[0], to: dayList[dayList.length - 1],
      postHolders: args.postHolders, readsAs: args.readsAs, reader: args.reader,
    }),
  ]);
  const [rows, publishes, streams, lifetime, computedThrough] = await Promise.all([
    readOpens(storage, apps.map((a) => idOf(a.filename)), read),
    storage.listAppPublishes(owner, `${read[0]}T00:00:00.000Z`, PUBLISH_LIMIT),
    listStreams(storage, args.ownerGhii),
    storage.getAppDownloadsForApps(apps.map((a) => ({ ownerGaii: a.ownerGaii, filename: a.filename }))),
    usageComputedThrough(storage),
  ]);

  const opens = new Map<string, { signedIn: number[]; anonymous: number[] }>();
  const zeros = (): number[] => new Array<number>(read.length).fill(0);
  for (const r of rows) {
    const i = readAt.get(r.bucket);
    if (r.surface !== 'app' || i === undefined || !r.appId) continue;
    const held = opens.get(r.appId) ?? { signedIn: zeros(), anonymous: zeros() };
    held[r.ownerGhii ? 'signedIn' : 'anonymous'][i] += r.calls;
    opens.set(r.appId, held);
  }

  const publishedOn = new Map<string, Map<string, number>>();
  const firstPublished = new Map<string, string>();
  for (const p of publishes) {
    const day = p.createdAt.slice(0, 10);
    const held = publishedOn.get(p.filename) ?? new Map<string, number>();
    held.set(day, Math.max(held.get(day) ?? 0, p.versionNumber));
    publishedOn.set(p.filename, held);
    if (p.versionNumber === 1) firstPublished.set(p.filename, day);
  }

  // The streams of the account's own apps. Two filenames can share a stream id, so the whole is
  // added up per stream and not per app.
  const byStream = new Map(streams.map((s) => [s.streamId, s]));
  const wanted = new Set(apps.map((a) => pageStreamId(a.filename)));
  const measuredStreams = streams.filter((s) => wanted.has(s.streamId));
  const reports = await readReports(storage, args.ownerGhii, measuredStreams, {
    fromDay: dayList[0], toDay: dayList[dayList.length - 1], markPlace: isDataCentrePlace,
  });

  const newFrom = dayNDaysAgo(NEW_DAYS);
  const all = apps.map((a) => {
    const held = opens.get(idOf(a.filename)) ?? { signedIn: zeros(), anonymous: zeros() };
    const total = held.signedIn.map((n, i) => n + held.anonymous[i]);
    const stream = byStream.get(pageStreamId(a.filename));
    const rep = stream ? reports.get(stream.streamId) : undefined;
    const on = !!stream && stream.enabled;
    const perDay = (pick: (c: SignalReport['days'][string]) => number): number[] =>
      dayList.map((d) => (rep?.days[d] ? pick(rep.days[d]) : 0));
    const first = firstPublished.get(a.filename);
    const row: AppStatisticsRow = {
      app: idOf(a.filename), filename: a.filename, name: a.manifest?.name || a.filename,
      new: !!first && first >= newFrom,
      measurement: { on, geo: stream?.geo ?? 'off' },
      opens: {
        total: sum(total.slice(skip)), signed_in: sum(held.signedIn.slice(skip)),
        anonymous: sum(held.anonymous.slice(skip)), series: total.slice(skip),
      },
      // Measurement that was stopped keeps its numbers while the window still holds some.
      visitors: rep && (on || rep.totals.hits > 0) ? {
        people: rep.totals.classes.human ?? 0, data_centre: rep.totals.markedPeople ?? 0,
        ai: rep.totals.classes.ai ?? 0, bots: rep.totals.classes.bot ?? 0,
        countries: Object.keys(rep.totals.countries).filter((c) => c !== UNKNOWN_COUNTRY).length,
        people_series: perDay((c) => c.classes.human ?? 0), data_centre_series: perDay((c) => c.markedPeople ?? 0),
      } : null,
      change: { last7: sum(total.slice(-8, -1)), prev7: sum(total.slice(-15, -8)) },
      trend: first && first > dayNDaysAgo(2 * TREND_DAYS) ? null : fourWeeks(total),
      sources: appSourcesView(sources, a.filename),
      search: searchOf(a, config),
      publishes: [...(publishedOn.get(a.filename) ?? [])].filter(([d]) => dayAt.has(d))
        .map(([day, version]) => ({ day, version, first: day === first })).sort((x, y) => x.day.localeCompare(y.day)),
    };
    // Nobody opened it in thirty days, and it was there to be opened the whole time.
    const quiet = sum(total.slice(-(QUIET_DAYS + 1))) === 0 && !(first && first >= dayNDaysAgo(QUIET_DAYS));
    return { row, quiet, whole: fourWeeks(total), lifetime: lifetime[`${a.ownerGaii} ${a.filename}`] ?? 0, published: a.createdAt.slice(0, 10) };
  });

  const awake = all.filter((a) => !a.quiet).map((a) => a.row)
    .sort((a, b) => b.opens.total - a.opens.total || a.name.localeCompare(b.name));
  const quiet = all.filter((a) => a.quiet)
    .sort((a, b) => b.lifetime - a.lifetime || a.row.name.localeCompare(b.row.name));

  const whole = wholeOf([...reports.values()], dayAt);
  const openSeries = dayList.map((_, i) => sum(all.map((a) => a.row.opens.series[i])));
  return {
    days, from: dayList[0], to: dayList[dayList.length - 1], day_list: dayList, computed_through: computedThrough,
    totals: {
      apps: apps.length, measured_apps: all.filter((a) => a.row.visitors).length,
      opens: sum(openSeries),
      signed_in: sum(all.map((a) => a.row.opens.signed_in)), anonymous: sum(all.map((a) => a.row.opens.anonymous)),
      people: sum(whole.series.people), data_centre: sum(whole.series.data_centre),
      ai: sum(whole.series.ai), bots: sum(whole.series.bots),
      countries: whole.countries.filter((c) => c.country !== UNKNOWN_COUNTRY).length,
    },
    series: { opens: openSeries, ...whole.series },
    countries: whole.countries,
    places: whole.places.slice(0, PLACE_LIMIT), places_total: whole.places.length,
    ai_agents: foldAiAgents(whole.aiAgents),
    trends: trendsOf(all.map((a) => ({ app: a.row.app, filename: a.row.filename, name: a.row.name, trend: a.row.trend, whole: a.whole }))),
    sources: sourcesOf(sources, filenames, visibility.enabled && nodeCountsVisibility(config)),
    search: searchCounts(all.map((a) => a.row.search), config),
    events: { ...events, key: STATISTICS_EVENTS_KEY },
    apps: awake.slice(offset, offset + limit), apps_total: awake.length,
    next_offset: offset + limit < Math.max(awake.length, quiet.length) ? offset + limit : null,
    quiet: {
      days: QUIET_DAYS, total: quiet.length,
      apps: quiet.slice(offset, offset + limit).map((q) => ({
        app: q.row.app, filename: q.row.filename, name: q.row.name, lifetime: q.lifetime, published: q.published,
      })),
    },
    measurement: { geo_available: !!config.geoHeaders, geo_attribution: config.geoAttribution ?? '' },
    unknown_country: UNKNOWN_COUNTRY,
    reading: READING,
  };
}
