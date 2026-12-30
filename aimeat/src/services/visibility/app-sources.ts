/**
 * @file src/services/visibility/app-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the people of each app came from: how one visit becomes a channel and a
 *   `source|campaign` label, how a day's counts are added into the month record
 *   (models/app-source-schemas.ts), and how the records are read back for a window of days.
 *
 *   The counting, the buffer, the merge on the record's version and the erasure hold are the visit
 *   counter's (visibility-counter.ts). This file holds what is particular to the sources: what may be
 *   kept as a name, and the caps.
 *
 *   A LABEL IS WRITTEN BY WHOEVER WROTE THE LINK, so it is a stranger's text: it is cut to letters,
 *   digits and three signs, a value that could name one person becomes `other`, and the caps keep a
 *   made-up link from filling the record.
 * @structure cleanLabel · labelOf · AppSourcesDelta · countSource · mergeSources · readAppSources
 * @usage const sources = await readAppSources(storage, ownerGhii, '2026-11-26', '2026-12-25');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: sources and campaigns per app.
 */
import type { Storage } from '../../storage/interface.js';
import {
  APP_SOURCES_PREFIX, MAX_LABELS_PER_APP, MAX_LABELS_PER_MONTH, MAX_LABEL_PART, MAX_SOURCE_APPS_PER_MONTH,
  OTHER_LABEL, OTHER_NAME, appSourcesMonthKey, type AppSourceDay, type AppSourcesMonthRecord,
} from '../../models/app-source-schemas.js';
import { VISIT_CHANNELS, type VisitChannel } from '../../models/visibility-schemas.js';
import { monthOf } from '../../models/signal-schemas.js';
import { trimOf } from '../../utils/trim-end.js';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
/** A long number, a long hexadecimal run or a UUID: a value made for one person, not for a campaign. */
const IDENTIFIER = /\d{8,}|[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/;

/** A source or campaign name that may be kept. Empty when nothing was given, `other` when it may not be kept. */
export function cleanLabel(raw: string | null | undefined): string {
  const text = (raw ?? '').trim().toLowerCase();
  if (!text) return '';
  if (text.includes('@') || text.includes('%40') || IDENTIFIER.test(text) || text.length > MAX_LABEL_PART) return OTHER_NAME;
  const clean = trimOf(text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/g, '-'), '-');
  return !clean || FORBIDDEN.has(clean) || IDENTIFIER.test(clean) ? OTHER_NAME : clean;
}

/** `source|campaign`, or null when the visit has neither. */
export function labelOf(source: string | null, campaign: string | null | undefined): string | null {
  const s = cleanLabel(source);
  const c = cleanLabel(campaign);
  return s || c ? `${s}|${c}` : null;
}

/** One owner's counts of one day, waiting in memory: filename → people by channel and by label. */
export type AppSourcesDelta = Map<string, { channels: AppSourceDay; labels: Record<string, number> }>;

/** Add one visit into a waiting day. `app` is a cleaned filename. */
export function countSource(delta: AppSourcesDelta, app: string, channel: VisitChannel, label: string | null): void {
  let held = delta.get(app);
  if (!held) { held = { channels: {}, labels: {} }; delta.set(app, held); }
  held.channels[channel] = (held.channels[channel] ?? 0) + 1;
  if (!label) return;
  // The waiting counts keep the per-app cap too, so a burst of made-up links costs no memory.
  const key = Object.hasOwn(held.labels, label) || Object.keys(held.labels).length < MAX_LABELS_PER_APP ? label : OTHER_LABEL;
  held.labels[key] = (held.labels[key] ?? 0) + 1;
}

/** Add one waiting day into the month record. What a cap leaves out is counted under `other`. */
export function mergeSources(rec: AppSourcesMonthRecord, day: string, delta: AppSourcesDelta): void {
  const dd = day.slice(8, 10);
  rec.apps = rec.apps ?? {};
  let appCount = Object.keys(rec.apps).length;
  let labelCount = Object.values(rec.apps).reduce((n, a) => n + Object.keys(a.s ?? {}).length, 0);
  for (const [app, counts] of delta) {
    if (FORBIDDEN.has(app)) continue;
    if (!Object.hasOwn(rec.apps, app)) {
      if (appCount >= MAX_SOURCE_APPS_PER_MONTH) {
        rec.appsOther = (rec.appsOther ?? 0) + Object.values(counts.channels).reduce<number>((n, v) => n + (v ?? 0), 0);
        continue;
      }
      rec.apps[app] = { d: {} };
      appCount++;
    }
    const entry = rec.apps[app];
    const stored = (entry.d[dd] ??= {});
    for (const channel of VISIT_CHANNELS) {
      const n = counts.channels[channel];
      if (n) stored[channel] = (stored[channel] ?? 0) + n;
    }
    for (const [label, n] of Object.entries(counts.labels)) {
      const labels = (entry.s ??= {});
      let key = label;
      if (!Object.hasOwn(labels, key)) {
        if (Object.keys(labels).length >= MAX_LABELS_PER_APP || labelCount >= MAX_LABELS_PER_MONTH) key = OTHER_LABEL;
        if (!Object.hasOwn(labels, key)) { labels[key] = {}; labelCount++; }
      }
      labels[key][dd] = (labels[key][dd] ?? 0) + n;
    }
  }
}

export interface AppSourceLabel {
  source: string;
  campaign: string;
  people: number;
  /** `YYYY-MM-DD` → people, the days with a count only. */
  days: Record<string, number>;
}

export interface AppSources {
  /** The first day this account's sources were counted on, or null when nothing is counted yet. */
  since: string | null;
  /** Per filename: people by channel, and the named sources, the most people first. */
  apps: Map<string, { channels: Record<VisitChannel, number>; labels: AppSourceLabel[] }>;
}

const noChannels = (): Record<VisitChannel, number> =>
  Object.fromEntries(VISIT_CHANNELS.map((c) => [c, 0])) as Record<VisitChannel, number>;

/** What the month records hold for these days. The caller merges the waiting counts first (flushVisibility). */
export async function readAppSources(storage: Storage, ownerGhii: string, from: string, to: string): Promise<AppSources> {
  const keys = (await storage.listMemoryMeta(ownerGhii, { prefix: APP_SOURCES_PREFIX })).map((r) => r.key).sort();
  if (!keys.length) return { since: null, apps: new Map() };
  const inWindow = keys.filter((k) => k >= appSourcesMonthKey(monthOf(from)) && k <= appSourcesMonthKey(monthOf(to)));
  const wanted = [...new Set([keys[0], ...inWindow])];
  const records = (await Promise.all(wanted.map((k) => storage.getMemory(ownerGhii, k))))
    .map((r) => r?.value as unknown as AppSourcesMonthRecord | undefined)
    .filter((r): r is AppSourcesMonthRecord => !!r?.apps);

  let since: string | null = null;
  const apps: AppSources['apps'] = new Map();
  const labels = new Map<string, Map<string, AppSourceLabel>>();
  for (const rec of records) {
    for (const [app, entry] of Object.entries(rec.apps)) {
      for (const [dd, counts] of Object.entries(entry.d ?? {})) {
        const day = `${rec.month}-${dd}`;
        if (!since || day < since) since = day;
        if (day < from || day > to) continue;
        const held = apps.get(app) ?? { channels: noChannels(), labels: [] };
        for (const channel of VISIT_CHANNELS) held.channels[channel] += counts[channel] ?? 0;
        apps.set(app, held);
      }
      for (const [label, days] of Object.entries(entry.s ?? {})) {
        const [source = '', campaign = ''] = label.split('|');
        for (const [dd, n] of Object.entries(days)) {
          const day = `${rec.month}-${dd}`;
          if (day < from || day > to) continue;
          const byLabel = labels.get(app) ?? new Map<string, AppSourceLabel>();
          const row = byLabel.get(label) ?? { source, campaign, people: 0, days: {} };
          row.people += n;
          row.days[day] = (row.days[day] ?? 0) + n;
          byLabel.set(label, row);
          labels.set(app, byLabel);
        }
      }
    }
  }
  for (const [app, byLabel] of labels) {
    const held = apps.get(app);
    if (held) held.labels = [...byLabel.values()].sort((a, b) => b.people - a.people || a.source.localeCompare(b.source));
  }
  return { since, apps };
}
