/**
 * @file src/services/realtime/relay.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A realtime room and the other nodes of the federation: the rooms a peer node lists, and
 *   the relay that brings a remote room's messages into a local one. Moved out of ./manager.ts
 *   (max-file-lines) with the limits below.
 *
 *   THE LIST. Anyone may ask for the peers' rooms, so the peers are asked at most once in
 *   PEER_ROOMS_TTL_MS for one filter and PEER_ROUNDS_PER_MINUTE times a minute for all filters
 *   together; everybody who asks meanwhile gets that answer. At most PEER_ROOMS_MAX rooms are taken
 *   from one peer (security review portion 32, F-b03235cb49).
 *
 *   THE RELAY. A link is registered before its socket opens, so a disconnect or a second connect finds
 *   it at every moment, and the links of a room end with the room (F-2cb503b8d1). What the remote
 *   room sends has the size limit of a local message and the rate of a whole room, and the socket
 *   takes no frame larger than a remote room's history (F-15eefa51f4).
 * @structure PeerRoomsBusyError · discoverPeerRooms(nodeId, peers, filter) · fetchPeerRooms(url, filter) ·
 *   FederationRelays { connect, disconnect, closeForRoom, closeAll }
 * @usage
 *   const relays = new FederationRelays(config, (roomId, msg) => broadcast(roomId, msg));
 *   relays.connect(localRoomId, 'https://other.example', remoteRoomId, token);
 * @version-history
 *   2027-01-02 — The address is built before the link is registered, so one that cannot be built leaves no link.
 *   2026-12-24 — A home computer is not asked for its rooms.
 *   2026-12-22 — Initial (moved from manager.ts; security review portion 32).
 */
import type { WebSocket } from 'ws';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { runAsNode } from '../../utils/gaii.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { isHomePeer } from '../federation-record/tiers.js';
import { cached } from '../cache.js';
import { rateBuckets } from '../rate-buckets.js';
import type { RealtimeMessage } from './internal/types.js';
import { PeerRate, realtimeMaxPayload } from './internal/peer-socket.js';

type PeerRooms = Array<Record<string, unknown>>;

/** How long the peers' rooms are kept for everybody who asks. */
const PEER_ROOMS_TTL_MS = 15_000;
/** How many times a minute this node asks its peers, whatever filters its callers send. */
const PEER_ROUNDS_PER_MINUTE = 120;
/** The most rooms taken from one peer's answer. A node holds 100 rooms by default. */
const PEER_ROOMS_MAX = 500;

// process-local: each process asks the peers for itself, so two processes ask at most twice as often.
const takeRound = rateBuckets(60_000);

/** The peers were asked too often in the last minute; the caller answers with its own rooms. */
export class PeerRoomsBusyError extends Error {
  constructor() { super('PEER_ROOMS_BUSY'); }
}

/** One peer node's public rooms, each tagged with the node it is on. Empty when the peer does not answer. */
export async function fetchPeerRooms(peerUrl: string, filter?: { appType?: string }): Promise<PeerRooms> {
  const url = new URL('/v1/realtime/rooms', peerUrl);
  if (filter?.appType) url.searchParams.set('app_type', filter.appType);

  try {
    const resp = await peerFetch(url.toString(), {}, { timeoutMs: 5_000 });
    if (!resp.ok) throw new Error(resp.message);
    if (resp.status < 200 || resp.status >= 300) return [];
    const body = resp.json as { data?: { rooms?: PeerRooms } } | undefined;
    const rooms = body?.data?.rooms;
    if (!Array.isArray(rooms)) return [];
    return rooms.slice(0, PEER_ROOMS_MAX).map(r => ({ ...r, origin_node: peerUrl }));
  } catch (err) {
    logger.warn('realtime: a peer\'s rooms were not read, continuing', { error: String(err) });
    return [];
  }
}

/** The public rooms of every active peer, from the shared answer. Throws PeerRoomsBusyError past the round limit. */
export async function discoverPeerRooms(
  nodeId: string, peers: Map<string, { url: string; status: string; tier?: string | null }>, filter?: { appType?: string },
): Promise<PeerRooms> {
  const urls = [...peers.values()].filter(p => p.status === 'active' && !isHomePeer(p)).map(p => p.url).sort();
  if (urls.length === 0) return [];
  // The peers are in the key, so a peer that is linked or paused changes the answer at once.
  const key = `realtime:peer-rooms:${nodeId}:${JSON.stringify([filter?.appType ?? '', urls])}`;
  return cached(key, PEER_ROOMS_TTL_MS, async () => {
    if (!takeRound(nodeId, PEER_ROUNDS_PER_MINUTE).ok) throw new PeerRoomsBusyError();
    return (await Promise.all(urls.map(u => fetchPeerRooms(u, filter)))).flat();
  });
}

/** One link: its socket once there is one, and whether it was ended meanwhile. */
interface RelayLink { localRoomId: string; ws: WebSocket | null; ended: boolean }

/** The most messages an echat room keeps for its late joiners, which a relay gets in one frame when it joins. */
export const ROOM_HISTORY_MAX = 200;

/** What a relayed message may have beside a local one: the sender's id the remote node adds. */
const RELAY_ENVELOPE_CHARS = 256;

export class FederationRelays {
  private links = new Map<string, RelayLink>(); // `${localRoomId}:${remoteRoomId}` → link

  constructor(
    private config: Pick<AimeatConfig, 'nodeId' | 'realtimeMaxMessageSizeBytes' | 'realtimeMaxPeersPerRoom' | 'realtimeRateLimitPerSecond'>,
    private deliver: (localRoomId: string, msg: RealtimeMessage) => void,
  ) { }

  /** Link a remote node's room to a local one. A second connect of the same pair keeps the first. */
  connect(localRoomId: string, remoteNodeUrl: string, remoteRoomId: string, token: string): void {
    const key = `${localRoomId}:${remoteRoomId}`;
    if (this.links.has(key)) return;

    // The token is one the REMOTE node issued, and it travels in the Authorization header: in the URL
    // it was written to the remote reverse proxy's access log (secrets audit 2026-10-09, d3). A
    // node-side client can set a header, so it needs no ticket, and every node version accepts the
    // header on this upgrade.
    const wsUrl = remoteNodeUrl.replace(/^http/, 'ws') + `/v1/realtime/ws?room=${encodeURIComponent(remoteRoomId)}&nick=${encodeURIComponent(`relay:${this.config.nodeId}`)}`;

    const link: RelayLink = { localRoomId, ws: null, ended: false };
    this.links.set(key, link);

    // Imported here to avoid bundling issues.
    import('ws').then(({ default: WsConstructor }) => {
      if (link.ended) return;   // disconnected, or its room closed, before the socket was made
      const remoteWs = new WsConstructor(wsUrl, {
        headers: { Authorization: `Bearer ${token}` },
        // The largest frame a remote room sends is what it kept: its history, and its peers with their state.
        maxPayload: realtimeMaxPayload(this.config.realtimeMaxMessageSizeBytes) * (ROOM_HISTORY_MAX + this.config.realtimeMaxPeersPerRoom),
      });
      link.ws = remoteWs;

      remoteWs.on('open', () => {
        logger.info('Federation relay connected', { localRoomId, remoteRoomId, remoteNodeUrl });
      });

      const rate = new PeerRate();
      remoteWs.on('message', (data) => runAsNode(this.config.nodeId, () => {
        if (link.ended) return;
        // One relay brings what a whole remote room says, so it has the rate of a full room.
        if (rate.take(this.config.realtimeRateLimitPerSecond * this.config.realtimeMaxPeersPerRoom) !== 'ok') return;
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        if (raw.length > this.config.realtimeMaxMessageSizeBytes + RELAY_ENVELOPE_CHARS) return;
        try {
          const msg: RealtimeMessage = JSON.parse(raw);
          // Only relay broadcasts and yjs-sync from remote — skip join/leave/presence
          if (msg.type === 'broadcast' || msg.type === 'yjs-sync') {
            msg.from = `relay:${msg.from ?? 'unknown'}`;
            this.deliver(localRoomId, msg);
          }
        } catch (err) {
          logger.debug('Federation relay: a message that is not JSON was skipped', { localRoomId, remoteRoomId, error: String(err) });
        }
      }));

      remoteWs.on('close', () => {
        // A new link of the same pair may already stand in its place.
        if (this.links.get(key) === link) this.links.delete(key);
        link.ended = true;
        logger.info('Federation relay disconnected', { localRoomId, remoteRoomId });
      });

      remoteWs.on('error', (err) => {
        logger.warn('Federation relay error', { localRoomId, remoteRoomId, error: (err as Error).message });
        remoteWs.close();
      });
    }).catch(err => {
      if (this.links.get(key) === link) this.links.delete(key);
      link.ended = true;
      logger.warn('Failed to create federation relay', { error: (err as Error).message });
    });
  }

  disconnect(localRoomId: string, remoteRoomId: string): void {
    this.end(`${localRoomId}:${remoteRoomId}`);
  }

  /** The room is gone, so what it was linked to has nobody to bring messages to. */
  closeForRoom(localRoomId: string): void {
    for (const [key, link] of [...this.links]) if (link.localRoomId === localRoomId) this.end(key);
  }

  closeAll(): void {
    for (const key of [...this.links.keys()]) this.end(key);
  }

  /** End one link whatever its socket is doing: not made yet, connecting, or open. */
  private end(key: string): void {
    const link = this.links.get(key);
    if (!link) return;
    this.links.delete(key);
    link.ended = true;
    link.ws?.close();
  }
}
