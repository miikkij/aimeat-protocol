/**
 * @file src/routes/federation-peer/own-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own nodes in the networks this node runs as hub (federation phase C.1,
 *   decisions P10 and P14; services/federation-admin/own-nodes.ts):
 *     GET    /v1/federation/own-nodes                              the person's own nodes, and what each network allows
 *     POST   /v1/federation/networks/:id/own-nodes                 a one-time code for an own node, nobody approving it
 *     DELETE /v1/federation/networks/:id/own-nodes/:nodeId         withdraw one of the person's own nodes
 *     PUT    /v1/federation/networks/:id/own-nodes-rule            the operator: what this hub's own people may attach
 *   The person is the signed-in account (one of this node's or a member account of a person from
 *   another node), or their agent with tunnel:connect, the word a person's own node is anchored with
 *   (routes/personal.ts). A visitor's one-hour session has no account here and is refused.
 * @structure registerOwnNodeRoutes()
 * @usage registerOwnNodeRoutes(router, config, storage, peers) from ../federation-peer.ts
 * @version-history
 *   2026-12-24 — The list says whether home accounts may be connected here (home_account_access).
 *   2026-12-24 — GET /v1/federation/own-nodes lists the person's home computers too.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { Router, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireLocalSession, requireOperator, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { OwnNodesRuleInput } from '../../models/own-nodes-schemas.js';
import { listOwnNodes, ownNodeCode, removeOwnNode, setHubOwnNodesOp } from '../../services/federation-admin/own-nodes.js';
import { OWN_NODE_KINDS, type OwnNodesRule } from '../../services/federation/network/documents.js';
import type { NetworkDeps } from '../../services/federation-admin/network-operations.js';
import { listHomeComputers } from '../../services/home-link/ops.js';

const CodeBody = z.object({
  kind: z.enum(OWN_NODE_KINDS),
  label: z.string().max(200).optional(),
  ttl_hours: z.number().positive().max(72).optional(),
}).strict();
const RuleBody = z.object({ own_nodes: OwnNodesRuleInput.nullable() }).strict();

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };

export function registerOwnNodeRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps: NetworkDeps = { storage, config, peers };
  const answer = (res: Response, out: Out, status = 200): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.status(status).json(success(config.nodeId, data));
  };
  const person = [requireAuth(), requireLocalSession(), requireScope('tunnel:connect')];

  router.get('/v1/federation/own-nodes', ...person, async (req, res) => {
    const own = await listOwnNodes(deps, req.auth!.owner);
    const home = await listHomeComputers(deps, callerOf(req, config.nodeId, storage));
    answer(res, own.ok && home.ok ? { ...own, home_computers: home.data.computers, home_account_access: home.data.account_access } : own);
  });

  router.post('/v1/federation/networks/:id/own-nodes', ...person, validateBody(CodeBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof CodeBody>;
    res.set('Cache-Control', 'no-store');
    answer(res, await ownNodeCode(deps, req.auth!.owner, { network: String(req.params.id), kind: b.kind, label: b.label, ttlHours: b.ttl_hours }), 201);
  });

  router.delete('/v1/federation/networks/:id/own-nodes/:nodeId', ...person, async (req, res) => {
    answer(res, await removeOwnNode(deps, req.auth!.owner, { network: String(req.params.id), nodeId: String(req.params.nodeId) }));
  });

  router.put('/v1/federation/networks/:id/own-nodes-rule', requireAuth(), requireOperator(storage), validateBody(RuleBody, config.nodeId), async (req, res) => {
    answer(res, await setHubOwnNodesOp(deps, { network: String(req.params.id), rule: (req.body as z.infer<typeof RuleBody>).own_nodes as OwnNodesRule | null }));
  });
}
