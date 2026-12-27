/**
 * @file src/routes/identity/person-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's persistent identifier over REST (federation phase 4, 4.1, plan
 *   doc-mxmp8be9l8tj; services/identity-record/person-log.ts):
 *     GET /v1/identity                          the caller's own identifier, home and log
 *     GET /v1/federation/person/{id}/log        node to node: the log of a person whose home is or was here
 *
 *   The log names only the person's address, their home node with its key, and when they made a move
 *   key; nothing of what the account holds. Another node asks for it at a sign-in through the home or
 *   on a forwarded call (services/identity-record/person-vouch.ts), so it answers without a session, as a
 *   node card does. The identifier is a hash nobody can guess, and a person whose home is elsewhere
 *   has no log here.
 * @structure personIdentityRouter(config, storage)
 * @usage app.use(personIdentityRouter(config, storage));
 * @version-history
 *   v1.1.0 — 2026-12-27 — The log of a closed account is answered as one this node does not keep
 *     (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { identityStatus } from '../../services/identity/person-status.js';
import { personOfId, storedHomeLog } from '../../services/identity-record/person-store.js';
import { ownerWithheld } from '../../storage/withheld.js';

export function personIdentityRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const nodeRate = rateLimit(() => ({ max: 600, windowMs: 60_000 }));

  router.get('/v1/identity', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    const out = await identityStatus({ storage, config }, caller);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.json(success(config.nodeId, out.status));
  });

  router.get('/v1/federation/person/:id/log', nodeRate, async (req, res) => {
    const id = String(req.params.id);
    const ghii = /^ap1-[A-Za-z0-9_-]{22}$/.test(id) ? await personOfId(storage, id) : null;
    const log = ghii && !ownerWithheld(ghii) ? await storedHomeLog(storage, ghii) : null;
    if (!log) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'This node keeps no log for that identifier.')); return; }
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, { log }));
  });

  return router;
}
