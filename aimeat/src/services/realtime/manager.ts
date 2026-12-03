/**
 * @file src/services/realtime/manager.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In-memory WebSocket room manager for realtime apps — rooms, peers, presence/signal
 *   relay, Yjs collaborative-doc sync, echat chat with history cache, per-peer rate limiting,
 *   idle cleanup, metrics, and cross-node federation relays.
 *
 * @structure
 *   - RealtimeMessage / PeerConnection / RealtimeRoom / RealtimeStats: wire + internal types
 *   - RealtimeManager: room lifecycle (create/join/close, auto-delete empty), message routing, broadcast
 *   - Yjs snapshots: store latest update per doc, persist to memory, reload on demand
 *   - Federation relay: fetch/discover remote rooms, bridge a local room to a remote node's room
 *   - Cleanup + metrics: idle-room reaper, message/peer counters, getStats()
 *
 * @version-history
 *   2026-12-04 — A room carries openToVisitors, and a peer that joined without a credential is marked
 *     visitor: its entry in joined and peer-joined says so, and a document update it sends is relayed
 *     and never kept, so nothing a visitor sent is filed under the room's creator at shutdown.
 *   2026-10-31 — createRoom refuses past realtime.rooms_per_owner (OwnerRoomLimitError): one owner and
 *     their agents hold a share of the rooms, inside realtime.max_rooms (secaudit2026oct31w2 round 10,
 *     f-2026aug-dos-ratelimit-3). Open rooms stay.
 *   2026-10-27 — secaudit2026oct26: a room keeps the state of at most realtime.max_docs_per_room
 *     documents and tells the sender of one more (DOC_LIMIT_REACHED, still relayed); an anonymous
 *     echat room keeps none. The shutdown write moved to ./realtime-yjs.ts and skips echat rooms.
 *   2026-10-16 — A failed snapshot write is logged with errorFields(err) (QA audit E1-04).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-07-13 — Wire + internal types extracted to ./realtime-types.ts (max-file-lines)
 *   v1.2.0 — 2026-09-08 — Deleted two members nothing called: getRoomCount() (getStats().rooms is
 *     the reader everywhere) and loadYjsSnapshot() (the reload half of a persistence path whose
 *     write half runs on shutdown only). Found while writing test/e2e-realtime-rooms.ts, the first
 *     suite in this repo to open a realtime socket at all. Until it, 23 of this class's 28 members
 *     ran in no test, which is how two of them could be dead without anybody noticing.
 *   v1.3.0 — 2026-09-26 — The frame, close and error handlers of a peer's socket run as this node
 *     (runAsNode, utils/gaii.ts), also in a process that serves more than one node. One node per
 *     process in production, so nothing there changes.
 *   v1.4.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.5.0 — 2026-10-09 — The federation relay sends the remote node's token in an Authorization
 *     header on the upgrade instead of ?token= in the URL (secrets audit 2026-10-09, d3); the room id
 *     and nick in the URL are encoded.
 *   v1.6.0 — 2026-10-22 — The room list's live domain `realtime-rooms`: a room created, closed or
 *     cleaned up, and a player joining or leaving, emit it (apps holding social:read hear it through
 *     AIMEAT.live), so a lobby follows the rooms instead of waiting for a Refresh.
 */
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { runAsNode, isSameOwner } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { keepYjsSnapshot, saveYjsSnapshots } from './yjs.js';

/** Live domain for "the room list moved": a room appeared or closed, or a player came or went. */
const ROOMS_DOMAIN = 'realtime-rooms';
import { peerFetch } from '../../utils/peer-fetch.js';
import type {
  RealtimeMessage,
  PeerConnection,
  RealtimeRoom,
  CreateRoomOpts,
  RealtimeStats,
} from './types.js';

// Re-export the wire + internal types so existing importers keep working.
export type {
  RealtimeMessage,
  PeerConnection,
  RealtimeRoom,
  CreateRoomOpts,
  RealtimeStats,
} from './types.js';

/** createRoom refuses past realtime.rooms_per_owner: the rooms the caller's owner holds, and the limit. */
export class OwnerRoomLimitError extends Error {
  constructor(public readonly roomIds: string[], public readonly limit: number) {
    super('OWNER_ROOM_LIMIT_REACHED');
  }
}

export class RealtimeManager {
  private rooms = new Map<string, RealtimeRoom>();
  private peerToRoom = new Map<string, string>(); // peerId → roomId
  private wsToPerr = new Map<WebSocket, string>(); // ws → peerId
  private roomNameIndex = new Map<string, string>(); // room name → room UUID
  private roomMessageCache = new Map<string, Array<{ sender: string; payload: unknown; ts: number }>>();
  private static readonly ECHAT_MAX_CACHED_MESSAGES = 200;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private static readonly RATE_LIMIT_WINDOW_MS = 1000;

  // ── Metrics counters ──
  private metricsMessagesIn = 0;
  private metricsMessagesOut = 0;
  private metricsMessagesRejected = 0;
  private metricsRoomsCreated = 0;
  private metricsRoomsClosed = 0;
  private metricsPeakPeers = 0;

  // ── Federation relay ──
  private federatedRelays = new Map<string, WebSocket>(); // nodeId → WS to remote node

  constructor(
    private config: AimeatConfig,
    private storage: Storage,
  ) { }

  // ── Room lifecycle ──

  async createRoom(opts: CreateRoomOpts): Promise<RealtimeRoom> {
    if (this.rooms.size >= this.config.realtimeMaxRooms) {
      throw new Error('ROOM_LIMIT_REACHED');
    }
    // One owner and their agents hold at most realtime.rooms_per_owner rooms, inside the node cap, so
    // one account cannot take every room. The anonymous echat creator names no owner and has its own
    // share (realtime-upgrade-guards.ts EchatDoor).
    const perOwner = this.config.realtimeRoomsPerOwner;
    if (perOwner > 0 && opts.createdBy.includes('@')) {
      const held = [...this.rooms.values()].filter(r => r.createdBy.includes('@') && isSameOwner(r.createdBy, opts.createdBy));
      if (held.length >= perOwner) throw new OwnerRoomLimitError(held.map(r => r.id), perOwner);
    }

    const now = new Date();
    const room: RealtimeRoom = {
      id: randomUUID(),
      appType: opts.appType,
      name: opts.name,
      createdBy: opts.createdBy,
      maxPeers: Math.min(opts.maxPeers ?? this.config.realtimeMaxPeersPerRoom, this.config.realtimeMaxPeersPerRoom),
      isPublic: opts.isPublic ?? true,
      openToVisitors: opts.openToVisitors === true,
      tags: opts.tags ?? [],
      peers: new Map(),
      yjsSnapshots: new Map(),
      peerMsgTimestamps: new Map(),
      createdAt: now,
      lastActivityAt: now,
    };

    this.rooms.set(room.id, room);

    // Persist to storage
    await this.storage.createRealtimeRoom({
      id: room.id,
      appType: room.appType,
      name: room.name,
      createdBy: room.createdBy,
      maxPeers: room.maxPeers,
      isPublic: room.isPublic,
      tags: room.tags,
      peerCount: 0,
      createdAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
    });

    this.metricsRoomsCreated++;
    this.updatePeakPeers();
    logger.info('Realtime room created', { roomId: room.id, appType: room.appType });
    emitChange(ROOMS_DOMAIN);
    return room;
  }

  async getOrCreateRoomByName(name: string, createdBy: string): Promise<RealtimeRoom> {
    // Validate room name: 1-64 chars, alphanumeric + hyphens
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(name)) {
      throw new Error('INVALID_ROOM_NAME');
    }

    const existingId = this.roomNameIndex.get(name);
    if (existingId) {
      const room = this.rooms.get(existingId);
      if (room) return room;
      // Stale index entry — clean up
      this.roomNameIndex.delete(name);
    }

    const room = await this.createRoom({
      appType: 'echat',
      name,
      createdBy,
      isPublic: false,
      tags: ['echat'],
    });
    this.roomNameIndex.set(name, room.id);
    return room;
  }

  /** `visitor` is true for a socket the upgrade admitted without a credential (a room opened to visitors). */
  joinRoom(roomId: string, ws: WebSocket, nick: string, visitor = false): PeerConnection | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    if (room.peers.size >= room.maxPeers) {
      this.sendToWs(ws, { type: 'error', code: 'ROOM_FULL', message: 'Room is full' });
      return null;
    }

    const peerId = randomUUID();
    const peer: PeerConnection = {
      peerId,
      ws,
      nick,
      roomId,
      state: {},
      joinedAt: new Date(),
      ...(visitor ? { visitor: true } : {}),
    };

    room.peers.set(peerId, peer);
    room.lastActivityAt = new Date();
    this.peerToRoom.set(peerId, roomId);
    this.wsToPerr.set(ws, peerId);
    emitChange(ROOMS_DOMAIN);   // a lobby shows the player count

    // Update storage peer count
    this.storage.updateRealtimeRoom(roomId, {
      peerCount: room.peers.size,
      lastActivityAt: room.lastActivityAt.toISOString(),
    }).catch(err => { logger.warn('joinRoom: continuing after a suppressed failure', { error: String(err) }); });

    // Notify the new peer
    const peerList = [...room.peers.values()]
      .filter(p => p.peerId !== peerId)
      .map(p => ({ peerId: p.peerId, nick: p.nick, state: p.state, ...(p.visitor ? { visitor: true } : {}) }));

    this.sendToWs(ws, {
      type: 'joined',
      roomId,
      peerId,
      peers: peerList,
    });

    // Notify existing peers
    this.broadcastToRoom(roomId, peerId, {
      type: 'peer-joined',
      peerId,
      nick,
      state: {},
      ...(visitor ? { visitor: true } : {}),
    });

    // Broadcast echat participant join event
    this.broadcastToRoom(roomId, peerId, {
      type: 'participant',
      room: room.name,
      action: 'join',
      name: nick,
      count: room.peers.size,
    });

    // Send room-meta for echat clients (needed for key derivation salt)
    this.sendToWs(ws, {
      type: 'room-meta',
      room: room.name,
      roomId,
      nodeId: this.config.nodeId,
      createdAt: room.createdAt.getTime(),
      participants: [...room.peers.values()].map(p => p.nick),
    });

    // Send cached message history for echat rooms
    const cache = this.roomMessageCache.get(roomId);
    if (cache && cache.length > 0) {
      this.sendToWs(ws, {
        type: 'history',
        room: room.name,
        messages: cache,
      });
    }

    // Register WS handlers. A socket event arrives as no node, so each one runs as THIS node
    // (runAsNode). One node per process in production.
    ws.on('message', (data) => runAsNode(this.config.nodeId, () => {
      try {
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        if (raw.length > this.config.realtimeMaxMessageSizeBytes) {
          this.sendToWs(ws, { type: 'error', code: 'MESSAGE_TOO_LARGE', message: 'Message exceeds size limit' });
          return;
        }
        // Per-peer rate limiting
        if (this.isRateLimited(room, peerId)) {
          this.metricsMessagesRejected++;
          this.sendToWs(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Too many messages, slow down' });
          return;
        }
        this.metricsMessagesIn++;
        const msg: RealtimeMessage = JSON.parse(raw);
        this.handleMessage(peerId, roomId, msg);
      // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
      } catch {
        this.sendToWs(ws, { type: 'error', code: 'INVALID_MESSAGE', message: 'Could not parse message' });
      }
    }));

    ws.on('close', () => runAsNode(this.config.nodeId, () => this.removePeer(peerId)));
    ws.on('error', () => runAsNode(this.config.nodeId, () => this.removePeer(peerId)));

    this.updatePeakPeers();
    logger.info('Peer joined room', { roomId, peerId, nick });
    return peer;
  }

  private removePeer(peerId: string): void {
    const roomId = this.peerToRoom.get(peerId);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (room) {
      const peer = room.peers.get(peerId);
      if (peer) {
        this.wsToPerr.delete(peer.ws);
      }

      // Broadcast participant leave for echat
      const leavingPeer = room.peers.get(peerId);
      if (leavingPeer) {
        this.broadcastToRoom(roomId, peerId, {
          type: 'participant',
          room: room.name,
          action: 'leave',
          name: leavingPeer.nick,
          count: room.peers.size - 1,
        });
      }

      room.peers.delete(peerId);

      // Notify remaining peers
      for (const p of room.peers.values()) {
        this.sendToWs(p.ws, { type: 'peer-left', peerId });
      }

      // Update storage
      this.storage.updateRealtimeRoom(roomId, {
        peerCount: room.peers.size,
        lastActivityAt: new Date().toISOString(),
      }).catch(err => { logger.warn('joinRoom: continuing after a suppressed failure', { error: String(err) }); });

      // Auto-delete empty rooms
      if (room.peers.size === 0) {
        // Clean up echat caches
        this.roomMessageCache.delete(roomId);
        // Remove name index entry
        for (const [name, id] of this.roomNameIndex) {
          if (id === roomId) { this.roomNameIndex.delete(name); break; }
        }
        this.rooms.delete(roomId);
        this.storage.deleteRealtimeRoom(roomId).catch(err => { logger.warn('joinRoom: continuing after a suppressed failure', { error: String(err) }); });
        logger.info('Realtime room auto-deleted (empty)', { roomId });
      }
      emitChange(ROOMS_DOMAIN);   // one player fewer, or the room is gone
    }

    this.peerToRoom.delete(peerId);
  }

  async closeRoom(roomId: string): Promise<boolean> {
    const room = this.rooms.get(roomId);
    if (!room) return false;

    // Disconnect all peers
    for (const peer of room.peers.values()) {
      this.sendToWs(peer.ws, { type: 'error', code: 'ROOM_CLOSED', message: 'Room has been closed' });
      peer.ws.close();
      this.peerToRoom.delete(peer.peerId);
      this.wsToPerr.delete(peer.ws);
    }

    // Clean up echat caches before room deletion
    this.roomMessageCache.delete(roomId);
    for (const [name, id] of this.roomNameIndex) {
      if (id === roomId) { this.roomNameIndex.delete(name); break; }
    }

    this.rooms.delete(roomId);
    this.metricsRoomsClosed++;
    await this.storage.deleteRealtimeRoom(roomId);
    logger.info('Realtime room closed', { roomId });
    emitChange(ROOMS_DOMAIN);
    return true;
  }

  // ── Message handling ──

  private handleMessage(peerId: string, roomId: string, msg: RealtimeMessage): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    room.lastActivityAt = new Date();

    switch (msg.type) {
      case 'presence': {
        const peer = room.peers.get(peerId);
        if (peer && msg.state) {
          peer.state = msg.state;
          this.broadcastToRoom(roomId, peerId, {
            type: 'peer-presence',
            peerId,
            state: msg.state,
          });
        }
        break;
      }

      case 'signal': {
        if (!msg.to) return;
        const target = room.peers.get(msg.to);
        if (target) {
          this.sendToWs(target.ws, {
            type: 'signal',
            from: peerId,
            payload: msg.payload,
          });
        }
        break;
      }

      case 'broadcast': {
        this.broadcastToRoom(roomId, peerId, {
          type: 'broadcast',
          from: peerId,
          payload: msg.payload,
        });
        break;
      }

      case 'yjs-sync': {
        if (!msg.docId) return;

        // If peer requests full document state, send stored snapshot
        if (msg.requestState) {
          const snapshot = room.yjsSnapshots.get(msg.docId);
          if (snapshot) {
            const peer = room.peers.get(peerId);
            if (peer) {
              this.sendToWs(peer.ws, {
                type: 'yjs-sync',
                from: '__server__',
                docId: msg.docId,
                update: snapshot,
              });
            }
          }
          return;
        }

        // Store latest update as snapshot for late-joining peers, up to the room's document limit
        // (./realtime-yjs.ts). A document past it is still relayed below. A visitor's update is relayed
        // and not kept: the kept state is filed under the room's creator at shutdown.
        if (msg.update && !room.peers.get(peerId)?.visitor && !keepYjsSnapshot(room, msg.docId, msg.update, this.config.realtimeMaxDocsPerRoom)) {
          const peer = room.peers.get(peerId);
          if (peer) {
            this.sendToWs(peer.ws, {
              type: 'error', code: 'DOC_LIMIT_REACHED',
              message: `This room keeps the state of ${this.config.realtimeMaxDocsPerRoom} documents for players who join later, and this is one more. It was sent to the room; a player who joins later does not get it.`,
            });
          }
        }

        // Broadcast update to other peers
        this.broadcastToRoom(roomId, peerId, {
          type: 'yjs-sync',
          from: peerId,
          docId: msg.docId,
          update: msg.update,
        });
        break;
      }

      case 'chat': {
        const peer = room.peers.get(peerId);
        if (!peer) break;
        const chatMsg = {
          sender: peer.nick,
          payload: msg.payload,
          ts: Date.now(),
        };
        // Cache for late-joiners
        let cache = this.roomMessageCache.get(roomId);
        if (!cache) {
          cache = [];
          this.roomMessageCache.set(roomId, cache);
        }
        cache.push(chatMsg);
        if (cache.length > RealtimeManager.ECHAT_MAX_CACHED_MESSAGES) {
          cache.shift(); // FIFO eviction
        }
        // Broadcast to all peers in room (including sender for confirmation)
        for (const p of room.peers.values()) {
          if (p.ws.readyState === 1) {
            p.ws.send(JSON.stringify({
              type: 'chat',
              room: room.name,
              sender: peer.nick,
              payload: msg.payload,
              ts: chatMsg.ts,
            }));
            this.metricsMessagesOut++;
          }
        }
        break;
      }

      case 'set-name': {
        const peer = room.peers.get(peerId);
        if (peer && msg.name) {
          const oldNick = peer.nick;
          peer.nick = msg.name;
          // Notify room of name change
          this.broadcastToRoom(roomId, '', {
            type: 'participant',
            room: room.name,
            action: 'rename',
            name: msg.name,
            peerId,
            message: oldNick,  // old name for client display
            count: room.peers.size,
          });
        }
        break;
      }

      case 'leave': {
        const peer = room.peers.get(peerId);
        if (peer) {
          peer.ws.close();
          this.removePeer(peerId);
        }
        break;
      }

      default:
        // Unknown message type — ignore
        break;
    }
  }

  private broadcastToRoom(roomId: string, excludePeerId: string, msg: RealtimeMessage): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const data = JSON.stringify(msg);
    for (const peer of room.peers.values()) {
      if (peer.peerId !== excludePeerId && peer.ws.readyState === 1) {
        peer.ws.send(data);
        this.metricsMessagesOut++;
      }
    }
  }

  private sendToWs(ws: WebSocket, msg: RealtimeMessage): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(msg));
    }
  }

  // ── Rate limiting ──

  private isRateLimited(room: RealtimeRoom, peerId: string): boolean {
    const now = Date.now();
    const timestamps = room.peerMsgTimestamps.get(peerId) ?? [];
    const cutoff = now - RealtimeManager.RATE_LIMIT_WINDOW_MS;
    const recent = timestamps.filter(t => t > cutoff);
    recent.push(now);
    room.peerMsgTimestamps.set(peerId, recent);
    return recent.length > this.config.realtimeRateLimitPerSecond;
  }

  // ── Discovery ──

  listRooms(filter?: { appType?: string; tag?: string }): RealtimeRoom[] {
    let rooms = [...this.rooms.values()].filter(r => r.isPublic);
    if (filter?.appType) rooms = rooms.filter(r => r.appType === filter.appType);
    if (filter?.tag) rooms = rooms.filter(r => r.tags.includes(filter.tag!));
    return rooms;
  }

  /** List ALL rooms (including private) — for admin/operator use only. */
  listAllRooms(): RealtimeRoom[] {
    return [...this.rooms.values()];
  }

  getRoom(roomId: string): RealtimeRoom | null {
    return this.rooms.get(roomId) ?? null;
  }

  // ── Cleanup ──

  startCleanupJob(): void {
    if (this.cleanupInterval) return;

    this.cleanupInterval = setInterval(() => {
      this.cleanupInactiveRooms();
    }, 60_000); // Check every minute

    logger.info('Realtime room cleanup job started');
  }

  cleanupInactiveRooms(): number {
    const now = Date.now();
    const maxIdle = this.config.realtimeRoomIdleTimeoutMs;
    let cleaned = 0;

    for (const [roomId, room] of this.rooms) {
      if (room.peers.size === 0 && now - room.lastActivityAt.getTime() > maxIdle) {
        this.rooms.delete(roomId);
        this.storage.deleteRealtimeRoom(roomId).catch(err => { logger.warn('cleanupInactiveRooms: continuing after a suppressed failure', { error: String(err) }); });
        cleaned++;
      }
    }

    if (cleaned > 0) {
      logger.info(`Cleaned up ${cleaned} idle realtime rooms`);
      emitChange(ROOMS_DOMAIN);
    }
    return cleaned;
  }

  // ── WS connection handler (called from index.ts upgrade) ──

  handleUpgrade(ws: WebSocket, roomId: string, nick: string, visitor = false): PeerConnection | null {
    return this.joinRoom(roomId, ws, nick, visitor);
  }

  // ── Metrics ──

  private updatePeakPeers(): void {
    let totalPeers = 0;
    for (const room of this.rooms.values()) {
      totalPeers += room.peers.size;
    }
    if (totalPeers > this.metricsPeakPeers) {
      this.metricsPeakPeers = totalPeers;
    }
  }

  getStats(): RealtimeStats {
    let totalPeers = 0;
    for (const room of this.rooms.values()) {
      totalPeers += room.peers.size;
    }
    return {
      rooms: this.rooms.size,
      peers: totalPeers,
      messagesIn: this.metricsMessagesIn,
      messagesOut: this.metricsMessagesOut,
      messagesRejected: this.metricsMessagesRejected,
      roomsCreated: this.metricsRoomsCreated,
      roomsClosed: this.metricsRoomsClosed,
      peakConcurrentPeers: this.metricsPeakPeers,
    };
  }

  // ── Federation relay ──

  /**
   * Fetch public rooms from a remote peer node for cross-node discovery.
   */
  async fetchRemoteRooms(peerUrl: string, filter?: { appType?: string }): Promise<Array<Record<string, unknown>>> {
    const url = new URL('/v1/realtime/rooms', peerUrl);
    if (filter?.appType) url.searchParams.set('app_type', filter.appType);

    try {
      const resp = await peerFetch(url.toString(), {}, { timeoutMs: 5_000 });
      if (!resp.ok) throw new Error(resp.message);
      if (resp.status < 200 || resp.status >= 300) return [];
      const body = resp.json as { data?: { rooms?: Array<Record<string, unknown>> } } | undefined;
      const rooms = body?.data?.rooms;
      if (!Array.isArray(rooms)) return [];
      // Tag each room with origin node
      return rooms.map(r => ({ ...r, origin_node: peerUrl }));
    } catch (err) {
      logger.warn('realtime-manager: suppressed failure, continuing', { error: String(err) });
      return [];
    }
  }

  /**
   * Discover rooms across all federated peer nodes.
   */
  async discoverFederatedRooms(
    peers: Map<string, { url: string; status: string }>,
    filter?: { appType?: string },
  ): Promise<Array<Record<string, unknown>>> {
    const activePeers = [...peers.values()].filter(p => p.status === 'active');
    const fetches = activePeers.map(p => this.fetchRemoteRooms(p.url, filter));
    const results = await Promise.allSettled(fetches);

    const remoteRooms: Array<Record<string, unknown>> = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        remoteRooms.push(...r.value);
      }
    }
    return remoteRooms;
  }

  /**
   * Connect a federation relay WebSocket to a remote node's room.
   * Messages from that room are re-broadcast to the local room.
   */
  connectFederationRelay(localRoomId: string, remoteNodeUrl: string, remoteRoomId: string, token: string): boolean {
    const room = this.rooms.get(localRoomId);
    if (!room) return false;

    const relayKey = `${localRoomId}:${remoteRoomId}`;
    if (this.federatedRelays.has(relayKey)) return true; // Already connected

    // Connect to remote WS (dynamic import to avoid bundling issues). The token is one the REMOTE node
    // issued, and it travels in the Authorization header: in the URL it was written to the remote
    // reverse proxy's access log (secrets audit 2026-10-09, d3). A node-side client can set a header,
    // so it needs no ticket, and every node version accepts the header on this upgrade.
    const wsUrl = remoteNodeUrl.replace(/^http/, 'ws') + `/v1/realtime/ws?room=${encodeURIComponent(remoteRoomId)}&nick=${encodeURIComponent(`relay:${this.config.nodeId}`)}`;

    import('ws').then(({ default: WsConstructor }) => {
      const remoteWs = new WsConstructor(wsUrl, { headers: { Authorization: `Bearer ${token}` } });

      remoteWs.on('open', () => {
        this.federatedRelays.set(relayKey, remoteWs);
        logger.info('Federation relay connected', { localRoomId, remoteRoomId, remoteNodeUrl });
      });

      remoteWs.on('message', (data) => {
        try {
          const raw = typeof data === 'string' ? data : data.toString('utf-8');
          const msg: RealtimeMessage = JSON.parse(raw);
          // Only relay broadcasts and yjs-sync from remote — skip join/leave/presence
          if (msg.type === 'broadcast' || msg.type === 'yjs-sync') {
            msg.from = `relay:${msg.from ?? 'unknown'}`;
            this.broadcastToRoom(localRoomId, '', msg);
          }
        // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
        } catch {
          // Skip unparseable messages
        }
      });

      remoteWs.on('close', () => {
        this.federatedRelays.delete(relayKey);
        logger.info('Federation relay disconnected', { localRoomId, remoteRoomId });
      });

      remoteWs.on('error', (err) => {
        logger.warn('Federation relay error', { localRoomId, remoteRoomId, error: (err as Error).message });
        remoteWs.close();
      });
    }).catch(err => {
      logger.warn('Failed to create federation relay', { error: (err as Error).message });
    });

    return true;
  }

  disconnectFederationRelay(localRoomId: string, remoteRoomId: string): void {
    const relayKey = `${localRoomId}:${remoteRoomId}`;
    const ws = this.federatedRelays.get(relayKey);
    if (ws) {
      ws.close();
      this.federatedRelays.delete(relayKey);
    }
  }

  async shutdown(): Promise<void> {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }

    // Persist Yjs snapshots before shutdown (./realtime-yjs.ts)
    await saveYjsSnapshots(this.storage, this.rooms.values());

    // Close federation relays
    for (const ws of this.federatedRelays.values()) {
      ws.close();
    }
    this.federatedRelays.clear();

    for (const room of this.rooms.values()) {
      for (const peer of room.peers.values()) {
        peer.ws.close();
      }
    }

    this.rooms.clear();
    this.peerToRoom.clear();
    this.wsToPerr.clear();

    logger.info('RealtimeManager shut down');
  }
}
