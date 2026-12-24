/**
 * @file src/services/federation/network/hub-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The verifier of a request a member node sends to the hub of its network: fetching the
 *   rules and revocations that moved, and renewing its credential. The request is signed with the
 *   member's node key (signed-node-request.ts) over the network id, and the hub checks it against the
 *   key it recorded when it issued the member's credential. A member whose credentials were all
 *   withdrawn is not a member here, and neither is one whose newest credential ran out, except where a
 *   member leaves or renews (`expired`): it may say that it leaves, and a renewal answers it by itself.
 *
 *   THE WHOLE REQUEST. A member on this version signs the method, the path and the body as well
 *   (member-request.ts), checked before the nonce is spent, so a changed copy of a request does not use
 *   up the real one. A member that sent that signature in the last day is not taken without it: it asks
 *   every five minutes, so a request of its own that lacks it was changed on the way. One that never sent
 *   it, on an older version, is taken as before, and so is one put back to an older version, a day later.
 *
 *   This is the one verifier of the 'network-member' credential (auth/credential-strategies-node.ts).
 * @structure memberRequestRefusal()
 * @usage
 *   const who = await memberRequestRefusal(storage, config, peers, networkId, req.headers);
 * @version-history
 *   2026-12-23 — A membership that ran out passes only at leave and renew; the signature over the whole
 *     request, required from a member that sent it in the last day (security review portion 47).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { requestContext } from '../../../utils/request-context.js';
import { checkNodeRequest } from '../../signed-node-request.js';
import { REQUEST_SIGNATURE_HEADER, requestSignature } from './member-request.js';
import { getHubNetwork, isLiveMember, markRequestSigned, requestSignedIsOld, type HubMember, type HubNetwork } from './store.js';

/** How long after a member's last whole-request signature the hub takes no request from it without one. */
const REQUEST_SIGNED_HOLDS_MS = 86_400_000;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/**
 * A live member of a network this node runs, by its signed request; with `expired`, also one whose
 * credential ran out and was never withdrawn. Writes only when the member last signed a whole request.
 */
export async function memberRequestRefusal(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, peers: Map<string, PeerInfo> | undefined,
  networkId: string, headers: Record<string, string | string[] | undefined>, opts: { expired?: true } = {},
): Promise<{ ok: true; network: HubNetwork; member: HubMember } | Refusal> {
  const network = await getHubNetwork(storage, networkId);
  if (!network) return refuse(404, 'NETWORK_NOT_FOUND', `This node runs no network "${networkId}".`);
  let member: HubMember | undefined;
  let signedWhole = false;
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { network: networkId },
    keyOf: async (source) => {
      const held = network.members.filter(m => m.nodeId === source && !m.revokedAt);
      const one = held.filter(m => opts.expired || isLiveMember(m)).reduce<HubMember | undefined>((a, b) => (a && a.issuedAt > b.issuedAt ? a : b), undefined);
      if (!one) return refuse(403, 'NOT_A_MEMBER', 'This node holds no live membership of the network for the node that signed.');
      const whole = await requestSignature(headers, one.publicKey, requestContext.getStore()?.signedRequest?.());
      if (whole === 'invalid') {
        return refuse(401, 'INVALID_REQUEST_SIGNATURE', `The ${REQUEST_SIGNATURE_HEADER} header is not the member's signature of this method, path and body.`);
      }
      // Every credential the member holds under this key says it, so a renewal does not forget it.
      const last = held.filter(m => m.publicKey === one.publicKey).map(m => m.requestSignedAt ?? '').sort().at(-1);
      if (whole === 'absent' && last && Date.now() - Date.parse(last) < REQUEST_SIGNED_HOLDS_MS) {
        return refuse(401, 'REQUEST_SIGNATURE_REQUIRED', `${source} signed its whole requests (${REQUEST_SIGNATURE_HEADER}) as late as ${last}, so this hub takes none from it without that signature for a day after it. A node put back to an older version is taken again then, or at once with a new code from the network's operator.`);
      }
      signedWhole = whole === 'valid';
      member = one;
      return { publicKey: one.publicKey, pqPublicKey: peers?.get(source)?.pqPublicKey ?? null, pqPinnedAt: peers?.get(source)?.pqPinnedAt ?? null };
    },
    missingMessage: 'A member signs its request to the hub (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the member was admitted with.',
  });
  if (!checked.ok) return checked;
  if (signedWhole && requestSignedIsOld(member!)) await markRequestSigned(storage, network.id, member!.serial);
  return { ok: true, network, member: member! };
}
