/**
 * @file src/routes/federation-peer/network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Networks over REST (federation phase 1, decisions P3, P4, P6, P7, P13 of 2026-12-13).
 *
 *   The operator's routes (requireOperator): the networks this node runs and belongs to, a new
 *   network, its roles, a one-time code with a role, withdrawing a member, joining a hub with a code,
 *   connecting to another member. Each calls services/federation-admin/network-operations.ts, which the MCP
 *   tool aimeat_federation_network calls too.
 *
 *   The node-to-node routes, each with its declared credential (auth/credential-kinds.ts):
 *     POST /v1/federation/network/connect             'network-connect': another member's credential
 *     GET  /v1/federation/networks/:id/documents      'network-member': the rules and revocations that moved
 *     POST /v1/federation/networks/:id/renew          'network-member': a new credential for a live member
 *     POST /v1/federation/networks/:id/leave          'network-member': the member leaves
 *     GET  /v1/federation/networks/:id/members/:nodeId 'network-member': where another member is (phase 5.1)
 *     POST /v1/federation/networks/:id/relay          'network-member': an envelope for another member (phase 5.1)
 *     POST /v1/federation/relayed                     'network-relay': the hub hands this member an envelope (phase 5.1)
 *     POST /v1/federation/network-storage/grant       'network-member-grant': an attachment's download for a member (phase 5.1)
 * @structure registerNetworkRoutes()
 * @usage registerNetworkRoutes(router, config, storage, peers) from ../federation-peer.ts
 * @version-history
 *   2026-12-23 — A member whose credential ran out passes only at leave and renew (security review portion 47).
 *   2026-12-23 — GET .../publish/preview shows what a publish would change, a publish takes its digest, and
 *     withdrawing a member takes ?rejoin=new_code (security review portion 47).
 *   2026-12-16 — A role takes own_nodes (federation phase C.1).
 *   2026-12-16 — The documents a member fetches carry what the hub kept for it, and POST .../held/ack takes what it ran (federation phase B.4).
 *   v1.5.0 — 2026-12-15 — A lookup of a node that is not a member here asks the partner hubs of the network's
 *     agreements, and an envelope that names a partner network goes to that partner hub (federation phase 5.2).
 *     The envelope schema is in relay-schemas.ts.
 *   v1.4.0 — 2026-12-15 — GET /v1/federation/networks/:id/members/:nodeId, POST /v1/federation/networks/:id/relay
 *     and POST /v1/federation/relayed: a message between two members with no direct link, through the hub
 *     (federation phase 5.1, decisions V1 to V3).
 *   v1.3.0 — 2026-12-14 — connect-to, leave and a member's connect take `hub`, the hub whose network
 *     is meant when this node belongs to two networks of one id; a member's documents request is
 *     answered with the hub's signed status (findings L1 and L3 of federation phase 4).
 *   v1.2.0 — 2026-12-13 — PUT /v1/federation/networks/:id/distribution ties the network's AIMEAT group, and
 *     a member's sync request is noted for the hub's view of its members (federation phase 3, V8 and V9).
 *   v1.1.0 — 2026-12-13 — A member leaves a network: POST /v1/federation/network/leave (its operator)
 *     and POST /v1/federation/networks/:id/leave (the member node at its hub).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { Router, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { OwnNodesRuleInput } from '../../models/own-nodes-schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import {
  connectOp, createNetworkOp, distributionOp, inviteOp, joinOp, leaveOp, networkStatus, previewRulesOp, publishRolesOp, publishRulesOp, revokeOp, syncOp,
  type NetworkDeps, type RejoinChoice,
} from '../../services/federation-admin/network-operations.js';
import { noteMemberSync } from '../../services/federation-admin/member-status.js';
import { logger } from '../../utils/logger.js';
import { acceptConnection } from '../../services/federation/network/member.js';
import { getHubNetwork, renewCredential, NetworkStoreError } from '../../services/federation/network/store.js';
import { agreementsForMembers } from '../../services/federation/network/agreement-hub.js';
import { registerAgreementRoutes } from './agreements.js';
import { signDocument, STATUS_KIND, type NetworkRole } from '../../services/federation/network/documents.js';
import { lookupMember, relayEnvelope } from '../../services/federation/network/relay-hub.js';
import { lookupAcross, relayAcross } from '../../services/federation/network/relay-agreement.js';
import { EnvelopeSchema, HubIdSchema, SignedDocumentSchema } from './relay-schemas.js';
import { heldReceiver, receiveRelayed } from '../../services/federation-intake/relay-receive.js';
import { grantAttachment } from '../../services/message/attachment-grant.js';
import { heldFor, dropHeld, HAND_OVER_AT_ONCE } from '../../services/federation/network/relay-hold.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';

const RoleSchema = z.object({
  id: z.string().min(2).max(48),
  name: z.string().min(1).max(80),
  tier: z.enum(['member', 'visiting', 'contact']),
  flags: z.record(z.string(), z.boolean()),
  ttl_days: z.number().int().min(1).max(365),
  connects_to: z.union([z.literal('*'), z.array(z.string().max(48)).max(50)]),
  // What the people of nodes in this role may attach as their own nodes (federation phase C.1).
  own_nodes: OwnNodesRuleInput.optional(),
  // Any node may join in this role with no code (federation phase C.4).
  join: z.literal('open').optional(),
  // The only tools the people of a node in this role may call on other nodes (federation phase D.2).
  calls: z.array(z.string().max(INPUT_LIMITS.id).regex(/^aimeat_[a-z0-9_]{1,80}$/)).max(100).optional(),
}).strict();
const CreateBody = z.object({ id: z.string().min(2).max(48), name: z.string().min(1).max(120), roles: z.array(RoleSchema).max(50).optional() }).strict();
const RolesBody = z.object({ roles: z.array(RoleSchema).min(1).max(50) }).strict();
const InviteBody = z.object({
  role: z.string().min(2).max(48), ttl_hours: z.number().positive().max(720).optional(),
  label: z.string().max(200).optional(), node_id: z.string().max(200).optional(),
  // The tags the member's credential carries, which a tag:<t> visibility reads (federation phase C.2).
  tags: z.array(z.string().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/)).max(20).optional(),
}).strict();
const JoinBody = z.object({ hub_url: z.string().min(1).max(500), code: z.string().min(1).max(200).optional(), network: z.string().min(2).max(48).optional() }).strict();
/** The hub a member names when it belongs to two networks of one id (finding L1 of federation phase 4). */
const HubId = HubIdSchema;
const AgreementId = z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/);
const ConnectToBody = z.object({ network: z.string().min(2).max(48), hub: HubId.optional(), member_url: z.string().min(1).max(500), agreement: AgreementId.optional() }).strict();
const LeaveBody = z.object({ network: z.string().min(2).max(48), hub: HubId.optional() }).strict();
const ConnectBody = z.object({ network: z.string().min(2).max(48), hub: HubId.optional(), credential: SignedDocumentSchema, agreement: AgreementId.optional() }).strict();
const RenewBody = z.object({ network: z.string().min(2).max(48) }).strict();
/** POST /v1/federation/networks/:id/held/ack: the ids of the kept envelopes the member took (federation phase B.4). */
const HeldAckBody = z.object({
  network: z.string().min(2).max(48),
  ids: z.array(z.string().min(8).max(64).regex(/^[A-Za-z0-9-]+$/)).max(HAND_OVER_AT_ONCE),
}).strict();
const DistributionBody = z.object({ group: z.string().min(2).max(64) }).strict();
/** An envelope one member sends another through the hub (services/federation/network/relay-envelope.ts). */
const RelayBody = z.object({ envelope: EnvelopeSchema }).strict();
const MemberGrantBody = z.object({
  network: z.string().min(2).max(48), hub: HubId, credential: SignedDocumentSchema,
  message_id: z.string().uuid(), storage_key: z.string().min(1).max(1024), owner_ghii: z.string().min(3).max(320), recipient_ghii: z.string().min(3).max(320),
  // A member of a partner network names the agreement it asks under (phase 5.2).
  agreement: z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/).optional(),
}).strict();

/** POST /v1/federation/networks/:id/publish: the digest of the preview it was decided from. The service refuses a call without one (400 DIGEST_REQUIRED). */
const PublishBody = z.object({ digest: z.string().max(INPUT_LIMITS.id).regex(/^[0-9a-f]{64}$/).optional() }).optional();

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export function registerNetworkRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps: NetworkDeps = { storage, config, peers, receiveHeld: heldReceiver({ storage, config, peers }) };
  const answer = (res: Response, out: Out, status = 200): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, out.details)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.status(status).json(success(config.nodeId, data));
  };
  const nodeRate = rateLimit(() => ({ max: 120, windowMs: 60_000 }));

  router.get('/v1/federation/networks', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.json(success(config.nodeId, await networkStatus(deps)));
  });

  router.post('/v1/federation/networks', requireAuth(), requireOperator(storage), validateBody(CreateBody, config.nodeId), async (req, res) => {
    const { id, name, roles } = req.body as z.infer<typeof CreateBody>;
    answer(res, await createNetworkOp(deps, { id, name, createdBy: req.auth!.owner, roles: roles as NetworkRole[] | undefined }), 201);
  });

  router.put('/v1/federation/networks/:id/roles', requireAuth(), requireOperator(storage), validateBody(RolesBody, config.nodeId), async (req, res) => {
    answer(res, await publishRolesOp(deps, { network: String(req.params.id), roles: (req.body as z.infer<typeof RolesBody>).roles as NetworkRole[] }));
  });

  // The roles the network's organism holds now become the next rules version (decision P6).
  // With the digest of a preview, exactly what it showed, or 409 with the new difference.
  router.post('/v1/federation/networks/:id/publish', requireAuth(), requireOperator(storage), validateBody(PublishBody, config.nodeId), async (req, res) => {
    answer(res, await publishRulesOp(deps, { network: String(req.params.id), digest: (req.body as z.infer<typeof PublishBody>)?.digest }));
  });

  // What a publish would change in the rules in force, role by role, and the digest that names it.
  router.get('/v1/federation/networks/:id/publish/preview', requireAuth(), requireOperator(storage), async (req, res) => {
    answer(res, await previewRulesOp(deps, { network: String(req.params.id) }));
  });

  router.post('/v1/federation/networks/:id/invites', requireAuth(), requireOperator(storage), validateBody(InviteBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof InviteBody>;
    res.set('Cache-Control', 'no-store');
    answer(res, await inviteOp(deps, {
      network: String(req.params.id), role: b.role, createdBy: req.auth!.owner, ttlHours: b.ttl_hours, label: b.label, nodeId: b.node_id?.trim() || undefined, tags: b.tags,
    }), 201);
  });

  // The network's AIMEAT group: its live members are the group's members by themselves (decision V9).
  router.put('/v1/federation/networks/:id/distribution', requireAuth(), requireOperator(storage), validateBody(DistributionBody, config.nodeId), async (req, res) => {
    answer(res, await distributionOp(deps, { network: String(req.params.id), group: (req.body as z.infer<typeof DistributionBody>).group, by: req.auth!.owner }));
  });

  router.delete('/v1/federation/networks/:id/members/:nodeId', requireAuth(), requireOperator(storage), async (req, res) => {
    // ?rejoin=new_code: only a new code that names the server lets it back (revokeOp checks the word).
    const rejoin = req.query.rejoin === undefined ? undefined : String(req.query.rejoin) as RejoinChoice;
    answer(res, await revokeOp(deps, { network: String(req.params.id), nodeId: String(req.params.nodeId), ...(rejoin === undefined ? {} : { rejoin }) }));
  });

  router.post('/v1/federation/network/join', requireAuth(), requireOperator(storage), validateBody(JoinBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof JoinBody>;
    answer(res, await joinOp(deps, { hubUrl: b.hub_url, code: b.code, network: b.network }), 201);
  });

  router.post('/v1/federation/network/connect-to', requireAuth(), requireOperator(storage), validateBody(ConnectToBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof ConnectToBody>;
    answer(res, await connectOp(deps, { network: b.network, hub: b.hub, memberUrl: b.member_url, agreement: b.agreement }));
  });

  router.post('/v1/federation/network/leave', requireAuth(), requireOperator(storage), validateBody(LeaveBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof LeaveBody>;
    answer(res, await leaveOp(deps, { network: b.network, hub: b.hub }));
  });

  router.post('/v1/federation/network/sync', requireAuth(), requireOperator(storage), async (_req, res) => {
    answer(res, await syncOp(deps));
  });

  // Node to node: another member shows its credential. The credential is checked before anything is written.
  router.post('/v1/federation/network/connect', nodeRate, validateBody(ConnectBody, config.nodeId),
    acceptCredential('network-connect', { storage, config, peers }),
    async (req, res) => {
      answer(res, await acceptConnection(deps, credentialOf(req, 'network-connect')).then(o => (o.ok ? { ok: true as const, ...o.answer } : o)));
    });

  // Node to node: a member asks its hub for the rules and revocations newer than the versions it holds.
  router.get('/v1/federation/networks/:id/documents', nodeRate,
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      const heldRules = Number(req.query.rules_version ?? 0);
      const heldRevocations = Number(req.query.revocations_version ?? 0);
      // What the member holds after this answer is kept for the hub's view of its members (decision V8):
      // the answer carries every version newer than the one it named.
      await noteMemberSync(storage, network.id, member.nodeId, {
        rules: Math.max(heldRules, network.rulesVersion), revocations: Math.max(heldRevocations, network.revocationsVersion),
      })
        .catch(err => logger.warn('A member\'s sync could not be noted', { network: network.id, node: member.nodeId, error: (err as Error).message }));
      // The signed status says which versions are current now, so the member knows how fresh its
      // revocations are even when nothing moved (finding L3 of federation phase 4).
      const status = await signDocument(storage, {
        kind: STATUS_KIND, network: network.id, hub: config.nodeId, member: member.nodeId,
        rules_version: network.rulesVersion, revocations_version: network.revocationsVersion, at: new Date().toISOString(),
      });
      res.json(success(config.nodeId, {
        network: network.id,
        rules_version: network.rulesVersion,
        revocations_version: network.revocationsVersion,
        ...(status ? { status } : {}),
        ...(network.rulesVersion > heldRules ? { rules: network.rules } : {}),
        ...(network.revocationsVersion > heldRevocations ? { revocations: network.revocations } : {}),
        // The network's agreements with other networks, doubly signed (federation phase 4, 4.4).
        agreements: await agreementsForMembers(storage, network.id),
        // What this hub kept for the member while it was away (federation phase B.4, relay-hold.ts).
        held: await heldFor(storage, network.id, member.nodeId),
      }));
    });

  // Node to node: a member acknowledges the envelopes it took from what the hub kept for it (phase B.4).
  router.post('/v1/federation/networks/:id/held/ack', nodeRate, validateBody(HeldAckBody, config.nodeId),
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      const dropped = await dropHeld(storage, network.id, member.nodeId, (req.body as { ids: string[] }).ids);
      res.json(success(config.nodeId, { network: network.id, dropped }));
    });

  // Anyone: a network's revocations as its hub signed them, for the members of a partner network
  // (federation phase 4, 4.4; agreement-member.ts). Serials only, and the hub's signature on them.
  router.get('/v1/federation/networks/:id/revocations', nodeRate, async (req, res) => {
    const n = await getHubNetwork(storage, String(req.params.id));
    if (!n) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'This node is not the hub of that network.')); return; }
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, { network: n.id, revocations_version: n.revocationsVersion, revocations: n.revocations }));
  });

  // Node to node: a member leaves; the hub withdraws its membership as its operator's withdraw does.
  // A member whose credential ran out leaves too.
  router.post('/v1/federation/networks/:id/leave', nodeRate, validateBody(RenewBody, config.nodeId),
    acceptCredential('network-member', { storage, config, peers, expired: true }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      answer(res, await revokeOp(deps, { network: network.id, nodeId: member.nodeId }));
    });

  // Node to node: a live member renews its credential under the same key. One whose credential ran out
  // is answered by the renewal itself, which says to join again with a new code.
  router.post('/v1/federation/networks/:id/renew', nodeRate, validateBody(RenewBody, config.nodeId),
    acceptCredential('network-member', { storage, config, peers, expired: true }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      try {
        const renewed = await renewCredential(storage, config, network.id, member.nodeId, member.publicKey);
        res.json(success(config.nodeId, { network: network.id, credential: renewed.credential, expires_at: renewed.member.expiresAt }));
      } catch (err) {
        if (err instanceof NetworkStoreError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
        throw err;
      }
    });

  // A message between two members with no direct link, through the hub (federation phase 5.1).
  // Counted per sending member inside the relay as a direct peer's messages are; the address limit
  // here only keeps one address from flooding the doors.
  const relayRate = rateLimit(() => ({ max: 6000, windowMs: 60_000 }));

  // Node to node: a member asks where another member is, by node id. A member the rules keep from the
  // asker is answered as not found (relay-hub.ts lookupMember).
  router.get('/v1/federation/networks/:id/members/:nodeId', relayRate,
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      const nodeId = String(req.params.nodeId ?? '');
      const inside = await lookupMember(storage, config, network, member, nodeId);
      if (inside.ok) { res.json(success(config.nodeId, { network: network.id, node_id: inside.node_id, credential: inside.credential })); return; }
      // Not a member here: the partner hub of each active agreement of this network (relay-agreement.ts, phase 5.2).
      const across = inside.code === 'MEMBER_NOT_FOUND' ? await lookupAcross({ storage, config }, network, member, nodeId) : inside;
      if (!across.ok) { res.status(across.status).json(error(config.nodeId, across.code, across.message)); return; }
      res.json(success(config.nodeId, { network: network.id, node_id: across.node_id, credential: across.credential, via: across.via }));
    });

  // Node to node: a member hands the hub an envelope for another member; the target's answer comes
  // back as it came (relay-hub.ts relayEnvelope). The hub keeps nothing of it.
  router.post('/v1/federation/networks/:id/relay', relayRate, validateBody(RelayBody, config.nodeId),
    acceptCredential('network-member', { storage, config, peers }),
    async (req, res) => {
      const { network, member } = credentialOf(req, 'network-member');
      const envelope = (req.body as z.infer<typeof RelayBody>).envelope;
      // An envelope for a member of a partner network goes to that partner hub (relay-agreement.ts, phase 5.2).
      const out = envelope.to_network && envelope.to_network !== network.id
        ? await relayAcross({ storage, config }, network, member, envelope)
        : await relayEnvelope({ storage, config }, network, member, envelope);
      if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
      res.status(out.status).json(out.json);
    });

  // Node to node: a hub of a network this node is in hands it an envelope from another member
  // (relay-receive.ts): the envelope is checked by itself, then its inside runs the same code a
  // direct peer's message, receipt or reaction does.
  router.post('/v1/federation/relayed', relayRate, validateBody(RelayBody, config.nodeId),
    acceptCredential('network-relay', { config, storage }),
    async (req, res) => {
      const out = await receiveRelayed({ config, storage, peers }, (req.body as z.infer<typeof RelayBody>).envelope);
      res.status(out.status).json(out.body);
    });

  // Node to node: a member of a shared network asks for the download of a file attached to a message
  // that came through the hub (relay-attachments.ts); the grant is the one a direct peer gets.
  router.post('/v1/federation/network-storage/grant', relayRate, validateBody(MemberGrantBody, config.nodeId),
    acceptCredential('network-member-grant', { config, storage, peers }),
    async (req, res) => {
      const { sourceNode } = credentialOf(req, 'network-member-grant');
      const b = req.body as z.infer<typeof MemberGrantBody>;
      const granted = await grantAttachment({ config, storage }, {
        sourceNode, messageId: b.message_id, storageKey: b.storage_key, ownerGhii: b.owner_ghii, recipientGhii: b.recipient_ghii,
      });
      res.status(granted.status).json(granted.body);
    });

  // Network agreements (federation phase 4, 4.4).
  registerAgreementRoutes(router, config, storage, peers);
}
