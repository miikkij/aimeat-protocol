/**
 * @file test/unit/sdk-phaser-net-sender.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a packet of the multiplayer link (AIMEAT.phaser.net()) comes from, and what the
 *   texts that teach the realtime rooms say about it.
 *
 *   The node sets `from` on every broadcast from the socket that sent it. The link read the sender
 *   out of the packet instead, so a player could send in another player's name. The link takes the
 *   sender from the node now, and a packet whose own field names somebody else is dropped. A linked
 *   room of another node arrives with 'relay:' before the id, and still plays.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-phaser-net-sender.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { VENDORED_PACKS } from '../../src/data/library-packs/vendored.js';
import { PHASER_CONTROLS_HUD_SKILL } from '../../src/data/builtin-skills-games.saves-controls.js';

let room: any;
let sent: any[] = [];
let heard: any[] = [];
const keepRoom = (r: unknown) => { room = r; };

beforeEach(() => {
  sent = [];
  heard = [];
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  g.document = { querySelector: () => null, getElementById: () => null };
  g.window = { location: g.location, AIMEAT: { auth: { getSession: () => ({ jwt: 'alice-token' }) } } };
  g.fetch = async () => ({ json: async () => ({ ok: true, data: { rooms: [{ id: 'room-1', name: 'ridge-1' }] } }) });
  g.window.AimeatRealtime = class {
    handlers: Record<string, (m: unknown) => void> = {};
    constructor() { keepRoom(this); }
    on(ev: string, fn: (m: unknown) => void) { this.handlers[ev] = fn; }
    off() {}
    connect(roomId: string) {
      setTimeout(() => this.handlers.joined?.({
        peerId: 'm-alice', roomId, peers: [{ peerId: 'a-bob', nick: 'Bob' }, { peerId: 'z-carol', nick: 'Carol' }],
      }), 0);
    }
    disconnect() {}
    broadcast(p: unknown) { sent.push(p); }
  };
});

async function link(): Promise<any> {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { net } = await import('../../src/static/sdk-libs/phaser/net.js');
  const l = net({
    room: 'ridge-1', app: 'ridge',
    onInput: (id: string, d: unknown) => heard.push(['input', id, d]),
    onState: (id: string, d: unknown) => heard.push(['state', id, d]),
    onMessage: (id: string, d: unknown) => heard.push(['message', id, d]),
  } as never) as any;
  await l.connect();
  return l;
}
const arrive = (from: unknown, f: unknown, k = 'i', extra: object = {}) =>
  room.handlers.broadcast({ type: 'broadcast', from, payload: { k, f, t: 1, d: { r: 1 }, ...extra } });

describe('the sender of a packet is the one the node names', () => {
  it('a packet that names another player is dropped, whatever its kind', async () => {
    const l = await link();
    for (const k of ['i', 's', 'm']) arrive('z-carol', 'a-bob', k);
    expect(heard).toEqual([]);
    // Nothing of it is echoed in the next packet either.
    l.send('hello');
    expect(sent[0].e).toBeUndefined();
  });

  it('a player\'s own packets reach the three handlers under their id, and the latency is measured', async () => {
    const l = await link();
    arrive('a-bob', 'a-bob', 'i', { e: ['m-alice', Date.now() - 40] });
    arrive('z-carol', 'z-carol', 's');
    arrive('z-carol', 'z-carol', 'm');
    expect(heard.map(h => [h[0], h[1]])).toEqual([['input', 'a-bob'], ['state', 'z-carol'], ['message', 'z-carol']]);
    expect(l.peers().find((p: any) => p.id === 'a-bob').latency).toBeGreaterThanOrEqual(40);
    l.send('hello');
    expect(sent[0]).toMatchObject({ k: 'm', f: 'm-alice', d: 'hello', e: ['z-carol', 1] });
  });

  it('a player in a linked room of another node plays under their own id', async () => {
    await link();
    arrive('relay:x-dave', 'x-dave');
    arrive('relay:relay:x-erin', 'x-erin');
    expect(heard.map(h => h[1])).toEqual(['x-dave', 'x-erin']);
  });

  it('a packet through a linked room is not taken for a player of this room', async () => {
    await link();
    arrive('relay:a-bob', 'a-bob');
    arrive('relay:x-dave', 'a-bob');
    arrive('relay:m-alice', 'm-alice');
    expect(heard).toEqual([]);
  });

  it('host() names the host, and follows the room', async () => {
    const l = await link();
    expect(l.host()).toBe('a-bob');
    expect(l.isHost()).toBe(false);
    room.handlers['peer-left']({ peerId: 'a-bob' });
    expect(l.host()).toBe('m-alice');
    expect(l.isHost()).toBe(true);
    l.leave();
    expect(l.host()).toBeNull();
  });
});

describe('the texts that teach the rooms name the real sender', () => {
  const guide = VENDORED_PACKS.find(p => p.id === 'realtime')!.aiDoc as string;

  it('the realtime guide names msg.from as the sender', () => {
    expect(guide).not.toMatch(/no trusted sender/i);
    expect(guide).toMatch(/msg\.from is the sender's peer id, set by the node/);
    expect(guide).toMatch(/relay:/);
  });

  it('the games skill compares the sender of a state with the host', () => {
    const skill = PHASER_CONTROLS_HUD_SKILL.skillMd;
    expect(skill).not.toMatch(/nothing the server vouches for/);
    expect(skill).toContain('if (peerId === link.host()) applyHostSnapshot(s);');
  });
});
