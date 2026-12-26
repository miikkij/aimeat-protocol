/**
 * @file src/services/realtime/internal/peer-socket.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the room manager does with one peer's socket: send a frame to it, and count the
 *   frames that come from it.
 *
 *   SENDING. The ws library keeps in this process's memory whatever the peer's network has not taken.
 *   A peer that stopped reading while its room goes on would make that grow without an end, so a peer
 *   with more than PEER_BACKLOG_MAX_BYTES waiting is ended (security review portion 32, F-5d20294cbd).
 *   A peer that reads slowly keeps its socket: the limit is some hundred full-size messages. What one
 *   join sends at once (an echat room's history) comes on top of the limit.
 *
 *   COUNTING. Each peer has a count for the current second in place of a list of times, so a refused
 *   message costs the same as an accepted one; RATE_LIMITED is told once a second; and a socket that
 *   keeps far over the limit for several seconds is closed (F-df1164abf0). A game that sends 60 frames
 *   a second against a limit of 50 loses the frames over it, as before, and is never closed.
 *
 *   RECEIVING. realtimeMaxPayload is the largest frame the socket library takes in (moved here from
 *   ./upgrade-guards.ts, which exports it still).
 * @structure realtimeMaxPayload(limitChars) · PEER_BACKLOG_MAX_BYTES · allowBacklog(ws, bytes) · sendFrame(ws, data) ·
 *   PeerRate { take(limit, now) } · FLOOD_CLOSE
 * @usage
 *   sendFrame(peer.ws, JSON.stringify(msg));
 *   const verdict = peer.rate.take(config.realtimeRateLimitPerSecond);
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import type { WebSocket } from 'ws';
import { logger } from '../../../utils/logger.js';

/** UTF-8 takes at most three bytes for one UTF-16 code unit, so this keeps every frame the size check passes. */
export function realtimeMaxPayload(limitChars: number): number {
  return limitChars * 3 + 1024;
}

/** The most bytes that may wait for one peer that does not read: some 250 messages of the default size. */
export const PEER_BACKLOG_MAX_BYTES = 4 * 1024 * 1024;

/** What a peer was sent at once when it joined, on top of the limit. */
const allowance = new WeakMap<WebSocket, number>();

/** Let `bytes` more wait for this socket: a join sends the room's history in one frame. */
export function allowBacklog(ws: WebSocket, bytes: number): void {
  allowance.set(ws, (allowance.get(ws) ?? 0) + bytes);
}

/** Send one frame. False when the socket is not open, or was ended because it does not read. */
export function sendFrame(ws: WebSocket, data: string): boolean {
  if (ws.readyState !== 1) return false;
  if (ws.bufferedAmount > PEER_BACKLOG_MAX_BYTES + (allowance.get(ws) ?? 0)) {
    logger.info('Realtime peer ended: it does not read what the room sends', { waitingBytes: ws.bufferedAmount });
    ws.terminate();   // a close frame would wait behind the rest; 'close' removes the peer
    return false;
  }
  ws.send(data);
  return true;
}

const WINDOW_MS = 1000;
/** A second counts as a flood past this many messages, or 20 times the limit when that is more. */
const FLOOD_MIN = 1000;
const FLOOD_TIMES = 20;
/** This many flood seconds one after another close the socket, so a single burst never does. */
const FLOOD_SECONDS = 5;

/** What a socket that keeps flooding is closed with. */
export const FLOOD_CLOSE = { code: 1008, reason: 'rate_limited' } as const;

/** ok: handle it · tell: refuse it and say so · drop: refuse it, already told this second · close: end the socket. */
export type RateVerdict = 'ok' | 'tell' | 'drop' | 'close';

export class PeerRate {
  private windowStart = 0;
  private count = 0;
  private floods = 0;

  take(limit: number, now = Date.now()): RateVerdict {
    if (now - this.windowStart >= WINDOW_MS) {
      const flooded = this.count > Math.max(FLOOD_MIN, FLOOD_TIMES * limit);
      // A second without a message between two windows ends the run of flood seconds.
      this.floods = flooded && now - this.windowStart < 2 * WINDOW_MS ? this.floods + 1 : 0;
      this.windowStart = now;
      this.count = 0;
    }
    this.count++;
    if (this.count <= limit) return 'ok';
    if (this.floods >= FLOOD_SECONDS) return 'close';
    return this.count === limit + 1 ? 'tell' : 'drop';
  }
}
