/**
 * @file src/services/app/internal/statistics-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three parts of the statistics of an owner's apps that are computed from what
 *   statistics.ts already read: the trend of four weeks against the four before them, whether a
 *   search engine can find each app, and the sources of the people added up over all apps.
 * @structure TREND_DAYS · TREND_FLOOR · trendsOf · searchOf · SearchCounts · sourcesOf
 * @usage const trends = trendsOf(rows); const search = searchOf(app, config);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { AppSummaryRecord } from '../../../storage/interface.js';
import { VISIT_CHANNELS, type VisitChannel } from '../../../models/visibility-schemas.js';
import type { AppSourceLabel, AppSources } from '../../visibility/app-sources.js';
import { APP_OWN_WORDS_MIN, appOwnDescription, appOwnWords, appSeoState, type AppSeoState } from '../seo.js';

/** The two periods a trend compares, in days. Four whole weeks, so weekends weigh the same in both. */
export const TREND_DAYS = 28;
/** An app is a riser or a faller only when one of its periods has this many opens. The page says the number
 *  in words (locales, appcat `stats.trend.reading`), so the two change together. */
export const TREND_FLOOR = 20;
const TREND_LIST = 5;
/** The most named sources an app carries, and the whole. */
const APP_LABELS = 10;
const WHOLE_LABELS = 50;

export interface Trend { last28: number; prev28: number }
export interface TrendRow extends Trend { app: string; filename: string; name: string }
export interface Trends {
  days: number;
  /** Opens of every app together, the new ones too. */
  whole: Trend;
  risers: TrendRow[];
  fallers: TrendRow[];
}

/** `trend` is null for an app that was not published through both periods. */
export function trendsOf(rows: Array<{ app: string; filename: string; name: string; trend: Trend | null; whole: Trend }>): Trends {
  const compared = rows
    .filter((r): r is typeof r & { trend: Trend } => !!r.trend && Math.max(r.trend.last28, r.trend.prev28) >= TREND_FLOOR)
    .map((r) => ({ app: r.app, filename: r.filename, name: r.name, ...r.trend, by: r.trend.last28 - r.trend.prev28 }));
  const list = (picked: typeof compared): TrendRow[] => picked.slice(0, TREND_LIST).map(({ by: _by, ...r }) => r);
  return {
    days: TREND_DAYS,
    whole: rows.reduce((a, r) => ({ last28: a.last28 + r.whole.last28, prev28: a.prev28 + r.whole.prev28 }), { last28: 0, prev28: 0 }),
    risers: list(compared.filter((r) => r.by > 0).sort((a, b) => b.by - a.by)),
    fallers: list(compared.filter((r) => r.by < 0).sort((a, b) => a.by - b.by)),
  };
}

export interface AppSearch {
  /** `on`: a search engine may show the app. Every other state says why it may not (services/app/seo.ts). */
  state: AppSeoState;
  /** With `on`: what keeps the node from pointing search engines at it. Empty when nothing does. */
  missing: Array<'description' | 'words'>;
}

export function searchOf(app: AppSummaryRecord, config: AimeatConfig): AppSearch {
  const state = appSeoState(app, config);
  const missing: AppSearch['missing'] = [];
  if (state === 'on') {
    if (!appOwnDescription(app)) missing.push('description');
    if (appOwnWords(app) < APP_OWN_WORDS_MIN) missing.push('words');
  }
  return { state, missing };
}

export interface SearchCounts extends Record<AppSeoState, number> {
  /** Of the apps that are on, how many the node leaves out of the sitemap because their page says too little. */
  too_little_text: number;
  /** False when the operator keeps the whole node out of search engines. */
  node_on: boolean;
}

export function searchCounts(all: AppSearch[], config: AimeatConfig): SearchCounts {
  const out: SearchCounts = { on: 0, off: 0, pending: 0, blocked: 0, hidden: 0, gated: 0, too_little_text: 0, node_on: config.seoIndexing !== 'off' };
  for (const s of all) {
    out[s.state] += 1;
    if (s.missing.length) out.too_little_text += 1;
  }
  return out;
}

export interface AppSourcesView {
  /** People by where they came from, inside the window. `internal`: from another page of this AIMEAT. */
  channels: Record<VisitChannel, number>;
  /** The named sources and campaigns, the most people first. */
  named: AppSourceLabel[];
}

export interface SourcesWhole extends AppSourcesView {
  /** Whether sources are being counted now: the owner's setting and the operator's, both. */
  counting: boolean;
  /** The first day they were counted on. Days before it are not zero, they are unknown. */
  since: string | null;
}

/** One app's part of the answer. Null when nobody was counted. */
export const appSourcesView = (sources: AppSources, filename: string): AppSourcesView | null => {
  const held = sources.apps.get(filename);
  return held ? { channels: held.channels, named: held.labels.slice(0, APP_LABELS) } : null;
};

export function sourcesOf(sources: AppSources, filenames: ReadonlySet<string>, counting: boolean): SourcesWhole {
  const channels = Object.fromEntries(VISIT_CHANNELS.map((c) => [c, 0])) as Record<VisitChannel, number>;
  const named = new Map<string, AppSourceLabel>();
  for (const [filename, held] of sources.apps) {
    if (!filenames.has(filename)) continue;
    for (const c of VISIT_CHANNELS) channels[c] += held.channels[c];
    for (const l of held.labels) {
      const key = `${l.source}|${l.campaign}`;
      const sum = named.get(key) ?? { source: l.source, campaign: l.campaign, people: 0, days: {} };
      sum.people += l.people;
      for (const [day, n] of Object.entries(l.days)) sum.days[day] = (sum.days[day] ?? 0) + n;
      named.set(key, sum);
    }
  }
  return {
    counting, since: sources.since, channels,
    named: [...named.values()].sort((a, b) => b.people - a.people || a.source.localeCompare(b.source)).slice(0, WHOLE_LABELS),
  };
}
