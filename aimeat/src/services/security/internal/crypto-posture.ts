/**
 * @file src/services/security/internal/crypto-posture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where this node stands on post-quantum cryptography, for the security overview
 *   (services/security/security-overview.ts), so an operator can ask their AI "is my node post-quantum safe"
 *   and get the answer from the node itself.
 *
 *   WHAT IT SAYS.
 *   - The node's signing keys and their algorithms: Ed25519, and the ML-DSA-65 key derived from it
 *     (auth/node-pq-key.ts), and that the node's own tokens are HS512 (auth/node-signer.ts).
 *   - The peers: how many active federation and genesis peers have a pinned ML-DSA-65 key, and how
 *     many still send Ed25519 alone (services/federation/pq-peer.ts).
 *   - The TLS edge: whether the node's own public address accepts the hybrid key exchange
 *     X25519MLKEM768. The node does not terminate TLS, so it asks its own address the way a client
 *     does: a TLS handshake that offers only that group. The answer is kept an hour.
 *   - A zone and one sentence for what needs the operator: the TLS edge that refuses the group is
 *     `watch`; nothing here is `critical`, because nothing here is broken today. A peer that still
 *     sends Ed25519 alone is a note, not `watch`: only the peer's own update changes it.
 * @structure KeyExchangeProbe · probeHybridKeyExchange(baseUrl) · PostQuantumPosture · buildPostQuantumPosture(config, storage)
 * @usage const pq = await buildPostQuantumPosture(config, storage);
 * @version-history
 *   v1.2.0 — 2026-12-27 — The probe leaves certificate checking on: a certificate error comes after the
 *     key exchange, so it answers `accepted` (code scanning 1982).
 *   v1.1.0 — 2026-12-03 — A peer still on Ed25519 alone is a note (`notes`) and leaves the zone healthy.
 *   v1.0.0 — 2026-12-03 — Initial (wish-ask-your-ai-whether-the-node-is-post-quantum-safe-crypto-sta).
 */
import { connect } from 'node:tls';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { deriveNodeMlDsaKey, ML_DSA_65 } from '../../../auth/node-pq-key.js';

/** The hybrid group a client offers for a post-quantum key exchange (X25519 with ML-KEM-768). */
export const HYBRID_GROUP = 'X25519MLKEM768';

export interface KeyExchangeProbe {
  /** The host and port asked. */
  host: string;
  /** True: the handshake chose the hybrid group. False: refused. Null: not asked (no https base address) or unreachable. */
  hybrid: boolean | null;
  /** The group the handshake chose, when it completed. */
  group: string | null;
  /** Why, as a code a page translates: accepted, refused, not-https, unreachable or bad-address. */
  reason: 'accepted' | 'refused' | 'not-https' | 'unreachable' | 'bad-address';
  /** The same in English words, with the TLS library's own message when there is one. */
  detail: string | null;
  checked_at: string;
}

const PROBE_TTL_MS = 60 * 60_000;
// process-local: nothing breaks; a second process probes the address once more.
const probes = new Map<string, KeyExchangeProbe>();

/**
 * Ask the node's own public address for a TLS handshake that offers only the hybrid group. Answered
 * from the last hour's probe of that address when there is one.
 */
export async function probeHybridKeyExchange(baseUrl: string, now = Date.now()): Promise<KeyExchangeProbe> {
  const checkedAt = new Date(now).toISOString();
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch (err) {
    return { host: baseUrl, hybrid: null, group: null, reason: 'bad-address', detail: `The base address does not parse: ${(err as Error).message}`, checked_at: checkedAt };
  }
  if (url.protocol !== 'https:') {
    return { host: url.host, hybrid: null, group: null, reason: 'not-https', detail: 'The node\'s base address is not https, so its TLS edge was not asked.', checked_at: checkedAt };
  }
  const key = url.host;
  const kept = probes.get(key);
  if (kept && now - Date.parse(kept.checked_at) < PROBE_TTL_MS) return kept;
  const port = Number(url.port || 443);
  const answer = await new Promise<KeyExchangeProbe>((resolve) => {
    // Only the key exchange is asked, and nothing is sent. The group exists in TLS 1.3 alone, so an
    // older version is not offered: it could complete with an RSA key exchange and no group at all.
    const socket = connect({ host: url.hostname, port, servername: url.hostname, ecdhCurve: HYBRID_GROUP, minVersion: 'TLSv1.3', timeout: 5_000 }, () => {
      const info = socket.getEphemeralKeyInfo() as { name?: string };
      socket.end();
      const hybrid = info.name === HYBRID_GROUP;
      resolve({ host: key, hybrid, group: info.name ?? null, reason: hybrid ? 'accepted' : 'refused', detail: null, checked_at: checkedAt });
    });
    socket.on('timeout', () => { socket.destroy(); resolve({ host: key, hybrid: null, group: null, reason: 'unreachable', detail: 'The address did not answer within 5 seconds.', checked_at: checkedAt }); });
    socket.on('error', (err: Error & { code?: string }) => {
      // Node checks the certificate when the handshake is complete, and the hybrid group was the only one
      // offered: an edge with a self-signed or expired certificate has accepted the group.
      if (socket.authorizationError) {
        resolve({ host: key, hybrid: true, group: HYBRID_GROUP, reason: 'accepted', detail: null, checked_at: checkedAt });
        return;
      }
      // A handshake failure is the edge refusing the group, and a protocol version alert is an edge
      // without TLS 1.3; anything else is an address that did not answer.
      const refused = /handshake failure|alert number 40|no shared group|NO_SUITABLE_KEY_SHARE|alert protocol version|alert number 70/i.test(err.message);
      resolve({ host: key, hybrid: refused ? false : null, group: null, reason: refused ? 'refused' : 'unreachable', detail: err.message.slice(0, 200), checked_at: checkedAt });
    });
  });
  probes.set(key, answer);
  return answer;
}

export interface PostQuantumPosture {
  zone: 'healthy' | 'watch';
  /** What this node's operator can act on; each one makes the zone `watch`. */
  messages: string[];
  /** Information that changes without the operator, such as a peer still on Ed25519 alone. */
  notes: string[];
  node_keys: Array<{ alg: string; kid?: string }>;
  own_tokens: 'HS512';
  key_exchange: KeyExchangeProbe;
  peers: { federation: { active: number; pinned: number; ed25519_only: number }; genesis: { active: number; pinned: number; ed25519_only: number } };
}

/** The post-quantum block of the security overview. */
export async function buildPostQuantumPosture(
  config: Pick<AimeatConfig, 'baseUrl'>, storage: Pick<Storage, 'getNodeKey' | 'countPeerPqPins'>,
  probe: typeof probeHybridKeyExchange = probeHybridKeyExchange,
): Promise<PostQuantumPosture> {
  const nodeKey = await storage.getNodeKey();
  const pq = nodeKey ? deriveNodeMlDsaKey(nodeKey.privateKey) : null;
  const counts = await storage.countPeerPqPins();
  const keyExchange = await probe(config.baseUrl);
  const peers = {
    federation: { ...counts.federation, ed25519_only: counts.federation.active - counts.federation.pinned },
    genesis: { ...counts.genesis, ed25519_only: counts.genesis.active - counts.genesis.pinned },
  };
  const messages: string[] = [];
  if (keyExchange.hybrid === false) {
    messages.push(`The TLS edge at ${keyExchange.host} refuses the post-quantum key exchange ${HYBRID_GROUP}: traffic recorded today could be decrypted later. Run the proxy on OpenSSL 3.5 or later and offer that group first, as the operator guide's production deployment page shows under "Post-quantum key exchange".`);
  }
  // A peer on Ed25519 alone is information: only its own update changes it, so it does not raise
  // the zone, which says what this node's operator can act on.
  const notes: string[] = [];
  const unpinned = peers.federation.ed25519_only + peers.genesis.ed25519_only;
  if (unpinned > 0) {
    notes.push(`${unpinned} active peer(s) have not sent an ML-DSA-65 signature yet, so their messages are checked by Ed25519 alone. The operator has nothing to do here: a peer is pinned from its first such signature, which it sends once it runs a release with post-quantum signatures.`);
  }
  return {
    zone: messages.length ? 'watch' : 'healthy',
    messages,
    notes,
    node_keys: nodeKey ? [{ alg: 'Ed25519' }, { alg: ML_DSA_65, kid: pq!.kid }] : [],
    own_tokens: 'HS512',
    key_exchange: keyExchange,
    peers,
  };
}
