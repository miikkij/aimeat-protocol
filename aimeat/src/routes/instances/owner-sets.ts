/**
 * @file src/routes/instances/owner-sets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The removal of a person's own set installs, and the clearing of their example rows
 *   (services/install/set-remove.ts; aimeat_package_instance_set calls the same). The list of what
 *   each made and how it stands is GET /v1/instances `sets` (manage.ts, services/install/set-view.ts),
 *   which aimeat_package_instances reads too.
 *
 *   NOT THE OPERATOR'S LIST. GET /v1/install-sets (install-sets.ts) lists every set applied on the
 *   node, for the operator. These two read and remove only the caller's own, found by the owner in
 *   the token and never by an id from the request alone.
 * @structure registerOwnerSetRoutes(router, config, storage)
 *   POST /v1/set-installs/:setId/clear-examples · DELETE /v1/set-installs/:setId
 * @version-history
 *   v1.1.0 — 2026-12-06 — GET /v1/set-installs is gone: it answered the list GET /v1/instances already
 *     carries as `sets`, from the same reader. Nothing but tests and a next-step link read it.
 *   v1.0.1 — 2026-12-06 — The caller comes from callerOf(): the account from its owner, the team
 *     gate's principal resolved (resolveIdentity), never req.auth.owner and the raw sub.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { removeSetInstall, clearSetExamples } from '../../services/install/set-remove.js';

export function registerOwnerSetRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // The list itself is GET /v1/instances `sets` (manage.ts), the one read of the caller's set installs.

    // POST /v1/set-installs/:setId/clear-examples: take away the example rows that are still examples,
    // and no other row (set-remove.ts clearSetExamples says why this asks packages:write and not memory:purge).
    router.post('/v1/set-installs/:setId/clear-examples', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const out = await clearSetExamples({ storage, config }, { owner: callerOf(req, config.nodeId, storage).owner }, req.params.setId as string);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        const { ok, ...answer } = out;
        void ok;
        res.json(success(config.nodeId, answer));
    });

    // DELETE /v1/set-installs/:setId: remove one. `?dry_run=true` answers what would go and what would
    // stay, and changes nothing. packages:write, the word DELETE /v1/instances/:id asks; an agent whose
    // removal deletes rows, a workspace or a place also answers for organism:write and memory:purge,
    // which the service asks (set-remove.ts).
    router.delete('/v1/set-installs/:setId', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
        const caller = callerOf(req, config.nodeId, storage);
        const dryRun = req.query.dry_run === 'true' || req.body?.dry_run === true;
        const out = await removeSetInstall({ storage, config },
            { owner: caller.owner, ownerGhii: caller.ownerGhii, sub: caller.principal, roles: [...caller.auth.roles], scopes: [...caller.scopes], federated: caller.auth.federated, ...(req.auth!.app ? { app: req.auth!.app } : {}) },
            req.params.setId as string, { dryRun });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
        const { ok, ...answer } = out;
        void ok;
        res.json(success(config.nodeId, answer, [{ description: 'Your set installs', method: 'GET', url: '/v1/instances' }]));
    });
}
