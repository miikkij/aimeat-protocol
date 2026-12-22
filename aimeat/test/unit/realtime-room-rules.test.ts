/**
 * @file test/unit/realtime-room-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one peer, one caller and one account can do to the realtime rooms of a node
 *   (security review portion 32), over real WebSockets where the socket matters:
 *   - a peer that stops reading is ended and the others go on (F-5d20294cbd);
 *   - a refused message is told once a second, and a socket that keeps flooding is closed (F-df1164abf0,
 *     F-0b704475d3), while a game a little over its limit keeps its socket;
 *   - a room whose write failed is not in the map, and two upgrades for one echat name share one room
 *     (F-607193faf4);
 *   - one opener cannot make every echat room (F-aecb1a79eb);
 *   - an erased or deactivated account's rooms close, on this node only (F-00685cecac);
 *   - a chat message names its sender's peer id and says when a visitor sent it (F-712aa16731);
 *   - what the shutdown files under the creator says the peers wrote it (F-3cc4444b1f).
 * @usage cd aimeat && pnpm exec vitest run test/unit/realtime-room-rules.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { EventEmitter, once } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { RealtimeManager } from '../../src/services/realtime/manager.js';
import { EchatDoor } from '../../src/services/realtime/upgrade-guards.js';
import { emitAccountErased, emitAccountSessionsClose } from '../../src/services/event-bus.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-rt-rules';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;

interface Frame { type: string; [k: string]: unknown }

let written: MemoryRecord[] = [];
let failWrite = false;
let owners = new Set<string>();
const storage = {
  createRealtimeRoom: async () => { await new Promise(r => setImmediate(r)); if (failWrite) throw new Error('disk full'); },
  updateRealtimeRoom: async () => undefined,
  deleteRealtimeRoom: async () => undefined,
  getOwner: async (name: string) => (owners.has(name) ? { name } : null),
  setMemory: async (r: MemoryRecord) => { written.push(r); return r; },
} as unknown as Storage;

function configWith(over: Partial<Record<string, unknown>> = {}): AimeatConfig {
  return {
    nodeId: NODE, realtimeMaxRooms: 100, realtimeMaxPeersPerRoom: 20, realtimeRoomIdleTimeoutMs: 3_600_000, realtimeRoomsPerOwner: 0,
    realtimeMaxMessageSizeBytes: 16_384, realtimeRateLimitPerSecond: 50, realtimeMaxDocsPerRoom: 5, realtimeEchatMaxRooms: 100, ...over,
  } as unknown as AimeatConfig;
}

let manager: RealtimeManager;
let http: Server;
let held: WebSocket[];

async function serve(over: Partial<Record<string, unknown>> = {}): Promise<void> {
  manager = new RealtimeManager(configWith(over), storage);
  held = [];
  const wss = new WebSocketServer({ noServer: true });
  http = createServer();
  http.on('upgrade', (request, socket, head) => {
    const query = new URL(request.url ?? '', 'http://localhost').searchParams;
    wss.handleUpgrade(request, socket, head, (ws) => {
      held.push(ws);
      manager.handleUpgrade(ws, query.get('room') ?? '', query.get('nick') ?? 'guest', query.has('visitor'));
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
}

beforeEach(() => { written = []; failWrite = false; owners = new Set(['alice', 'bob']); held = []; });
afterEach(async () => {
  for (const ws of held) ws.terminate();
  if (http?.listening) {
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  }
});

async function join(roomId: string, query = ''): Promise<{ ws: WebSocket; frames: Frame[]; of: (type: string) => Frame[]; closed: Promise<{ code: number; reason: string }> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${(http.address() as AddressInfo).port}/?room=${encodeURIComponent(roomId)}${query}`);
  const frames: Frame[] = [];
  ws.on('message', d => frames.push(JSON.parse(String(d))));
  ws.on('error', () => { /* a socket the node ends; the close is what is asked */ });
  const closed = new Promise<{ code: number; reason: string }>(resolve => ws.on('close', (code, reason) => resolve({ code, reason: String(reason) })));
  await expect.poll(() => frames.some(f => f.type === 'joined')).toBe(true);
  return { ws, frames, of: type => frames.filter(f => f.type === type), closed };
}

/** The network of this client takes nothing more until it is resumed. */
function socketOf(ws: WebSocket): Socket { return (ws as unknown as { _socket: Socket })._socket; }

describe('one peer of a room', () => {
  it('is ended when it stops reading, and the others hear it leave', async () => {
    await serve({ realtimeRateLimitPerSecond: 5000 });
    const room = await manager.createRoom({ appType: 'game', name: 'stalled', createdBy: ALICE });
    const sender = await join(room.id);
    const stalled = await join(room.id);
    socketOf(stalled.ws).pause();
    const payload = 'x'.repeat(16_000);
    for (let i = 0; i < 1200; i++) sender.ws.send(JSON.stringify({ type: 'broadcast', payload }));
    await expect.poll(() => sender.of('peer-left').length, { timeout: 10_000 }).toBe(1);
    expect(room.peers.size).toBe(1);
    expect(sender.ws.readyState).toBe(WebSocket.OPEN);
  }, 20_000);

  it('keeps its socket when it reads slowly and gets every message', async () => {
    await serve({ realtimeRateLimitPerSecond: 5000 });
    const room = await manager.createRoom({ appType: 'game', name: 'slow', createdBy: ALICE });
    const sender = await join(room.id);
    const slow = await join(room.id);
    socketOf(slow.ws).pause();
    const payload = 'x'.repeat(16_000);
    for (let i = 0; i < 150; i++) sender.ws.send(JSON.stringify({ type: 'broadcast', payload }));
    await new Promise(r => setTimeout(r, 300));
    socketOf(slow.ws).resume();
    await expect.poll(() => slow.of('broadcast').length, { timeout: 10_000 }).toBe(150);
    expect(room.peers.size).toBe(2);
  }, 20_000);

  it('hears RATE_LIMITED once a second, and every message over the limit is counted', async () => {
    await serve({ realtimeRateLimitPerSecond: 20 });
    const room = await manager.createRoom({ appType: 'game', name: 'rate', createdBy: ALICE });
    const a = await join(room.id);
    const b = await join(room.id);
    for (let i = 0; i < 200; i++) a.ws.send(JSON.stringify({ type: 'broadcast', payload: i }));
    await expect.poll(() => manager.getStats().messagesIn + manager.getStats().messagesRejected).toBe(200);
    // 200 messages arrive within one second, or across the edge of two.
    expect(a.of('error').map(e => e.code).length).toBeLessThanOrEqual(2);
    expect(a.of('error').map(e => e.code)[0]).toBe('RATE_LIMITED');
    expect(b.of('broadcast').length).toBeLessThanOrEqual(40);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('is closed with 1008 when it floods for seconds on end', async () => {
    await serve({ realtimeRateLimitPerSecond: 20 });
    const room = await manager.createRoom({ appType: 'game', name: 'flood', createdBy: ALICE });
    const a = await join(room.id);
    const flood = setInterval(() => { if (a.ws.readyState === WebSocket.OPEN) for (let i = 0; i < 100; i++) a.ws.send('{"type":"broadcast"}'); }, 25);
    try {
      expect(await a.closed).toEqual({ code: 1008, reason: 'rate_limited' });
    } finally { clearInterval(flood); }
    await expect.poll(() => room.peers.size).toBe(0);
  }, 30_000);

  it('keeps its socket at 60 frames a second against a limit of 50', async () => {
    await serve({ realtimeRateLimitPerSecond: 50 });
    const room = await manager.createRoom({ appType: 'game', name: 'sixty', createdBy: ALICE });
    const a = await join(room.id);
    for (let s = 0; s < 7; s++) {
      for (let i = 0; i < 60; i++) a.ws.send('{"type":"broadcast"}');
      await new Promise(r => setTimeout(r, 1000));
    }
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  }, 20_000);

  it('goes by a name of at most 128 characters, given at the join or later', async () => {
    await serve();
    const room = await manager.createRoom({ appType: 'game', name: 'names', createdBy: ALICE });
    const watcher = await join(room.id, '&nick=Watcher');
    const long = await join(room.id, `&nick=${'n'.repeat(5000)}`);
    await expect.poll(() => watcher.of('peer-joined').length).toBe(1);
    expect(String(watcher.of('peer-joined')[0].nick)).toHaveLength(128);
    long.ws.send(JSON.stringify({ type: 'set-name', name: { a: 1 } }));
    long.ws.send(JSON.stringify({ type: 'set-name', name: 'Bob B.' }));
    await expect.poll(() => watcher.of('participant').filter(p => p.action === 'rename').map(p => p.name)).toEqual(['Bob B.']);
  });

  it('is named by its peer id in a chat message, and marked when it is a visitor', async () => {
    await serve();
    const room = await manager.createRoom({ appType: 'game', name: 'chat', createdBy: ALICE, openToVisitors: true });
    const alice = await join(room.id, '&nick=alice');
    const guest = await join(room.id, '&nick=alice&visitor=1');
    guest.ws.send(JSON.stringify({ type: 'chat', payload: 'hello' }));
    await expect.poll(() => alice.of('chat').length).toBe(1);
    const guestId = guest.of('joined')[0].peerId;
    expect(alice.of('chat')[0]).toMatchObject({ sender: 'alice', peerId: guestId, visitor: true, payload: 'hello' });
    alice.ws.send(JSON.stringify({ type: 'chat', payload: 'hi' }));
    await expect.poll(() => guest.of('chat').length).toBe(2);
    expect(guest.of('chat')[1]).toMatchObject({ sender: 'alice', peerId: alice.of('joined')[0].peerId });
    expect(guest.of('chat')[1]).not.toHaveProperty('visitor');
    // A late joiner reads the same in the history.
    const late = await join(room.id);
    await expect.poll(() => late.of('history').length).toBe(1);
    expect((late.of('history')[0].messages as Frame[]).map(m => m.visitor ?? false)).toEqual([true, false]);
  });
});

describe('making a room', () => {
  beforeEach(() => { manager = new RealtimeManager(configWith({ realtimeMaxRooms: 2, realtimeEchatMaxRooms: 40 }), storage); });

  it('leaves no room behind when its write fails', async () => {
    failWrite = true;
    await expect(manager.createRoom({ appType: 'game', name: 'a', createdBy: ALICE })).rejects.toThrow('disk full');
    await expect(manager.createRoom({ appType: 'game', name: 'b', createdBy: ALICE })).rejects.toThrow('disk full');
    expect(manager.listAllRooms()).toEqual([]);
    failWrite = false;
    // The node's limit is 2: the two failed ones do not count.
    await manager.createRoom({ appType: 'game', name: 'c', createdBy: ALICE });
    expect(manager.listRooms().map(r => r.name)).toEqual(['c']);
  });

  it('gives two upgrades for one echat name the same room', async () => {
    const [one, two] = await Promise.all([
      manager.getOrCreateRoomByName('lobby', 'echat-anonymous'), manager.getOrCreateRoomByName('lobby', 'echat-anonymous'),
    ]);
    expect(two.id).toBe(one.id);
    expect(manager.listAllRooms()).toHaveLength(1);
    expect((await manager.getOrCreateRoomByName('lobby', 'echat-anonymous')).id).toBe(one.id);
  });

  it('tries an echat name again after a failed write', async () => {
    failWrite = true;
    await expect(manager.getOrCreateRoomByName('again', 'echat-anonymous')).rejects.toThrow('disk full');
    failWrite = false;
    expect((await manager.getOrCreateRoomByName('again', 'echat-anonymous')).name).toBe('again');
  });

  it('gives one opener half of the echat rooms, another opener the rest, and both a room that is open', async () => {
    manager = new RealtimeManager(configWith({ realtimeEchatMaxRooms: 40 }), storage);
    const door = new EchatDoor(manager, { realtimeEchatMaxRooms: 40 });
    for (let i = 0; i < 20; i++) await door.open(`first-${i}`, 'address:192.0.2.1');
    await expect(door.open('first-20', 'address:192.0.2.1')).rejects.toThrow('ROOM_LIMIT_REACHED');
    const other = await door.open('second-0', 'address:192.0.2.2');
    expect((await door.open('second-0', 'address:192.0.2.1')).room.id).toBe(other.room.id);
    // A room of its own that closed gives the opener its place back.
    await manager.closeRoom(manager.listAllRooms().find(r => r.name === 'first-3')!.id);
    expect((await door.open('first-21', 'address:192.0.2.1')).room.name).toBe('first-21');
  });
});

describe('the account that opened a room', () => {
  beforeEach(() => { manager = new RealtimeManager(configWith(), storage); });
  afterEach(async () => { await manager.shutdown(); });

  async function threeRooms(): Promise<void> {
    await manager.createRoom({ appType: 'game', name: 'alice', createdBy: ALICE });
    await manager.createRoom({ appType: 'game', name: 'alice-agent', createdBy: `helper#${ALICE}` });
    await manager.createRoom({ appType: 'game', name: 'bob', createdBy: BOB });
  }
  const names = (): string[] => manager.listAllRooms().map(r => r.name);

  it('takes its rooms and its agents\' rooms with it when it is erased', async () => {
    const mounted = manager as RealtimeManager & { followAccounts?: () => void };
    mounted.followAccounts?.();
    await threeRooms();
    emitAccountErased(NODE, 'alice');
    expect(names()).toEqual(['bob']);
    emitAccountErased('aimeat-other-node', 'bob');
    expect(names()).toEqual(['bob']);
  });

  it('does the same when it is deactivated', async () => {
    const mounted = manager as RealtimeManager & { followAccounts?: () => void };
    mounted.followAccounts?.();
    await threeRooms();
    emitAccountSessionsClose(BOB);
    expect(names()).toEqual(['alice', 'alice-agent']);
  });
});

describe('the documents a room keeps at a stop', () => {
  /** A socket the manager hears from. */
  class FakeSocket extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    send(): void { /* nothing is read back here */ }
    close(): void { this.readyState = 3; this.emit('close'); }
    terminate(): void { this.close(); }
    frame(obj: unknown): void { this.emit('message', Buffer.from(JSON.stringify(obj))); }
  }

  async function stopWith(frames: unknown[]): Promise<MemoryRecord[]> {
    manager = new RealtimeManager(configWith({ realtimeMaxDocsPerRoom: 64 }), storage);
    const room = await manager.createRoom({ appType: 'notes', name: 'doc', createdBy: ALICE });
    const peer = new FakeSocket();
    manager.handleUpgrade(peer as unknown as WebSocket, room.id, 'carol');
    for (const f of frames) peer.frame(f);
    await manager.shutdown();
    return written;
  }

  it('are filed under the creator with a tag that says the peers wrote them', async () => {
    const [record] = await stopWith([{ type: 'yjs-sync', docId: 'notes/page-1', update: 'AAEC+/9=' }]);
    expect(record).toMatchObject({ ownerGaii: ALICE, value: 'AAEC+/9=', visibility: 'private', ttlHours: 168 });
    expect(record.key).toMatch(/^realtime\.yjs\..+\.notes\/page-1$/);
    expect(record.tags).toEqual(['realtime', 'yjs-snapshot', 'written-by-room-peers']);
  });

  it('are document states and nothing else', async () => {
    const records = await stopWith([
      { type: 'yjs-sync', docId: 'text', update: 'Read this first: plain words' },
      { type: 'yjs-sync', docId: 'object', update: { note: 'x' } },
      { type: 'yjs-sync', docId: 'two\nlines', update: 'AAEC' },
      { type: 'yjs-sync', docId: 'half \ud83d', update: 'AAEC' },
      { type: 'yjs-sync', docId: 'doc-1', update: 'AAEC' },
    ]);
    expect(records.map(r => r.key.split('.').pop())).toEqual(['doc-1']);
  });

  it('keep a document named in words, and its words are no sentence in the key', async () => {
    const records = await stopWith([
      { type: 'yjs-sync', docId: 'Kokousmuistio äö', update: 'AAEC' },
      { type: 'yjs-sync', docId: 'plan 🎨', update: 'AAED' },
    ]);
    expect(records.map(r => [r.key.split('.').pop(), r.value])).toEqual([
      ['Kokousmuistio%20%C3%A4%C3%B6', 'AAEC'], ['plan%20%F0%9F%8E%A8', 'AAED'],
    ]);
  });

  it('are not written for an account that is gone', async () => {
    owners = new Set(['bob']);
    expect(await stopWith([{ type: 'yjs-sync', docId: 'doc-1', update: 'AAEC' }])).toEqual([]);
  });
});
