/**
 * @file test/unit/realtime-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a participant of a realtime room is to the node, whom a removal keeps out and for
 *   how long, and what the room does with a socket after its removal (security review, items 32.3 and
 *   32.4). The whole flow over HTTP is test/e2e-realtime-participants.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/realtime-removal.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review, items 32.3 and 32.4).
 */
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { emitAccountErased, emitAccountSessionsClose } from '../../src/services/event-bus.js';
import { RealtimeManager } from '../../src/services/realtime/manager.js';
import {
  REENTRY_WAIT_MS, isKeptOut, keepOut, letBackIn, mayRemoveParticipants, newRemovals, whoJoins,
} from '../../src/services/realtime/removal.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-rt-removal';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const owner = (name: string) => ({ sub: name, owner: name, roles: ['owner'] });

describe('who a participant is', () => {
  it('is one account for the person, their agent and an app in their name', () => {
    expect(whoJoins(owner('bob'), NODE, '10.0.0.1', 'x').account).toBe(BOB);
    expect(whoJoins({ sub: `helper#${BOB}`, owner: 'bob', roles: ['agent'] }, NODE, '10.0.0.1', 'x').account).toBe(BOB);
    expect(whoJoins({ sub: BOB, owner: 'bob', roles: ['app'] }, NODE, '10.0.0.1', 'x').account).toBe(BOB);
  });

  it('keeps an account of another node apart from the local one of the same name', () => {
    const visitor = { sub: 'bob@other-node', owner: 'bob@other-node', roles: ['federated'], federated: true, homeNode: 'other-node' };
    expect(whoJoins(visitor, NODE, '10.0.0.1', 'x').account).toBe('bob@other-node');
  });

  it('is nobody without a credential, told apart by the address and the browser only', () => {
    const one = whoJoins(null, NODE, '10.0.0.1', 'Phone');
    expect(one.account).toBeNull();
    expect(whoJoins(null, NODE, '10.0.0.1', 'Phone').trace).toBe(one.trace);
    expect(whoJoins(null, NODE, '10.0.0.2', 'Phone').trace).not.toBe(one.trace);
    expect(whoJoins(null, NODE, '10.0.0.1', 'Tablet').trace).not.toBe(one.trace);
    expect(one.trace).not.toContain('10.0.0.1');
  });
});

describe('who removes a participant', () => {
  const caller = (principal: string, ...words: string[]) => ({ principal, has: (w: string) => words.includes(w) });
  it('is anybody of the account that made the room, with the permission that makes one', () => {
    expect(mayRemoveParticipants(ALICE, caller(ALICE, 'social:write'))).toBe(true);
    expect(mayRemoveParticipants(ALICE, caller(`helper#${ALICE}`, 'social:write'))).toBe(true);
    expect(mayRemoveParticipants(`helper#${ALICE}`, caller(ALICE, 'social:write'))).toBe(true);
    expect(mayRemoveParticipants(ALICE, caller(`helper#${ALICE}`, 'social:read'))).toBe(false);
    expect(mayRemoveParticipants(ALICE, caller(BOB, 'social:write'))).toBe(false);
    expect(mayRemoveParticipants('echat-anonymous', caller(ALICE, 'social:write'))).toBe(false);
  });
});

describe('whom a removal keeps out', () => {
  const bob = { account: BOB, trace: 'phone' };
  const guest = { account: null, trace: 'phone' };

  it('keeps an account out for as long as the room lives', () => {
    const r = newRemovals();
    expect(keepOut(r, ALICE, bob, 0)).toBe('blocked');
    expect(isKeptOut(r, { account: BOB, trace: 'another' }, REENTRY_WAIT_MS * 100)).toBe(true);
    expect(isKeptOut(r, { account: `carol@${NODE}`, trace: 'phone' }, 1)).toBe(false);
  });

  it('refuses the removed account as nobody from the same place, for a while', () => {
    const r = newRemovals();
    keepOut(r, ALICE, bob, 0);
    expect(isKeptOut(r, guest, REENTRY_WAIT_MS - 1)).toBe(true);
    expect(isKeptOut(r, guest, REENTRY_WAIT_MS)).toBe(false);
  });

  it('limits a participant without an account by time, and never one the node knows nothing about', () => {
    const r = newRemovals();
    expect(keepOut(r, ALICE, guest, 0)).toBe('limited');
    expect(isKeptOut(r, guest, 1)).toBe(true);
    expect(isKeptOut(r, bob, 1)).toBe(false);
    expect(keepOut(r, ALICE, { account: null, trace: null }, 0)).toBe('open');
    expect(isKeptOut(r, { account: null, trace: null }, 1)).toBe(false);
  });

  it('never keeps out the account that made the room', () => {
    const r = newRemovals();
    expect(keepOut(r, `helper#${ALICE}`, { account: ALICE, trace: 'desk' }, 0)).toBe('open');
    expect(isKeptOut(r, { account: ALICE, trace: 'desk' }, 1)).toBe(false);
    expect(isKeptOut(r, { account: null, trace: 'desk' }, 1)).toBe(false);
  });

  it('lets the next holder of an erased account\'s name in, and nobody else', () => {
    const rooms = [{ removals: newRemovals() }, { removals: newRemovals() }];
    for (const { removals } of rooms) { keepOut(removals, ALICE, bob, 0); keepOut(removals, ALICE, { account: `carol@${NODE}`, trace: 'c' }, 0); }
    letBackIn(rooms, BOB);
    for (const { removals } of rooms) {
      expect(isKeptOut(removals, { account: BOB, trace: 'new' }, 1)).toBe(false);
      expect(isKeptOut(removals, { account: `carol@${NODE}`, trace: 'c' }, 1)).toBe(true);
    }
  });

  it('forgets a wait that is over when the next one is written', () => {
    const r = newRemovals();
    for (let i = 0; i < 50; i++) keepOut(r, ALICE, { account: null, trace: `t${i}` }, 0);
    keepOut(r, ALICE, { account: null, trace: 'later' }, REENTRY_WAIT_MS + 1);
    expect(r.traces.size).toBe(1);
  });
});

/** A socket that keeps every frame it was sent, and whose close never completes. */
class HeldSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  closed: { code: number; reason: string } | null = null;
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(code: number, reason: string): void { this.closed = { code, reason }; }
  terminate(): void { this.readyState = 3; }
  says(msg: unknown): void { this.emit('message', JSON.stringify(msg)); }
  of(type: string): any[] { return this.sent.filter(m => m.type === type); }
}

describe('the socket of a removed participant', () => {
  const storage = {
    createRealtimeRoom: async () => undefined, updateRealtimeRoom: async () => undefined, deleteRealtimeRoom: async () => undefined,
  } as unknown as Storage;
  const config = {
    nodeId: NODE, realtimeMaxRooms: 10, realtimeMaxPeersPerRoom: 20, realtimeRoomIdleTimeoutMs: 1000, realtimeRoomsPerOwner: 0,
    realtimeMaxMessageSizeBytes: 16_384, realtimeRateLimitPerSecond: 50, realtimeMaxDocsPerRoom: 5,
  } as unknown as AimeatConfig;

  it('sends nothing into the room after the removal, also while its close is not answered', async () => {
    const manager = new RealtimeManager(config, storage);
    const room = await manager.createRoom({ appType: 'game', name: 'r', createdBy: ALICE });
    const host = new HeldSocket();
    const guest = new HeldSocket();
    manager.handleUpgrade(host as unknown as WebSocket, room.id, 'Host', false, { account: ALICE, trace: 'a' });
    const peer = manager.handleUpgrade(guest as unknown as WebSocket, room.id, 'Guest', false, { account: BOB, trace: 'b' })!;
    expect(manager.removeParticipant(room.id, peer.peerId)).toMatchObject({ connections: 1, reentry: 'blocked' });
    expect(guest.closed).toEqual({ code: 4410, reason: 'removed_from_room' });
    for (const type of ['broadcast', 'chat', 'yjs-sync', 'set-name', 'presence']) {
      guest.says({ type, payload: 'late', docId: 'd', update: 'x', name: 'n', state: {} });
    }
    guest.emit('close');
    expect(host.sent.filter(m => JSON.stringify(m).includes('late') || m.action === 'rename' || m.type === 'yjs-sync')).toEqual([]);
    expect(host.of('peer-left')).toEqual([{ type: 'peer-left', peerId: peer.peerId, removed: true }]);
    expect(manager.removeParticipant(room.id, peer.peerId)).toBeNull();
  });

  it('forgets the removal when the account is erased, and keeps it when the account is only deactivated', async () => {
    const manager = new RealtimeManager(config, storage);
    manager.followAccounts();
    try {
      const room = await manager.createRoom({ appType: 'game', name: 'r', createdBy: ALICE });
      const join = () => manager.handleUpgrade(new HeldSocket() as unknown as WebSocket, room.id, 'Bob', false, { account: BOB, trace: 'b' });
      manager.removeParticipant(room.id, join()!.peerId);
      emitAccountSessionsClose(BOB);
      expect(join()).toBeNull();
      emitAccountErased(NODE, 'bob');
      expect(join()).not.toBeNull();
    } finally { await manager.shutdown(); }
  });

  it('leaves the room open when it was the last one, and the idle cleanup closes it later', async () => {
    const manager = new RealtimeManager(config, storage);
    const room = await manager.createRoom({ appType: 'game', name: 'r', createdBy: ALICE });
    const peer = manager.handleUpgrade(new HeldSocket() as unknown as WebSocket, room.id, 'Guest', false, { account: BOB, trace: 'b' })!;
    manager.removeParticipant(room.id, peer.peerId);
    expect(manager.getRoom(room.id)?.peers.size).toBe(0);
    room.lastActivityAt = new Date(Date.now() - 2000);
    expect(manager.cleanupInactiveRooms()).toBe(1);
    expect(manager.getRoom(room.id)).toBeNull();
  });
});
