/**
 * @file test/unit/federation-work-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The defects the change-prover run of federation phase 5.3 (work between two servers)
 *   proved, held as regression tests, with the other server answered by a stub of peerFetch that signs
 *   real acks with a key pinned on a live peer link:
 *   1. Two deliveries of work from one home at once stay under the daily ceiling on morsels another
 *      server adds (the room, the home's settlement and the credit are one section, withSettlementRoom).
 *   2. An ack the other server signs for another step is not taken as the ack of this one.
 *   3. Deleting the provider agent with open work another server asked for tells that server.
 *   And the rest of the same defect: deleting a requester agent tells the provider's server and returns
 *   the escrow here, and erasing the provider's account tells the home and empties the signed steps
 *   that name the person.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-prover.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 — 2026-12-15 — The requester agent's deletion and the provider account's erasure.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** How the stubbed home answers: an ack of the step it got, or of another step; `seen` is every step it got. */
const home = {
  ackOf: 'same' as 'same' | 'other', delayMs: 50, key: null as null | { publicKey: string; privateKey: string },
  seen: [] as Array<{ step: string; tracking_code: string; status?: string }>,
};
const HOME = 'aimeat-unit-wp-home';
const PROV = 'aimeat-unit-wp-prov';

vi.mock('../../src/utils/peer-fetch.js', async () => {
  const wire = await import('../../src/services/federation/work/wire.js');
  return {
    PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
    peerFetch: async (_url: string, init: RequestInit = {}) => {
      // The network's round trip.
      await new Promise(r => setTimeout(r, home.delayMs));
      const body = JSON.parse(String(init.body)) as { step: { text: string } };
      const step = JSON.parse(body.step.text) as { id: string; step: string; tracking_code: string; status?: string };
      home.seen.push({ step: step.step, tracking_code: step.tracking_code, status: step.status });
      const of = home.ackOf === 'same' ? step : { ...step, id: 'another-step-id', tracking_code: 'tc-1000000000000-deadbeef' };
      const ack = await wire.ackFor({ getNodeKey: async () => home.key } as never, HOME, { ...of, from_node: PROV } as never, step.status ?? 'pending');
      const json = { success: true, data: { tracking_code: step.tracking_code, status: step.status, ack } };
      return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
    },
  };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deliverWork } from '../../src/services/work/lifecycle.js';
import { tellRequesterHome } from '../../src/services/federation/work/provider.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';

const SQLITE_PATH = `./test/.federation-work-prover-${process.pid}.db`;
let storage: Storage;
let config: AimeatConfig;
const provider = `doer@${PROV}`;

async function providerRow(tc: string, toll: number, status = 'accepted', gaii = provider): Promise<WorkRecord> {
  const now = new Date().toISOString();
  return storage.createWork({
    trackingCode: tc, status, actionId: 'a', providerGaii: gaii, requesterGaii: `alice@${HOME}`, input: { n: 1 },
    cost: { toll, networkFee: 0, total: toll, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    createdAt: now, updatedAt: now, federation: { side: 'provider', peerNode: HOME, via: 'peer', steps: [] },
  } as WorkRecord);
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  home.key = await generateKeyPair();
  // The node's daily ceiling on morsels added from nothing: 5. The home is on the node's setting.
  config = { ...loadConfig().config, nodeId: PROV, baseUrl: 'https://prov.test', maxOperatorMintPerDay: 5 } as AimeatConfig;
  const peers = peerRegistry<PeerInfo>(PROV);
  const now = new Date().toISOString();
  peers.set(HOME, {
    nodeId: HOME, url: 'https://home.test', publicKey: home.key.publicKey, status: 'active', addedAt: now, lastSeen: now,
    shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
    allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo);
  await storage.createOwner({ name: 'doer', displayName: 'doer', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: 'doer', nodeId: PROV, ghii: provider, displayName: 'doer', verificationLevel: 0,
    ownerName: 'doer', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
  } as never);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('the provider\'s server', () => {
  it('two deliveries at once from one home stay under the daily ceiling on morsels another server adds', async () => {
    home.ackOf = 'same';
    await providerRow('tc-1765000000001-aaaaaaa1', 3);
    await providerRow('tc-1765000000002-aaaaaaa2', 3);
    const [a, b] = await Promise.all([
      deliverWork({ storage, config }, provider, 'tc-1765000000001-aaaaaaa1', { done: 1 }),
      deliverWork({ storage, config }, provider, 'tc-1765000000002-aaaaaaa2', { done: 2 }),
    ]);
    // Both calls ran to their end: one delivered, and the other delivered or was refused by the ceiling.
    expect(a.ok || b.ok, `a ${JSON.stringify(a).slice(0, 300)} b ${JSON.stringify(b).slice(0, 300)}`).toBe(true);
    for (const r of [a, b]) if (!r.ok) expect((r as { code: string }).code).toBe('QUOTA_EXCEEDED');
    const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())).toISOString();
    const added = await storage.sumTransactionsSince(['federation_work_earned'], since, HOME);
    const balance = (await storage.getGHII(provider))?.morselBalance;
    expect(added, `credited from ${HOME} today with a ceiling of 5 (a ${a.ok}, b ${b.ok}, balance ${balance})`).toBeLessThanOrEqual(5);
  });

  it('a home\'s ack of another step is not taken as the ack of this one', async () => {
    home.ackOf = 'other';
    const w = await providerRow('tc-1765000000003-aaaaaaa3', 0, 'pending');
    const told = await tellRequesterHome({ storage, config }, w, { status: 'accepted' });
    expect(told.ok, 'the home answered with an ack whose `of` and tracking code name another step').toBe(false);
  });

  it('deleting the provider agent with open work from another server tells that server the work is cancelled', async () => {
    home.ackOf = 'same';
    const at = new Date().toISOString();
    const gaii = `helper#doer@${PROV}`;
    await storage.createAgent({
      name: 'helper', owner: 'doer', gaii, publicKey: 'pk-helper', trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at, registeredBy: 'doer',
    } as never);
    const tc = 'tc-1765000000004-aaaaaaa4';
    await providerRow(tc, 2, 'accepted', gaii);
    home.seen = [];
    const removed = await removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'doer', principal: 'doer', ownerInPerson: true }, 'helper');
    expect(removed.ok, JSON.stringify(removed).slice(0, 300)).toBe(true);
    // The row here is cancelled by the deletion ...
    expect((await storage.getWork(tc))?.status).toBe('cancelled');
    // ... and the requester's home, which holds the escrow, hears it (wire.ts: `cancelled` either way).
    expect(home.seen.filter(s => s.tracking_code === tc), 'status steps the requester\'s home received for the cancelled item')
      .toContainEqual({ step: 'status', tracking_code: tc, status: 'cancelled' });
  });

  it('deleting a requester agent with open work it asked of another server tells that server, and the escrow comes back here', async () => {
    home.ackOf = 'same';
    const at = new Date().toISOString();
    const gaii = `asker#doer@${PROV}`;
    await storage.createAgent({
      name: 'asker', owner: 'doer', gaii, publicKey: 'pk-asker', trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at, registeredBy: 'doer',
    } as never);
    const tc = 'tc-1765000000005-aaaaaaa5';
    await storage.creditBalance(provider, 4);
    const before = (await storage.getGHII(provider))?.morselBalance ?? 0;
    await storage.debitBalance(provider, 4);
    // This node is the requester's home here: the other server provides, and 4 morsels are held for it.
    await storage.createWork({
      trackingCode: tc, status: 'accepted', actionId: 'a', providerGaii: `bot#bob@${HOME}`, requesterGaii: gaii, input: { n: 1 },
      cost: { toll: 3, networkFee: 1, total: 4, inEscrow: 4 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: at, updatedAt: at, federation: { side: 'requester', peerNode: HOME, via: 'peer', steps: [] },
    } as WorkRecord);
    home.seen = [];
    const removed = await removeAgent({ storage, config, closeMcpSessions: () => 0 }, { owner: 'doer', principal: 'doer', ownerInPerson: true }, 'asker');
    expect(removed.ok, JSON.stringify(removed).slice(0, 300)).toBe(true);
    expect((await storage.getWork(tc))?.status).toBe('cancelled');
    expect((await storage.getGHII(provider))?.morselBalance, 'the escrow came back to the person').toBe(before);
    expect(home.seen.filter(s => s.tracking_code === tc), 'the provider\'s server hears the cancellation')
      .toContainEqual({ step: 'status', tracking_code: tc, status: 'cancelled' });
  });

  it('erasing the provider\'s account tells the requester\'s home, and empties the signed steps that name the person', async () => {
    home.ackOf = 'same';
    const tc = 'tc-1765000000006-aaaaaaa6';
    const w = await providerRow(tc, 2, 'accepted');
    await storage.appendWorkStep(tc, { node: HOME, text: JSON.stringify({ requester: `alice@${HOME}`, provider, input: { secret: 'x' } }), signature: 's' });
    expect((await storage.getWork(tc))?.federation?.steps.length).toBe(1);
    home.seen = [];
    const { eraseOwner } = await import('../../src/services/owner/erasure.js');
    await eraseOwner(storage, PROV, 'doer', config);
    expect(home.seen.filter(s => s.tracking_code === w.trackingCode), 'the requester\'s home hears the cancellation')
      .toContainEqual({ step: 'status', tracking_code: tc, status: 'cancelled' });
    const after = await storage.getWork(tc);
    expect(after?.status).toBe('cancelled');
    // The steps before the erasure are gone; the cancellation and its ack, sent after it, name nobody.
    const texts = (after?.federation?.steps ?? []).map(x => x.text);
    expect(texts.length, 'only the cancellation and its ack').toBe(2);
    for (const t of texts) expect(t.includes(provider) || t.includes('alice') || t.includes('secret'), `a kept step names the person: ${t}`).toBe(false);
  });
});
