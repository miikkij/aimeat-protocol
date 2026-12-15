/**
 * @file src/routes/federation-peer/anchors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Anchors over REST (federation phase 5.5, decisions V12 to V14 of 2026-12-14). Each route
 *   calls services/federation/anchor/operations.ts, which the MCP tool aimeat_federation_network calls too.
 *
 *   The operator's routes (requireOperator):
 *     GET    /v1/federation/anchors                  the anchors this node trusts, the tier each network gets, the vouches it signed
 *     POST   /v1/federation/anchors                  trust the anchor at `url`
 *     DELETE /v1/federation/anchors/:nodeId          stop trusting an anchor
 *     POST   /v1/federation/anchors/sync             read the anchors' publications now
 *     POST   /v1/federation/anchor/vouches           as an anchor: vouch for a network (`network`, `hub_url`, `tier`) or an anchor (`anchor_url`)
 *     DELETE /v1/federation/anchor/vouches/:serial   as an anchor: take a vouch back
 *
 *   Anyone: GET /v1/federation/anchor, what this node publishes as an anchor (its live vouches and the
 *   serials it took back, each signed with its keys), which the nodes that trust it read.
 * @structure registerAnchorRoutes()
 * @usage registerAnchorRoutes(router, config, storage, peers) from ../federation-peer.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import type { Response, Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import {
  anchorPublication, anchorStatus, revokeVouch, syncAnchors, trustAnchor, untrustAnchor, vouchForAnchor, vouchForNetwork, type AnchorDeps,
} from '../../services/federation/anchor/operations.js';

const TrustBody = z.object({ url: z.string().min(1).max(500) }).strict();
const VouchBody = z.object({
  network: z.string().min(2).max(48).optional(),
  hub_url: z.string().min(1).max(500).optional(),
  anchor_url: z.string().min(1).max(500).optional(),
  tier: z.enum(['member', 'visiting', 'contact']).optional(),
  days: z.number().int().min(1).max(730).optional(),
}).strict();

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };

export function registerAnchorRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps: AnchorDeps = { storage, config, peers };
  const answer = (res: Response, out: Out, status = 200): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.status(status).json(success(config.nodeId, data));
  };
  const publicRate = rateLimit(() => ({ max: 120, windowMs: 60_000 }));

  router.get('/v1/federation/anchors', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.json(success(config.nodeId, await anchorStatus(deps)));
  });
  router.post('/v1/federation/anchors', requireAuth(), requireOperator(storage), validateBody(TrustBody, config.nodeId), async (req, res) => {
    answer(res, await trustAnchor(deps, (req.body as z.infer<typeof TrustBody>).url), 201);
  });
  router.delete('/v1/federation/anchors/:nodeId', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await untrustAnchor(deps, String(req.params.nodeId).slice(0, 200)));
  });
  router.post('/v1/federation/anchors/sync', requireAuth(), requireOperator(storage), async (_req, res) => {
    const out = await syncAnchors(deps, { force: true });
    res.json(success(config.nodeId, { ...out, status: await anchorStatus(deps) }));
  });
  router.post('/v1/federation/anchor/vouches', requireAuth(), requireOperator(storage), validateBody(VouchBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof VouchBody>;
    if (b.anchor_url && (b.network || b.hub_url || b.tier)) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'A vouch is for a network (network, hub_url, tier) or for an anchor (anchor_url), not both.'));
      return;
    }
    if (b.anchor_url) { answer(res, await vouchForAnchor(deps, { anchorUrl: b.anchor_url, days: b.days }), 201); return; }
    if (!b.network || !b.hub_url || !b.tier) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'A vouch for a network names network, hub_url and tier.'));
      return;
    }
    answer(res, await vouchForNetwork(deps, { network: b.network, hubUrl: b.hub_url, tier: b.tier, days: b.days }), 201);
  });
  router.delete('/v1/federation/anchor/vouches/:serial', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await revokeVouch(deps, String(req.params.serial).slice(0, 80)));
  });

  // Anyone: what this node signed as an anchor. Signed documents only; nothing about a person.
  router.get('/v1/federation/anchor', publicRate, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, await anchorPublication(deps)));
  });
}
