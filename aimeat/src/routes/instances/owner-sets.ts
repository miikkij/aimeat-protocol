/**
 * @file src/routes/instances/owner-sets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own set installs: what each made (the shared places and workspaces a
 *   package brought), how it stands (example rows left, rows of their own), and its removal. The work
 *   is services/install/set-view.ts and set-remove.ts; aimeat_package_instances and
 *   aimeat_package_instance_set call the same two.
 *
 *   NOT THE OPERATOR'S LIST. GET /v1/install-sets (install-sets.ts) lists every set applied on the
 *   node, for the operator. These two read and remove only the caller's own, found by the owner in
 *   the token and never by an id from the request alone.
 * @structure registerOwnerSetRoutes(router, config, storage)
 *   GET /v1/set-installs · POST /v1/set-installs/:setId/clear-examples · DELETE /v1/set-installs/:setId
 * @version-history
 *   v1.0.1 — 2026-12-06 — The caller comes from callerOf(): the account from its owner, the team
 *     gate's principal resolved (resolveIdentity), never req.auth.owner and the raw sub.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { ownerSetInstalls } from '../../services/install/set-view.js';
import { removeSetInstall, clearSetExamples } from '../../services/install/set-remove.js';

export function registerOwnerSetRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // GET /v1/set-installs: the caller's own set installs as they stand now.
    router.get('/v1/set-installs', requireAuth(), requireRestScope('packages:read'), requireLocalSession(), async (req, res) => {
        const sets = await ownerSetInstalls({ storage, config }, callerOf(req, config.nodeId, storage).owner);
        res.json(success(config.nodeId, { sets, total: sets.length }));
    });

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
            { owner: caller.owner, ownerGhii: caller.ownerGhii, sub: caller.principal, roles: [...caller.auth.roles], scopes: [...caller.scopes], federated: caller.auth.federated },
            req.params.setId as string, { dryRun });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
        const { ok, ...answer } = out;
        void ok;
        res.json(success(config.nodeId, answer, [{ description: 'Your set installs', method: 'GET', url: '/v1/set-installs' }]));
    });
}
