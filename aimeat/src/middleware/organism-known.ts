/**
 * @file src/middleware/organism-known.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One 404 for every route under /v1/organisms/:id when the caller may not know the
 *   organism: the id names a private organism the caller has no relation to, or it names nothing
 *   (services/organism/known-to.ts, Jouni, 2026-12-25). The routes behind it ask the membership, the role
 *   and the permission in some hundred and fifty places, each with its own refusal, and any of those
 *   told a stranger that the id was real.
 *
 *   IT ANSWERS BEFORE the route's permission and body checks, for a hidden and a missing id alike, so
 *   neither check tells them apart. A caller who knows the organism passes on and meets the route's
 *   own refusals: an owner's agent without a permission still reads which one it needs.
 *
 *   WHAT IT LEAVES TO THE ROUTE.
 *   - A caller who is not signed in, and the shared anonymous identity: the routes that need a session
 *     answer 401 for every id, and the reads open to anyone already answer a private organism as a
 *     missing one.
 *   - The words of ORGANISM_ROUTE_WORDS, which stand where an id stands (`/v1/organisms/import`).
 *   - The routes built for somebody outside the organism (OUTSIDER_ROUTES): a join by id, what a
 *     workspace publishes to everyone, and the workspace reads a grant opens to a non-member. Each of
 *     them answers a private organism and a missing one alike by its own rule.
 * @structure ORGANISM_ROUTE_WORDS · organismKnownGate(config, storage) → RequestHandler
 * @usage router.use('/v1/organisms/:id', organismKnownGate(config, storage));  // middleware/known-gates.ts
 * @version-history
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { error } from './envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { knownOrganism, ORGANISM_NOT_FOUND } from '../services/organism/known-to.js';

/** The fixed words that stand in the id's place in a route of the organisms API. */
export const ORGANISM_ROUTE_WORDS: ReadonlySet<string> = new Set(['tab', 'waiting', 'shapes', 'import', 'invitations']);

/** The paths under /v1/organisms/:id that a person outside the organism is meant to call. */
const OUTSIDER_ROUTES = /^\/(?:join|workspace\/(?:public\/[^/]+|share\/unlock|records|documents\/[^/]+\/[^/]+\/(?:frame|opened)))\/?$/;

export function organismKnownGate(config: AimeatConfig, storage: Storage): RequestHandler {
  return async (req, res, next) => {
    const id = String(req.params.id ?? '');
    if (!req.auth || isAnonymousPrincipal(req.auth) || ORGANISM_ROUTE_WORDS.has(id) || OUTSIDER_ROUTES.test(req.path)) { next(); return; }
    const known = await knownOrganism(storage, id, {
      principal: resolveIdentity(req.auth, config.nodeId), owner: req.auth.owner, auth: req.auth,
    });
    if (known) { next(); return; }
    res.status(404).json(error(config.nodeId, 'NOT_FOUND', ORGANISM_NOT_FOUND));
  };
}
