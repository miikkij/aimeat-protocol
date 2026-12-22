/**
 * @file src/services/signals/page-views.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Counts a fetch of something published here into the owner's own signal stream —
 *   the door that sees what the other two cannot: an AI reading the page.
 *
 *   WHY THIS EXISTS BESIDE THE TRACKING IMAGE. GPTBot, ClaudeBot, PerplexityBot and the rest run no
 *   JavaScript and load no images, so a browser-side counter records almost none of the fetches a
 *   customer is buying an AI-visibility report for. The only place those requests are visible is
 *   where the bytes leave the node, which is here.
 *
 *   OPT-IN BY EXISTENCE, so nothing is measured behind anybody's back and no new setting was
 *   invented for it: the page is counted when a stream named after it already exists, and the owner
 *   creates that stream through the ordinary signals door. `cadence.html` is counted into
 *   `page-cadence-html`. No stream, no counting, no storage written.
 *
 *   IT COSTS NO DATABASE READ FOR THE PAGES NOBODY MEASURES. Serving an app is a hot path, and a
 *   key lookup per request to discover that an owner never opted in would be a tax on every app on
 *   the node. A short negative cache answers that question in memory. The window is deliberately
 *   short: turning measurement ON should take effect within a minute, and the cost of being one
 *   minute late is nothing.
 *
 *   NEVER BLOCKS AND NEVER THROWS. It is called after the response is on its way and a failure is
 *   logged, because a counter must not be able to cost anyone their page.
 *
 * @structure pageStreamId · countPageView · resetPageViewCache (tests)
 * @usage countPageView(storage, { ownerGhii: app.ownerGaii, name: filename, userAgent: … });
 * @version-history
 *   v1.2.0 — 2026-12-22 — Passes on that the visitor asked not to be followed, so such a view counts in
 *     the total only (security review portion 37, C9).
 *   v1.1.0 — 2026-09-18 — Carries the place the route read from the proxy's headers through to the
 *     hit, so a page whose owner chose a precision can say where its readers are.
 *   v1.0.0 — 2026-08-24 — Initial, with the signals collector.
 *   v1.0.1 — 2026-08-24 — SECURITY (CodeQL js/polynomial-redos): the edge-dash trim in pageStreamId
 *     used `/^-+|-+$/g`, which backtracks quadratically on a long adversarial page name. Replaced
 *     with a single-character trim, safe because the run-collapse before it leaves one dash at most.
 */
import type { Storage } from '../../storage/interface.js';
import type { SignalGeoInput } from '../../models/signal-schemas.js';
import { getStream, recordHit, streamsRevision } from './signal-service.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

/**
 * The stream a published thing is counted into: `page-` plus its name reduced to the slug
 * alphabet a stream id allows. `cadence.html` → `page-cadence-html`.
 *
 * A convention rather than a stored mapping, so the owner can create the stream before the page
 * exists (a campaign is usually set up that way) and nothing has to be linked up afterwards.
 */
export function pageStreamId(name: string): string {
  // The run-collapse leaves at most ONE dash at each edge, so a single-character trim finishes the
  // job. Written without a `+` before an anchor on purpose: `/-+$/` backtracks quadratically on a
  // long adversarial run, and `name` is a stranger-supplied page name.
  const slug = name.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .replace(/-$/, '')
    .slice(0, 55);
  return `page-${slug || 'unnamed'}`;
}

/** How long a "this page is not measured" answer is trusted. Short on purpose: see the header. */
const NEGATIVE_TTL_MS = 60_000;
/** Bound on the cache, so a node serving many apps cannot grow it without limit. */
const MAX_CACHE = 5_000;

interface Miss { until: number; revision: number }
const notMeasured = new Map<string, Miss>();

/** Test seam: the cache is process-local and would otherwise leak between cases. */
export function resetPageViewCache(): void {
  notMeasured.clear();
}

/**
 * Count one fetch of a published page. Fire and forget: callers do not await this.
 *
 * `ref` is what was fetched, which lets one stream cover a family of pages (every page of a
 * campaign) while still saying which of them was read.
 */
export function countPageView(storage: Storage, args: {
  /** The publisher, as stored on the record. An agent GAII resolves to its owner. */
  ownerGaii: string;
  /** The file or page name, as served. */
  name: string;
  userAgent?: string | null;
  /** Overrides the derived stream id when the caller knows the stream by name. */
  streamId?: string;
  ref?: string | null;
  /** Where the request came from, as the route read it from the proxy's headers. Kept only at the
   *  precision the stream's owner chose, and only for people. */
  geo?: SignalGeoInput | null;
  /** The visitor asked not to be followed (utils/visit-signals.ts, optedOut): the total only. */
  optedOut?: boolean;
}): void {
  const ownerGhii = ownerGhiiOf(args.ownerGaii);
  const streamId = args.streamId ?? pageStreamId(args.name);
  const cacheKey = `${ownerGhii}|${streamId}`;

  // A cached miss is trusted only while no stream anywhere has changed. Creating the stream is how
  // an owner turns measurement on, and it has to take effect on the next request rather than when
  // a timer happens to expire.
  const miss = notMeasured.get(cacheKey);
  if (miss && miss.until > Date.now() && miss.revision === streamsRevision()) return;

  void (async () => {
    try {
      const stream = await getStream(storage, ownerGhii, streamId);
      if (!stream || !stream.enabled) {
        if (notMeasured.size >= MAX_CACHE) notMeasured.clear();
        notMeasured.set(cacheKey, { until: Date.now() + NEGATIVE_TTL_MS, revision: streamsRevision() });
        return;
      }
      notMeasured.delete(cacheKey);
      await recordHit(storage, {
        ownerGhii, streamId, event: 'view', channel: 'page',
        ref: args.ref ?? args.name, userAgent: args.userAgent, geo: args.geo, optedOut: args.optedOut,
      });
    } catch (e) {
      logger.warn('signals: a page view could not be counted', { streamId, error: String(e) });
    }
  })();
}
