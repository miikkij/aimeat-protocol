/**
 * @file src/auth/app-or-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate of a door an app session may also pass with one word of its own, while
 *   every other caller meets the door's usual gates. POST /v1/organisms/:id/join and /leave use it
 *   with organism:join: an app grant's session holding that word goes on to the handler, which asks
 *   services/organism/operations/app-join.ts what the app may do there; anybody else meets the agent role and the
 *   door's scope exactly as before.
 * @structure appOrAgent(appScope, ...agentGates)
 * @usage router.post('/v1/organisms/:id/join', requireAuth(), appOrAgent(APP_JOIN_SCOPE, requireRole('agent'), requireScope('social:write')), …)
 * @version-history
 *   v1.0.0 — 2026-11-29 — Initial (wish-sovellus-liitt-k-ytt-j-ns-omistajansa-ryhm-n).
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { denyScope403 } from './deny.js';
import { appSessionRef } from '../services/organism/operations/app-join.js';

/**
 * An app grant's session needs `appScope` and nothing of `agentGates`; every other caller meets
 * `agentGates` in order, as the door had them.
 */
export function appOrAgent(appScope: string, ...agentGates: RequestHandler[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (appSessionRef(req.auth)) {
      if (!scopeIsCovered(req.auth!.scopes ?? [], appScope)) {
        denyScope403(req, res, [appScope], `An app does this only with the permission ${appScope}, which the person approves when they sign in to it.`);
        return;
      }
      next();
      return;
    }
    let i = 0;
    const step = (err?: unknown): void => {
      if (err) { next(err); return; }
      const gate = agentGates[i++];
      if (!gate) { next(); return; }
      void Promise.resolve(gate(req, res, step)).catch(next);
    };
    step();
  };
}
