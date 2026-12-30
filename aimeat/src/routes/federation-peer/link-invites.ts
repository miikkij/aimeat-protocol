/**
 * @file src/routes/federation-peer/link-invites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator routes for one-time link invitations: mint, list, revoke.
 *
 *   The invite is how a node you PROVISION becomes a peer without its future operator having to
 *   approve a request from you on a screen they have not seen yet. Why the tier lives on the invite
 *   rather than in the introduce body, and why the token is hashed at rest: services/federation/link-invites.ts.
 * @structure
 *   - POST   /v1/federation/link-invites      — mint one; the token is returned ONCE
 *   - GET    /v1/federation/link-invites      — what exists, without tokens
 *   - DELETE /v1/federation/link-invites/:id  — revoke one
 * @usage registerLinkInviteRoutes(router, config, storage) from ../federation-peer.js
 * @version-history
 *   v1.3.1 — 2026-12-30 — ttl_hours over ten years is refused with the limit (utils/expiry.ts; security review portion 98).
 *   v1.3.0 — 2026-12-13 — The listing shows the network and role of a network code (routes/federation-peer/network.ts).
 *   v1.2.0 — 2026-10-27 — Mint takes an optional `node_id`, the node the invite is for, and the
 *     listing shows it; this node's own id is refused (400 SELF_NODE_ID) (secaudit2026oct26).
 *   v1.1.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-08-23 — Initial, for the contact tier.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { LIFETIME_MAX_HOURS, lifetimeProblem } from '../../utils/expiry.js';
import { emitChange } from '../../services/event-bus.js';
import { coerceTier, type PeerTier } from '../../services/federation-record/tiers.js';
import { mintLinkInvite, listLinkInvites, revokeLinkInvite, DEFAULT_INVITE_TTL_HOURS } from '../../services/federation/link-invites.js';

/** Tiers an invite may name. Deliberately not `genesis` or `member`: an invite is presented by an
 *  unauthenticated caller at introduce time, and full federation is a relationship an operator agrees
 *  to with a node they can already see, not one a token grants in advance. */
const INVITABLE: PeerTier[] = ['contact', 'visiting'];

export function registerLinkInviteRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // POST /v1/federation/link-invites — mint a one-time invitation (operator)
    router.post('/v1/federation/link-invites', requireAuth(), requireOperator(storage), async (req, res) => {
        const { tier, ttl_hours, label, node_id } = req.body ?? {};
        const wanted = coerceTier(tier ?? 'contact');
        if (!INVITABLE.includes(wanted)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `An invite may name ${INVITABLE.join(' or ')}. Fuller federation is agreed with a node you can already see, not granted in advance by a token.`));
            return;
        }
        const wrongTtl = ttl_hours === undefined ? null : lifetimeProblem('ttl_hours', ttl_hours, LIFETIME_MAX_HOURS);
        if (wrongTtl) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', wrongTtl));
            return;
        }
        // The node this invite is for, optional (secaudit2026oct26). Only an invite that names a node
        // may replace a peer held under that node id with another key.
        const forNode = typeof node_id === 'string' ? node_id.trim() : '';
        if (node_id !== undefined && node_id !== null && (typeof node_id !== 'string' || forNode.length > 200)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'node_id is the id of the node this invite is for, a string of at most 200 characters'));
            return;
        }
        if (forNode && forNode === config.nodeId) {
            res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', `${forNode} is this node's own id. An invite is for another node.`));
            return;
        }

        const { token, invite } = await mintLinkInvite(storage, {
            tier: wanted,
            createdBy: req.auth!.owner,
            ttlHours: typeof ttl_hours === 'number' ? ttl_hours : DEFAULT_INVITE_TTL_HOURS,
            label: typeof label === 'string' ? label.slice(0, 200) : undefined,
            ...(forNode ? { nodeId: forNode } : {}),
        });

        res.status(201).json(success(config.nodeId, {
            id: invite.id,
            // The only time this is ever readable. Only its hash is stored, so a lost token is
            // re-minted rather than looked up.
            token,
            tier: invite.tier,
            expires_at: invite.expiresAt,
            label: invite.label,
            node_id: invite.nodeId ?? null,
            note: 'Give this token to the node being provisioned; it presents it once, as invite_token on POST /v1/federation/peer/introduce. It is shown here and never again.',
        }));
        emitChange('federation');
    });

    // GET /v1/federation/link-invites — list (operator). Never includes a token.
    router.get('/v1/federation/link-invites', requireAuth(), requireOperator(storage), async (_req, res) => {
        const invites = await listLinkInvites(storage);
        res.json(success(config.nodeId, {
            invites: invites.map(i => ({
                id: i.id,
                tier: i.tier,
                label: i.label,
                node_id: i.nodeId ?? null,
                // A code that admits to a network this node runs, and the role it gives.
                network: i.network ?? null,
                role: i.role ?? null,
                created_by: i.createdBy,
                created_at: i.createdAt,
                expires_at: i.expiresAt,
                consumed_at: i.consumedAt ?? null,
                consumed_by_node_id: i.consumedByNodeId ?? null,
                // A consumed invite is kept as the record of who was admitted at what tier.
                state: i.consumedAt ? 'consumed' : (new Date(i.expiresAt).getTime() <= Date.now() ? 'expired' : 'open'),
            })),
            total: invites.length,
        }));
    });

    // DELETE /v1/federation/link-invites/:id — revoke (operator)
    router.delete('/v1/federation/link-invites/:id', requireAuth(), requireOperator(storage), async (req, res) => {
        const id = req.params.id as string;
        const removed = await revokeLinkInvite(storage, id);
        if (!removed) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No such invite: ${id}`));
            return;
        }
        res.json(success(config.nodeId, { id, revoked: true }));
        emitChange('federation');
    });
}
