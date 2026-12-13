/**
 * @file src/routes/federation-sync/member-act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three routes of a forwarded tool call (federation phase 3, plan doc-mxm3wlczgwvg):
 *   a person's AI connects to their home node only, and the home node sends a call for an organism,
 *   a workspace or an app on another node where the person has a member account there.
 *
 *   POST /v1/federation/forward (on the home node): a person of this node or their agent sends one
 *   tool call to another node: `{ node, tool, input }`. The connector MCP and the CLI dispatch call
 *   this when a forwarded tool names `node`; the node MCP calls the same service in process
 *   (services/federation/member-act/forward.ts). The answer is the other node's result, or its refusal
 *   with its status and code.
 *
 *   POST /v1/federation/act (on the node with the member account): the home node's signed call,
 *   credential kind 'member-act' (services/federation/member-act/act.ts). The answer carries the
 *   tool's result or refusal, the member account's organisms here, and the receipt this node signs.
 *
 *   POST /v1/federation/membership-notice (on the home node): a peer's signed list of the organisms
 *   one of this node's people is a member of there, credential kind 'membership-notice', only for a
 *   person who let that node sign them in (where a member account comes from). It changes that peer's
 *   entry on the person's membership map and nothing else.
 * @structure registerMemberActRoutes(router, config, storage, peers)
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import { requireAuth } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { heldScopes } from '../../auth/effective-scopes.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { logger } from '../../utils/logger.js';
import { NODE_ID_SCHEMA } from '../../tool-catalog/member-node.js';
import { actBodySchema } from '../../services/federation/member-act/wire.js';
import { runMemberAct } from '../../services/federation/member-act/act.js';
import { forwardToolCall } from '../../services/federation/member-act/forward.js';
import { recordMemberships, MAX_ORGANISMS_PER_NODE } from '../../services/federation/member-act/memberships.js';
import { hasNodeAuthConsent } from '../../services/federation/auth-consent.js';

const ForwardBody = z.object({
  node: NODE_ID_SCHEMA,
  tool: z.string().min(3).max(120),
  input: z.record(z.string(), z.unknown()).default({}),
}).strict();

const MembershipNoticeBody = z.object({
  ghii: z.string().min(3).max(320),
  organisms: z.array(z.object({ id: z.string().min(1).max(128), name: z.string().max(200), role: z.string().max(20) }).strict()).max(MAX_ORGANISMS_PER_NODE),
}).strict();

export function registerMemberActRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const nodeRate = rateLimit(() => ({ max: 600, windowMs: 60_000 }));

  router.post('/v1/federation/forward', requireAuth(), validateBody(ForwardBody, config.nodeId), async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    // A person of this node or their own agent. A visitor's home is another node, and an app or an
    // ecosystem app acts on this node only.
    if (caller.visitor || caller.anonymous || (caller.kind !== 'owner' && caller.kind !== 'agent')) {
      res.status(403).json(error(config.nodeId, 'NOT_FORWARDED', 'Only a person of this node, or their own agent, sends a call to another node from here.'));
      return;
    }
    const { node, tool, input } = req.body as z.infer<typeof ForwardBody>;
    const out = await forwardToolCall({ storage, config, peers }, {
      // The person in person holds every word a person may hold (auth/effective-scopes.ts heldScopes).
      principal: caller.principal, ownerGhii: caller.ownerGhii, scopes: heldScopes(req.auth!),
    }, { node, tool, input });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details !== undefined ? { ...(out.details as object), node: out.node } : { node: out.node }));
      return;
    }
    res.json(success(config.nodeId, { node: out.node, request_id: out.request_id, result: out.result }));
  });

  router.post('/v1/federation/act', nodeRate, validateBody(actBodySchema, config.nodeId), acceptCredential('member-act', { config, storage, peers }), async (req, res) => {
    const act = credentialOf(req, 'member-act');
    try {
      res.json(success(config.nodeId, await runMemberAct({ config, storage }, act)));
    } catch (err) {
      logger.warn('A forwarded call could not be run', { home: act.peer.nodeId, tool: act.body.tool, error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'ACT_FAILED', 'The call was received but could not be run here. Try again later.'));
    }
  });

  router.post('/v1/federation/membership-notice', nodeRate, validateBody(MembershipNoticeBody, config.nodeId), acceptCredential('membership-notice', { config, peers }), async (req, res) => {
    const notice = credentialOf(req, 'membership-notice');
    const person = await storage.getGHII(notice.ghii);
    if (!person) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `${notice.ghii} is not a person of ${config.nodeId}.`));
      return;
    }
    // A member account is made only at a sign-in the person let that node do, so a node the person
    // never let sign them in holds no member account of theirs and gets no entry on their map.
    if (!await hasNodeAuthConsent(storage, notice.ghii, notice.node)) {
      res.status(403).json(error(config.nodeId, 'CONSENT_REQUIRED', `${notice.ghii} has not let ${notice.node} sign them in, so ${notice.node} holds no member account of theirs.`));
      return;
    }
    await recordMemberships(storage, notice.ghii, notice.node, notice.organisms);
    res.json(success(config.nodeId, { taken: true, organisms: notice.organisms.length }));
  });
}
