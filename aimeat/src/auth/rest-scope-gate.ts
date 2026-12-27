/**
 * @file src/auth/rest-scope-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scope gate for the REST routes that asked no scope until node 4.0.0 (Core 2026-11
 *   AUTHZ-01 and SEC-03; ruling decision-core-2026-11-avoimet-kysymykset-ja-agenttien-automaattinen-l,
 *   open question 21).
 *
 *   WHY A GATE OF ITS OWN AND NOT requireScope. A caller without the word gets 403 SCOPE_DENIED, the
 *   refusal requireScope sends. The name marks the routes that got their word in 4.0.0: the once-only
 *   steps below give the words named here to the callers that existed before, and
 *   test/unit/rest-scope-keep-working.test.ts reads that list from these calls. The gate also takes the
 *   options `orScope` and `unlessSelf`.
 *
 *   The grants that keep the existing callers working are services/scope/rest-scope-gates-migration.ts (the
 *   two words that did not exist before) and, on a node's first start as 4.0.x, services/rest-scope-
 *   keep-working-migration.ts (every word these gates check, to every principal that existed before).
 *
 *   WHO PASSES WITHOUT THE WORD, as with requireScope: the owner in person (an owner session that is
 *   neither an agent, an ecosystem app nor a visitor from another node). With `unlessSelf`, also an
 *   agent acting on its own record named by `:name` (auth/self-or-scope.ts isSelfAgentTarget), the
 *   rule the node already uses for an agent's own tags and capabilities.
 * @structure RestScopeGateOptions · requireRestScope(word, opts)
 * @usage
 *   router.post('/v1/agents/:name/tasks', requireAuth(), requireRestScope('task:write'), handler)
 *   router.put('/v1/agents/:name/offers', requireAuth(), requireRestScope('commerce:sell', { unlessSelf: config.nodeId }), handler)
 *   router.get('/v1/extensions/:name/instances', requireAuth(), requireRestScope('ext:invoke', { orScope: 'ext:write' }), handler)
 * @version-history
 *   2026-12-25 — The gate always refuses a caller without the word; the version question is gone.
 *   v1.0.2 — 2026-10-31 — Comment only: why the 401 reads the `anonymous` flag and not
 *     isAnonymousPrincipal() (secaudit 2026-10-31 inv-01, not a defect).
 *   v1.0.1 — 2026-10-13 — Header only: names the third grant step (services/app/rest-scope-keep-working-migration.ts).
 *   v1.0.0 — 2026-10-12 — Initial (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 */
import type { Request, Response, NextFunction } from 'express';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { isOwnerInPerson } from '../utils/gaii.js';
import { noteScopeUse } from '../services/scope/use.js';
import { logger } from '../utils/logger.js';
import { deny401, denyScope403 } from './deny.js';
import { isSelfAgentTarget } from './self-or-scope.js';

export interface RestScopeGateOptions {
  /** A second word that is also enough (requireAnyScope's rule): e.g. ext:invoke or ext:write. */
  orScope?: string;
  /** The node id. When set, an agent acting on its own record named by `:name` passes without the word. */
  unlessSelf?: string;
}

/**
 * requireScope(word) for a route that asked no scope before 4.0.0. Mounted after requireAuth(), or
 * after a router-level requireAuth.
 */
export function requireRestScope(word: string, opts: RestScopeGateOptions = {}) {
  const words = opts.orScope ? [word, opts.orScope] : [word];
  return (req: Request, res: Response, next: NextFunction) => {
    // The flag, not isAnonymousPrincipal(), on purpose: this is a scope gate, and the token
    // POST /v1/auth/anonymous mints is an agent holding ANONYMOUS_SCOPES, which the App Catalog's
    // cortex popup and the anonymous.* memory routes behind this gate are for
    // (test/e2e-purpose-visitors.ts). A route for signed-in members mounts refuseAnonymousPrincipal()
    // before this gate (routes/knowledge/sharing.ts).
    if (!req.auth || req.auth.anonymous) {
      deny401(req, res, 'Authentication required');
      return;
    }
    // The owner in person: the same bypass requireScope gives.
    if (isOwnerInPerson(req.auth)) {
      next();
      return;
    }
    if (opts.unlessSelf) {
      const name = typeof req.params.name === 'string' ? req.params.name : '';
      if (isSelfAgentTarget(req.auth, name, opts.unlessSelf)) { next(); return; }
    }
    const held = req.auth.scopes ?? [];
    const covered = words.find((w) => scopeIsCovered(held, w));
    if (covered) {
      // A `*` agent's admitted word feeds the narrowing its owner is offered, as in requireScope.
      // services/scope/use.ts decides at flush whether the principal is an agent holding `*`, and
      // ignores everything else, so the call needs no test of its own here.
      noteScopeUse(req.auth.sub, [covered]);
      next();
      return;
    }
    const route = `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    const wanted = words.length > 1 ? `one of "${words.join('", "')}"` : `"${word}"`;
    logger.warn(`[scope-denied] ${req.auth.sub} needs ${wanted}, has [${held.join(', ')}] on ${route}`);
    denyScope403(req, res, words, `Scope ${wanted} required. Agent scopes: [${held.join(', ')}]`, undefined, words.length > 1);
  };
}
