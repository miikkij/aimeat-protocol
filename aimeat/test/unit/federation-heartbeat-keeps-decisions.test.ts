/**
 * @file test/unit/federation-heartbeat-keeps-decisions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's decision on a peer that is down holds while the heartbeat asks that peer,
 *   and a link the operator brought back stays back (services/federation.ts runHeartbeatCycle,
 *   services/federation/network/relations.ts parkWithdrawnWhileDown).
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-heartbeat-keeps-decisions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 47).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** Runs while a ping is on its way; answers whether the pinged node is up. */
let onPing: (host: string) => Promise<boolean> = async () => true;
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string) => (url.endsWith('/v1/federation/ping') && await onPing(new URL(url).host.replace('.test', ''))
    ? { ok: true, status: 200, headers: new Headers(), text: '', json: { ok: true, data: { pong: true } } }
    : { ok: false, reason: 'unreachable', message: 'no answer' })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { runHeartbeatCycle, type PeerInfo } from '../../src/services/federation.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { createNetwork, issueCredential } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import { hubSideFlags } from '../../src/services/federation/network/admission.js';
import { revokeOp } from '../../src/services/federation-admin/network-operations.js';
import { syncMemberships } from '../../src/services/federation/network/member.js';

const PATH = `./test/.heartbeat-decisions-${process.pid}.db`;
const config = { ...loadConfig({}).config, nodeId: 'aimeat-prover-hub', baseUrl: 'https://hub.test', federationTimeoutMs: 100 } as AimeatConfig;
const role = defaultRoles()[0]!;
const relation = hubSideFlags(role);
let storage: Storage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);
beforeEach(() => { onPing = async () => true; });
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(PATH + s)) { try { rmSync(PATH + s); } catch { /* scratch */ } }
});

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
async function offline(nodeId: string): Promise<{ peers: Map<string, PeerInfo> }> {
  const row = { nodeId, url: `https://${nodeId}.test`, publicKey: `k-${nodeId}`, status: 'offline', addedAt: ago(9e7), lastSeen: ago(3.6e6), ...relation.flags, tier: relation.tier } as unknown as PeerInfo;
  await storage.saveFederationPeer(row);
  return { peers: new Map([[nodeId, row]]) };
}
const stored = async (nodeId: string): Promise<PeerInfo | null> => await storage.getFederationPeer(nodeId) as PeerInfo | null;
const settle = (): Promise<void> => new Promise(r => { setTimeout(r, 20); });

describe('the operator acts on a peer that is down while the heartbeat asks it', () => {
  it('a peer removed at once stays removed when it answers', async () => {
    const { peers } = await offline('aimeat-gone');
    onPing = async () => { expect((await removePeer({ config, storage, peers }, 'aimeat-gone', { emergency: true })).ok).toBe(true); return true; };
    await runHeartbeatCycle(config, storage, peers, undefined, { everyPeer: true });
    await settle();
    expect(peers.has('aimeat-gone')).toBe(false);
    expect((await stored('aimeat-gone'))?.status ?? 'no row').toBe('no row');
  });

  it('a peer whose removal began stays in its grace when it answers', async () => {
    const { peers } = await offline('aimeat-leaving');
    onPing = async () => { expect((await removePeer({ config, storage, peers }, 'aimeat-leaving', { emergency: false })).ok).toBe(true); return true; };
    await runHeartbeatCycle(config, storage, peers, undefined, { everyPeer: true });
    await settle();
    expect(peers.get('aimeat-leaving')?.status).toBe('depeering');
  });

  it('a member withdrawn while it is asked stays parked in storage', async () => {
    const { peers } = await offline('aimeat-withdrawn');
    await createNetwork(storage, config, { id: 'race', name: 'race', createdBy: 'alice' });
    await issueCredential(storage, config, 'race', { nodeId: 'aimeat-withdrawn', nodeUrl: 'https://aimeat-withdrawn.test', publicKey: 'k-aimeat-withdrawn', role: role.id });
    onPing = async () => { expect((await revokeOp({ config, storage, peers } as never, { network: 'race', nodeId: 'aimeat-withdrawn' })).ok).toBe(true); return true; };
    await runHeartbeatCycle(config, storage, peers, undefined, { everyPeer: true });
    await settle();
    expect(peers.get('aimeat-withdrawn')?.status).toBe('suspended');
    expect((await stored('aimeat-withdrawn'))?.status).toBe('suspended');
  });
});

describe('a link the operator brought back after a withdrawal', () => {
  it('is not parked again by the next round because the node is still down', async () => {
    const { peers } = await offline('aimeat-back');
    // The first round of a node reads the links that were already down; a node has run it when this happens.
    await syncMemberships({ storage, config, peers });
    await createNetwork(storage, config, { id: 'back', name: 'back', createdBy: 'alice' });
    await issueCredential(storage, config, 'back', { nodeId: 'aimeat-back', nodeUrl: 'https://aimeat-back.test', publicKey: 'k-aimeat-back', role: role.id });
    await revokeOp({ config, storage, peers } as never, { network: 'back', nodeId: 'aimeat-back' });
    expect(peers.get('aimeat-back')?.status).toBe('suspended');
    // PUT /v1/federation/peers/aimeat-back { status: 'active' }: the route assigns the status and saves the row.
    const row = peers.get('aimeat-back')!;
    Object.assign(row, { status: 'active' });
    await storage.saveFederationPeer(row);
    onPing = async () => false;
    for (let i = 0; i < 3; i++) await runHeartbeatCycle(config, storage, peers, undefined, { everyPeer: true });
    expect(peers.get('aimeat-back')?.status).toBe('degraded');
    await syncMemberships({ storage, config, peers });
    expect(peers.get('aimeat-back')?.status).toBe('degraded');
  });
});
