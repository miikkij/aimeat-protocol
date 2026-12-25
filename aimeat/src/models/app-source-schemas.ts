/**
 * @file src/models/app-source-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record that says where the people of each app came from: one per owner per
 *   calendar month, beside the month record of visibility-schemas.ts and counted from the same
 *   requests, so the owner's own switch and the visitor's opt-out hold for both.
 *
 *   WHY IT IS A RECORD OF ITS OWN. The month record keeps at most 50 targets a day, which is right
 *   for a report of the whole account and too few for an account with hundreds of apps. Here an app's
 *   name is written once a month and a day is a small object under it.
 *
 *   WHAT A LABEL IS. `<source>|<campaign>`: the source is an AI, a social network or a search engine
 *   from a closed table, or the `utm_source` the link's author wrote; the campaign is the link's
 *   `utm_campaign`. Both are names a publisher puts on a link, the same for everybody who opens it.
 *   A value that could name one person (an address, a long number, an identifier) is kept as `other`
 *   (services/visibility/app-sources.ts, cleanLabel). No other part of the address is kept.
 * @structure caps · keys · AppSourceDay · AppSourcesEntry · AppSourcesMonthRecord · emptyAppSourcesMonth
 * @usage import { appSourcesMonthKey, type AppSourcesMonthRecord } from '../models/app-source-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: sources and campaigns per app, for the Statistics page of the App Catalog.
 */
import { VISIBILITY_MONTH_SPEC, type VisitChannel } from './visibility-schemas.js';

/** Apps kept per month. Past it a visit counts in `appsOther`. */
export const MAX_SOURCE_APPS_PER_MONTH = 500;
/** Labels kept per app and month. Past it a visit counts under OTHER_LABEL. */
export const MAX_LABELS_PER_APP = 40;
/** Labels kept in one month record, all apps together: it keeps the record under the value ceiling. */
export const MAX_LABELS_PER_MONTH = 600;
/** The longest source or campaign name. */
export const MAX_LABEL_PART = 60;
/** What a name that is not kept is counted under. */
export const OTHER_NAME = 'other';
export const OTHER_LABEL = `${OTHER_NAME}|`;

export const APP_SOURCES_BASE = 'signals.visibility.sources';
export const APP_SOURCES_PREFIX = `${APP_SOURCES_BASE}.`;
export const appSourcesMonthKey = (month: string): string => `${APP_SOURCES_PREFIX}${month}`;

/** People of one app on one day, by where they came from. Only channels with a count appear. */
export type AppSourceDay = Partial<Record<VisitChannel, number>>;

export interface AppSourcesEntry {
  /** Day of the month (`25`) → people by channel. */
  d: Record<string, AppSourceDay>;
  /** `source|campaign` → day of the month → people. */
  s?: Record<string, Record<string, number>>;
}

export interface AppSourcesMonthRecord {
  type: 'aimeat.visibility.sources';
  spec: string;
  /** `YYYY-MM`, UTC. */
  month: string;
  /** Keyed by the app's filename. */
  apps: Record<string, AppSourcesEntry>;
  /** People of apps that did not fit in `apps`. */
  appsOther: number;
  updatedAt: string;
}

export function emptyAppSourcesMonth(month: string, now: string): AppSourcesMonthRecord {
  return { type: 'aimeat.visibility.sources', spec: VISIBILITY_MONTH_SPEC, month, apps: {}, appsOther: 0, updatedAt: now };
}
