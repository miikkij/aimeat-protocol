/**
 * @file test/unit/replica-renewal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A public record copied to another node lives there 168 hours from its arrival, and the node
 *   it came from renews it (Jouni, 2026-12-24). The sender is the real scheduled round
 *   (replicateMemoryToAllPeers) and scheduler, the receiver the real replicate route and the real retention
 *   sweep, each on a storage of its own. The clock is the test's: only Date moves in the long cases.
 *
 *   The receiver is on SQLite, and on PostgreSQL too when DATABASE_URL is set (names carry a run tag).
 * @structure the last renewal counts · copies of an older version · whose clock · an old message sent again ·
 *   the copy stays while both work · two days without the sender · a sender that does not renew · a change ·
 *   a long sync interval
 * @usage cd aimeat && pnpm exec vitest run test/unit/replica-renewal.test.ts
 * @version-history
 *   2026-12-24 — The weekly node's case waits for the renewal round to end, which a slow machine still signs.
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Where the receiver listens. The sender dials the peer's public name, which no DNS has. */
const wire = { base: '', up: true, sent: [] as string[], bodies: [] as string[], noted: null as null | ((key: string) => void) };
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string, init: { body?: string } = {}) => {
    if (!wire.up) return { ok: false, reason: 'unreachable', message: 'unreachable' };
    const path = new URL(url).pathname;
    // Where the test holds the timers too, a socket would wait for one of them: the peer takes everything.
    if (wire.noted) {
      if (path.endsWith('/replicate')) wire.noted(String((JSON.parse(init.body ?? '{}') as { key?: string }).key));
      return { ok: true, status: 200, headers: new Headers(), text: '{}', json: {} };
    }
    const res = await fetch(`${wire.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: init.body });
    const text = await res.text();
    if (path.endsWith('/replicate')) { wire.sent.push(String((JSON.parse(init.body ?? '{}') as { key?: string }).key)); wire.bodies.push(init.body ?? ''); }
    return { ok: true, status: res.status,headers: res.headers, text, json: JSON.parse(text) };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { replicateMemoryToAllPeers } from '../../src/services/memory/replication.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { registerMessagingRoutes } from '../../src/routes/federation-sync/messaging.js';
import { registerRetractRoute } from '../../src/routes/federation-sync/retract.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { runCleanupCycle } from '../../src/services/federation-sync/cache-cleanup.js';
import { startSyncScheduler } from '../../src/services/federation-sync/sync-scheduler.js';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-01T08:00:00.000Z');

requirePostgresWhenAsked('replica-renewal');
type TestStorage = Storage & { close(): void | Promise<void> };
const backends = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const receivers = new Map<string, TestStorage>();
let backend = 'sqlite';
beforeAll(async () => {
  for (const name of backends) receivers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of receivers.values()) await s.close(); });

interface Side { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }
let sender: Side;
let receiver: Side;
let server: Server;
let alice: string;

const peerOf = (nodeId: string, publicKey: string): PeerInfo => ({
  nodeId, url: `https://${nodeId}.example.test`, publicKey, status: 'active', addedAt: new Date(START).toISOString(), lastSeen: new Date(START).toISOString(),
  shareCatalogue: false, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true,
  peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member',
} as unknown as PeerInfo);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  Object.assign(wire, { up: true, sent: [], bodies: [], noted: null });
  const tag = randomUUID().slice(0, 8);
  const keys = await generateKeyPair();
  const base = loadConfig().config;
  const side = (nodeId: string, storage: Storage): Side => ({ storage, config: { ...base, nodeId } as AimeatConfig, peers: new Map() });
  sender = side(`sender-${tag}`, new SqliteStorage(':memory:') as unknown as Storage);
  receiver = side(`receiver-${tag}`, receivers.get(backend)!);
  sender.peers.set(receiver.config.nodeId, peerOf(receiver.config.nodeId, 'unused'));
  receiver.peers.set(sender.config.nodeId, peerOf(sender.config.nodeId, keys.publicKey));
  await sender.storage.setNodeKey(keys.publicKey, keys.privateKey);

  alice = `alice@${sender.config.nodeId}`;
  const now = new Date().toISOString();
  await sender.storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await sender.storage.createGHII({ username: 'alice', nodeId: sender.config.nodeId, ghii: alice, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
  await sender.storage.createConsent({ id: randomUUID(), ownerGaii: alice, dataPattern: '**', recipient: '*', purpose: 'network', scope: 'federation', expires: null, status: 'active', grantedAt: now } as never);
  // A record nobody has changed for a month: its age at home says nothing about its copy.
  const old = new Date(START - 30 * 24 * HOUR).toISOString();
  await sender.storage.setMemory({ key: 'notes.guide', ownerGaii: alice, value: { text: 'how to' }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: old, updatedAt: old } as never);

  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerMessagingRoutes(router, receiver.config, receiver.storage, receiver.peers);
  registerRetractRoute(router, receiver.config, receiver.storage, receiver.peers);
  app.use(router);
  server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  wire.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
});

const at = (hours: number) => vi.setSystemTime(START + hours * HOUR);
const round = () => replicateMemoryToAllPeers(sender.config, sender.storage, sender.peers);
const sweep = () => runCleanupCycle(receiver.config, receiver.storage);
const copyKey = () => `replica:${sender.config.nodeId}:notes.guide`;
const copy = () => receiver.storage.getMemory(alice, copyKey());

/** The row as the receiver's database holds it, a life that is over included. */
const rows = async () => (await receiver.storage.listAllMemoryMeta({ prefix: `replica:${sender.config.nodeId}:`, limit: 50 })).items;

describe.each(backends)('a public record copied to another node (the receiver on %s)', name => {
  beforeAll(() => { backend = name; });
  afterAll(() => { backend = 'sqlite'; });

  it('has its life counted from the last renewal: here on day 0, renewed on day 6, there on day 12, gone on day 14', async () => {
    at(0); await round();
    at(6 * 24); await round();
    expect(wire.sent.length).toBe(2);
    wire.up = false;
    at(12 * 24); await sweep();
    expect((await copy())?.value).toEqual({ text: 'how to' });
    at(14 * 24); await sweep();
    expect(await copy()).toBeNull();
    expect(await rows()).toEqual([]);
  });

  it('is not removed by the first sweep of the new version when an older version stored it and it is a day old', async () => {
    // As the replicate route stored it before: no life, and both times are the record's.
    const stored = async (key: string, createdAt: number, updatedAt: number) => receiver.storage.setMemory({
      key: `replica:${sender.config.nodeId}:${key}`, ownerGaii: alice, value: 'v', visibility: 'public', tags: [`replica:${sender.config.nodeId}`],
      ttlHours: null, version: 1, createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
    } as never);
    await stored('yesterday', START - 24 * HOUR, START - 24 * HOUR);
    await stored('old.changed-yesterday', START - 60 * 24 * HOUR, START - 24 * HOUR);
    await stored('old', START - 169 * HOUR, START - 169 * HOUR);
    at(0); await sweep();
    expect((await rows()).map(r => r.key.split(':').pop()).sort()).toEqual(['old.changed-yesterday', 'yesterday']);
    // They run out by the same 168 hours.
    at(6 * 24 + 1); await sweep();
    expect(await rows()).toEqual([]);
  });

  it('lives by this server\'s clock: a time in the message, past or future, moves neither end', async () => {
    const mine = await sender.storage.getMemory(alice, 'notes.guide');
    // Two years ago, and in a year: what the message says about the record.
    await sender.storage.setMemory({ ...mine!, key: 'notes.past', updatedAt: new Date(START - 730 * 24 * HOUR).toISOString() });
    await sender.storage.setMemory({ ...mine!, key: 'notes.ahead', updatedAt: new Date(START + 365 * 24 * HOUR).toISOString() });
    at(0); await round();
    wire.up = false;
    at(167); await sweep();
    expect((await rows()).length).toBe(3);
    at(169); await sweep();
    expect(await rows()).toEqual([]);
  });

  it('is not brought back by an old message sent again after its owner made the record private or deleted it', async () => {
    const mine = await sender.storage.getMemory(alice, 'notes.guide');
    await sender.storage.setMemory({ ...mine!, key: 'notes.gone' });
    at(0); await round();
    expect((await rows()).length).toBe(2);
    const messages = [...wire.bodies];
    expect(messages.length).toBe(2);
    at(0.02);
    await sender.storage.setMemory({ ...mine!, visibility: 'private', updatedAt: new Date().toISOString() });
    await sender.storage.deleteMemory(alice, 'notes.gone');
    await round();
    expect(await rows()).toEqual([]);
    // At once, inside the time a signed message is read, and long after it.
    for (const h of [0.03, 1, 100]) {
      at(h);
      for (const body of messages) {
        const res = await fetch(`${wire.base}/v1/federation/replicate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
        expect([400, 401], `${h} h: ${res.status}`).toContain(res.status);
      }
    }
    expect(await rows()).toEqual([]);
  });

  it('stays there for three weeks while both nodes work, with the time the record was changed at home', async () => {
    const lost: number[] = [];
    // The default: a round every six hours; the sweep looks more often than that.
    for (let h = 0; h < 21 * 24; h += 3) {
      at(h);
      if (h % 6 === 0) await round();
      await sweep();
      if (!await copy()) lost.push(h);
    }
    expect(lost).toEqual([]);
    const held = await copy();
    expect(held?.value).toEqual({ text: 'how to' });
    expect(held?.updatedAt).toBe(new Date(START - 30 * 24 * HOUR).toISOString());
    // Renewed every third day, not in every round, and a renewal is no conflict.
    expect(wire.sent.length).toBe(7);
    expect((await rows()).map(r => r.key)).toEqual([copyKey()]);
  });

  it('is still there after two days without the sender, at the worst moment of a round once a day', async () => {
    at(0); await round();
    // Rounds 30 hours apart, the most the jitter makes of a day: the one that renews would be at 90.
    for (const h of [30, 60]) { at(h); await round(); }
    expect(wire.sent.length).toBe(1);
    // The sender is down from just before hour 90 to hour 138.
    for (let h = 61; h < 138; h += 4) { at(h); await sweep(); expect(await copy(), `hour ${h}`).toBeTruthy(); }
    at(138); await round();
    expect(wire.sent.length).toBe(2);
    at(138 + 167); await sweep();
    expect(await copy()).toBeTruthy();
  });

  it('is renewed as soon as the receiver answers again', async () => {
    at(0); await round();
    wire.up = false;
    for (let h = 72; h <= 120; h += 6) { at(h); await round(); }
    expect(wire.sent.length).toBe(1);
    wire.up = true;
    at(126); await round();
    expect(wire.sent.length).toBe(2);
  });

  it('from a node of an older version, which sends it once: it stays 168 hours and then goes', async () => {
    at(0); await round();
    at(167); await sweep();
    expect(await copy()).toBeTruthy();
    at(169); await sweep();
    expect(await copy()).toBeNull();
    expect(await rows()).toEqual([]);
  });

  it('is taken again when it arrives after its life was over and before the sweep has removed it', async () => {
    at(0); await round();
    at(169); await round();
    expect(wire.sent.length).toBe(2);
    await sweep();
    expect((await copy())?.value).toEqual({ text: 'how to' });
    expect((await rows()).map(r => r.key)).toEqual([copyKey()]);
  });

  it('takes a change at once and keeps the copy it replaced beside it, as before', async () => {
    at(0); await round();
    at(1);
    const mine = await sender.storage.getMemory(alice, 'notes.guide');
    await sender.storage.setMemory({ ...mine!, value: { text: 'better' }, updatedAt: new Date().toISOString() });
    at(6); await round();
    expect((await copy())?.value).toEqual({ text: 'better' });
    expect((await rows()).map(r => r.key).sort()).toEqual([copyKey(), `${copyKey()}._conflict_latest`]);
  });
});

describe('a node that syncs once a week', () => {
  it('renews the copies every day it has to, and sends nothing else before its round', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: START });
    const asked: Array<{ h: number; key: string }> = [];
    const { peers, storage } = sender;
    const config = { ...sender.config, syncIntervalHours: 168 } as AimeatConfig;
    wire.noted = key => { asked.push({ h: Math.round((Date.now() - START) / HOUR), key }); };
    // Signing runs outside the timers, so each step also lets the event loop go round.
    const pass = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      for (let i = 0; i < 20; i++) await new Promise<void>(r => { setImmediate(r); });
    };
    const scheduler = startSyncScheduler(config, storage, peers);
    try {
      await pass(2 * 60_000);
      await vi.waitFor(() => expect(asked.length).toBe(1));
      expect(asked).toEqual([{ h: 0, key: 'notes.guide' }]);
      const now = new Date().toISOString();
      await storage.setMemory({ key: 'notes.new', ownerGaii: alice, value: 1, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
      // The next whole round is at 126 hours at the earliest (168 less its jitter).
      for (let h = 1; h <= 120; h++) await pass(HOUR);
      // On a slow machine the renewal round is still signing here.
      await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2), { timeout: 30_000 });
      await pass(0);
      expect(asked.slice(1).map(a => a.key)).toEqual(['notes.guide']);
      expect(asked[1]!.h).toBeGreaterThanOrEqual(72);
      expect(asked[1]!.h).toBeLessThanOrEqual(120);
    } finally {
      scheduler.stop();
    }
  }, 60_000);
});
