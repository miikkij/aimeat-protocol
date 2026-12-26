/**
 * @file src/services/realtime/internal/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wire + internal type definitions for the realtime WebSocket room manager —
 *   the message envelope, per-peer connection, room, room-create options, and stats shapes.
 *   Consumed by ./realtime-manager.ts (which re-exports them) and its callers.
 * @structure RealtimeMessage · PeerConnection · RealtimeRoom · CreateRoomOpts · RealtimeStats
 * @version-history
 *   2026-12-24 — A room may show its participants' accounts (showAccounts on the room and on joined, account
 *     on a peer and its frames), and a participant can be removed (the removed frame, removed on peer-left,
 *     the room's removals) (security review, items 32.3 and 32.4; Jouni, 2026-12-24).
 *   2026-12-22 — A chat message and its history entry name the sender's peer (peerId, visitor); a peer
 *     holds its own message count (rate) in place of the room's list of times (security review
 *     portion 32, F-712aa16731, F-df1164abf0, F-0b704475d3).
 *   2026-12-04 — A room its creator opened to visitors who are not signed in: openToVisitors on the
 *     room and its create options, visitor on a peer and on the peer entries of joined and peer-joined.
 *   v1.0.0 — 2026-07-13 — Extracted from src/services/realtime-manager.ts (max-file-lines)
 */
import type { WebSocket } from 'ws';
import type { PeerRate } from './peer-socket.js';
import type { PeerWho, RoomRemovals } from '../removal.js';

// ── Message types ──

export interface RealtimeMessage {
  type: 'join' | 'leave' | 'presence' | 'signal' | 'broadcast' | 'yjs-sync'
    | 'joined' | 'peer-joined' | 'peer-left' | 'peer-presence' | 'error'
    | 'chat' | 'history' | 'participant' | 'set-name' | 'room-meta' | 'removed';
  roomId?: string;
  peerId?: string;
  nick?: string;
  to?: string;
  from?: string;
  state?: Record<string, unknown>;
  payload?: unknown;
  docId?: string;
  update?: string;  // base64 Yjs update
  requestState?: boolean; // Yjs: peer requesting full document state
  peers?: Array<{ peerId: string; nick: string; state: Record<string, unknown>; visitor?: boolean; account?: string | null }>;
  /** On peer-joined, chat and a rename: true when the peer joined without a credential (a visitor room). Absent otherwise. */
  visitor?: boolean;
  /** On joined: the room shows account names. Absent in every other room. */
  showAccounts?: boolean;
  /** In a room that shows account names: the participant's account, null without one. Absent in every other room. */
  account?: string | null;
  /** On peer-left: the room's maker removed the participant. Absent when it left by itself. */
  removed?: boolean;
  code?: string;
  message?: string;
  // echat additions
  room?: string;       // room name (echat)
  sender?: string;     // display name or GAII (echat)
  ts?: number;         // timestamp ms (echat)
  name?: string;       // display name for set-name (echat)
  action?: string;     // 'join' | 'leave' for participant events (echat)
  count?: number;      // participant count (echat)
  messages?: RoomChatEntry[];  // history burst
  nodeId?: string;     // node ID for room-meta
  createdAt?: number;  // room creation timestamp for room-meta
  participants?: string[]; // current participant names for room-meta
}

/**
 * One chat message as a room keeps and sends it. `sender` is the name the app gave its player;
 * `peerId` is the connection that sent it, set by the node, so two peers of one name can be told apart.
 */
export interface RoomChatEntry { sender: string; peerId: string; payload: unknown; ts: number; visitor?: boolean; account?: string | null }

// ── Internal types ──

export interface PeerConnection {
  peerId: string;
  ws: WebSocket;
  nick: string;
  roomId: string;
  state: Record<string, unknown>;
  joinedAt: Date;
  /** How many messages it sent this second (./peer-socket.ts). */
  rate: PeerRate;
  /** True when the socket joined without a credential, which only a room opened to visitors admits. */
  visitor?: boolean;
  /** The account behind the socket, or where it came from (./removal.ts). Sent to the room only when it shows accounts. */
  who: PeerWho;
}

export interface RealtimeRoom {
  id: string;
  appType: string;
  name: string;
  createdBy: string;
  maxPeers: number;
  isPublic: boolean;
  /**
   * The creator opened this room to connections that carry no credential. Held in this process only,
   * as the room itself is: the stored row is a count for the admin page and is never read back.
   */
  openToVisitors: boolean;
  /** The creator chose at creation that everyone in the room sees each participant's account. */
  showAccounts: boolean;
  /** Whom the creator removed, held with the room and gone with it (./removal.ts). */
  removals: RoomRemovals;
  tags: string[];
  peers: Map<string, PeerConnection>;
  yjsSnapshots: Map<string, string>; // docId → base64 snapshot
  createdAt: Date;
  lastActivityAt: Date;
}

export interface CreateRoomOpts {
  appType: string;
  name: string;
  createdBy: string;
  maxPeers?: number;
  isPublic?: boolean;
  openToVisitors?: boolean;
  showAccounts?: boolean;
  tags?: string[];
}

export interface RealtimeStats {
  rooms: number;
  peers: number;
  messagesIn: number;
  messagesOut: number;
  messagesRejected: number;
  roomsCreated: number;
  roomsClosed: number;
  peakConcurrentPeers: number;
}
