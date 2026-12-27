/**
 * @file src/middleware/usage-watch-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds a request to the steps of the usage watch that hold now
 *   (services/usage-watch-record/steps-enforce.ts), before any route reads it:
 *   - a network block refuses a request without a valid sign-in from that network (403
 *     SOURCE_BLOCKED); a signed-in person from the same network passes, so nobody loses their own
 *     data to a block on a shared office or mobile network (E5). The sign-in itself stays open there,
 *     with its own rate limits: the pages, the token, the sign-in link and the recovery;
 *   - a slow step makes the request wait first;
 *   - a limited account (`suspend`) may read and export but not write: a writing request answers 403
 *     ACCOUNT_LIMITED, and says what stays open and how to ask for a review;
 *   Both lists of what stays open are in services/usage-watch-record/open-routes.ts.
 *   - a blocked act answers 403 ACTION_BLOCKED for that act alone.
 *   MCP calls are held in the tool wrapper instead (mcp/tool-usage-wrap.ts), where the tool is known.
 *
 *   Nothing here waits for storage: the steps are read from memory. With the watch off, or not in
 *   live mode, every check answers at once that nothing holds.
 * @structure usageWatchGuard(nodeId)
 * @usage app.use(optionalAuth(...)); app.use(usageWatchGuard(config.nodeId));
 * @version-history
 *   v1.1.0 — 2026-12-23 — A blocked network can still sign in (security review portion 49, F-321ad9ae7a).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 *   v1.0.2 — 2026-12-17 — The caller is named by resolveIdentity, so an owner session is its GHII, not the bare name.
 *   v1.0.1 — 2026-12-17 — The purpose surfaces /v2/mcp/<role> are held in the tool wrapper like /v1/mcp; paths are read as the router folds them.
 */
import type { Request, Response, NextFunction } from 'express';
import { error } from './envelope.js';
import { routePathKey } from './route-path-key.js';
import { resolveIdentity } from '../utils/gaii.js';
import { isSignInRoute } from '../services/usage-watch-record/open-routes.js';
import { accountHold, actionHold, holdMessage, isReadingRequest, slowFor, sourceBlock } from '../services/usage-watch-record/steps-enforce.js';

/** The MCP endpoints, the purpose surfaces /v2/mcp/<role> included: their calls are held per tool in the tool wrapper. */
const MCP_PATHS = ['/v1/mcp', '/mcp', '/v2/mcp'];

export function usageWatchGuard(nodeId: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip ?? req.socket?.remoteAddress ?? '';
    const auth = req.auth;
    const signedIn = !!auth && !auth.anonymous;
    const principal = signedIn ? resolveIdentity(auth, nodeId) : '';
    const account = signedIn && auth.owner ? (auth.owner.includes('@') ? auth.owner : `${auth.owner}@${nodeId}`) : '';

    if (!signedIn) {
      const block = sourceBlock(ip);
      if (block && !isSignInRoute(req.method, req.path)) {
        res.status(403).json(error(nodeId, 'SOURCE_BLOCKED', holdMessage(block)));
        return;
      }
    }
    const key = routePathKey(req.path);
    if (signedIn && !MCP_PATHS.some(p => key === p || key.startsWith(`${p}/`))) {
      if (!isReadingRequest(req.method, req.path, req.body)) {
        const hold = accountHold(account);
        if (hold) {
          res.status(403).json(error(nodeId, 'ACCOUNT_LIMITED', holdMessage(hold)));
          return;
        }
      }
      const act = actionHold(account, principal, `${req.method} ${req.path}`);
      if (act) {
        res.status(403).json(error(nodeId, 'ACTION_BLOCKED', holdMessage(act)));
        return;
      }
    }
    const wait = slowFor(ip, account);
    if (wait > 0) {
      const t = setTimeout(next, wait);
      t.unref?.();
      return;
    }
    next();
  };
}
