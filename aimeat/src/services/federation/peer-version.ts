/**
 * @file src/services/federation/peer-version.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The protocol version another node states, for the minimum a network policy asks for
 *   (Core 2027-01 FED-12). An introduction and a peer's row carry no version, and a published edition
 *   gets no new wire field, so the version is read from the discovery card (GET /.well-known/aimeat),
 *   where every node states it (DISC-01).
 *
 *   The card counts only when it names the same node id and the same public key as the peer. A card that
 *   cannot be read, names another node or states no version answers undefined, which the comparison reads
 *   as v1 (utils/protocol-version.ts): the peer then waits for the operator, who can still admit it.
 *   What a card states is the peer's own word. It is not a control against a node that lies about it.
 *
 *   No card is read when the minimum is v1 or lower, which is the default policy, because a node that
 *   states nothing already meets it.
 * @structure asksForVersion(min) · newcomerVersion(newcomer, min, timeoutMs) · statedVersion(peer, min, timeoutMs) ·
 *   statedVersionKept(peer, min, timeoutMs)
 * @usage
 *   const protocol_version = await newcomerVersion({ nodeId, url, publicKey }, min, config.federationTimeoutMs);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. The open join and the promotion never read a version, so a policy
 *     with a minimum above v1 refused every peer.
 */
import { readLinkedPeerCard, readNodeCard, type NodeCardRead } from '../node/card.js';
import { DEFAULT_PROTOCOL_VERSION, isBelowProtocolVersion } from '../../utils/protocol-version.js';

export interface VersionedPeer { nodeId: string; url: string; publicKey: string }

/** How long a list of peers uses the version it read before it asks the peer again. */
const KEPT_MS = 10 * 60_000;
/** The most answers kept; when it is full, the oldest one goes. */
const KEPT_MOST = 2_000;

// process-local: nothing breaks; each process reads the cards it needs, and a promotion always reads the card anew.
const kept = new Map<string, { until: number; version: Promise<string | undefined> }>();

/** Whether a peer that states no version falls below this minimum, so its card has to be asked. */
export function asksForVersion(min: string | undefined): boolean {
  return isBelowProtocolVersion(DEFAULT_PROTOCOL_VERSION, min);
}

function versionOn(card: NodeCardRead, peer: VersionedPeer): string | undefined {
  if (!card.ok || card.nodeId !== peer.nodeId || card.publicKey !== peer.publicKey) return undefined;
  return card.protocolVersion ?? undefined;
}

/**
 * The version a newcomer's card states now, at the address the newcomer names; undefined when it states
 * none or the minimum does not need it. Never throws.
 */
export async function newcomerVersion(newcomer: VersionedPeer, min: string | undefined, timeoutMs: number): Promise<string | undefined> {
  return asksForVersion(min) ? versionOn(await readNodeCard(newcomer.url, timeoutMs), newcomer) : undefined;
}

/** The same for a peer that is linked here, which the operator may have placed on a private network. */
export async function statedVersion(peer: VersionedPeer, min: string | undefined, timeoutMs: number): Promise<string | undefined> {
  return asksForVersion(min) ? versionOn(await readLinkedPeerCard(peer.url, timeoutMs), peer) : undefined;
}

/** The same for a list that shows many peers: one read per peer in KEPT_MS, a card that did not answer included. */
export function statedVersionKept(peer: VersionedPeer, min: string | undefined, timeoutMs: number): Promise<string | undefined> {
  if (!asksForVersion(min)) return Promise.resolve(undefined);
  const key = JSON.stringify([peer.nodeId, peer.url, peer.publicKey]);
  const now = Date.now();
  const held = kept.get(key);
  if (held && held.until > now) return held.version;
  const version = statedVersion(peer, min, timeoutMs);
  kept.delete(key);   // The entry moves to the end, so the first one is the oldest.
  kept.set(key, { until: now + KEPT_MS, version });
  if (kept.size > KEPT_MOST) kept.delete(kept.keys().next().value as string);
  return version;
}
