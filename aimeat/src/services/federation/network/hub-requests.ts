/**
 * @file src/services/federation/network/hub-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The verifier of a request a member node sends to the hub of its network: fetching the
 *   rules and revocations that moved, and renewing its credential. The request is signed with the
 *   member's node key (signed-node-request.ts) over the network id, and the hub checks it against the
 *   key it recorded when it issued the member's credential. A member whose credentials were all
 *   withdrawn is not a member here.
 *
 *   This is the one verifier of the 'network-member' credential (auth/credential-strategies-node.ts).
 * @structure memberRequestRefusal()
 * @usage
 *   const who = await memberRequestRefusal(storage, config, peers, networkId, req.headers);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { checkNodeRequest } from '../../signed-node-request.js';
import { getHubNetwork, type HubMember, type HubNetwork } from './store.js';

type Refusal = { ok: false; status: number; code: string; message: string };

/** A live member of a network this node runs, by its signed request. Nothing is written. */
export async function memberRequestRefusal(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, peers: Map<string, PeerInfo> | undefined,
  networkId: string, headers: Record<string, string | string[] | undefined>,
): Promise<{ ok: true; network: HubNetwork; member: HubMember } | Refusal> {
  const network = await getHubNetwork(storage, networkId);
  if (!network) return { ok: false, status: 404, code: 'NETWORK_NOT_FOUND', message: `This node runs no network "${networkId}".` };
  let member: HubMember | undefined;
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { network: networkId },
    keyOf: (source) => {
      member = network.members.find(m => m.nodeId === source && !m.revokedAt);
      return member
        ? { publicKey: member.publicKey, pqPublicKey: peers?.get(source)?.pqPublicKey ?? null, pqPinnedAt: peers?.get(source)?.pqPinnedAt ?? null }
        : { ok: false, status: 403, code: 'NOT_A_MEMBER', message: 'This node holds no live membership of the network for the node that signed.' };
    },
    missingMessage: 'A member signs its request to the hub (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the member was admitted with.',
  });
  if (!checked.ok) return checked;
  return { ok: true, network, member: member! };
}
