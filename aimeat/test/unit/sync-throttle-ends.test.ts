/**
 * @file test/unit/sync-throttle-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sync to the peers slows down when it must and starts again when the cause is gone
 *   (services/federation-sync/internal/sync-health.ts, services/federation-sync/sync-scheduler.ts, services/memory/replication.ts; security
 *   review portion 46):
 *   1. A long queue is pruned and drained by the scheduled round, and the ordinary sync follows.
 *   2. A peer that fails is held back alone: the others get their rows, and it gets its own when it is back.
 *   3. A failing peer that never synced does not come before one that works.
 *   4. A record this node kept says nothing about the peer.
 *   5. One person's records do not fill the queue, and what found no place in it is sent by the round.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sync-throttle-ends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46: F-92d1fb1af6).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** What the stubbed peers received, and which of them answer 500, by host name. */
const net = { seen: [] as Array<{ host: string; path: string; body: { key?: string; gaii?: string } }>, down: new Set<string>() };
vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: { body?: string } = {}) => {
    const u = new URL(url);
    const up = !net.down.has(u.hostname);
    if (up) net.seen.push({ host: u.hostname, path: u.pathname, body: JSON.parse(init.body ?? '{}') });
    const json = up ? { success: true, data: {} } : { success: false };
    return { ok: true, status: up ? 200 : 500, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { drainSyncQueue, startSyncScheduler } from '../../src/services/federation-sync/sync-scheduler.js';
import { computePeerPriorities, getSyncHealthMetrics } from '../../src/services/federation-sync/internal/sync-health.js';
import { enqueueMemoryReplication, replicateMemoryToAllPeers } from '../../src/services/memory/replication.js';
import { getPeerSyncState } from '../../src/services/federation-sync/catalogue-sync.js';

const NODE = 'aimeat-throttle-self';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
const peerOf = (id: string): PeerInfo => ({
  nodeId: id, url: `https://${id}.test`, publicKey: 'k', status: 'active', shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true,
} as unknown as PeerInfo);
const mapOf = (...ids: string[]) => new Map(ids.map(id => [id, peerOf(id)]));
const got = (host: string, path = '/v1/federation/replicate') => net.seen.filter(s => s.host === `${host}.test` && s.path === path);

async function record(owner: string, key: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: owner, value: { key }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
}
const job = (peer: string, key: string, createdAt = new Date().toISOString(), owner = ALICE) =>
  storage.enqueueReplication({ type: 'memory_replicate', targetPeers: [peer], payload: { gaii: owner, key }, createdAt });
const waitingFor = async (peer: string) => (await storage.dequeueReplication(peer, 5000)).filter(e => e.status === 'pending');

/** The scheduler's first round, run now: its timer fires, and the round is waited for with real time. */
async function runRound(peers: Map<string, PeerInfo>, done: () => Promise<boolean>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const scheduler = startSyncScheduler({ ...config, syncMode: 'bulk' }, storage, peers);
  vi.advanceTimersByTime(60_000);
  scheduler.stop();
  vi.useRealTimers();
  for (let i = 0; i < 200 && !await done(); i++) await new Promise(r => setTimeout(r, 20));
  await new Promise(r => setTimeout(r, 50));
}

beforeAll(async () => {
  config = { ...loadConfig().config, nodeId: NODE, syncMode: 'instant', maxConcurrentSyncs: 5, replicationQueueTtlHours: 72 } as AimeatConfig;
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const [name, ghii] of [['alice', ALICE], ['bob', BOB]]) {
    const now = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
    await storage.createConsent({
      id: randomUUID(), ownerGaii: ghii, dataPattern: 'shared.*', recipient: '*', purpose: 'federation replication', scope: 'federation', expires: null, status: 'active', grantedAt: now,
    } as never);
  }
}, 60_000);
beforeEach(async () => {
  net.seen = []; net.down.clear();
  await storage.pruneReplicationQueue(new Date(Date.now() + 3_600_000));
  await getSyncHealthMetrics(storage);
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('a long queue', () => {
  it('is pruned and drained by the scheduled round, and the catalogue is synced again', async () => {
    await record(ALICE, 'shared.long');
    const old = new Date(Date.now() - 100 * 3_600_000).toISOString();
    for (let i = 0; i < 300; i++) await job('long', 'shared.gone', old);
    for (let i = 0; i < 1010; i++) await job('long', 'shared.long');
    expect((await getSyncHealthMetrics(storage)).throttled).toBe(true);

    await runRound(mapOf('long'), async () => got('long', '/v1/federation/catalogue-sync').length > 0);

    const after = await getSyncHealthMetrics(storage);
    expect(after.throttled).toBe(false);
    expect(after.queueDepth).toBeLessThan(1000);
    // Nothing past its age is left, and the ordinary round ran.
    expect((await waitingFor('long')).some(e => e.createdAt === old)).toBe(false);
    expect(got('long', '/v1/federation/catalogue-sync')).toHaveLength(1);
  }, 60_000);
});

describe('a peer that fails every send', () => {
  it('holds back only itself, and gets its rows when it is back', async () => {
    await record(ALICE, 'shared.one');
    net.down.add('failing.test');
    for (let i = 0; i < 8; i++) { await job('failing', 'shared.one'); await drainSyncQueue(config, storage, mapOf('failing')); }
    await getSyncHealthMetrics(storage);
    await job('failing', 'shared.one');
    await job('working', 'shared.one');
    const both = mapOf('failing', 'working');
    await drainSyncQueue(config, storage, both);
    expect(got('working').map(s => s.body.key)).toEqual(['shared.one']);
    // The failing one was left alone: its rows still wait, not marked failed one by one.
    const waits = (await waitingFor('failing')).length;
    expect(waits).toBeGreaterThan(0);

    // Back up, and eleven minutes later the drain asks it again; one that arrives ends the hold.
    net.down.clear();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    await drainSyncQueue(config, storage, both);
    await job('failing', 'shared.one');
    await drainSyncQueue(config, storage, both);
    expect(got('failing').length).toBeGreaterThanOrEqual(waits + 1);
    expect(await waitingFor('failing')).toHaveLength(0);
  });

  it('is not first in the sync order because it never synced', async () => {
    Object.assign(getPeerSyncState('never'), { lastSyncAt: null, consecutiveFailures: 10 });
    Object.assign(getPeerSyncState('well'), { lastSyncAt: new Date().toISOString(), consecutiveFailures: 0 });
    expect(computePeerPriorities(mapOf('never', 'well')).map(p => p.peerId)).toEqual(['well', 'never']);
    // A peer nobody has tried yet is still the first, and so is one whose last sync is older.
    expect(computePeerPriorities(mapOf('well', 'new-peer')).map(p => p.peerId)).toEqual(['new-peer', 'well']);
    Object.assign(getPeerSyncState('older'), { lastSyncAt: new Date(Date.now() - 80 * 3_600_000).toISOString(), consecutiveFailures: 0 });
    expect(computePeerPriorities(mapOf('well', 'older')).map(p => p.peerId)).toEqual(['older', 'well']);
  });

  it('is left for the next round after five sends in a row, and the other peer gets everything', async () => {
    for (let i = 0; i < 12; i++) await record(BOB, `shared.round-${i}`);
    net.down.add('silent.test');
    const out = await replicateMemoryToAllPeers(config, storage, mapOf('silent', 'open'));
    expect(out.find(r => r.peer_node_id === 'silent')).toMatchObject({ entries_failed: 5, entries_sent: 0, success: false });
    expect(out.find(r => r.peer_node_id === 'open')?.entries_failed).toBe(0);
    expect(got('open').filter(s => s.body.gaii === BOB)).toHaveLength(12);
    // The next round sends the rest once the peer answers.
    net.down.clear();
    await replicateMemoryToAllPeers(config, storage, mapOf('silent', 'open'));
    expect(got('silent').filter(s => s.body.gaii === BOB)).toHaveLength(12);
    for (let i = 0; i < 12; i++) await storage.deleteMemory(BOB, `shared.round-${i}`);
  });
});

describe('a record this node kept', () => {
  it('does not count against the peer', async () => {
    await record(ALICE, 'shared.here');
    for (let i = 0; i < 8; i++) { await job('honest', 'shared.removed'); await drainSyncQueue(config, storage, mapOf('honest')); }
    await getSyncHealthMetrics(storage);
    await job('honest', 'shared.here');
    await drainSyncQueue(config, storage, mapOf('honest'));
    expect(got('honest').map(s => s.body.key)).toEqual(['shared.here']);
  });
});

describe('one person with many changes', () => {
  it('does not fill the queue; the round sends what found no place, and another person is queued', async () => {
    const peers = mapOf('queue');
    for (let i = 0; i < 500; i++) await job('queue', 'shared.here');
    await record(ALICE, 'shared.late');
    await enqueueMemoryReplication(ALICE, 'shared.late', config, storage, peers);
    expect(await waitingFor('queue')).toHaveLength(500);

    await record(BOB, 'shared.bob');
    await enqueueMemoryReplication(BOB, 'shared.bob', config, storage, peers);
    expect((await waitingFor('queue')).filter(e => (e.payload as { gaii: string }).gaii === BOB)).toHaveLength(1);

    await replicateMemoryToAllPeers(config, storage, peers);
    expect(got('queue').some(s => s.body.gaii === ALICE && s.body.key === 'shared.late')).toBe(true);
  });
});
