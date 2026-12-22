/**
 * @file test/unit/realtime-refused-socket.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A realtime socket the room manager refuses, over a real WebSocket server (security
 *   review portion 32): the upgrade is already accepted when a full room answers ROOM_FULL, so the
 *   refused socket is one the node holds. A frame that breaks the protocol on it must end that socket
 *   and nothing else.
 *   - a socket refused with ROOM_FULL, or for a room that is gone, hears why and is closed;
 *   - a malformed frame on a refused socket raises no exception in the process;
 *   - the use kept: a peer inside the limit joins and stays connected.
 * @usage cd aimeat && pnpm exec vitest run test/unit/realtime-refused-socket.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { once } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { RealtimeManager } from '../../src/services/realtime/manager.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-rt-refused';
const storage = {
  createRealtimeRoom: async () => undefined,
  updateRealtimeRoom: async () => undefined,
  deleteRealtimeRoom: async () => undefined,
} as unknown as Storage;
const config = {
  nodeId: NODE, realtimeMaxRooms: 100, realtimeMaxPeersPerRoom: 20, realtimeRoomIdleTimeoutMs: 3_600_000,
  realtimeMaxMessageSizeBytes: 16_384, realtimeRateLimitPerSecond: 1000, realtimeMaxDocsPerRoom: 5,
} as unknown as AimeatConfig;

let manager: RealtimeManager;
let http: Server;
let held: WebSocket[];

/** The upgrade as index-start.ts makes it: accepted first, then handed to the manager. */
beforeEach(async () => {
  manager = new RealtimeManager(config, storage);
  held = [];
  const wss = new WebSocketServer({ noServer: true });
  http = createServer();
  http.on('upgrade', (request, socket, head) => {
    const room = new URL(request.url ?? '', 'http://localhost').searchParams.get('room') ?? '';
    wss.handleUpgrade(request, socket, head, (ws) => {
      held.push(ws);
      manager.handleUpgrade(ws, room, 'guest');
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
});

afterEach(async () => {
  for (const ws of held) ws.terminate();
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
});

function dial(roomId: string): { ws: WebSocket; messages: Array<{ type: string; code?: string }>; closed: Promise<number> } {
  const ws = new WebSocket(`ws://127.0.0.1:${(http.address() as AddressInfo).port}/?room=${encodeURIComponent(roomId)}`);
  const messages: Array<{ type: string; code?: string }> = [];
  ws.on('message', d => messages.push(JSON.parse(String(d))));
  ws.on('error', () => { /* the server ends a socket that broke the protocol; the close below is what is asked */ });
  const closed = new Promise<number>(resolve => ws.on('close', code => resolve(code)));
  return { ws, messages, closed };
}

async function fullRoom(): Promise<string> {
  const room = await manager.createRoom({ appType: 'game', name: 'full', createdBy: `alice@${NODE}`, maxPeers: 1 });
  const first = dial(room.id);
  await once(first.ws, 'open');
  await expect.poll(() => first.messages.some(m => m.type === 'joined')).toBe(true);
  return room.id;
}

describe('a realtime socket the manager refuses', () => {
  it('is told ROOM_FULL and closed', async () => {
    const roomId = await fullRoom();
    const second = dial(roomId);
    expect(await second.closed).toBe(4403);
    expect(second.messages.map(m => m.code)).toEqual(['ROOM_FULL']);
    expect(manager.getRoom(roomId)?.peers.size).toBe(1);
  });

  it('is closed when the room is gone by the time it joins', async () => {
    const gone = dial('no-such-room');
    expect(await gone.closed).toBe(4404);
  });

  it('raises nothing in the process when it breaks the protocol', async () => {
    const roomId = await fullRoom();
    const raised: unknown[] = [];
    const server = held.length;
    const second = dial(roomId);
    await once(second.ws, 'open');
    // Two reserved bits and a reserved opcode: ws reports it as an 'error' event on the server's socket,
    // and an 'error' event nobody listens for is thrown.
    expect(held[server]!.listenerCount('error')).toBeGreaterThan(0);
    held[server]!.on('error', e => raised.push(e));
    (second.ws as unknown as { _socket: Socket })._socket.write(Buffer.from([0xff, 0x80, 0, 0, 0, 0]));
    await second.closed;
    expect(held[server]!.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING);
  });

  it('leaves a peer inside the limit connected', async () => {
    const room = await manager.createRoom({ appType: 'game', name: 'open', createdBy: `alice@${NODE}`, maxPeers: 2 });
    const a = dial(room.id);
    const b = dial(room.id);
    await expect.poll(() => [a, b].every(p => p.messages.some(m => m.type === 'joined'))).toBe(true);
    expect(manager.getRoom(room.id)?.peers.size).toBe(2);
    expect([a.ws.readyState, b.ws.readyState]).toEqual([WebSocket.OPEN, WebSocket.OPEN]);
  });
});
