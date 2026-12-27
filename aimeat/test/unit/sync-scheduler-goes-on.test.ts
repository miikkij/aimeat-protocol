/**
 * @file test/unit/sync-scheduler-goes-on.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The federation sync keeps going (security review portion 39): a long queue is sent and never stops the
 *   sync that empties it (F-09d8727460), a record its own owner withdrew is no failed sync and an old failure stops
 *   counting (F-c433bb8d51), steady writes hold no batch back (F-092894b5e9), and one slow or silent peer holds
 *   neither the other peers nor the next round.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sync-scheduler-goes-on.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Answer = 'ok' | 'refuse' | 'silent' | 'hang';
const net = vi.hoisted(() => ({ sent: [] as Array<{ peer: string; path: string; key?: string }>, answers: {} as Record<string, string> }));
vi.mock('../../src/utils/url-validator.js', async importOriginal => ({ ...await importOriginal<object>(), validateOutboundUrl: async () => ({ valid: true }) }));
vi.mock('../../src/utils/peer-fetch.js', async importOriginal => ({
  ...await importOriginal<object>(),
  peerFetch: async (url: string, init: { body?: string }) => {
    const u = new URL(url);
    net.sent.push({ peer: u.hostname.split('.')[0]!, path: u.pathname, key: (JSON.parse(init.body ?? '{}') as { key?: string }).key });
    const how = net.answers[u.hostname.split('.')[0]!] ?? 'ok';
    if (how === 'hang') return new Promise(() => undefined);
    if (how === 'silent') return { ok: false, reason: 'timeout', message: 'no answer' };
    return { ok: true, status: how === 'refuse' ? 500 : 200, headers: new Headers(), text: '{}', json: {} };
  },
}));
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

const NODE = 'n1';
const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
let storage: SqliteStorage;
let stop: (() => void) | null = null;
let sync: typeof import('../../src/services/federation-sync/sync-scheduler.js');
let health: typeof import('../../src/services/federation-sync/internal/sync-health.js');
let memory: typeof import('../../src/services/memory/replication.js');

const config = (over: Partial<AimeatConfig> = {}): AimeatConfig => ({
  nodeId: NODE, syncMode: 'hybrid', syncIntervalHours: 6, syncBatchDelayMs: 5000, replicationQueueTtlHours: 72, maxConcurrentSyncs: 5, federationTimeoutMs: 10, classificationMode: 'off', ...over,
} as unknown as AimeatConfig);
const peersOf = (...names: string[]) => new Map(names.map(n => [n, { nodeId: n, url: `https://${n}.example.test`, status: 'active', replicateMemory: true, shareCatalogue: true } as unknown as PeerInfo]));
const put = async (key: string, visibility = 'public', owner = BOT) => {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: owner, value: { key }, visibility, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
};
const queue = (peer: string, key: string, at = new Date()) => storage.enqueueReplication({ type: 'memory_replicate', targetPeers: [peer], payload: { gaii: BOT, key }, createdAt: at.toISOString() } as never);
/** The records a peer was sent. */
const got = (peer: string) => net.sent.filter(s => s.peer === peer && s.path.endsWith('/replicate')).map(s => s.key);
const start = (peers: Map<string, PeerInfo>, over: Partial<AimeatConfig> = {}) => { stop = sync.startSyncScheduler(config(over), storage, peers).stop; };
/** The clock to the first scheduled round, and until what it started is done. */
const round = async (ms = 60_000) => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 400; i++) await new Promise(r => setImmediate(r)); };

beforeEach(async () => {
  // What the sync remembers of its sends lives in its modules: each test starts with none.
  vi.resetModules();
  sync = await import('../../src/services/federation-sync/sync-scheduler.js');
  health = await import('../../src/services/federation-sync/internal/sync-health.js');
  memory = await import('../../src/services/memory/replication.js');
  net.sent = []; net.answers = {};
  storage = new SqliteStorage(':memory:');
  const now = new Date().toISOString();
  await storage.createAgent({ name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now, registeredBy: 'alice' } as never);
  await storage.createConsent({ id: 'c1', ownerGaii: BOT, dataPattern: '**', recipient: '*', purpose: 'p', scope: 'federation', expires: null, status: 'active', grantedAt: now, revokedAt: null } as never);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => { stop?.(); stop = null; vi.useRealTimers(); });

const answer = (peer: string, how: Answer) => { net.answers[peer] = how; };

describe('F-09d8727460: a long queue', () => {
  it('DENIAL: more than a thousand waiting jobs are sent, and the round goes on: the catalogue and the other owners\' records too', async () => {
    for (let i = 0; i < 1005; i++) { await put(`many.${i}`); await queue('one', `many.${i}`); }
    start(peersOf('one', 'two'));
    await round();
    expect(await storage.replicationQueueSize()).toBe(0);
    expect(new Set(got('one')).size).toBe(1005);
    expect(net.sent.some(s => s.peer === 'two' && s.path.endsWith('/catalogue-sync'))).toBe(true);
    expect((await health.getSyncHealthMetrics(storage)).throttled).toBe(false);
  }, 60_000);

  it('DENIAL: aged jobs for a peer that is gone are pruned before they stop anything', async () => {
    for (let i = 0; i < 1005; i++) await queue('gone', `old.${i}`, new Date(Date.now() - 80 * 3_600_000));
    await put('fresh');
    start(peersOf('one'));
    await round();
    expect(await storage.replicationQueueSize()).toBe(0);
    expect(got('one')).toEqual(['fresh']);
  });

  it('DENIAL: a drain after a write sends the whole queue of every peer, the ones past the parallel limit too', async () => {
    const names = ['one', 'two', 'three'];
    for (let i = 0; i < 25; i++) { await put(`k.${i}`); for (const n of names) await queue(n, `k.${i}`); }
    await sync.drainSyncQueue(config({ maxConcurrentSyncs: 1 }), storage, peersOf(...names));
    for (const n of names) expect(got(n)).toHaveLength(25);
    expect(await storage.replicationQueueSize()).toBe(0);
  });

  it('DENIAL: two drains at the same moment send each job once', async () => {
    for (let i = 0; i < 15; i++) { await put(`k.${i}`); await queue('one', `k.${i}`); }
    await Promise.all([1, 2, 3].map(() => sync.drainSyncQueue(config(), storage, peersOf('one'))));
    expect(got('one')).toHaveLength(15);
  });
});

describe('F-c433bb8d51: what counts as a failed sync', () => {
  it('DENIAL: records made private or deleted before their batch goes are no failures, and other records still leave', async () => {
    for (let i = 0; i < 5; i++) { await put(`mine.${i}`, 'private'); await queue('one', `mine.${i}`); await queue('one', `none.${i}`); }
    await sync.drainSyncQueue(config(), storage, peersOf('one'));
    expect(net.sent).toEqual([]);
    expect(await storage.replicationQueueSize()).toBe(0);
    expect(await health.getSyncHealthMetrics(storage)).toMatchObject({ failureRate: 0, throttled: false });
    await put('later'); await queue('one', 'later');
    await sync.drainSyncQueue(config(), storage, peersOf('one'));
    expect(got('one')).toEqual(['later']);
  });

  it('DENIAL: a peer that refuses everything slows the sync and stops nothing for another peer, and is forgotten after an hour', async () => {
    answer('bad', 'refuse');
    await put('a');
    for (let i = 0; i < 3; i++) { await queue('bad', 'a'); await sync.drainSyncQueue(config(), storage, peersOf('bad')); }
    expect((await health.getSyncHealthMetrics(storage)).throttled).toBe(true);
    await queue('good', 'a');
    await sync.drainSyncQueue(config(), storage, peersOf('bad', 'good'));
    expect(got('good')).toEqual(['a']);
    vi.setSystemTime(Date.now() + 61 * 60_000);
    expect(await health.getSyncHealthMetrics(storage)).toMatchObject({ failureRate: 0, throttled: false });
  });

  it('usage: a refused job is still marked failed and leaves the queue', async () => {
    answer('one', 'refuse');
    await put('a'); await queue('one', 'a');
    await sync.drainSyncQueue(config(), storage, peersOf('one'));
    expect(await storage.replicationQueueSize()).toBe(0);
    expect(got('one')).toEqual(['a']);
  });
});

describe('F-092894b5e9: the batch window', () => {
  it('DENIAL: a new record every second does not hold back the first one past the window', async () => {
    const peers = peersOf('one');
    start(peers);
    for (let i = 0; i < 8; i++) {
      await put(`steady.${i}`);
      await memory.enqueueMemoryReplication(BOT, `steady.${i}`, config(), storage, peers);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(got('one')).toContain('steady.0');
    await round(6000);
    expect(new Set(got('one')).size).toBe(8);
  });

  it('usage: records written close together still leave as one batch, after the window', async () => {
    const peers = peersOf('one');
    start(peers);
    for (const k of ['a', 'b']) { await put(k); await memory.enqueueMemoryReplication(BOT, k, config(), storage, peers); }
    await vi.advanceTimersByTimeAsync(4000);
    expect(got('one')).toEqual([]);
    await round(1500);
    expect(got('one').sort()).toEqual(['a', 'b']);
  });
});

describe('a slow or silent peer', () => {
  it('DENIAL: a peer that never answers holds no later peer, and no second round starts beside the first', async () => {
    await put('a');
    // Its catalogue is not shared, so the first thing that hangs is its first record.
    const peers = peersOf('slow', 'good');
    peers.get('slow')!.shareCatalogue = false;
    answer('slow', 'hang');
    start(peers, { syncIntervalHours: 0 } as never);
    await round();
    expect(got('good')).toEqual(['a']);
    for (let i = 0; i < 3; i++) await round();
    expect(got('slow')).toHaveLength(1);
  });

  it('DENIAL: a peer that does not answer is asked for three records in a round and for one in a drain; the rest waits', async () => {
    for (let i = 0; i < 9; i++) await put(`k.${i}`);
    answer('one', 'silent');
    await memory.replicateMemoryToAllPeers(config(), storage, peersOf('one'));
    expect(got('one')).toHaveLength(3);
    net.sent = [];
    for (let i = 0; i < 9; i++) await queue('one', `k.${i}`);
    await sync.drainSyncQueue(config(), storage, peersOf('one'));
    expect(got('one')).toHaveLength(1);
    expect(await storage.replicationQueueSize()).toBe(8);
    answer('one', 'ok');
    await sync.drainSyncQueue(config(), storage, peersOf('one'));
    expect(got('one')).toHaveLength(9);
    expect(await storage.replicationQueueSize()).toBe(0);
  });
});
