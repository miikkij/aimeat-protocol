/**
 * @file src/services/realtime/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Wire + internal type definitions for the realtime WebSocket room manager —
 *   the message envelope, per-peer connection, room, room-create options, and stats shapes.
 *   Consumed by ./realtime-manager.ts (which re-exports them) and its callers.
 * @structure RealtimeMessage · PeerConnection · RealtimeRoom · CreateRoomOpts · RealtimeStats
 * @version-history
 *   2026-12-04 — A room its creator opened to visitors who are not signed in: openToVisitors on the
 *     room and its create options, visitor on a peer and on the peer entries of joined and peer-joined.
 *   v1.0.0 — 2026-07-13 — Extracted from src/services/realtime-manager.ts (max-file-lines)
 */
import type { WebSocket } from 'ws';

// ── Message types ──

export interface RealtimeMessage {
  type: 'join' | 'leave' | 'presence' | 'signal' | 'broadcast' | 'yjs-sync'
    | 'joined' | 'peer-joined' | 'peer-left' | 'peer-presence' | 'error'
    | 'chat' | 'history' | 'participant' | 'set-name' | 'room-meta';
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
  peers?: Array<{ peerId: string; nick: string; state: Record<string, unknown>; visitor?: boolean }>;
  /** On peer-joined: true when the peer joined without a credential (a visitor room). Absent otherwise. */
  visitor?: boolean;
  code?: string;
  message?: string;
  // echat additions
  room?: string;       // room name (echat)
  sender?: string;     // display name or GAII (echat)
  ts?: number;         // timestamp ms (echat)
  name?: string;       // display name for set-name (echat)
  action?: string;     // 'join' | 'leave' for participant events (echat)
  count?: number;      // participant count (echat)
  messages?: Array<{ sender: string; payload: unknown; ts: number }>;  // history burst
  nodeId?: string;     // node ID for room-meta
  createdAt?: number;  // room creation timestamp for room-meta
  participants?: string[]; // current participant names for room-meta
}

// ── Internal types ──

export interface PeerConnection {
  peerId: string;
  ws: WebSocket;
  nick: string;
  roomId: string;
  state: Record<string, unknown>;
  joinedAt: Date;
  /** True when the socket joined without a credential, which only a room opened to visitors admits. */
  visitor?: boolean;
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
  tags: string[];
  peers: Map<string, PeerConnection>;
  yjsSnapshots: Map<string, string>; // docId → base64 snapshot
  peerMsgTimestamps: Map<string, number[]>; // peerId → recent msg timestamps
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
