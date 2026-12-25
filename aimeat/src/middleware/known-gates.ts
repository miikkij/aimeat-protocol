/**
 * @file src/middleware/known-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two gates that answer a hidden thing as a missing one before any router runs, on the
 *   addresses they guard: a private organism the caller has no relation to (organism-known.ts), and an
 *   unlisted agent on a node with visibility.hide_unlisted_agents (agent-known.ts).
 *
 *   They stand before every router because several routers have a route under the same address.
 * @structure knownGates(config, storage) → Router
 * @usage app.use(knownGates(config, storage));   // server-bootstrap/routes-loader.ts, before the routers
 * @version-history
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { organismKnownGate } from './organism-known.js';
import { agentKnownGate } from './agent-known.js';

export function knownGates(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  router.use('/v1/organisms/:id', organismKnownGate(config, storage));
  router.use('/v1/agents/:name', agentKnownGate(config, storage));
  router.use(['/v1/a2a/:owner/:agent', '/v1/agui/:owner/:agent', '/v1/oasf/:owner/:agent'], agentKnownGate(config, storage));
  return router;
}
