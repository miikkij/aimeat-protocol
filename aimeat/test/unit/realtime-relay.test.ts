/**
 * @file test/unit/realtime-relay.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A realtime room and the other nodes of the federation (security review portion 32),
 *   the remote node being a WebSocket server of this test:
 *   - everybody who asks for the peers' rooms shares one question to the peers, and the questions of a
 *     minute have a limit whatever filters are asked with (F-b03235cb49);
 *   - a relay ends with its room and by a disconnect at any moment, before its socket stands too, and a
 *     pair linked twice has one socket (F-2cb503b8d1);
 *   - what the remote room sends has a local message's size limit (F-15eefa51f4);
 *   - the use kept: a remote broadcast and document update reach the local room.
 * @usage cd aimeat && pnpm exec vitest run test/unit/realtime-relay.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

const asked: string[] = [];
let roomsPerPeer = 1;
vi.mock('../../src/utils/peer-fetch.js', () => ({
  peerFetch: async (url: string) => {
    asked.push(url);
    await new Promise(r => setTimeout(r, 5));
    const rooms = Array.from({ length: roomsPerPeer }, (_, i) => ({ id: `r${i}`, name: 'remote' }));
    return { ok: true, status: 200, json: { data: { rooms } } };
  },
}));

const { RealtimeManager } = await import('../../src/services/realtime/manager.js');
const { clearCache } = await import('../../src/services/cache.js');
type Config = ConstructorParameters<typeof RealtimeManager>[0];
type Store = ConstructorParameters<typeof RealtimeManager>[1];

const storage = {
  createRealtimeRoom: async () => undefined, updateRealtimeRoom: async () => undefined, deleteRealtimeRoom: async () => undefined,
} as unknown as Store;
let node = 0;
const newManager = (): InstanceType<typeof RealtimeManager> => new RealtimeManager({
  nodeId: `aimeat-test-relay-${++node}`, realtimeMaxRooms: 100, realtimeMaxPeersPerRoom: 20, realtimeRoomIdleTimeoutMs: 3_600_000, realtimeRoomsPerOwner: 0,
  realtimeMaxMessageSizeBytes: 16_384, realtimeRateLimitPerSecond: 50, realtimeMaxDocsPerRoom: 5,
} as unknown as Config, storage);

describe('the rooms of the peer nodes', () => {
  const peers = new Map([
    ['b', { url: 'https://b.example', status: 'active' }], ['c', { url: 'https://c.example', status: 'active' }], ['d', { url: 'https://d.example', status: 'paused' }],
  ]);
  beforeEach(() => { asked.length = 0; roomsPerPeer = 1; clearCache(); });

  it('are read once for everybody who asks at one time, and tagged with their node', async () => {
    const manager = newManager();
    const answers = await Promise.all(Array.from({ length: 30 }, () => manager.discoverFederatedRooms(peers, { appType: 'game' })));
    expect(asked.sort()).toEqual(['https://b.example/v1/realtime/rooms?app_type=game', 'https://c.example/v1/realtime/rooms?app_type=game']);
    expect(answers[29].map(r => r.origin_node)).toEqual(['https://b.example', 'https://c.example']);
    // Another filter is another question.
    await manager.discoverFederatedRooms(peers, { appType: 'chess' });
    expect(asked).toHaveLength(4);
  });

  it('are asked for a limited number of times a minute, whatever the filters', async () => {
    const manager = newManager();
    const answers = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => manager.discoverFederatedRooms(peers, { appType: `type-${i}` })));
    expect(asked).toHaveLength(240);
    expect(answers.filter(a => a.status === 'rejected').map(a => String((a as PromiseRejectedResult).reason))[0]).toContain('PEER_ROOMS_BUSY');
  });

  it('are at most 500 from one peer', async () => {
    roomsPerPeer = 2000;
    expect(await newManager().discoverFederatedRooms(new Map([['b', { url: 'https://b.example', status: 'active' }]]))).toHaveLength(500);
  });
});

describe('a relay to a remote room', () => {
  let remote: WebSocketServer;
  let sockets: WebSocket[];
  let url: string;
  beforeEach(async () => {
    sockets = [];
    remote = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    remote.on('connection', ws => { sockets.push(ws); });
    await once(remote, 'listening');
    url = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    await new Promise(resolve => remote.close(resolve));
  });

  class LocalPeer extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    frames: Array<Record<string, unknown>> = [];
    send(data: string): void { this.frames.push(JSON.parse(data)); }
    close(): void { this.readyState = 3; this.emit('close'); }
    relayed(): Array<Record<string, unknown>> { return this.frames.filter(f => String(f.from ?? '').startsWith('relay:')); }
  }

  async function localRoom(): Promise<{ manager: InstanceType<typeof RealtimeManager>; roomId: string; peer: LocalPeer }> {
    const manager = newManager();
    const room = await manager.createRoom({ appType: 'game', name: 'local', createdBy: 'alice@aimeat-test-relay' });
    const peer = new LocalPeer();
    manager.handleUpgrade(peer as unknown as WebSocket, room.id, 'alice');
    return { manager, roomId: room.id, peer };
  }
  /** Long enough for a socket that should not come to have come. */
  const settled = (): Promise<unknown> => new Promise(r => setTimeout(r, 300));

  it('brings a broadcast and a document update into the local room', async () => {
    const { manager, roomId, peer } = await localRoom();
    expect(manager.connectFederationRelay(roomId, url, 'remote-1', 'token')).toBe(true);
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0].send(JSON.stringify({ type: 'broadcast', from: 'p1', payload: 'x'.repeat(16_000) }));
    sockets[0].send(JSON.stringify({ type: 'yjs-sync', from: 'p1', docId: 'd', update: 'AAEC' }));
    sockets[0].send(JSON.stringify({ type: 'peer-joined', from: 'p1' }));
    await expect.poll(() => peer.relayed().map(f => f.type)).toEqual(['broadcast', 'yjs-sync']);
    await manager.shutdown();
  });

  it('does not bring a message larger than a local one may be', async () => {
    const { manager, roomId, peer } = await localRoom();
    manager.connectFederationRelay(roomId, url, 'remote-1', 'token');
    await expect.poll(() => sockets.length).toBe(1);
    sockets[0].send(JSON.stringify({ type: 'broadcast', from: 'p1', payload: 'x'.repeat(1_000_000) }));
    sockets[0].send(JSON.stringify({ type: 'broadcast', from: 'p1', payload: 'small' }));
    await expect.poll(() => peer.relayed().map(f => String(f.payload).length)).toEqual([5]);
    await manager.shutdown();
  });

  it('ends when its local room closes', async () => {
    const { manager, roomId } = await localRoom();
    manager.connectFederationRelay(roomId, url, 'remote-1', 'token');
    await expect.poll(() => sockets.length).toBe(1);
    await manager.closeRoom(roomId);
    await expect.poll(() => sockets[0].readyState).toBe(3);
  });

  it('is one socket when the pair is linked twice, and none when it is unlinked before the socket stands', async () => {
    const { manager, roomId } = await localRoom();
    manager.connectFederationRelay(roomId, url, 'remote-1', 'token');
    manager.connectFederationRelay(roomId, url, 'remote-1', 'token');
    await settled();
    expect(sockets).toHaveLength(1);

    manager.connectFederationRelay(roomId, url, 'remote-2', 'token');
    manager.disconnectFederationRelay(roomId, 'remote-2');
    await settled();
    expect(sockets.filter(s => s.readyState === 1)).toHaveLength(1);
    // The link that stands is ended by a disconnect too, and can be made again.
    manager.disconnectFederationRelay(roomId, 'remote-1');
    await expect.poll(() => sockets.filter(s => s.readyState === 1).length).toBe(0);
    manager.connectFederationRelay(roomId, url, 'remote-1', 'token');
    await expect.poll(() => sockets.filter(s => s.readyState === 1).length).toBe(1);
    await manager.shutdown();
  });
});
