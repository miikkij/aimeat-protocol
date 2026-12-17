/**
 * @file src/middleware/usage-watch-recorder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the usage watch (services/usage-watch/watch.ts) of the answers no other record
 *   keeps: a 404 (a path or an id that does not exist: scanning and walking through ids) and a 429 (a
 *   caller over a rate limit). A 401 and a 403 already reach the watch through the refusal log, and a
 *   call through the usage stream, so they are not sent twice.
 *
 *   NOTHING IS KEPT HERE. The answer is handed to the watch when the response finishes, and the watch
 *   counts it in memory; while the watch is off it is dropped at once (I4). The route template and the
 *   path go, never the query string or the body (G3).
 * @structure usageWatchRecorder(nodeId)
 * @usage app.use(optionalAuth()); app.use(usageWatchRecorder(config.nodeId));   // before the rate limiters
 * @version-history
 *   v1.0.1 — 2026-12-17 — The caller is named by resolveIdentity, so an owner session is its GHII, not the bare name.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { Request, Response, NextFunction } from 'express';
import { watchResponse, watchTracking } from '../services/usage-watch/watch.js';
import { resolveIdentity } from '../utils/gaii.js';

const WATCHED: ReadonlySet<number> = new Set([404, 429]);

export function usageWatchRecorder(nodeId: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!watchTracking()) { next(); return; }
    res.on('finish', () => {
      if (!WATCHED.has(res.statusCode)) return;
      const route = (req.route as { path?: string } | undefined)?.path;
      const auth = req.auth;
      watchResponse({
        status: res.statusCode, method: req.method,
        route: `${req.baseUrl ?? ''}${typeof route === 'string' ? route : req.path}`,
        path: req.path, ip: req.ip ?? req.socket?.remoteAddress ?? '', ua: String(req.headers['user-agent'] ?? ''),
        ...(auth && !auth.anonymous ? { principal: resolveIdentity(auth, nodeId), roles: auth.roles, owner: auth.owner } : {}),
      });
    });
    next();
  };
}
