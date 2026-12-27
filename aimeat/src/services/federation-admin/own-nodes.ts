/**
 * @file src/services/federation-admin/own-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person attaches their own node to a network without anyone approving it (federation
 *   phase C.1, decisions P10 and P14 of 2026-12-13; design Development doc-mxqd86thuof8).
 *
 *   HOW. On the hub, the person (or their agent) asks for a one-time code for a node of a kind the rule
 *   allows (own-nodes-rule.ts: the role of their home node, or the hub's own rule for its own people).
 *   The code names the person and the kind; the node joins with it as any node joins, and its
 *   credential names its owner and kind. Nobody approves the code: the network's administrators decided
 *   once, in the rule. The hub checks the rule and the person's account again when the code is used
 *   (admission.ts), and holds the person's room in the write that admits the node (store.ts).
 *
 *   WHAT AN OWN NODE IS. A node in the rule's `as_role`, which never gives more than the person's home
 *   node's role, and which cannot itself let people attach nodes. The person sees and removes their own
 *   nodes; the hub's operator sees them in the member list with their owner.
 *
 *   WHEN IT ENDS. The person removes it; the hub withdraws it; or the hub's round (sweepOwnNodes, with
 *   the network sync, every five minutes) finds the person's account closed or erased, their home node
 *   gone from the network, or the rule no longer allowing the kind, and withdraws it. The members drop
 *   their links to a withdrawn node at their next sync.
 * @structure OWN_NODE_CODE_TTL_HOURS · ownNodeCode() · listOwnNodes() · removeOwnNode() · setHubOwnNodesOp() · sweepOwnNodes()
 * @usage
 *   const out = await ownNodeCode(deps, caller.owner, { network, kind });   // REST, MCP and CLI
 *   await sweepOwnNodes(deps);   // server-bootstrap/service-init.ts, with the network sync
 * @version-history
 *   2026-12-23 — The code carries the fingerprint of the hub's key (security review portion 47).
 *   2026-12-16 — The round names an erased person no more on their withdrawn own nodes (forgetOwnNodeOwner; change-prover question on phase C).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { PeerTier } from '../federation-record/tiers.js';
import { coerceTier } from '../federation-record/tiers.js';
import { mintLinkInvite, listLinkInvites } from '../federation/link-invites.js';
import { logger } from '../../utils/logger.js';
import { OWN_NODE_KINDS, hubKeyFingerprint, type OwnNodeKind, type OwnNodesRule } from '../federation/network/documents.js';
import { getHubNetwork, listHubNetworks, setHubOwnNodes, isLiveMember, forgetOwnNodeOwner, NetworkStoreError, type HubNetwork } from '../federation/network/store.js';
import { findMemberAccount } from '../member-account/lookup.js';
import { localAccountOf, runAsNode } from '../../utils/gaii.js';
import { ownNodePerson, ownNodeRuleFor, ownerIsLive, ownedLive } from '../federation/network/own-nodes-rule.js';
import { ownNodesProblem, revokeOp, type NetworkDeps } from './network-operations.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** How long an unused own-node code holds by default, and at most. */
export const OWN_NODE_CODE_TTL_HOURS = 24;
const OWN_NODE_CODE_MAX_HOURS = 72;

/** Unused, unexpired codes made for `person` in `network`: they count against the room, as nodes do. */
async function pendingCodes(deps: NetworkDeps, network: string, person: string): Promise<number> {
  const now = Date.now();
  return (await listLinkInvites(deps.storage))
    .filter(i => i.network === network && i.owner === person && !i.consumedAt && Date.parse(i.expiresAt) > now).length;
}

/** A one-time code for an own node of `kind` in `network`, for the person behind account `owner`. */
export async function ownNodeCode(
  deps: NetworkDeps, owner: string, input: { network: string; kind: string; label?: string; ttlHours?: number },
): Promise<{ ok: true; code: string; network: string; hub: string; hub_url: string; role: string; kind: OwnNodeKind; owner: string; expires_at: string; owned: number; max: number } | Refusal> {
  const network = await getHubNetwork(deps.storage, input.network);
  if (!network) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${input.network}".`);
  const person = await ownNodePerson(deps.storage, deps.config, owner);
  if (!person) return refuse(403, 'OWNER_GONE', 'Your account here is closed.');
  const rule = ownNodeRuleFor(network, person.homeNode, deps.config.nodeId);
  if (!rule) {
    return refuse(403, 'OWN_NODES_NOT_ALLOWED', person.local
      ? `The network "${network.id}" lets the people of this node attach no own nodes. Its operator sets that.`
      : `The network "${network.id}" lets the people of ${person.homeNode} attach no own nodes: the role of that node does not allow it.`);
  }
  if (!(OWN_NODE_KINDS as readonly string[]).includes(input.kind) || !(rule.kinds as string[]).includes(input.kind)) {
    return refuse(400, 'KIND_NOT_ALLOWED', `The network lets you attach nodes of these kinds: ${rule.kinds.join(', ')}.`);
  }
  const role = network.roles.find(r => r.id === rule.as_role);
  if (!role) return refuse(409, 'ROLE_UNKNOWN', `The network has no role "${rule.as_role}" for own nodes any more.`);
  const owned = ownedLive(network, person.person).length + await pendingCodes(deps, network.id, person.person);
  if (owned >= rule.max) {
    return refuse(409, 'OWN_NODE_LIMIT', `You have ${owned} own nodes or unused codes in "${network.id}", the most its rules allow (${rule.max}). Remove one first.`);
  }
  // The code carries the fingerprint of this hub's key, as an operator's code does (operations.ts
  // inviteOp), so the new node checks the card it reads before it trusts it.
  const nodeKey = await deps.storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const ttl = Math.min(Math.max(1, input.ttlHours ?? OWN_NODE_CODE_TTL_HOURS), OWN_NODE_CODE_MAX_HOURS);
  const { token, invite } = await mintLinkInvite(deps.storage, {
    tier: coerceTier(role.tier) as PeerTier, createdBy: person.person, ttlHours: ttl, network: network.id, role: role.id,
    owner: person.person, ownKind: input.kind, label: input.label ?? `own ${input.kind} node of ${person.person}`,
  });
  return {
    ok: true, code: `${token}~${hubKeyFingerprint(nodeKey.publicKey)}`, network: network.id, hub: deps.config.nodeId, hub_url: deps.config.baseUrl, role: role.id,
    kind: input.kind as OwnNodeKind, owner: person.person, expires_at: invite.expiresAt, owned: owned + 1, max: rule.max,
  };
}

const ownView = (network: HubNetwork, m: HubNetwork['members'][number]) => ({
  network: network.id, node_id: m.nodeId, node_url: m.nodeUrl, kind: m.ownKind ?? null, role: m.role,
  issued_at: m.issuedAt, expires_at: m.expiresAt, live: isLiveMember(m), ...(m.revokedAt ? { withdrawn_at: m.revokedAt } : {}),
});

/** The person's own nodes in every network this node runs, and what each network lets them attach. */
export async function listOwnNodes(deps: NetworkDeps, owner: string): Promise<{ ok: true; owner: string | null; networks: unknown[] } | Refusal> {
  const person = await ownNodePerson(deps.storage, deps.config, owner);
  if (!person) return refuse(403, 'OWNER_GONE', 'Your account here is closed.');
  const networks = [];
  for (const network of await listHubNetworks(deps.storage)) {
    const rule = ownNodeRuleFor(network, person.homeNode, deps.config.nodeId);
    // The newest credential of each node is the one that says what it is now.
    const newest = new Map<string, HubNetwork['members'][number]>();
    for (const m of network.members.filter(x => x.owner === person.person)) {
      const had = newest.get(m.nodeId);
      if (!had || m.issuedAt > had.issuedAt) newest.set(m.nodeId, m);
    }
    if (!rule && newest.size === 0) continue;
    networks.push({
      network: network.id, name: network.name,
      allowed: rule ? { kinds: rule.kinds, max: rule.max, role: rule.as_role } : null,
      nodes: [...newest.values()].map(m => ownView(network, m)),
    });
  }
  return { ok: true, owner: person.person, networks };
}

/** Withdraw the person's own node `nodeId` from `network`. */
export async function removeOwnNode(deps: NetworkDeps, owner: string, input: { network: string; nodeId: string }): Promise<{ ok: true; removed: string; network: string } | Refusal> {
  const network = await getHubNetwork(deps.storage, input.network);
  if (!network) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${input.network}".`);
  const person = await ownNodePerson(deps.storage, deps.config, owner);
  if (!person) return refuse(403, 'OWNER_GONE', 'Your account here is closed.');
  // Only a node whose live credential names this person: another member, or somebody else's own node,
  // answers the same not-found.
  if (!ownedLive(network, person.person).some(m => m.nodeId === input.nodeId)) {
    return refuse(404, 'NOT_YOUR_NODE', `You have no own node "${input.nodeId}" in "${network.id}".`);
  }
  const out = await revokeOp(deps, { network: network.id, nodeId: input.nodeId });
  if (!out.ok) return out;
  return { ok: true, removed: input.nodeId, network: network.id };
}

/** The operator sets, or with null clears, the own nodes this hub's own people may attach in `network`. */
export async function setHubOwnNodesOp(deps: NetworkDeps, input: { network: string; rule: OwnNodesRule | null }): Promise<{ ok: true; network: string; hub_own_nodes: OwnNodesRule | null } | Refusal> {
  const network = await getHubNetwork(deps.storage, input.network);
  if (!network) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${input.network}".`);
  if (input.rule) {
    const problem = ownNodesProblem(input.rule, null, network.roles);
    if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  }
  try {
    const next = await setHubOwnNodes(deps.storage, network.id, input.rule ? { kinds: [...new Set(input.rule.kinds)], max: input.rule.max, as_role: input.rule.as_role } : null);
    return { ok: true, network: next.id, hub_own_nodes: next.hubOwnNodes ?? null };
  } catch (err) {
    if (err instanceof NetworkStoreError) return refuse(err.status, err.code, err.message);
    throw err;
  }
}

/** Why an own node may not stay, or null when it may. */
async function whyNot(deps: NetworkDeps, network: HubNetwork, m: HubNetwork['members'][number]): Promise<string | null> {
  const person = m.owner as string;
  if (!(await ownerIsLive(deps.storage, deps.config, person))) return 'owner account closed';
  const rule = ownNodeRuleFor(network, person.slice(person.lastIndexOf('@') + 1), deps.config.nodeId);
  if (!rule) return 'the rule no longer lets the owner attach own nodes';
  if (!m.ownKind || !(rule.kinds as string[]).includes(m.ownKind) || rule.as_role !== m.role) return 'the rule no longer allows this kind';
  return null;
}

/** True while an account for `person` exists here at all, closed or not (an erased one is gone). */
async function accountExists(deps: NetworkDeps, person: string): Promise<boolean> {
  if (person.slice(person.lastIndexOf('@') + 1) === deps.config.nodeId) {
    // Read as this node, so the answer is the same inside a request and in the hub's round.
    const name = runAsNode(deps.config.nodeId, () => localAccountOf(person));
    return !!name && !!(await deps.storage.getOwner(name));
  }
  return !!(await findMemberAccount(deps.storage, person));
}

/**
 * The hub's round: withdraw every own node whose person's account is closed, whose person's home node
 * left the network, or whose kind the rule no longer allows. Never throws; answers how many went.
 */
export async function sweepOwnNodes(deps: NetworkDeps): Promise<number> {
  let n = 0;
  for (const network of await listHubNetworks(deps.storage)) {
    for (const m of network.members.filter(x => x.owner && isLiveMember(x))) {
      try {
        const why = await whyNot(deps, network, m);
        if (!why) continue;
        const out = await revokeOp(deps, { network: network.id, nodeId: m.nodeId });
        if (out.ok) { n++; logger.info('An own node was withdrawn', { network: network.id, node: m.nodeId, why }); }
      } catch (err) {
        logger.warn('An own node could not be checked', { network: network.id, node: m.nodeId, error: (err as Error).message });
      }
    }
    // A person whose account is gone, not only closed, is named no more on their withdrawn own nodes.
    const named = new Set(network.members.filter(x => x.owner && x.owner !== 'erased' && x.revokedAt).map(x => x.owner as string));
    for (const person of named) {
      try {
        if (!(await accountExists(deps, person))) await forgetOwnNodeOwner(deps.storage, network.id, person);
      } catch (err) {
        logger.warn('A withdrawn own node\'s person could not be checked', { network: network.id, error: (err as Error).message });
      }
    }
  }
  return n;
}
