/**
 * @file src/services/federation/network/admission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub's side of a node joining its network with a one-time code. The code names the
 *   network and a role (federation/link-invites.ts, `network` and `role`); introduce (routes/federation-peer/
 *   introduce.ts) consumes it and asks this module for the relation and the credential.
 *
 *   The hub's own relation to the new member gets the role's tier and the flags the role allows, held
 *   to that tier (clampFlagsToTier), so the role decides the hub's side as it decides every member's
 *   side (relationBetween). The answer carries the signed credential, rules and revocations the
 *   member keeps and shows to other members.
 *
 *   A code may name a tier above visiting here, where a plain code may not
 *   (routes/federation-peer/link-invites.ts INVITABLE): the role and its tier are the network's own
 *   signed rules, which its administrators decided (decision P4 of 2026-12-13).
 * @structure NetworkAdmission · openJoinInvite() · mayRejoinNetwork() · newCodeRefusal() · admitToNetwork()
 * @usage
 *   const admitted = await admitToNetwork(storage, config, invite, { nodeId, nodeUrl, publicKey });
 *   if (!admitted.ok) return res.status(admitted.status).json(error(config.nodeId, admitted.code, admitted.message));
 * @version-history
 *   2026-12-23 — The count of the day moved to open-join-count.ts, which the node's own open join uses too.
 *   2026-12-23 — An open join says so on its invite, and never replaces a live member under another key
 *     (security review portion 47).
 *   2026-12-23 — A server withdrawn "only with a new code" is refused before a code is spent (newCodeRefusal;
 *     security review portion 47).
 *   2026-12-16 — openJoinInvite: a node joins an open role with no code, at most OPEN_JOINS_PER_DAY a day per network (federation phase C.4).
 *   2026-12-16 — The code's tags go into the member's credential (federation phase C.2).
 *   2026-12-16 — A code a person made for their own node is checked again when it is used: the person's account, their rule, the kind and the node (federation phase C.1).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerTier, TierFlags } from '../../federation-record/tiers.js';
import { clampFlagsToTier, coerceTier, deriveTierFlags } from '../../federation-record/tiers.js';
import { ROLE_FLAG_NAMES, type NetworkRole, type OwnNodeKind, type SignedDocument } from './documents.js';
import { getHubNetwork, isLiveMember, issueCredential, needsNewCode, NETWORK_GAII, NetworkStoreError, type HubNetwork, type OperatorCode } from './store.js';
import { countWithinDay } from './open-join-count.js';
import { ownNodeRuleFor, ownerIsLive } from './own-nodes-rule.js';

export interface NetworkAdmission {
  ok: true;
  tier: PeerTier;
  flags: TierFlags;
  /** The serial of the credential this admission issued; none when the member was answered with the one it holds. */
  issued?: string;
  /** What introduce answers under `network`. */
  answer: {
    id: string;
    name: string;
    role: string;
    membership: SignedDocument;
    rules: SignedDocument;
    revocations: SignedDocument;
  };
}

/** The flags a role allows on the hub's own side of the relation, held to its tier. */
export function hubSideFlags(role: NetworkRole): { tier: PeerTier; flags: TierFlags } {
  const tier = coerceTier(role.tier);
  const requested: TierFlags = { ...deriveTierFlags(tier), federationAuthScopes: [] };
  for (const name of ROLE_FLAG_NAMES) requested[name] = role.flags[name] === true;
  return { tier, flags: clampFlagsToTier(tier, requested) };
}

/**
 * Issue the credential for a node that presented a code naming `invite.network` and `invite.role`.
 * Refuses when the network or the role is gone since the code was made.
 */
/** The checks a person's own node passes when its code is used; the person's room is held in issueCredential. */
async function ownNodeAdmission(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, network: HubNetwork, owner: string, kind: string | undefined, role: string, nodeId: string,
): Promise<{ ok: true; owner: string; kind: OwnNodeKind; max: number } | { ok: false; status: number; code: string; message: string }> {
  const refuse = (code: string, message: string) => ({ ok: false as const, status: 403, code, message });
  if (!(await ownerIsLive(storage, config, owner))) return refuse('OWNER_GONE', `The code was made for ${owner}, whose account here is closed.`);
  const homeNode = owner.slice(owner.lastIndexOf('@') + 1);
  const rule = ownNodeRuleFor(network, homeNode, config.nodeId);
  if (!rule || rule.as_role !== role || !(rule.kinds as string[]).includes(String(kind))) {
    return refuse('OWN_NODES_NOT_ALLOWED', `The network's rules no longer let ${owner} attach a node of kind ${String(kind)}.`);
  }
  // A person's own node is a node of its own: the person's home node, the hub or another member cannot
  // be taken over as somebody's own node.
  if (nodeId === homeNode || nodeId === config.nodeId || network.members.some(m => m.nodeId === nodeId && !m.owner && isLiveMember(m))) {
    return refuse('NOT_AN_OWN_NODE', `${nodeId} is a member of the network in its own right, not an own node.`);
  }
  return { ok: true, owner, kind: kind as OwnNodeKind, max: rule.max };
}

/** At most this many nodes join one network with no code in one UTC day (federation phase C.4). */
export const OPEN_JOINS_PER_DAY = 200;

/**
 * The admission a node asks with no code, naming a network this node runs whose rules have an open role
 * (federation phase C.4, decision P15): the invite such a code would carry, counted against the
 * network's open joins of the day.
 */
export async function openJoinInvite(
  storage: Storage, networkId: string,
): Promise<{ ok: true; tier: PeerTier; invite: { network: string; role: string; open: true } } | { ok: false; status: number; code: string; message: string }> {
  const network = await getHubNetwork(storage, networkId);
  const role = network?.roles.find(r => r.join === 'open');
  if (!network || !role) return { ok: false, status: 404, code: 'NO_OPEN_JOIN', message: `This node runs no network "${networkId}" that any node may join without a code.` };
  if (!await countWithinDay(storage, NETWORK_GAII, `openjoin.${network.id}`, OPEN_JOINS_PER_DAY)) return { ok: false, status: 429, code: 'OPEN_JOIN_LIMIT', message: `The network "${network.id}" took ${OPEN_JOINS_PER_DAY} new nodes today, the most it takes in a day. Try again tomorrow.` };
  return { ok: true, tier: coerceTier(role.tier), invite: { network: network.id, role: role.id, open: true } };
}

/**
 * May `nodeId`, whose link here is parked, come back with this kind of admission? Only when a network
 * this node runs withdrew it under the same key, and the admission is of the kind it was in: any code
 * of the network's operator, an own-node code of the same person, or an open role it held. A peer the
 * operator parked by hand while it was a live member stays parked (OPERATOR_PARKED; change-prover
 * finding on federation phase C, 2026-12-16).
 */
export async function mayRejoinNetwork(
  storage: Storage, nodeId: string, publicKey: string, admission: { network: string; owner?: string; open?: boolean },
): Promise<boolean> {
  const network = await getHubNetwork(storage, admission.network);
  if (!network) return false;
  const entries = network.members.filter(m => m.nodeId === nodeId);
  if (entries.length === 0 || entries.some(m => isLiveMember(m))) return false;
  const last = entries.reduce((a, b) => (a.issuedAt > b.issuedAt ? a : b));
  if (!last.revokedAt || last.publicKey !== publicKey) return false;
  if (admission.open) return network.roles.some(r => r.id === last.role && r.join === 'open');
  if (admission.owner) return last.owner === admission.owner;
  return true;
}

/** What an invite is as the operator's own code: none for an open role or a code a person made for their own node. */
const operatorCode = (invite: { owner?: string; open?: boolean; createdAt?: string; nodeId?: string }): OperatorCode | undefined =>
  (invite.open || invite.owner || !invite.createdAt ? undefined : { madeAt: invite.createdAt, ...(invite.nodeId ? { nodeId: invite.nodeId } : {}) });

/**
 * The refusal of a server the operator withdrew "only with a new code", asked before its code is spent
 * or its open join is counted; the write that issues asks again (store.ts needsNewCode).
 */
export async function newCodeRefusal(
  storage: Storage, networkId: string, node: { nodeId: string; publicKey: string }, invite: Parameters<typeof operatorCode>[0] = { open: true },
): Promise<{ ok: false; status: number; code: string; message: string } | null> {
  const network = await getHubNetwork(storage, networkId);
  const barred = network ? needsNewCode(network, node, operatorCode(invite)) : null;
  return barred ? { ok: false, status: barred.status, code: barred.code, message: barred.message } : null;
}

export async function admitToNetwork(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  invite: { network?: string; role?: string; owner?: string; ownKind?: string; tags?: string[]; open?: boolean; createdAt?: string; nodeId?: string },
  node: { nodeId: string; nodeUrl: string; publicKey: string },
): Promise<NetworkAdmission | { ok: false; status: number; code: string; message: string }> {
  const network = await getHubNetwork(storage, invite.network ?? '');
  if (!network) return { ok: false, status: 409, code: 'NETWORK_NOT_FOUND', message: `This node no longer runs the network the code named (${invite.network}).` };
  const role = network.roles.find(r => r.id === invite.role);
  if (!role) return { ok: false, status: 409, code: 'ROLE_UNKNOWN', message: `The network no longer has the role the code named (${invite.role}).` };
  // A person's own node (federation phase C.1): nobody approved the code, so the person's rule is read
  // again now, as the rules and the person's account stand when the code is used.
  const own = invite.owner ? await ownNodeAdmission(storage, config, network, invite.owner, invite.ownKind, role.id, node.nodeId) : null;
  if (own && !own.ok) return own;
  try {
    const issued = await issueCredential(storage, config, network.id, {
      ...node, role: role.id, ...(own?.ok ? { owner: own.owner, ownKind: own.kind } : {}), ...(invite.tags?.length ? { tags: invite.tags } : {}),
    }, { ...(own?.ok ? { ownMax: own.max } : {}), ...(invite.open ? { sameKeyOnly: true } : {}), code: operatorCode(invite) });
    const side = hubSideFlags(role);
    return {
      ok: true, tier: side.tier, flags: side.flags, ...(issued.present ? {} : { issued: issued.member.serial }),
      answer: {
        id: network.id, name: network.name, role: role.id, membership: issued.credential,
        rules: issued.network.rules, revocations: issued.network.revocations,
      },
    };
  } catch (err) {
    if (err instanceof NetworkStoreError) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
}
