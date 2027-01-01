/**
 * @file src/middleware/ai-call-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account's AI call limit (services/account/limits.ts takeAiCallOnNode) as
 *   route middleware, for the AI routes whose service no MCP tool calls: POST /v1/ai/complete, POST
 *   /v1/openrouter/complete, POST /v1/llm/chat/completions and the decision key tests. Those
 *   services (completeForOwner, the chat proxy, testDecideKey) also serve schedules, workflow steps,
 *   the classifier and the refinery, so the count sits on the route rather than in the service.
 *
 *   It replaces the per-principal path limiter these routes had, so an owner and every agent and app
 *   acting for them draw on the one allowance the AI services and MCP tools count. Placed after
 *   requireAuth(); keyed on resolveIdentity(), never on a value from the request body.
 * @structure aiCallLimit(config)
 * @usage router.post('/v1/ai/complete', requireAuth(), aiCallLimit(config), handler)
 * @version-history
 *   v1.1.0 — 2026-11-04 — Counts with takeAiCallOnNode, in the node's storage, so every process draws
 *     on one count (codebase analysis 2026-11-03, HA stage 2).
 *   v1.0.2 — 2026-10-20 — The 401 asks isAnonymousPrincipal, so it refuses the minted anonymous token
 *     too (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.0.1 — 2026-10-07 — A request without real authentication gets 401 instead of passing uncounted (code scanning alert 1700).
 *   v1.0.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 */
import type { Request, Response, NextFunction } from 'express';
import type { AimeatConfig } from '../config.js';
import { resolveIdentity } from '../utils/gaii.js';
import { takeAiCallOnNode } from '../services/account/limits.js';
import { error } from './envelope.js';
import { deny401 } from '../auth/deny.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';

export function aiCallLimit(config: AimeatConfig) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Every mount sits after requireAuth(), which refuses both cases. A mount without it refuses here
    // rather than letting the call through uncounted.
    if (!req.auth || isAnonymousPrincipal(req.auth)) {
      deny401(req, res, 'Authentication required');
      return;
    }
    const turn = await takeAiCallOnNode(config, resolveIdentity(req.auth, config.nodeId));
    if (turn.ok) return next();
    res.setHeader('Retry-After', String(turn.retryAfterSec));
    res.status(429).json(error(config.nodeId, turn.code, turn.message, 429, { retry_after_sec: turn.retryAfterSec }));
  };
}
