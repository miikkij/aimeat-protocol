/**
 * @file src/routes/packages/distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT groups on a package repository, over REST: make, rename and delete a group, add
 *   and remove an AIMEAT, distribute a package to a group and stop it, and read a group with what each
 *   AIMEAT last pulled. The work is services/packages/distribution/distribution-groups.ts; the MCP tool
 *   aimeat_package_distribution calls the same functions.
 *
 *   WHO. A signed-in account of this node with `packages:write`, the word every package grant asks.
 *   A session from another node is refused: a group belongs to an account here. The group's owner
 *   changes it, an operator changes any group (services/operator/override.ts).
 * @structure packageDistributionRouter(config, storage, peers)
 *   GET/POST /v1/package-distribution/groups · GET/PATCH/DELETE /v1/package-distribution/groups/:id
 *   · POST /v1/package-distribution/groups/:id/members · DELETE /v1/package-distribution/groups/:id/members/:nodeId
 *   · PUT/DELETE /v1/package-distribution/groups/:id/packages/:groupId
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   v1.1.0 — 2026-12-04 — Moved under routes/packages/; the bodies are checked by schemas (models/schemas.ts).
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import { routeText } from '../../utils/uri-decode.js';
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody, DistributionGroupNameSchema, DistributionMemberSchema, DistributionPackageSchema } from '../../models/schemas.js';
import {
  listGroups, getGroup, createGroup, renameGroup, deleteGroup, addMember, removeMember, distributePackage, stopPackage,
  type DistributionCaller,
} from '../../services/packages/distribution/distribution-groups.js';

type Out = { ok: true; data: unknown } | { ok: false; status: number; code: string; message: string };

export function packageDistributionRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
  const router = Router();
  const guard = [requireAuth(), requireLocalSession(), requireScope('packages:write')];

  /** The caller as the service takes it, or null after answering 403 for a session from another node. */
  async function who(req: Request, res: Response): Promise<DistributionCaller | null> {
    const c = callerOf(req, config.nodeId, storage);
    if (c.visitor) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'An AIMEAT group belongs to an account of this node.'));
      return null;
    }
    return { owner: c.owner, isOperator: await c.operator() };
  }

  function answer(res: Response, out: Out, status = 200): void {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.status(status).json(success(config.nodeId, out.data));
  }

  const deps = () => ({
    storage, peers, timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, peerCap: config.packagePeerCap,
    repository: config.packageRepository, securityProfile: config.securityProfile,
  });

  router.get('/v1/package-distribution/groups', ...guard, async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await listGroups(storage, caller, {
      all: req.query.all === 'true',
      ...(typeof req.query.package === 'string' && req.query.package ? { package: req.query.package } : {}),
    }));
  });

  router.post('/v1/package-distribution/groups', ...guard, validateBody(DistributionGroupNameSchema, config.nodeId), async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await createGroup(storage, caller, { name: (req.body ?? {}).name }), 201);
  });

  router.get('/v1/package-distribution/groups/:id', ...guard, async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await getGroup(storage, caller, req.params.id as string));
  });

  router.patch('/v1/package-distribution/groups/:id', ...guard, validateBody(DistributionGroupNameSchema, config.nodeId), async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await renameGroup(storage, caller, req.params.id as string, { name: (req.body ?? {}).name }));
  });

  router.delete('/v1/package-distribution/groups/:id', ...guard, async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await deleteGroup(storage, caller, req.params.id as string));
  });

  router.post('/v1/package-distribution/groups/:id/members', ...guard, validateBody(DistributionMemberSchema, config.nodeId), async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    answer(res, await addMember(deps(), caller, req.params.id as string, { node_id: body.node_id, url: body.url, public_key: body.public_key }));
  });

  router.delete('/v1/package-distribution/groups/:id/members/:nodeId', ...guard, async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await removeMember(storage, caller, req.params.id as string, req.params.nodeId as string));
  });

  router.put('/v1/package-distribution/groups/:id/packages/:groupId', ...guard, validateBody(DistributionPackageSchema, config.nodeId), async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    answer(res, await distributePackage(storage, caller, req.params.id as string, {
      package_group_id: routeText(req.params.groupId), updates_until: body.updates_until, channel: body.channel,
    }));
  });

  router.delete('/v1/package-distribution/groups/:id/packages/:groupId', ...guard, async (req, res) => {
    const caller = await who(req, res);
    if (!caller) return;
    answer(res, await stopPackage(storage, caller, req.params.id as string, routeText(req.params.groupId)));
  });

  return router;
}
