/**
 * @file src/routes/federation-peer/directory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The network's directory of capabilities, shown only while their nodes are connected
 *   (federation phase C.3; services/federation/network/directory.ts):
 *     POST /v1/federation/networks/:id/directory    'network-member': a member tells its hub its capabilities for the network
 *     GET  /v1/federation/networks/:id/directory    'network-member': the hub answers the directory a member's role sees
 *     GET  /v1/federation/network-directory         a person here: the directory of every network this node is in
 *   The member credential is a request signed with the key the member was admitted with, over {network}.
 * @structure registerDirectoryRoutes()
 * @usage registerDirectoryRoutes(router, config, storage, peers) from ../federation-peer.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.3).
 */
import type { Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireLocalSession } from '../../auth/middleware.js';
import { success } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { DIRECTORY_MAX, directoryFor, keepMemberDirectory, networkDirectory } from '../../services/federation/network/directory.js';

const DirectoryBody = z.object({
  network: z.string().min(2).max(48),
  capabilities: z.array(z.object({
    id: z.string().min(1).max(200), name: z.string().min(1).max(200), summary: z.string().max(500),
    visibility: z.string().min(3).max(44),
  }).strict()).max(DIRECTORY_MAX),
}).strict();

export function registerDirectoryRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const nodeRate = rateLimit(() => ({ max: 120, windowMs: 60_000 }));

  router.post('/v1/federation/networks/:id/directory', nodeRate, validateBody(DirectoryBody, config.nodeId),
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      const kept = await keepMemberDirectory(storage, network.id, member.nodeId, (req.body as z.infer<typeof DirectoryBody>).capabilities);
      res.json(success(config.nodeId, { network: network.id, kept }));
    });

  router.get('/v1/federation/networks/:id/directory', nodeRate,
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      res.json(success(config.nodeId, { network: network.id, entries: await directoryFor(storage, config, network, member) }));
    });

  // A person here or their agent, as GET /v1/capabilities asks no word: what the networks of this node
  // offer now. Each call asks the hubs, so it is held to a person's pace.
  const personRate = rateLimit(() => ({ max: 30, windowMs: 60_000 }));
  router.get('/v1/federation/network-directory', requireAuth(), requireLocalSession(), personRate, async (_req, res) => {
    res.json(success(config.nodeId, await networkDirectory({ storage, config })));
  });
}
