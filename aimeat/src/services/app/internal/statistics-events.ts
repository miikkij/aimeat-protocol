/**
 * @file src/services/app/internal/statistics-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happened outside the apps on the days the statistics cover: the posts the owner
 *   published through the node's connected accounts, and the events the owner or the owner's AI wrote
 *   down (an advertisement, a talk, a newspaper story). The statistics show them beside the curves.
 *   They state a day and a message; nothing here says that an event caused a change.
 *
 *   THE POSTS ARE READ UNDER THEIR OWN PERMISSION. The statistics are opened by `signals:read`, and
 *   what somebody published is not that word's to give: a caller passes the holders it may read
 *   (connectionHoldersOf), or null, and then `posts` says it was not read.
 *
 *   SO ARE THE WRITTEN EVENTS. An app grant reads their record when it also holds memory:read, or when
 *   the record is public (ownerRecordReaderOf); `written` says when they were not read (Jouni, 2026-12-29).
 *
 *   THE WRITTEN EVENTS ARE ONE MEMORY RECORD of the owner, STATISTICS_EVENTS_KEY, which the page and
 *   the owner's AI write through the memory API. No route of its own: a list of a few hundred lines
 *   that is always read whole. The record is written by a client, so it is read as any client input:
 *   a line that is not an event is left out, and every text is cut.
 *
 *   WHICH APP A POST IS ABOUT is read from the links in its text: an app's own address, its name
 *   under the app origin, or its path. A shortened link names no app.
 * @structure STATISTICS_EVENTS_KEY · StatisticsEvent · parseWrittenEvents · appLinks · readStatisticsEvents
 * @usage const events = await readStatisticsEvents(storage, config, { ownerGhii, filenames, from, to, postHolders, readsAs, reader });
 * @version-history
 *   v1.1.0 — 2026-12-29 — `written`: whether the owner's written events were read, and an app held to a
 *     public record when it has no memory:read (security review portion 90, D-3).
 *   v1.0.1 — 2026-12-29 — The links of a text are found in one pass over it (security review portion 90, D-2).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { localAccountName } from '../../../utils/gaii.js';
import { decodeUriSegment } from '../../../utils/uri-decode.js';
import { listPublishHistory } from '../../connections/history.js';
import { presentMemory } from '../../classification/present-memory.js';
import type { ContentReader } from '../../classification/reader.js';
import { ownerScopeView, type OwnerRecordReader } from '../../owner-scope/scope-read.js';
import { appFilenameCandidates } from '../../app-record/app-ref.js';
import { servedDomain } from '../../app-domains-record/registry.js';
import { cleanLabel } from '../../visibility/app-sources.js';

/** The owner's own events: `{ "events": [{ id, day, where, message, url?, app?, campaign? }] }`. */
export const STATISTICS_EVENTS_KEY = 'apps.statistics.events';
/** The most events read from the record; the newest days are kept. */
export const STATISTICS_EVENTS_MAX = 500;
/** The most posts one read covers (listPublishHistory answers no more). */
const POST_LIMIT = 200;
/** The most app addresses looked up for one answer. */
const LABEL_LIMIT = 200;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 1000;
const MAX_NAME = 120;

export interface StatisticsEvent {
  id: string;
  /** `post`: published through a connected account. `written`: added by the owner or the owner's AI. */
  kind: 'post' | 'written';
  day: string;
  /** Where it was: the service and the account of a post, or what the writer called it. */
  where: string;
  /** What it said. Null for a post whose text the node did not keep. */
  message: string | null;
  url: string | null;
  /** Filenames of the owner's apps it was about. Empty: about the whole, or not known. */
  apps: string[];
  /** The campaign name its link carried, as the sources name it. */
  campaign: string | null;
  /** The last numbers the service gave of a post, when somebody asked for them. */
  reach: { impressions: number | null; likes: number | null; comments: number | null; shares: number | null } | null;
}

export interface StatisticsEvents {
  list: StatisticsEvent[];
  posts: {
    /**
     * Whether the owner's own posts were read. False: this caller may not read them, or the node has no
     * connected accounts. An agent's posts through its own accounts are in the list either way.
     */
    read: boolean;
    reason: 'permission' | 'connections_off' | null;
    /** True when older posts inside the window were left out. */
    cut: boolean;
  };
  /**
   * Whether the owner's written events were read. False: their record's visibility keeps them from this
   * caller. An app needs memory:read for a record that is not public, an agent memory:read-as-owner for
   * a private one.
   */
  written: { read: boolean; reason: 'permission' | null };
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const httpUrl = (v: unknown): string | null => {
  const parsed = typeof v === 'string' ? URL.parse(v.trim().slice(0, 2000)) : null;
  return parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : null;
};
/** A part with a stray % names no app, and is compared as it is. */
const decoded = (part: string): string => decodeUriSegment(part) ?? part;
const isDay = (v: string): boolean => DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
/** The owner's app a name stands for: the filename, or the name without its extension (app-ref.ts). */
const ownApp = (name: string, filenames: ReadonlySet<string>): string | undefined => appFilenameCandidates(name).find((f) => filenames.has(f));
/** The origin the apps are served under, without a port. Empty: this node has none. */
const appOrigin = (config: AimeatConfig): string => (config.appHost ?? '').split(':')[0].toLowerCase();

/**
 * The addresses in a text. One without a scheme is read as https. A word that is no address matches the second
 * part of the pattern and is passed as a whole, so it is not tried again from each of its letters.
 */
function linksIn(message: string): URL[] {
  const out: URL[] = [];
  for (const [, found] of message.matchAll(/((?:https?:\/\/)?[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?(?:[/?][^\s<>"'()[\]{}]*)?)|[a-z0-9][a-z0-9.-]*/gi)) {
    const url = found ? URL.parse(/^https?:/i.test(found) ? found : `https://${found}`) : null;
    if (url) out.push(url);
  }
  return out;
}

/** Which of the owner's apps each app address in these texts serves, by its label. */
async function appLabels(storage: Storage, config: AimeatConfig, owner: string, messages: readonly string[]): Promise<Map<string, string>> {
  const end = `.${appOrigin(config)}`;
  const labels = end.length === 1 ? [] : [...new Set(messages.flatMap(linksIn).map((url) => url.hostname.toLowerCase())
    .filter((host) => host.endsWith(end)).map((host) => host.slice(0, -end.length)))].slice(0, LABEL_LIMIT);
  const sites = await Promise.all(labels.map((label) => storage.getSubdomainSite(label)));
  return new Map(sites.filter((s) => s !== null).filter((s) => s.enabled && s.kind === 'app' && s.target.startsWith(`${owner}/`))
    .map((s) => [s.subdomain, s.target.slice(owner.length + 1)] as const));
}

/** The events of the owner's record. `app` may be a filename, a filename without `.html`, or `owner/file`. */
export function parseWrittenEvents(value: unknown, owner: string, filenames: ReadonlySet<string>): StatisticsEvent[] {
  const raw = (value as { events?: unknown } | null)?.events;
  if (!Array.isArray(raw)) return [];
  const out: StatisticsEvent[] = [];
  for (const [i, item] of raw.entries()) {
    const e = (item ?? {}) as Record<string, unknown>;
    const day = text(e.day, 10);
    const where = text(e.where, MAX_NAME);
    const message = text(e.message, MAX_TEXT);
    if (!isDay(day) || (!where && !message)) continue;
    const given = text(e.app, 200);
    const app = ownApp(given.startsWith(`${owner}/`) ? given.slice(owner.length + 1) : given, filenames);
    out.push({
      id: text(e.id, 64) || `line-${i}`, kind: 'written', day, where, message: message || null,
      url: httpUrl(e.url), apps: app ? [app] : [], campaign: cleanLabel(text(e.campaign, 200)) || null, reach: null,
    });
  }
  return out.sort((a, b) => b.day.localeCompare(a.day)).slice(0, STATISTICS_EVENTS_MAX);
}

/** The owner's apps a text links to, and the first campaign name on those links. */
export function appLinks(
  message: string, owner: string, filenames: ReadonlySet<string>, config: AimeatConfig, labels: ReadonlyMap<string, string>,
): { apps: string[]; campaign: string | null } {
  const apps = new Set<string>();
  let campaign: string | null = null;
  const apex = URL.parse(config.baseUrl)?.hostname ?? '';
  const appHost = appOrigin(config);
  for (const url of linksIn(message)) {
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean).map(decoded);
    let name: string | undefined;
    const served = servedDomain(host);
    if (served) name = served.owner === owner ? served.filename : undefined;
    else if (appHost && host.endsWith(`.${appHost}`)) name = labels.get(host.slice(0, -appHost.length - 1));
    else if (appHost && host === appHost && parts[0] === owner) name = parts[1];
    else if (host === apex && parts[0] === 'v1' && parts[1] === 'apps' && parts[2] === owner) name = parts[3];
    const app = ownApp(name ?? '', filenames);
    if (!app) continue;
    apps.add(app);
    campaign ??= cleanLabel(url.searchParams.get('utm_campaign')) || null;
  }
  return { apps: [...apps], campaign };
}

export async function readStatisticsEvents(storage: Storage, config: AimeatConfig, args: {
  ownerGhii: string;
  filenames: ReadonlySet<string>;
  from: string;
  to: string;
  /** Whose publishes the caller may read (connectionHoldersOf), or null when it may read none. */
  postHolders: readonly string[] | null;
  /** Who asks, and which of the owner's records they read (ownerRecordReaderOf). */
  readsAs: OwnerRecordReader;
  /** Who the answer goes to, for the classification of the owner's record. */
  reader: ContentReader;
}): Promise<StatisticsEvents> {
  const owner = localAccountName(args.ownerGhii);
  const inWindow = (e: StatisticsEvent): boolean => e.day >= args.from && e.day <= args.to;
  const record = await storage.getMemory(args.ownerGhii, STATISTICS_EVENTS_KEY);
  // The record's visibility decides first, as on a memory read; then the owner's classification of it.
  const { principal, all, publicOnly = false } = args.readsAs;
  const records = (record ? [record] : []).filter((r) => !publicOnly || r.visibility === 'public');
  const [shown] = ownerScopeView(records, principal, all);
  // Said without a look at the record for a caller held to public ones: a hidden record is not told from none.
  const writtenRead = shown !== undefined || (!record && !publicOnly);
  const written = parseWrittenEvents((shown && await presentMemory(args.reader, shown))?.value, owner, args.filenames);

  const on = config.connectionsEnabled !== false;
  const read = on && !!args.postHolders?.includes(args.ownerGhii);
  const posts: StatisticsEvent[] = [];
  let cut = false;
  if (on && args.postHolders?.length) {
    const history = await listPublishHistory(storage, args.postHolders, POST_LIMIT);
    cut = history.length === POST_LIMIT && history[history.length - 1].createdAt.slice(0, 10) > args.from;
    const out = history.filter((a) => !a.kind && (a.status === 'done' || (a.status === 'unconfirmed' && !!a.externalRef)));
    const labels = await appLabels(storage, config, owner, out.flatMap((a) => a.caption ?? []));
    for (const a of out) {
      const about = a.caption ? appLinks(a.caption, owner, args.filenames, config, labels) : { apps: [], campaign: null };
      posts.push({
        id: a.id, kind: 'post', day: a.createdAt.slice(0, 10), where: `${a.provider}: ${a.accountLabel}`,
        message: a.caption ? a.caption.slice(0, MAX_TEXT) : null, url: httpUrl(a.externalRef), ...about,
        reach: a.latest ? { impressions: a.latest.impressions, likes: a.latest.likes, comments: a.latest.comments, shares: a.latest.shares } : null,
      });
    }
  }
  return {
    list: [...posts, ...written].filter(inWindow).sort((a, b) => b.day.localeCompare(a.day) || a.where.localeCompare(b.where)),
    posts: { read, reason: read ? null : on ? 'permission' : 'connections_off', cut },
    written: { read: writtenRead, reason: writtenRead ? null : 'permission' },
  };
}
