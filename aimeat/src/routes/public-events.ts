/**
 * @file public-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public, unauthenticated landing-feed transport. Two endpoints:
 *   GET /v1/public/activity-feed?category=apps|organisms|agents&limit= — initial
 *   load of recent public activity (cached + rate-limited, like public-stats.ts);
 *   GET /v1/public/events — a PUBLIC Server-Sent Events stream (no auth, no ticket)
 *   that pushes each public activity event live as a full JSON payload. Both serve
 *   ONLY events recorded by services/activity/public-activity.ts, which already enforces the
 *   public-only privacy contract. Modeled on routes/sse.ts (keepalive, flush,
 *   cleanup) but ticket-free and broadcasting the full payload (not a marker).
 * @structure publicEventsRouter(config, storage) -> Router
 * @usage app.use(publicEventsRouter(config, storage)); client: EventSource('/v1/public/events')
 * @version-history
 *   2026-12-27 — An event about a closed account is on neither endpoint (consumer accounts phase 5).
 *   2026-12-26 — GET /v1/public/activity-feed answers the events whose thing anyone may open now
 *     (services/public-activity/open-now.ts; security review portion 64, CB2).
 *   2026-12-22 — security review portion 32: one address holds at most PUBLIC_STREAMS_PER_ADDRESS of the
 *     places (F-62dce4d9f0); a client that left before the stream began takes none (F-b96fa86125); the
 *     activity feed keeps one answer per category in services/cache.ts, cut to the caller's limit, and
 *     a new event or an erasure drops it at once (F-6ac320e51a).
 *   v1.1.1 — 2026-11-21 — The cleanup listens on the response's close, so a drain also lowers the stream count.
 *   v1.1.0 — 2026-11-04 — A stop ends the stream at once (services/node-lifecycle.ts endOnDrain), so the
 *     server closes and the process exits 0 (codebase analysis 2026-11-03, HA stage 1).
 *   v1.0.0 — 2026-06-16 — Initial: public landing activity feed + SSE.
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit, ipRateKey } from '../middleware/rate-limit.js';
import { streamPlaces, streamClientLeft } from '../services/live/stream-places.js';
import { onPublicActivityEvent, offPublicActivityEvent } from '../services/event-bus.js';
import type { PublicActivityEvent } from '../services/event-bus.js';
import { cached, invalidateTag, TTL } from '../services/cache.js';
import { PUBLIC_ACTIVITY_CACHE_TAG } from '../services/activity/public-activity.js';
import { openPublicActivity, eventWithheld } from '../services/public-activity/open-now.js';
import type { PublicActivityCategory } from '../services/activity/public-activity.js';
import { logger } from '../utils/logger.js';
import { endOnDrain } from '../services/node/lifecycle.js';

const VALID_CATEGORIES = new Set<PublicActivityCategory>(['apps', 'organisms', 'agents']);
const MAX_SSE_CONNECTIONS = 200; // cap concurrent public streams
/** Of those, what one network address holds: an office or a hall behind one address, and never all of them. */
const PUBLIC_STREAMS_PER_ADDRESS = 50;
/** The longest list the feed answers, which is what is kept. */
const FEED_MAX = 200;

export function publicEventsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // The event also comes from the node's other processes, whose writes this one's cache does not see.
  onPublicActivityEvent(() => invalidateTag(PUBLIC_ACTIVITY_CACHE_TAG));
  const places = streamPlaces({ total: MAX_SSE_CONNECTIONS, perHolder: PUBLIC_STREAMS_PER_ADDRESS });

  // GET /v1/public/activity-feed — initial load for the landing feed.
  router.get('/v1/public/activity-feed', rateLimit({ windowMs: 60_000, max: 120 }), async (req, res) => {
    const rawCat = typeof req.query.category === 'string' ? req.query.category : '';
    const category = VALID_CATEGORIES.has(rawCat as PublicActivityCategory)
      ? (rawCat as PublicActivityCategory)
      : undefined;
    const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 50, 1), FEED_MAX);

    // One kept list per category (and one for all), whatever length is asked.
    let items: PublicActivityEvent[] = [];
    try {
      items = await cached(`public:activity-feed:${config.nodeId}:${category ?? 'all'}`, TTL.public,
        () => openPublicActivity(storage, config, { category, limit: FEED_MAX }), [PUBLIC_ACTIVITY_CACHE_TAG, 'domain:ghii']);
    } catch (err) { logger.warn('GET /v1/public/activity-feed: fall through to empty — frontend has an empty-state', { error: String(err) }); }

    res.json(success(config.nodeId, { items: items.slice(0, limit) }));
  });

  // GET /v1/public/events — public SSE stream of full activity events.
  router.get('/v1/public/events', rateLimit({ windowMs: 60_000, max: 60 }), (req, res) => {
    if (streamClientLeft(res)) return;
    const release = places.take(ipRateKey(req.ip));
    if (!release) {
      res.status(503).json(error(config.nodeId, 'TOO_MANY_STREAMS', 'Too many open activity streams; retry shortly'));
      return;
    }

    // Setting text/event-stream excludes this response from the compression
    // middleware (server.ts filters on that header), which would otherwise buffer it.
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // A stop ends this stream at once, so the server can close; the page reconnects by itself.
    endOnDrain(res);
    const flush = () => { (res as unknown as { flush?: () => void }).flush?.(); };

    // Initial comment so proxies open the stream immediately.
    res.write(':ok\n\n');
    flush();

    const keepalive = setInterval(() => {
      res.write(':keepalive\n\n');
      flush();
    }, 30_000);

    // Push each public event as a full JSON payload. Unlike the UI `change` stream,
    // there is no coalescing — every public event is distinct and individually useful.
    const handler = (evt: PublicActivityEvent): void => {
      if (eventWithheld(evt)) return;
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
      flush();
    };
    onPublicActivityEvent(handler);

    // The response's close: it fires when the client leaves and when a stop ends the stream, so the
    // open-stream count also falls on a drain. The request's close on Express 5 belongs to its body.
    res.on('close', () => {
      clearInterval(keepalive);
      offPublicActivityEvent(handler);
      release();
    });
  });

  return router;
}
