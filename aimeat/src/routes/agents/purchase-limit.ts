/**
 * @file src/routes/agents/purchase-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET and PUT /v1/agents/:name/purchase-limit: how much money one agent may spend on
 *   purchases in a day, per currency, and what it spent today. Who sets it and how much an agent may
 *   give another is services/agent/purchase-limit.ts, which the `purchase_limit` field of
 *   aimeat_operator_agent_configure runs too.
 *
 *   Reading it is open to every principal of the same owner that may buy: an agent can see its limit
 *   and what is left before it opens a checkout, which is how it avoids the refusal.
 * @structure registerPurchaseLimitRoutes(router, config, storage)
 * @usage registerPurchaseLimitRoutes(router, config, storage);
 * @version-history
 *   2026-12-25 — An agent that may spend and may hand out rights sets another agent's limit, up to its
 *     own; the rules moved to services/agent/purchase-limit.ts (security review, item E2.4).
 *   2026-12-23 — Shows the limits given to the agent that exists now, never a removed one's of the same
 *     name (security review portion 34, F-8d8224d48c).
 *   2026-12-16 — `:name` is read as Express 5 decoded it: `%25zz` answers 404, not 500 (security
 *     review portion 18, F-a55501d9b4).
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRoleOrScope, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { ACCOUNT_SECURITY_SCOPE, PERMISSIONS_ADD_SCOPE } from '../../utils/scope-coverage.js';
import { readAgentPurchaseLimit, setAgentPurchaseLimit } from '../../services/agent/purchase-limit.js';

export function registerPurchaseLimitRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // commerce:buy: the agent that buys holds it; an owner session passes on its role; an app grant
  // approved for something else does not read the owner's spending.
  router.get('/v1/agents/:name/purchase-limit', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    const r = await readAgentPurchaseLimit({ storage, config }, callerOf(req, config.nodeId, storage), req.params.name as string);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details)); return; }
    res.json(success(config.nodeId, r.view));
  });

  router.put('/v1/agents/:name/purchase-limit', requireAuth(), requireRoleOrScope('owner', PERMISSIONS_ADD_SCOPE, ACCOUNT_SECURITY_SCOPE), async (req, res) => {
    const r = await setAgentPurchaseLimit({ storage, config }, callerOf(req, config.nodeId, storage), req.params.name as string,
      (req.body ?? {}) as { currency?: unknown; per_day?: unknown });
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details)); return; }
    res.json(success(config.nodeId, r.view));
  });
}
