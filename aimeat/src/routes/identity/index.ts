/**
 * @file src/routes/identity/index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes of a person's persistent identifier and their home (federation phase 4):
 *   the identifier and its log (person-identity.ts) and a home move (person-move.ts), mounted as one.
 * @structure identityRouter(config, storage, peers)
 * @usage app.use(identityRouter(config, storage, peers));
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { personIdentityRouter } from './person-identity.js';
import { personMoveRouter } from './person-move.js';

export function identityRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
  const router = Router();
  router.use(personIdentityRouter(config, storage));
  router.use(personMoveRouter(config, storage, peers));
  return router;
}
