/**
 * @file ai-capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the caller can do with AI, and embeddings (System 2 plan, V5; docs/internal/
 *   llmproviderintegrations/07 sections 2 and 5, 12).
 *
 *     GET  /v1/ai/capabilities   per capability: on or off, the model and provider a call would use,
 *                                its price, and for one that is off the reason and the fix. For the
 *                                caller: an owner, an agent (its own key and lists count) or an app
 *                                (its grant and its meta count). `app_id` names the app a caller
 *                                acts for, as on every AI call.
 *     POST /v1/ai/embed          vectors for a list of texts (services/ai/embed.ts).
 *
 *   Both need `ai:use` (an owner session passes), as every AI route does (auth/ai-gate.ts).
 * @structure aiCapabilitiesRouter(config, storage)
 * @version-history
 *   2026-12-29 — The embed route's limit is read from ROUTE_WAIT_MS, which its callers wait for; the value is the same.
 *   v1.3.1 — 2026-11-04 — The payer is the request's caller's (`callerOf(req).payer`), the answer
 *     aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   v1.3.0 — 2026-10-08 — A failure that is not a provider's is 500 INTERNAL_ERROR (nodeFailureOf), not
 *     502 PROVIDER_ERROR (aiprov plan, A8).
 *   v1.2.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v1.1.0 — 2026-09-28 — POST /v1/ai/embed takes `role`, the AI role the call runs as (readCallRole).
 *   v1.0.0 — 2026-09-28 — Initial (V5 of the System 2 plan).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { success, error } from '../middleware/envelope.js';
import { retryAfterOf } from '../services/account/limits.js';
import { callerOf } from '../middleware/caller.js';
import { nodeFailureOf } from '../services/ai-record/errors.js';
import { aiCapabilitiesView } from '../services/ai/capabilities.js';
import { embedForOwner } from '../services/ai/embed.js';
import { ROUTE_WAIT_MS } from '../services/ai/turn-timeout.js';
import { readCallRole } from '../services/ai/call-guards.js';
import { aiCallerOf } from './ai-policy.js';

export function aiCapabilitiesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // A provider's refusal keeps the status the service gave it; anything else is the node's 500.
  const fail = (res: Response, e: unknown) => {
    const f = nodeFailureOf(e, 'AI capabilities route');
    const retryAfter = retryAfterOf(f);
    if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
    return res.status(f.status).json(error(config.nodeId, f.code, f.message, f.status, f.details));
  };

  // ── GET /v1/ai/capabilities ──
  router.get('/v1/ai/capabilities', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    const { payer, agent } = callerOf(req, config.nodeId, storage).payer;
    const appId =typeof req.query.app_id === 'string' && req.query.app_id ? req.query.app_id.slice(0, 200) : undefined;
    try {
      const view = await aiCapabilitiesView(storage, config, payer, {
        ...aiCallerOf(req, config.nodeId), ...(agent ? { agent } : {}), ...(appId ? { appId } : {}),
      });
      res.json(success(config.nodeId, view, [
        { description: 'The guide for building with these capabilities', method: 'GET', url: '/v1/skills/aimeat-ai-capabilities?scope=node' },
        { description: 'The models each capability can use', method: 'GET', url: '/v1/ai/models?allowed=true' },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/embed ── embedForOwner counts the account's AI call limit, which aimeat_ai_embed
  // shares; no path limiter here.
  router.post('/v1/ai/embed', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    req.setTimeout(ROUTE_WAIT_MS['/v1/ai/embed']);
    res.setTimeout(ROUTE_WAIT_MS['/v1/ai/embed']);
    const { payer, agent } = callerOf(req, config.nodeId, storage).payer;
    const { input, model, app_id, provider, fallback, role: roleField } = (req.body ?? {}) as {
      input?: unknown; model?: string; app_id?: string; provider?: string; fallback?: boolean; role?: unknown;
    };
    const texts = typeof input === 'string' ? [input] : input;
    try {
      // The AI role the call runs as (services/ai/roles.ts), 1 to 300 characters or absent.
      const role = readCallRole(roleField);
      const r = await embedForOwner(storage, config, payer, {
        input: texts as string[], appId: typeof app_id === 'string' ? app_id : undefined,
        ...(typeof model === 'string' && model ? { model } : {}),
        ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId),
        ...(typeof provider === 'string' && provider ? { provider } : {}),
        ...(typeof fallback === 'boolean' ? { fallback } : {}),
        ...(role ? { role } : {}),
      });
      res.json(success(config.nodeId, {
        embeddings: r.embeddings, model: r.model, dimensions: r.dimensions, route: r.route,
        usage: { prompt_tokens: r.usage.promptTokens, cost_usd: r.usage.costUsd, cost_exact: r.usage.costExact },
        budget: { daily_budget_usd: r.budget.dailyBudgetUsd, spent_today_usd: r.budget.spentTodayUsd, remaining_usd: r.budget.remainingUsd },
      }));
    } catch (e) { fail(res, e); }
  });

  return router;
}
