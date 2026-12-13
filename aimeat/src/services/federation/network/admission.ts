/**
 * @file src/services/federation/network/admission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub's side of a node joining its network with a one-time code. The code names the
 *   network and a role (link-invites.ts, `network` and `role`); introduce (routes/federation-peer/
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
 * @structure NetworkAdmission · admitToNetwork()
 * @usage
 *   const admitted = await admitToNetwork(storage, config, invite, { nodeId, nodeUrl, publicKey });
 *   if (!admitted.ok) return res.status(admitted.status).json(error(config.nodeId, admitted.code, admitted.message));
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerTier, TierFlags } from '../tiers.js';
import { clampFlagsToTier, coerceTier, deriveTierFlags } from '../tiers.js';
import { ROLE_FLAG_NAMES, type NetworkRole, type SignedDocument } from './documents.js';
import { getHubNetwork, issueCredential, NetworkStoreError } from './store.js';

export interface NetworkAdmission {
  ok: true;
  tier: PeerTier;
  flags: TierFlags;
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
export async function admitToNetwork(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  invite: { network?: string; role?: string },
  node: { nodeId: string; nodeUrl: string; publicKey: string },
): Promise<NetworkAdmission | { ok: false; status: number; code: string; message: string }> {
  const network = await getHubNetwork(storage, invite.network ?? '');
  if (!network) return { ok: false, status: 409, code: 'NETWORK_NOT_FOUND', message: `This node no longer runs the network the code named (${invite.network}).` };
  const role = network.roles.find(r => r.id === invite.role);
  if (!role) return { ok: false, status: 409, code: 'ROLE_UNKNOWN', message: `The network no longer has the role the code named (${invite.role}).` };
  try {
    const issued = await issueCredential(storage, config, network.id, { ...node, role: role.id });
    const side = hubSideFlags(role);
    return {
      ok: true, tier: side.tier, flags: side.flags,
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
