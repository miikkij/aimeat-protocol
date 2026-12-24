/**
 * @file test/unit/realtime-lib-participants.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The served /lib/realtime.js and the participants of a room (security review, items 32.3
 *   and 32.4): the option that shows account names is sent only when the app sets it, the page is told
 *   that the room shows them and reads each participant's account, and a participant is removed and
 *   told. The library runs in a VM with a fake WebSocket, as in realtime-lib-joined-queue.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/realtime-lib-participants.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review, items 32.3 and 32.4).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public/lib/realtime.js'), 'utf8');

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static last: FakeSocket;
  readyState = FakeSocket.OPEN;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeSocket.last = this; }
  send(): void { /* what the page sends is not asked here */ }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  deliver(msg: unknown): void { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

interface Call { url: string; method?: string; body?: Record<string, unknown> }

function load(token: string | null = null) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method?: string; body?: string } = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: true, status: 200, json: async () => ({ ok: true, data: { removed: true, connections: 1, reentry: 'blocked' } }) };
  };
  const sandbox: Record<string, unknown> = { console, WebSocket: FakeSocket, fetch };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  const AR = sandbox.AimeatRealtime as new (url: string, token: string | null) => any;
  return { rt: new AR('https://node.example', token), calls };
}

describe('the account names of a room', () => {
  it('asks for them only when the app does', async () => {
    const { rt, calls } = load('t');
    await rt.createRoom({ app_type: 'game', name: 'r' });
    await rt.createRoom({ app_type: 'game', name: 'r', show_accounts: true });
    expect(calls[0].body).not.toHaveProperty('show_accounts');
    expect(calls[1].body).toMatchObject({ show_accounts: true });
  });

  it('are told on joining and kept for each participant, and gone with the socket', async () => {
    const { rt } = load();
    expect(rt.showAccounts).toBe(false);
    await rt.connect('room-1', 'Me');
    FakeSocket.last.deliver({
      type: 'joined', roomId: 'room-1', peerId: 'me', showAccounts: true, account: null,
      peers: [{ peerId: 'p1', nick: 'Host', state: {}, account: 'alice@node.example' }, { peerId: 'p2', nick: 'Guest', state: {}, account: null, visitor: true }],
    });
    expect(rt.showAccounts).toBe(true);
    expect(rt.account).toBeNull();
    expect(rt.peers.get('p1').account).toBe('alice@node.example');
    expect(rt.peers.get('p2')).toMatchObject({ account: null, visitor: true });
    FakeSocket.last.deliver({ type: 'peer-joined', peerId: 'p3', nick: 'Host', state: {}, account: 'bob@node.example' });
    expect(rt.peers.get('p3').account).toBe('bob@node.example');
    FakeSocket.last.onclose?.({ code: 1006, reason: '' });
    expect(rt.showAccounts).toBe(false);
    expect(rt.peers.size).toBe(0);
  });

  it('leave no field in a room that does not show them', async () => {
    const { rt } = load();
    await rt.connect('room-1', 'Me');
    FakeSocket.last.deliver({ type: 'joined', roomId: 'room-1', peerId: 'me', peers: [{ peerId: 'p1', nick: 'Host', state: {} }] });
    expect(rt.showAccounts).toBe(false);
    expect(Object.keys(rt.peers.get('p1')).sort()).toEqual(['nick', 'state']);
  });
});

describe('removing a participant', () => {
  it('is one request for the peer of the room the page is in, or of a named room', async () => {
    const { rt, calls } = load('t');
    rt.roomId = 'room 1';
    const answer = await rt.removePeer('p/1');
    expect(answer).toMatchObject({ removed: true, reentry: 'blocked' });
    await rt.removePeer('p2', 'room-2');
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'DELETE https://node.example/v1/realtime/rooms/room%201/peers/p%2F1',
      'DELETE https://node.example/v1/realtime/rooms/room-2/peers/p2',
    ]);
  });

  it('is told to the one removed, and to the others with the leaving', async () => {
    const { rt } = load();
    const seen: Array<Record<string, unknown>> = [];
    for (const event of ['removed', 'peer-left', 'close']) rt.on(event, (m: Record<string, unknown>) => seen.push({ event, ...m }));
    await rt.connect('room-1', 'Me');
    FakeSocket.last.deliver({ type: 'joined', roomId: 'room-1', peerId: 'me', peers: [{ peerId: 'p1', nick: 'A', state: {} }] });
    FakeSocket.last.deliver({ type: 'peer-left', peerId: 'p1', removed: true });
    FakeSocket.last.deliver({ type: 'removed', roomId: 'room-1', message: 'out' });
    FakeSocket.last.onclose?.({ code: 4410, reason: 'removed_from_room' });
    expect(seen).toMatchObject([
      { event: 'peer-left', peerId: 'p1', removed: true },
      { event: 'removed', roomId: 'room-1' },
      { event: 'close', code: 4410 },
    ]);
  });
});
