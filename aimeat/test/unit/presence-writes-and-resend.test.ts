/**
 * @file test/unit/presence-writes-and-resend.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description services/contact/presence.ts on real SQLite storage: two changes of one person's presence choice
 *   saved at the same moment, or by two processes, both stay; the choice the tracker keeps never goes back
 *   to an older one; and a change that a peer did not answer for is sent to that peer again, the change to
 *   "unknown" included, also after the peer was out of reach. A peer that answered hears nothing twice.
 * @structure two changes at once · a push that failed (peerFetch is replaced; the outbound check passes)
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/presence-writes-and-resend.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62, F-b103e8a03b and F-058a3fb423). Red on the
 *     code before: one of the two changes was lost, and a failed push was never repeated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { PRESENCE_CONFIG_KEY, PresenceTracker, type PresenceUpdate } from '../../src/services/contact/presence.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { Storage } from '../../src/storage/interface.js';

/** What each peer was sent, and how it answers: a status, or 'down' for no answer. */
const net = vi.hoisted(() => ({ sent: [] as Array<{ peer: string; updates: unknown[] }>, answer: {} as Record<string, number | 'down'>, during: null as null | (() => Promise<void>) }));
vi.mock('../../src/utils/url-validator.js', async original => ({ ...await original<object>(), validateOutboundUrl: async () => ({ valid: true }) }));
vi.mock('../../src/utils/peer-fetch.js', async original => ({
  ...await original<object>(),
  peerFetch: async (url: string, init: { body: string }) => {
    const peer = new URL(url).hostname;
    net.sent.push({ peer, updates: (JSON.parse(init.body) as { updates: unknown[] }).updates });
    const during = net.during;
    net.during = null;
    await during?.();
    const answer = net.answer[peer] ?? 200;
    return answer === 'down' ? { ok: false, message: 'no answer' } : { ok: true, status: answer, json: {} };
  },
}));

const NODE = 'node-a';
const config = { nodeId: NODE } as unknown as AimeatConfig;
const alice = `alice@${NODE}`;
const bob = `bob@${NODE}`;

let db: SqliteStorage;
let storage: Storage;
const trackers: PresenceTracker[] = [];
beforeEach(() => { db = new SqliteStorage(':memory:'); storage = db as unknown as Storage; net.sent = []; net.answer = {}; net.during = null; });
afterEach(async () => { while (trackers.length) trackers.pop()!.stop(); await db.close(); });

function tracker(peers = new Map<string, PeerInfo>(), over: Storage = storage): PresenceTracker {
  const t = new PresenceTracker();
  t.init(config, over, peers);
  trackers.push(t);
  return t;
}
const peer = (nodeId: string): PeerInfo => ({ nodeId, status: 'active', peerMode: 'federation', url: `https://${nodeId}` } as unknown as PeerInfo);
const stored = async (who = alice) => (await storage.getMemory(who, PRESENCE_CONFIG_KEY))?.value;

describe('two changes of one choice', () => {
  it('at the same moment: both stay, in the record and in what others are shown', async () => {
    const t = tracker();
    const both = await Promise.all([t.setConfig(alice, { visibility: 'nobody' }), t.setConfig(alice, { status: 'busy', mode: 'manual' })]);
    expect(await stored()).toEqual({ mode: 'manual', status: 'busy', visibility: 'nobody' });
    expect(await t.getConfig(alice)).toEqual(await stored());
    expect(both).toContainEqual(await stored());
    expect((await t.getVisible(bob, alice)).status).toBe('unknown');
  });

  it('by two processes: the second one does not write from its older copy', async () => {
    const [one, two] = [tracker(), tracker()];
    await two.getConfig(alice);
    await one.setConfig(alice, { visibility: 'nobody' });
    expect(await two.setConfig(alice, { status: 'away' })).toEqual({ mode: 'auto', status: 'away', visibility: 'nobody' });
    expect(await stored()).toEqual({ mode: 'auto', status: 'away', visibility: 'nobody' });
  });

  it('a read that began before a change does not put the older choice back', async () => {
    await tracker().setConfig(alice, { visibility: 'everyone' });
    // The first read of the record answers only after the change below is stored.
    let release = (): void => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let first = true;
    const slow = new Proxy(storage, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (key !== 'getMemory') return typeof value === 'function' ? value.bind(target) : value;
        return async (owner: string, k: string) => {
          const rec = await target.getMemory(owner, k);
          if (first) { first = false; await gate; }
          return rec;
        };
      },
    });
    const t = tracker(new Map(), slow);
    const reading = t.getConfig(alice);
    await t.setConfig(alice, { visibility: 'nobody' });
    release();
    await reading;
    expect((await t.getConfig(alice)).visibility).toBe('nobody');
  });

  it('a change of one setting keeps the others, and the record stays the person\'s private one', async () => {
    const t = tracker();
    await t.setConfig(alice, { visibility: 'contacts' });
    await t.setConfig(alice, { status: 'busy' });
    expect(await storage.getMemory(alice, PRESENCE_CONFIG_KEY)).toMatchObject({
      value: { mode: 'auto', status: 'busy', visibility: 'contacts' }, version: 2, visibility: 'private', tags: ['presence', 'settings'], ttlHours: null,
    });
  });
});

describe('a push that a peer did not take', () => {
  /** What `to` was sent since the last call, by person. */
  const heard = (to: string) => {
    const pushes = net.sent.filter(s => s.peer === to);
    net.sent = net.sent.filter(s => s.peer !== to);
    return pushes.map(p => Object.fromEntries((p.updates as PresenceUpdate[]).map(u => [u.ghii, u.status])));
  };
  async function known(): Promise<{ t: PresenceTracker; peers: Map<string, PeerInfo> }> {
    const peers = new Map(['peer-b', 'peer-c'].map(id => [id, peer(id)]));
    const t = tracker(peers);
    await t.setConfig(alice, { mode: 'manual', status: 'available' });
    await t.setConfig(bob, { mode: 'manual', status: 'busy' });
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'available', [bob]: 'busy' }]);
    expect(heard('peer-c')).toHaveLength(1);
    return { t, peers };
  }

  it.each(['down', 503] as const)('%s: that peer gets the withdrawal at the next round, once, and the other peer not again', async (answer) => {
    const { t } = await known();
    net.answer['peer-b'] = answer;
    await t.setConfig(alice, { visibility: 'nobody' });
    await t.flush();
    expect([heard('peer-b'), heard('peer-c')]).toEqual([[{ [alice]: 'unknown' }], [{ [alice]: 'unknown' }]]);
    net.answer['peer-b'] = 200;
    await t.flush();
    expect([heard('peer-b'), heard('peer-c')]).toEqual([[{ [alice]: 'unknown' }], []]);
    await t.flush();
    expect(net.sent).toEqual([]);
  });

  it('the next round sends the state of now, with what changed since', async () => {
    const { t } = await known();
    net.answer['peer-b'] = 'down';
    await t.setConfig(alice, { status: 'busy' });
    await t.flush();
    heard('peer-b');
    net.answer['peer-b'] = 200;
    await t.setConfig(alice, { status: 'away' });
    await t.setConfig(bob, { status: 'away' });
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'away', [bob]: 'away' }]);
  });

  it('a peer that was out of reach gets the withdrawal beside its new snapshot', async () => {
    const { t, peers } = await known();
    peers.get('peer-b')!.status = 'degraded';
    await t.setConfig(alice, { visibility: 'nobody' });
    await t.flush();
    expect(heard('peer-b')).toEqual([]);
    peers.get('peer-b')!.status = 'active';
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'unknown', [bob]: 'busy' }]);
  });

  it('a first snapshot whose answer was lost: a withdrawal after it reaches the peer', async () => {
    const t = tracker(new Map([['peer-b', peer('peer-b')]]));
    await t.setConfig(alice, { mode: 'manual', status: 'available' });
    net.answer['peer-b'] = 'down';
    await t.flush();
    heard('peer-b');
    await t.setConfig(alice, { visibility: 'nobody' });
    net.answer['peer-b'] = 200;
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'unknown' }]);
  });

  it('after a restart of this node: the first push names a person who hides their presence as "unknown"', async () => {
    const t = tracker(new Map([['peer-b', peer('peer-b')]]));
    await t.setConfig(alice, { visibility: 'nobody' });
    await t.setConfig(bob, { mode: 'manual', status: 'busy' });
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'unknown', [bob]: 'busy' }]);
  });

  it('a change made while a push is on its way goes out at the next round', async () => {
    const { t } = await known();
    await t.setConfig(alice, { status: 'busy' });
    net.during = async () => { await t.setConfig(alice, { visibility: 'nobody' }); };
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'busy' }]);
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'unknown' }]);
  });

  it('a round that begins while another one runs waits for the next, and loses nothing', async () => {
    const { t } = await known();
    await t.setConfig(alice, { status: 'busy' });
    net.during = async () => { await t.setConfig(bob, { status: 'away' }); await t.flush(); };
    await t.flush();
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'busy' }, { [bob]: 'away' }]);
  });

  it('a person who hides their presence is sent without a time', async () => {
    const { t } = await known();
    await t.setConfig(alice, { status: 'busy', visibility: 'nobody' });
    await t.flush();
    expect(net.sent[0]!.updates).toEqual([{ ghii: alice, status: 'unknown', since: null }]);
  });

  it('a person who went offline is still told as offline after a failed push, and is then forgotten here', async () => {
    const peers = new Map([['peer-b', peer('peer-b')]]);
    const t = tracker(peers);
    t.markOnline(alice);
    await vi.waitFor(() => expect(t.getSnapshot()).toHaveLength(1));
    await t.flush();
    heard('peer-b');
    net.answer['peer-b'] = 'down';
    t.markOffline(alice);
    await vi.waitFor(() => expect(t.getSnapshot()[0]?.status).toBe('offline'));
    await t.flush();
    await t.flush();
    net.answer['peer-b'] = 200;
    await t.flush();
    expect(heard('peer-b')).toEqual([{ [alice]: 'offline' }, { [alice]: 'offline' }, { [alice]: 'offline' }]);
    await t.flush();
    expect(t.getSnapshot()).toEqual([]);
    expect(net.sent).toEqual([]);
  });
});
