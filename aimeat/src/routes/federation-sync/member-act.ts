/**
 * @file src/routes/federation-sync/member-act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four routes of a forwarded tool call (federation phase 3, plan doc-mxm3wlczgwvg):
 *   a person's AI connects to their home node only, and the home node sends a call for an organism,
 *   a workspace or an app on another node where the person has a member account there.
 *
 *   POST /v1/federation/forward (on the home node): a person of this node or their agent sends one
 *   tool call to another node: `{ node, tool, input }`. The connector MCP and the CLI dispatch call
 *   this when a forwarded tool names `node`, and without `node` when it names an `organism_id`: then
 *   this node picks the node as the node MCP does (nodeForCall), and answers `forwarded: false` when
 *   the call stays here, for the caller to run it here. The node MCP calls the same service in process
 *   (services/federation-acts/forward.ts). The answer is the other node's result, or its refusal
 *   with its status and code.
 *
 *   POST /v1/federation/act (on the node with the member account): the home node's signed call,
 *   credential kind 'member-act' (services/federation-acts/act.ts). The answer carries the
 *   tool's result or refusal, the member account's organisms here, and the receipt this node signs.
 *
 *   POST /v1/federation/act/receipt (on the node with the member account): the home node asks how a call it
 *   got no answer to ended, credential kind 'member-act-receipt' (member-act/act-ledger.ts receiptOf).
 *
 *   POST /v1/federation/membership-notice (on the home node): a peer's signed list of the organisms
 *   one of this node's people is a member of there, credential kind 'membership-notice', only for a
 *   person who let that node sign them in (where a member account comes from). It changes that peer's
 *   entry on the person's membership map and nothing else.
 * @structure registerMemberActRoutes(router, config, storage, peers)
 * @version-history
 *   2026-12-28 — A refusal whose message the other node wrote has details.refused_there (security review portion 87).
 *   2026-12-24 — POST /v1/federation/forward sends no call on that another server sent here.
 *   2026-12-24 — A membership notice about a connected home account makes this node ask how the permission stands (home-link/home-account.ts).
 *   v1.3.0 — 2026-12-23 — POST /v1/federation/act/receipt, and a request id that ran once answers 409 CALL_TAKEN
 *     (security review portion 46, F-e8f42fc428).
 *   v1.2.0 — 2026-12-16 — POST /v1/federation/forward answers `paced`, what the call paced on the other server
 *     from the person's hold (federation phase A.2), and `money`, what it was charged there (phase A.3).
 *   v1.1.1 — 2026-12-15 — A `node` that names this node runs the call here (forwarded: false), as the node
 *     MCP does; the connector and the CLI answered 400 SAME_NODE (coherence C5, the developer's decision).
 *     Only a call that names no node asks the membership map (change-prover, m16).
 *   v1.1.0 — 2026-12-15 — POST /v1/federation/forward takes a call without `node` and picks the node from the
 *     person's membership map, as the node MCP does; `forwarded` says whether it went. The CLI dispatch
 *     answered NOT_FOUND for an organism on the person's other node. aimeat_discover without `node`
 *     answers the person's other nodes' findings as `other_servers`, which the node MCP adds to its answer.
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
import { actBodySchema, receiptQuerySchema } from '../../services/federation/member-act/wire.js';
import { runMemberAct, takeForwardedCall } from '../../services/federation-acts/act.js';
import { receiptOf } from '../../services/federation/member-act/act-ledger.js';
import { forwardToolCall, nodeForCall } from '../../services/federation-acts/forward.js';
import { isForwardedTool } from '../../tool-catalog/member-node.js';
import { discoverOnMemberNodes } from '../../services/federation-acts/discover.js';
import { recordMemberships, MAX_ORGANISMS_PER_NODE } from '../../services/federation/member-act/memberships.js';
import { accountLinkAsks, refreshAccountLink } from '../../services/home-link/home-account.js';
import { hasNodeAuthConsent } from '../../services/federation/auth-consent.js';

const ForwardBody = z.object({
  node: NODE_ID_SCHEMA.optional(),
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
    // ecosystem app acts on this node only. A call that another server sent here (`relay`) goes no
    // further: what it may do and pay was decided for this node (Core FED-60).
    const sentHere = !!req.auth!.relay;
    const mayForward = !(sentHere || caller.visitor || caller.anonymous || (caller.kind !== 'owner' && caller.kind !== 'agent'));
    const { node: named, tool, input } = req.body as z.infer<typeof ForwardBody>;
    // No `node`: this node decides, as the node MCP does (nodeForCall: an organism this node does not
    // hold that the person's membership map places on another node). When the call stays here the
    // answer says so and nothing runs: the caller runs the tool here, so a caller that may not
    // forward is answered the same and keeps every right it has on this node.
    // A `node` that names this node is no forward: the call runs here, as the node MCP runs it
    // (mcp/member-node-forward.ts), so the connector and the CLI answer the same (Jouni, 2026-12-15).
    // Only a call that names no node asks the membership map; one naming this node stays here even when
    // the map places its organism elsewhere (change-prover, m16).
    const node = named
      ? (named !== config.nodeId ? named : null)
      : (mayForward && isForwardedTool(tool) ? await nodeForCall({ storage, config }, caller.ownerGhii, input) : null);
    if (!node) {
      // aimeat_discover also asks the person's other nodes, as the node MCP adds them under
      // `other_servers` (member-act/discover.ts); the caller adds them to its own answer here.
      const other = mayForward && tool === 'aimeat_discover'
        ? await discoverOnMemberNodes({ storage, config, peers }, { principal: caller.principal, ownerGhii: caller.ownerGhii, scopes: heldScopes(req.auth!) }, input)
        : null;
      res.json(success(config.nodeId, { forwarded: false, node: config.nodeId, ...(other ? { other_servers: other } : {}) }));
      return;
    }
    if (!mayForward) {
      res.status(403).json(error(config.nodeId, 'NOT_FORWARDED', sentHere
        ? 'This call came from another server, so it runs here only and is not sent on to a third one.'
        : 'Only a person of this node, or their own agent, sends a call to another node from here.'));
      return;
    }
    const out = await forwardToolCall({ storage, config, peers }, {
      // The person in person holds every word a person may hold (auth/effective-scopes.ts heldScopes).
      principal: caller.principal, ownerGhii: caller.ownerGhii, scopes: heldScopes(req.auth!),
    }, { node, tool, input });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, {
        ...(out.details !== undefined ? (out.details as object) : {}), node: out.node, ...(out.refused_there ? { refused_there: true } : {}),
      }));
      return;
    }
    res.json(success(config.nodeId, { forwarded: true, node: out.node, request_id: out.request_id, result: out.result, ...(out.paced !== undefined ? { paced: out.paced } : {}), ...(out.money?.length ? { money: out.money } : {}) }));
  });

  router.post('/v1/federation/act', nodeRate, validateBody(actBodySchema, config.nodeId), acceptCredential('member-act', { config, storage, peers }), async (req, res) => {
    const act = credentialOf(req, 'member-act');
    try {
      if (!await takeForwardedCall(storage, act)) {
        res.status(409).json(error(config.nodeId, 'CALL_TAKEN', 'A call with this request id was taken already, so it is not run again. POST /v1/federation/act/receipt answers how it ended.'));
        return;
      }
      res.json(success(config.nodeId, await runMemberAct({ config, storage }, act)));
    } catch (err) {
      logger.warn('A forwarded call could not be run', { home: act.peer.nodeId, tool: act.body.tool, error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'ACT_FAILED', 'The call was received but could not be run here. Try again later.'));
    }
  });

  router.post('/v1/federation/act/receipt', nodeRate, validateBody(receiptQuerySchema, config.nodeId), acceptCredential('member-act-receipt', { config, peers }), async (req, res) => {
    const query = credentialOf(req, 'member-act-receipt');
    res.json(success(config.nodeId, await receiptOf(storage, query.home, query.requestId)));
  });

  router.post('/v1/federation/membership-notice', nodeRate, validateBody(MembershipNoticeBody, config.nodeId), acceptCredential('membership-notice', { config, peers }), async (req, res) => {
    const notice = credentialOf(req, 'membership-notice');
    const person = await storage.getGHII(notice.ghii);
    if (!person) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `${notice.ghii} is not a person of ${config.nodeId}.`));
      return;
    }
    // The AIMEAT this computer joined, about the account connected there: this node asks it how that stands.
    if (await accountLinkAsks({ storage, config }, notice.ghii, notice.node)) {
      await refreshAccountLink({ storage, config });
      res.json(success(config.nodeId, { taken: true, organisms: notice.organisms.length }));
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
