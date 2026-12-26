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
 *   - Federation relay: the remote rooms and the links to them (./relay.ts)
 *   - Accounts: followAccounts() closes the rooms of an account that is erased or deactivated
 *   - Cleanup + metrics: idle-room reaper, message/peer counters, getStats()
 *
 * @version-history
 *   2026-12-26 — A room made without a level starts at AIMEAT_REALTIME_ROOM_DEFAULT (consumer accounts phase 4).
 *   2026-12-24 — A room made with showAccounts tells everyone who joins and names each participant's account
 *     beside the chosen name; removeParticipant() closes a participant's connections and joinRoom keeps the
 *     account out while the room lives (./removal.ts). A room without the option sends the frames it sent
 *     (security review, items 32.3 and 32.4; Jouni, 2026-12-24).
 *   2026-12-22 — security review portion 32. A room whose storage write fails is not kept; two upgrades
 *     with one new echat name share one room (F-607193faf4); a peer that does not read or keeps
 *     flooding is ended (./peer-socket.ts, F-5d20294cbd, F-df1164abf0); a peer's count goes with the
 *     peer (F-0b704475d3); the rooms of an erased or deactivated account close (F-00685cecac); a
 *     chat message names its peer (F-712aa16731); the federation part moved to ./relay.ts, and a
 *     room's links end with it (F-2cb503b8d1).
 *   2026-12-22 — joinRoom listens for a socket's 'error' before anything else and closes the socket it
 *     refuses (4403 room_full, 4404 room_gone); a refused socket stayed open with no listener, and one
 *     malformed frame on it ended the process (security review portion 32, F-5b5d061e35).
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
import {
  emitChange, onAccountErasedEvent, offAccountErasedEvent, onAccountSessionsCloseEvent, offAccountSessionsCloseEvent,
  type AccountErasedEvent, type AccountSessionsCloseEvent,
} from '../event-bus.js';
import { keepYjsSnapshot, saveYjsSnapshots } from './internal/yjs.js';

/** Live domain for "the room list moved": a room appeared or closed, or a player came or went. */
const ROOMS_DOMAIN = 'realtime-rooms';
import { allowBacklog, sendFrame, PeerRate, FLOOD_CLOSE } from './internal/peer-socket.js';
import { peerNameOf } from './room-input.js';
import { discoverPeerRooms, FederationRelays, ROOM_HISTORY_MAX } from './relay.js';
import { isKeptOut, keepOut, letBackIn, newRemovals, NOBODY, REENTRY_WAIT_MS, REMOVED_CLOSE, type PeerWho, type Reentry } from './removal.js';
import type {
  RealtimeMessage,
  PeerConnection,
  RealtimeRoom,
  RoomChatEntry,
  CreateRoomOpts,
  RealtimeStats,
} from './internal/types.js';

// Re-export the wire + internal types so existing importers keep working.
export type {
  RealtimeMessage,
  PeerConnection,
  RealtimeRoom,
  CreateRoomOpts,
  RealtimeStats,
} from './internal/types.js';

/** What a socket is closed with when joinRoom refuses it. */
const JOIN_REFUSED_CLOSE = {
  full: { code: 4403, reason: 'room_full' },
  gone: { code: 4404, reason: 'room_gone' },
} as const;

/** In a room that shows account names, the field that says whose this peer is; nothing in every other room. */
function accountOf(room: RealtimeRoom, peer: PeerConnection): { account?: string | null } {
  return room.showAccounts ? { account: peer.who.account } : {};
}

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
  private roomsBeingMade = new Map<string, Promise<RealtimeRoom>>(); // room name → the creation in progress
  private roomMessageCache = new Map<string, RoomChatEntry[]>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  // ── Metrics counters ──
  private metricsMessagesIn = 0;
  private metricsMessagesOut = 0;
  private metricsMessagesRejected = 0;
  private metricsRoomsCreated = 0;
  private metricsRoomsClosed = 0;
  private metricsPeakPeers = 0;

  // ── Federation relay ──
  private relays: FederationRelays;

  constructor(
    private config: AimeatConfig,
    private storage: Storage,
  ) {
    this.relays = new FederationRelays(config, (roomId, msg) => this.broadcastToRoom(roomId, '', msg));
  }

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
      isPublic: opts.isPublic ?? this.config.realtimeRoomDefault !== 'private',
      openToVisitors: opts.openToVisitors === true,
      showAccounts: opts.showAccounts === true,
      removals: newRemovals(),
      tags: opts.tags ?? [],
      peers: new Map(),
      yjsSnapshots: new Map(),
      createdAt: now,
      lastActivityAt: now,
    };

    this.rooms.set(room.id, room);

    // Persist to storage. The room is in the map before the write, so the limits above count it; when
    // the write fails the caller has no room, and neither has the map.
    try {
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
    } catch (err) {
      this.disconnectPeers(room);
      this.forgetRoom(room.id);
      throw err;
    }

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

    // A second upgrade for the name while the room is being written gets the same room.
    const inProgress = this.roomsBeingMade.get(name);
    if (inProgress) return inProgress;

    const making = this.createRoom({
      appType: 'echat',
      name,
      createdBy,
      isPublic: false,
      tags: ['echat'],
    }).then(room => {
      this.roomNameIndex.set(name, room.id);
      return room;
    }).finally(() => { this.roomsBeingMade.delete(name); });
    this.roomsBeingMade.set(name, making);
    return making;
  }

  /**
   * `visitor` is true for a socket the upgrade admitted without a credential (a room opened to visitors).
   * `who` is whose socket it is (./removal.ts whoJoins); a caller that leaves it out joins without an account.
   */
  joinRoom(roomId: string, ws: WebSocket, nick: string, visitor = false, who: PeerWho = NOBODY): PeerConnection | null {
    // First, before any return: the upgrade has accepted this socket, and an 'error' event with no
    // listener is thrown, which ends the process. A frame that breaks the protocol is such an event.
    ws.on('error', (err) => { logger.debug('Realtime socket error', { roomId, error: String(err) }); });

    const room = this.rooms.get(roomId);
    if (!room) {
      ws.close(JOIN_REFUSED_CLOSE.gone.code, JOIN_REFUSED_CLOSE.gone.reason);
      return null;
    }

    if (isKeptOut(room.removals, who)) {
      this.sendToWs(ws, { type: 'error', code: 'REMOVED_FROM_ROOM', message: 'The person who made this room removed you from it, so you cannot join it again.' });
      ws.close(REMOVED_CLOSE.code, REMOVED_CLOSE.reason);
      return null;
    }

    if (room.peers.size >= room.maxPeers) {
      this.sendToWs(ws, { type: 'error', code: 'ROOM_FULL', message: 'Room is full' });
      ws.close(JOIN_REFUSED_CLOSE.full.code, JOIN_REFUSED_CLOSE.full.reason);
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
      rate: new PeerRate(),
      ...(visitor ? { visitor: true } : {}),
      who,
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
      .map(p => ({ peerId: p.peerId, nick: p.nick, state: p.state, ...(p.visitor ? { visitor: true } : {}), ...accountOf(room, p) }));

    this.sendToWs(ws, {
      type: 'joined',
      roomId,
      peerId,
      peers: peerList,
      ...(room.showAccounts ? { showAccounts: true } : {}),
      ...accountOf(room, peer),
    });

    // Notify existing peers
    this.broadcastToRoom(roomId, peerId, {
      type: 'peer-joined',
      peerId,
      nick,
      state: {},
      ...(visitor ? { visitor: true } : {}),
      ...accountOf(room, peer),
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
      const history = JSON.stringify({ type: 'history', room: room.name, messages: cache } satisfies RealtimeMessage);
      // It may be larger than what may wait for a peer, and a slow reader takes it all the same.
      allowBacklog(ws, Buffer.byteLength(history));
      sendFrame(ws, history);
    }

    // Register WS handlers. A socket event arrives as no node, so each one runs as THIS node
    // (runAsNode). One node per process in production.
    ws.on('message', (data) => runAsNode(this.config.nodeId, () => {
      // Counted before the message is read, so a refused one costs nothing more (./peer-socket.ts).
      const verdict = peer.rate.take(this.config.realtimeRateLimitPerSecond);
      if (verdict !== 'ok') {
        this.metricsMessagesRejected++;
        if (verdict === 'tell') this.sendToWs(ws, { type: 'error', code: 'RATE_LIMITED', message: 'Too many messages, slow down' });
        if (verdict === 'close' && ws.readyState === 1) ws.close(FLOOD_CLOSE.code, FLOOD_CLOSE.reason);
        return;
      }
      try {
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        if (raw.length > this.config.realtimeMaxMessageSizeBytes) {
          this.sendToWs(ws, { type: 'error', code: 'MESSAGE_TOO_LARGE', message: 'Message exceeds size limit' });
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

  /**
   * Remove a participant at the decision of the room's maker. An account's every connection closes and
   * the account stays out while the room lives; a participant without one is refused for a while; the
   * maker's own connection just closes. The room stays, also when nobody is left in it, because who was
   * removed is held with it: the idle cleanup closes it. Null when there is no such room or participant.
   */
  removeParticipant(roomId: string, peerId: string): { connections: number; reentry: Reentry; until?: Date } | null {
    const room = this.rooms.get(roomId);
    const peer = room?.peers.get(peerId);
    if (!room || !peer) return null;

    const reentry = keepOut(room.removals, room.createdBy, peer.who);
    const leaving = reentry === 'blocked' ? [...room.peers.values()].filter(p => p.who.account === peer.who.account) : [peer];
    for (const p of leaving) {
      keepOut(room.removals, room.createdBy, p.who);
      this.sendToWs(p.ws, { type: 'removed', roomId, message: 'The person who made this room removed you from it.' });
      p.ws.close(REMOVED_CLOSE.code, REMOVED_CLOSE.reason);
      this.removePeer(p.peerId, true);
    }
    room.lastActivityAt = new Date();
    logger.info('Realtime participant removed', { roomId, peerId, connections: leaving.length, reentry });
    return { connections: leaving.length, reentry, ...(reentry === 'limited' ? { until: new Date(Date.now() + REENTRY_WAIT_MS) } : {}) };
  }

  /** `removed`: the room's maker decided it (removeParticipant), so the others are told and the room stays. */
  private removePeer(peerId: string, removed = false): void {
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
        this.sendToWs(p.ws, { type: 'peer-left', peerId, ...(removed ? { removed: true } : {}) });
      }

      // Update storage
      this.storage.updateRealtimeRoom(roomId, {
        peerCount: room.peers.size,
        lastActivityAt: new Date().toISOString(),
      }).catch(err => { logger.warn('joinRoom: continuing after a suppressed failure', { error: String(err) }); });

      // Auto-delete empty rooms
      if (room.peers.size === 0 && !removed) {
        this.forgetRoom(roomId);
        this.storage.deleteRealtimeRoom(roomId).catch(err => { logger.warn('joinRoom: continuing after a suppressed failure', { error: String(err) }); });
        logger.info('Realtime room auto-deleted (empty)', { roomId });
      }
      emitChange(ROOMS_DOMAIN);   // one player fewer, or the room is gone
    }

    this.peerToRoom.delete(peerId);
  }

  /** Everything this process holds for a room beside its peers: the room, its chat history, its name, its relays. */
  private forgetRoom(roomId: string): void {
    this.rooms.delete(roomId);
    this.roomMessageCache.delete(roomId);
    for (const [name, id] of this.roomNameIndex) {
      if (id === roomId) { this.roomNameIndex.delete(name); break; }
    }
    this.relays.closeForRoom(roomId);
  }

  private disconnectPeers(room: RealtimeRoom): void {
    for (const peer of room.peers.values()) {
      this.sendToWs(peer.ws, { type: 'error', code: 'ROOM_CLOSED', message: 'Room has been closed' });
      peer.ws.close();
      this.peerToRoom.delete(peer.peerId);
      this.wsToPerr.delete(peer.ws);
    }
  }

  async closeRoom(roomId: string): Promise<boolean> {
    const room = this.rooms.get(roomId);
    if (!room) return false;

    this.disconnectPeers(room);
    this.forgetRoom(roomId);
    this.metricsRoomsClosed++;
    await this.storage.deleteRealtimeRoom(roomId);
    logger.info('Realtime room closed', { roomId });
    emitChange(ROOMS_DOMAIN);
    return true;
  }

  /**
   * Close every room the account `ghii` or one of its agents opened. A room is held under its
   * creator's name, and the name is released by an erasure.
   */
  closeRoomsOfAccount(ghii: string): number {
    const held = [...this.rooms.values()].filter(r => r.createdBy === ghii || r.createdBy.endsWith(`#${ghii}`));
    for (const room of held) {
      this.closeRoom(room.id).catch(err => { logger.warn('realtime: the record of a closed room was not deleted', { roomId: room.id, error: String(err) }); });
    }
    if (held.length) logger.info('Realtime rooms of a closed account were closed', { account: ghii, closed: held.length });
    return held.length;
  }

  /**
   * Follow the accounts of this node: an erasure and a deactivation reach every process on the event
   * bus, and each closes the rooms it holds, as it does the account's MCP sessions
   * (mcp/session-registry.ts). Ends with shutdown().
   */
  followAccounts(): void {
    onAccountErasedEvent(this.onErased);
    onAccountSessionsCloseEvent(this.onSessionsClosed);
  }

  private onErased = (evt: AccountErasedEvent): void => {
    if (evt.nodeId !== this.config.nodeId) return;
    letBackIn(this.rooms.values(), `${evt.owner}@${evt.nodeId}`);
    runAsNode(this.config.nodeId, () => { this.closeRoomsOfAccount(`${evt.owner}@${evt.nodeId}`); });
  };

  private onSessionsClosed = (evt: AccountSessionsCloseEvent): void => {
    if (evt.ghii.endsWith(`@${this.config.nodeId}`)) runAsNode(this.config.nodeId, () => { this.closeRoomsOfAccount(evt.ghii); });
  };

  // ── Message handling ──

  private handleMessage(peerId: string, roomId: string, msg: RealtimeMessage): void {
    const room = this.rooms.get(roomId);
    // A removed participant's socket may still deliver frames until its close is answered.
    if (!room?.peers.has(peerId)) return;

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
        const chatMsg: RoomChatEntry = {
          sender: peer.nick,
          peerId,
          payload: msg.payload,
          ts: Date.now(),
          ...(peer.visitor ? { visitor: true } : {}),
          ...accountOf(room, peer),
        };
        // Cache for late-joiners
        let cache = this.roomMessageCache.get(roomId);
        if (!cache) {
          cache = [];
          this.roomMessageCache.set(roomId, cache);
        }
        cache.push(chatMsg);
        if (cache.length > ROOM_HISTORY_MAX) {
          cache.shift(); // FIFO eviction
        }
        // Broadcast to all peers in room (including sender for confirmation)
        this.broadcastToRoom(roomId, '', { type: 'chat', room: room.name, ...chatMsg });
        break;
      }

      case 'set-name': {
        const peer = room.peers.get(peerId);
        const name = peerNameOf(msg.name);
        if (peer && name) {
          const oldNick = peer.nick;
          peer.nick = name;
          // Notify room of name change
          this.broadcastToRoom(roomId, '', {
            type: 'participant',
            room: room.name,
            action: 'rename',
            name,
            peerId,
            message: oldNick,  // old name for client display
            count: room.peers.size,
            ...(peer.visitor ? { visitor: true } : {}),
            ...accountOf(room, peer),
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
      if (peer.peerId !== excludePeerId && sendFrame(peer.ws, data)) this.metricsMessagesOut++;
    }
  }

  private sendToWs(ws: WebSocket, msg: RealtimeMessage): void {
    if (ws.readyState === 1) sendFrame(ws, JSON.stringify(msg));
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
        this.forgetRoom(roomId);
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

  handleUpgrade(ws: WebSocket, roomId: string, nick: string, visitor = false, who: PeerWho = NOBODY): PeerConnection | null {
    return this.joinRoom(roomId, ws, peerNameOf(nick) ?? 'anonymous', visitor, who);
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

  /** The public rooms of the active peers (./relay.ts), from an answer everybody who asks shares for a short while. */
  async discoverFederatedRooms(
    peers: Map<string, { url: string; status: string }>,
    filter?: { appType?: string },
  ): Promise<Array<Record<string, unknown>>> {
    return discoverPeerRooms(this.config.nodeId, peers, filter);
  }

  /**
   * Bring the messages of a remote node's room into a local room (./relay.ts). False when there is no
   * such local room; a pair that is linked already keeps its link.
   */
  connectFederationRelay(localRoomId: string, remoteNodeUrl: string, remoteRoomId: string, token: string): boolean {
    if (!this.rooms.has(localRoomId)) return false;
    this.relays.connect(localRoomId, remoteNodeUrl, remoteRoomId, token);
    return true;
  }

  disconnectFederationRelay(localRoomId: string, remoteRoomId: string): void {
    this.relays.disconnect(localRoomId, remoteRoomId);
  }

  async shutdown(): Promise<void> {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }

    offAccountErasedEvent(this.onErased);
    offAccountSessionsCloseEvent(this.onSessionsClosed);

    // Persist Yjs snapshots before shutdown (./yjs.ts)
    await saveYjsSnapshots(this.storage, this.config, [...this.rooms.values()]);

    this.relays.closeAll();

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
