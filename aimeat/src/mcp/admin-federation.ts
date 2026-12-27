/**
 * @file src/mcp/admin-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's Federation page over MCP: where this node stands with its peers, what
 *   is waiting on a person, who may sign in here, what this node gives the federation, and how old
 *   the federation book is.
 *
 *   NOTHING COULD READ THIS BEFORE. The federation surface has doors for peers, settlements and
 *   genesis peering, and no tool at all for the operator's own view of it — so an operator asking
 *   their AI "is our federation healthy, does anything need me" got nothing, and the answer was on
 *   a screen. It calls services/federation-admin/overview.ts, the one implementation
 *   GET /v1/admin/federation/overview calls.
 *
 *   THE PEERS MAP IS PASSED IN, not read from storage. It is the live map the federation routes and
 *   the heartbeat job share, and a second copy read off storage would answer about peers as they
 *   were written rather than as they are — last seen, degraded, recovered.
 *
 *   ONE WRITE BESIDE IT: aimeat_admin_federation_relay_claim_set keeps one peer on its own answer to
 *   `federation.relay_claim`, through services/federation/relay-claim-policy.ts, the one implementation
 *   PUT /v1/federation/peers/:nodeId/relay-claim calls too.
 *
 *   NETWORKS: aimeat_federation_network creates and runs networks of nodes on the hub and joins and
 *   connects them on a member, through services/federation-admin/network-operations.ts, the functions the
 *   routes in routes/federation-peer/network.ts call too.
 * @structure registerAdminFederationTools(mcp, storage, config, peers, getAgentGaii, scopes) — one read, six writes, the networks tool.
 * @usage registerAdminFederationTools(mcp, storage, config, peers, () => agentGaii, scopes);
 * @version-history
 *   2026-12-24 — aimeat_admin_federation_join: tier home_account and end.
 *   2026-12-24 — aimeat_admin_federation_join takes tier home: this AIMEAT joins another as a person's home computer.
 *   2026-12-24 — aimeat_admin_federation_support_set: which server answers support here, and how many
 *     messages still wait for another one (services/federation-admin/support-switch.ts; Jouni, 2026-12-24).
 *   2026-12-23 — aimeat_admin_federation_request_decide: approve or reject a waiting peering request, through
 *     the service PUT /v1/admin/peering/requests/:id calls (security review portion 47).
 *   2026-12-23 — aimeat_admin_federation_peer_remove takes `close_member_accounts` (security review portion 46).
 *   2026-12-23 — aimeat_federation_network: preview_rules, publish_rules with `digest`, and revoke with `rejoin`;
 *     aimeat_admin_federation_peer_remove takes `withdraw_networks` (security review portion 47).
 *   2026-12-23 — aimeat_admin_federation_join writes the operator's usage line, as the route does
 *     (security review portion 45, F-8c3448485b).
 *   2026-12-22 — aimeat_admin_federation_join: ask another node to become this node's peer, through the same
 *     service POST /v1/admin/federation/join calls (services/federation/join.ts).
 *   2026-12-16 — aimeat_federation_network "own_nodes" sets what this hub's own people may attach (federation phase C.1).
 *   2026-12-16 — The sync action runs what the hub kept for this node (federation phase B.4).
 *   2026-12-15 — aimeat_federation_network: anchors, anchor_trust, anchor_untrust, anchor_sync, vouch and vouch_revoke (federation phase 5.5).
 *   v1.7.0 — 2026-12-14 — aimeat_federation_network: "connect" and "leave" take `hub`, the hub whose
 *     network is meant when this node belongs to two networks of one id (federation phase 4, L1).
 *   v1.6.0 — 2026-12-13 — aimeat_federation_network: "distribution" ties the network's AIMEAT group
 *     (federation phase 3, V9).
 *   v1.5.0 — 2026-12-13 — aimeat_federation_network: status, create, roles, publish_rules, invite and
 *     revoke on the hub, join, connect and sync on a member, through services/federation/network/
 *     operations.ts (federation phase 1, network membership).
 *   v1.4.0 — 2026-10-31 — aimeat_admin_federation_settlement_ceiling_set: how many morsels one peer's
 *     settlements may add a day, through services/settlement/ceiling.ts, the one implementation
 *     PUT /v1/federation/peers/:nodeId/settlement-ceiling calls too (secaudit2026oct31w2 round 10).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.3.0 — 2026-10-01 — aimeat_admin_federation_peer_remove: remove a peer, or free a node id held
 *     under another key, through the same service DELETE /v1/federation/peers/:nodeId calls.
 *   v1.2.0 — 2026-09-25 — aimeat_admin_federation_relay_claim_set: keep one peer on its own
 *     relay-claim setting, from chat.
 *   v1.1.0 — 2026-09-24 — SECURITY (audit A8-1): the operator test asks the operator:admin word as
 *     well as the account (services/owner-lifecycle.ts resolveOperatorAgentName).
 *   v1.0.0 — 2026-09-12 — Initial, with the Federation page's rebuild.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { buildFederationOverview } from '../services/federation-admin/overview.js';
import { setPeerRelayClaim, peerRelayClaimView } from '../services/federation/relay-claim-policy.js';
import { emitChange } from '../services/event-bus.js';
import { removePeerAndMemberships } from '../services/federation-admin/peer-remove-networks.js';
import { joinAnyTier } from '../services/home-link/join-tier.js';
import { decidePeeringRequest } from '../services/federation/decide-request.js';
import { recordFederationJoin, recordPeeringDecision } from '../services/operator-record/access-audit.js';
import { setPeerSettlementCeiling } from '../services/settlement/ceiling.js';
import { setSupportUpstream } from '../services/federation-admin/support-switch.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import {
  connectOp, createNetworkOp, distributionOp, inviteOp, joinOp, leaveOp, networkStatus, previewRulesOp, publishRolesOp, publishRulesOp, revokeOp, syncOp, type NetworkDeps,
} from '../services/federation-admin/network-operations.js';
import type { NetworkRole } from '../services/federation/network/documents.js';
import { anchorStatus, revokeVouch, syncAnchors, trustAnchor, untrustAnchor, vouchForAnchor, vouchForNetwork } from '../services/federation/anchor/operations.js';
import { heldReceiver } from '../services/federation-intake/relay-receive.js';
import { setHubOwnNodesOp } from '../services/federation-admin/own-nodes.js';
import type { OwnNodesRule } from '../services/federation/network/documents.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

export function registerAdminFederationTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  peers: Map<string, PeerInfo>,
  getAgentGaii: () => string,
  /** This session's granted scopes: operator:admin is asked of them at call time. */
  scopes: readonly string[] = [],
): void {
  const agentGaii = getAgentGaii();

  mcp.registerTool('aimeat_admin_federation', { description: descriptionFor('aimeat_admin_federation'),
    inputSchema: zodShapeFor('aimeat_admin_federation'),
    annotations: annotationsFor('aimeat_admin_federation') },
    async () => {
      if (!(await resolveOperatorAgentName(storage, agentGaii, scopes))) return refuse(OPERATOR_AGENT_REFUSAL);
      return text(await buildFederationOverview(config, storage, peers));
    });

  mcp.registerTool('aimeat_admin_federation_relay_claim_set', { description: descriptionFor('aimeat_admin_federation_relay_claim_set'),
    inputSchema: zodShapeFor('aimeat_admin_federation_relay_claim_set'),
    annotations: annotationsFor('aimeat_admin_federation_relay_claim_set') },
    async ({ node_id, relay_claim }) => {
      if (!(await resolveOperatorAgentName(storage, agentGaii, scopes))) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await setPeerRelayClaim(storage, peers, node_id, relay_claim);
      if (!out.ok) return toolError(out.code, out.message);
      emitChange('federation');
      return text({ node_id: out.peer.nodeId, relay_claim: peerRelayClaimView(out.peer) });
    });

  mcp.registerTool('aimeat_admin_federation_settlement_ceiling_set', { description: descriptionFor('aimeat_admin_federation_settlement_ceiling_set'),
    inputSchema: zodShapeFor('aimeat_admin_federation_settlement_ceiling_set'),
    annotations: annotationsFor('aimeat_admin_federation_settlement_ceiling_set') },
    async ({ node_id, settlement_ceiling }) => {
      if (!(await resolveOperatorAgentName(storage, agentGaii, scopes))) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await setPeerSettlementCeiling(config, storage, peers, node_id, settlement_ceiling, agentGaii);
      if (!out.ok) return toolError(out.code, out.message);
      emitChange('federation');
      return text({ node_id: out.peer.nodeId, settlement_ceiling: out.view });
    });

  mcp.registerTool('aimeat_admin_federation_support_set', { description: descriptionFor('aimeat_admin_federation_support_set'),
    inputSchema: zodShapeFor('aimeat_admin_federation_support_set'),
    annotations: annotationsFor('aimeat_admin_federation_support_set') },
    async ({ node_id, support }) => {
      if (!(await resolveOperatorAgentName(storage, agentGaii, scopes))) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await setSupportUpstream({ config, storage, peers }, node_id, support);
      if (!out.ok) return toolError(out.code, out.message);
      emitChange('federation');
      return text(out.view);
    });

  mcp.registerTool('aimeat_admin_federation_peer_remove', { description: descriptionFor('aimeat_admin_federation_peer_remove'),
    inputSchema: zodShapeFor('aimeat_admin_federation_peer_remove'),
    annotations: annotationsFor('aimeat_admin_federation_peer_remove') },
    async ({ node_id, emergency, reason, withdraw_networks, close_member_accounts }) => {
      const by = await resolveOperatorAgentName(storage, agentGaii, scopes);
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await removePeerAndMemberships({ config, storage, peers }, node_id, {
        emergency: emergency === true, ...(reason ? { reason } : {}), ...(withdraw_networks ? { withdrawNetworks: withdraw_networks } : {}),
        ...(close_member_accounts === true ? { closeMemberAccounts: { by, actorGaii: agentGaii } } : {}),
      });
      if (!out.ok) return toolError(out.code, out.message);
      return text(out.body);
    });

  mcp.registerTool('aimeat_admin_federation_request_decide', { description: descriptionFor('aimeat_admin_federation_request_decide'),
    inputSchema: zodShapeFor('aimeat_admin_federation_request_decide'),
    annotations: annotationsFor('aimeat_admin_federation_request_decide') },
    async ({ request_id, decision, replace_key, reason }) => {
      const by = await resolveOperatorAgentName(storage, agentGaii, scopes);
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await decidePeeringRequest({ config, storage, peers }, request_id, { decision, replace_key, reason }, by);
      if (!out.ok) return toolError(out.code, out.message);
      recordPeeringDecision(agentGaii, out);
      return text(out.body);
    });

  mcp.registerTool('aimeat_admin_federation_join', { description: descriptionFor('aimeat_admin_federation_join'),
    inputSchema: zodShapeFor('aimeat_admin_federation_join'),
    annotations: annotationsFor('aimeat_admin_federation_join') },
    async ({ url, tier, role, name, end }) => {
      if (!(await resolveOperatorAgentName(storage, agentGaii, scopes))) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await joinAnyTier({ config, storage, peers }, { url, tier, role, name, end }, agentGaii);
      if (!out.ok) return toolError(out.code, out.message);
      recordFederationJoin(agentGaii, out.body);
      return text(out.body);
    });

  // Networks of nodes: one tool, ten actions, each one function of services/federation/network/
  // operations.ts, which the routes in routes/federation-peer/network.ts call too. The account the
  // operator test answers is what the routes take from req.auth.owner as `createdBy`.
  mcp.registerTool('aimeat_federation_network', { description: descriptionFor('aimeat_federation_network'),
    inputSchema: zodShapeFor('aimeat_federation_network'),
    annotations: annotationsFor('aimeat_federation_network') },
    async ({ action, network, name, roles, role, ttl_hours, label, node_id, hub_url, code, member_url, group, hub, agreement, anchor_url, tier, days, serial, own_nodes, tags, digest, rejoin }) => {
      const operator = await resolveOperatorAgentName(storage, agentGaii, scopes);
      if (!operator) return refuse(OPERATOR_AGENT_REFUSAL);
      const deps: NetworkDeps = { storage, config, peers, receiveHeld: heldReceiver({ storage, config, peers }) };
      const need = (fields: Record<string, unknown>): ReturnType<typeof toolError> | null => {
        const missing = Object.entries(fields).filter(([, v]) => v === undefined || (typeof v === 'string' && !v.trim())).map(([k]) => k);
        return missing.length ? toolError('VALIDATION_ERROR', `Action "${action}" needs ${missing.join(' and ')}.`) : null;
      };
      const answer = (out: { ok: true } & Record<string, unknown> | { ok: false; code: string; message: string }) => {
        if (!out.ok) return toolError(out.code, out.message);
        const data: Record<string, unknown> = { ...out };
        delete data.ok;
        return text(data);
      };
      switch (action ?? 'status') {
        case 'status': return text(await networkStatus(deps));
        case 'create': return need({ network, name }) ?? answer(await createNetworkOp(deps, {
          id: network!, name: name!, createdBy: operator, roles: roles as NetworkRole[] | undefined,
        }));
        case 'roles': return need({ network, roles }) ?? answer(await publishRolesOp(deps, { network: network!, roles: roles as NetworkRole[] }));
        case 'preview_rules': return need({ network }) ?? answer(await previewRulesOp(deps, { network: network! }));
        case 'publish_rules': return need({ network }) ?? answer(await publishRulesOp(deps, { network: network!, digest }));
        case 'invite': return need({ network, role }) ?? answer(await inviteOp(deps, {
          network: network!, role: role!, createdBy: operator, ttlHours: ttl_hours, label, nodeId: node_id?.trim() || undefined, tags,
        }));
        case 'revoke': return need({ network, node_id }) ?? answer(await revokeOp(deps, { network: network!, nodeId: node_id!, rejoin }));
        case 'distribution': return need({ network, group }) ?? answer(await distributionOp(deps, { network: network!, group: group!, by: operator }));
        // The own nodes this hub's own people may attach (federation phase C.1, own-nodes.ts); null clears it.
        case 'own_nodes': return need({ network }) ?? (own_nodes === undefined ? toolError('VALIDATION_ERROR', 'Action "own_nodes" needs own_nodes: { kinds, max, as_role }, or null to clear it.')
          : answer(await setHubOwnNodesOp(deps, { network: network!, rule: (own_nodes ?? null) as OwnNodesRule | null })));
        case 'join': return need({ hub_url }) ?? answer(await joinOp(deps, { hubUrl: hub_url!, code: code || undefined, network: code ? undefined : network }));
        case 'connect': return need({ network, member_url }) ?? answer(await connectOp(deps, { network: network!, hub: hub || undefined, memberUrl: member_url!, agreement: agreement || undefined }));
        case 'sync': return answer(await syncOp(deps));
        case 'leave': return need({ network }) ?? answer(await leaveOp(deps, { network: network!, hub: hub || undefined }));
        // Anchors (federation phase 5.5): services/federation/anchor/operations.ts, which the routes call too.
        case 'anchors': return text(await anchorStatus(deps));
        case 'anchor_trust': return need({ anchor_url }) ?? answer(await trustAnchor(deps, anchor_url!));
        case 'anchor_untrust': return need({ node_id }) ?? answer(await untrustAnchor(deps, node_id!));
        case 'anchor_sync': { const out = await syncAnchors(deps, { force: true }); return text({ ...out, status: await anchorStatus(deps) }); }
        case 'vouch':
          if (anchor_url) return (network || hub_url || tier) ? toolError('VALIDATION_ERROR', 'A vouch is for a network (network, hub_url, tier) or for an anchor (anchor_url), not both.') : answer(await vouchForAnchor(deps, { anchorUrl: anchor_url, days }));
          return need({ network, hub_url, tier }) ?? answer(await vouchForNetwork(deps, { network: network!, hubUrl: hub_url!, tier: tier!, days }));
        case 'vouch_revoke': return need({ serial }) ?? answer(await revokeVouch(deps, serial!));
        default: return toolError('VALIDATION_ERROR', `Unknown action "${String(action)}".`);
      }
    });
}
