/**
 * @file src/routes/federation-peer/home-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own computer joined to an AIMEAT on the internet, over REST. Both ends are here,
 *   because every AIMEAT can be either.
 *
 *   At the AIMEAT that is joined:
 *   - GET  /v1/home-computers/approve: the page where the person allows a computer.
 *   - GET  /v1/home-computers: the person's home computers (the person, or an agent with tunnel:connect).
 *   - POST /v1/home-computers: allow the computer whose signed request `request` is (the person, signed in).
 *   - DELETE /v1/home-computers/:id: remove one.
 *   The computer itself connects at GET /v1/home-computers/socket, a WebSocket upgrade and no route
 *   (services/home-link/upgrade.ts).
 *
 *   At the home computer, for its operator:
 *   - GET, POST and DELETE /v1/home-link: which AIMEAT this one has joined, ask to join, leave.
 * @structure registerHomeComputerRoutes(router, config, storage, peers)
 * @usage registerHomeComputerRoutes(router, config, storage, peers);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireLocalSession, requireOperator, requireRole, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import type { PeerInfo } from '../../services/federation.js';
import { homeLinkStatus, leaveHomeLink, startHomeLink } from '../../services/home-link/join.js';
import { approveHomeComputer, listHomeComputers, removeHomeComputer } from '../../services/home-link/ops.js';
import { recordFederationJoin } from '../../services/operator/access-audit.js';
import { injectCspNonce } from '../../utils/csp-nonce.js';

const here = dirname(fileURLToPath(import.meta.url));

const ApproveBody = z.object({ request: z.string().min(1).max(2000) }).strict();
const JoinBody = z.object({ url: z.string().min(1).max(500), name: z.string().trim().min(1).max(80).optional() }).strict();

export function registerHomeComputerRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps = { config, storage, peers };
  const send = (res: Response, out: Awaited<ReturnType<typeof listHomeComputers>>): void => {
    if (out.ok) res.status(out.status ?? 200).json(success(config.nodeId, out.data));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };
  const me = (req: Request) => callerOf(req, config.nodeId, storage);

  router.get('/v1/home-computers/approve', (_req, res) => {
    const page = [join(here, '..', '..', '..', 'public', 'home-computer.html'), join(here, '..', '..', '..', '..', 'public', 'home-computer.html')].find(p => existsSync(p));
    if (!page) {
      res.status(404).type('text/plain').send('Approval page not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('text/html').send(injectCspNonce(readFileSync(page, 'utf-8'), res.locals.cspNonce as string | undefined));
  });

  router.get('/v1/home-computers', requireAuth(), requireLocalSession(), requireScope('tunnel:connect'), async (req, res) => {
    send(res, await listHomeComputers(deps, me(req)));
  });
  router.post('/v1/home-computers', requireAuth(), requireRole('owner'), rateLimit({ max: 20, windowMs: 60_000 }), validateBody(ApproveBody, config.nodeId), async (req, res) => {
    send(res, await approveHomeComputer(deps, me(req), (req.body as z.infer<typeof ApproveBody>).request));
  });
  router.delete('/v1/home-computers/:id', requireAuth(), requireLocalSession(), requireScope('tunnel:connect'), async (req, res) => {
    send(res, await removeHomeComputer(deps, me(req), String(req.params.id ?? '')));
  });

  router.get('/v1/home-link', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    send(res, await homeLinkStatus(deps));
  });
  router.post('/v1/home-link', requireAuth(), requireOperator(storage), rateLimit({ max: 20, windowMs: 60_000 }), validateBody(JoinBody, config.nodeId), async (req, res) => {
    const out = await startHomeLink(deps, req.body as z.infer<typeof JoinBody>);
    if (out.ok) {
      const link = out.data.link as { node_id: string; url: string; state: string };
      recordFederationJoin(me(req).principal, { target_node_id: link.node_id, target_url: link.url, tier: 'home', status: link.state });
    }
    res.setHeader('Cache-Control', 'no-store');
    send(res, out);
  });
  router.delete('/v1/home-link', requireAuth(), requireOperator(storage), async (_req, res) => {
    send(res, await leaveHomeLink(deps));
  });
}
