/**
 * @file src/services/peer/url-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which peer addresses a node takes: on a public node only HTTPS, on a local node HTTP
 *   as well (Core 2026-11 FED-13; ruling decision-core-2026-11-avoimet-kysymykset-ja-agenttien-automaattinen-l
 *   Q16: "a public node refuses a non-HTTPS peer, a local node may use HTTP").
 *
 *   Every message between nodes carries signatures, but a plain-HTTP link still shows its content to
 *   anyone on the path. A node on the public internet therefore takes only an `https:` peer address,
 *   whatever is configured. A local node (a development or a personal node, `securityProfile:
 *   'local'`) keeps plain HTTP, so two development nodes can peer.
 *
 *   Asked where an address enters: an introduction, a peering request, the readiness test, an
 *   operator adding or editing a peer, a re-admission, a genesis peering, and the key exchange every
 *   peering runs. A peer row that a node before 4.0.0 stored with an `http:` address is not
 *   rewritten; the key exchange refuses it.
 * @structure PeerUrlRefusal · peerUrlRefusal(config, url)
 * @usage
 *   const refusal = peerUrlRefusal(config, node_url);
 *   if (refusal) { res.status(400).json(error(config.nodeId, refusal.code, refusal.message)); return; }
 * @version-history
 *   v1.1.0 — 2026-12-25 — The question about this node's version and the branch that took a plain-HTTP
 *     address on an older public node are gone.
 *   v1.0.0 — 2026-10-12 — Initial (wish-core-luonnoksen-pienemm-t-aukot-tilin-poisto-peerit-http-ll-, FED-13).
 */
import type { AimeatConfig } from '../../config.js';

export interface PeerUrlRefusal {
  code: 'PEER_HTTPS_REQUIRED';
  message: string;
}

/**
 * Null when this node may use `url` as a peer address; the refusal otherwise. Only the scheme is
 * judged here: SSRF and the address ranges stay validateOutboundUrl's job. A value that is not a URL
 * is left to that check too.
 */
export function peerUrlRefusal(config: Pick<AimeatConfig, 'securityProfile'>, url: unknown): PeerUrlRefusal | null {
  if (config.securityProfile !== 'public' || typeof url !== 'string') return null;
  // URL.canParse rather than a try: an address that is not a URL is validateOutboundUrl's refusal.
  if (!URL.canParse(url)) return null;
  if (new URL(url).protocol !== 'http:') return null;
  return {
    code: 'PEER_HTTPS_REQUIRED',
    message: `This node is on the public internet, so a peer address must use https:// (since 4.0.0). ${url} uses plain http.`,
  };
}
