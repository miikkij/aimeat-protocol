/**
 * @file test/unit/federation-removal-began-by.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who began the removal of a peer, when the removal stopped part way and a heartbeat cycle
 *   finished it: a cleanup of this node leaves the server free to join again, and a removal the operator
 *   began, or took over, waits for the operator (services/peer/origin.ts noteNodeRemoval, nodeBeganRemoval).
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-removal-began-by.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { endFinishedPeerings } from '../../src/services/federation/peer-end.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { cleanupPackagePeers } from '../../src/services/packages/peer/package-peer-limits.js';
import { NS_PEER_ORIGIN, recordPeerOrigin, removedByOperator } from '../../src/services/peer/origin.js';

const PIER = 'aimeat-pier';
const config = { nodeId: 'aimeat-harbour', baseUrl: 'https://harbour.example', depeeringGracePeriodHours: 72 } as unknown as AimeatConfig;
const peerOfPier = { nodeId: PIER, publicKey: 'pier-key' };
let storage: Storage;
let peers: Map<string, PeerInfo>;
const deps = () => ({ config, storage, peers });

/** A customer node that a package grant made a peer two months ago, and that no package names any more. */
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  peers = new Map();
  const at = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const peer = { ...peerOfPier, url: 'https://pier.example', status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('contact'), tier: 'contact', allowMessaging: false } as PeerInfo;
  await storage.saveFederationPeer(peer);
  peers.set(PIER, peer);
  await storage.createPeeringRequest({ id: 'rq-1', fromNodeUrl: peer.url, fromNodeId: PIER, targetUrl: config.baseUrl, publicKey: 'pier-key', message: '', status: 'approved', createdAt: at, updatedAt: at });
  await recordPeerOrigin(storage, { nodeId: PIER, source: 'package-grant', by: 'alice', url: peer.url, publicKey: 'pier-key', proof: 'node-card', requestedAt: at, provenAt: at });
});

/** The next call of this storage method fails once. */
function failOnce(method: 'saveFederationPeer' | 'listAllWork' | 'deleteFederationPeer'): void {
  const real = storage[method].bind(storage) as never;
  storage[method] = (async () => { storage[method] = real; throw new Error('database is locked'); }) as never;
}
/** The process starts again: the live list is what is stored. */
async function restart(): Promise<void> {
  peers = new Map((await storage.listFederationPeers()).map(p => [p.nodeId, p as unknown as PeerInfo]));
}
const cycle = async (): Promise<void> => { await endFinishedPeerings(deps()); expect(await storage.getFederationPeer(PIER)).toBeNull(); };
const noted = async () => (await storage.listMemory(NS_PEER_ORIGIN, { prefix: 'removal.' })).length;

describe('a removal this node began itself', () => {
  it.each(['listAllWork', 'deleteFederationPeer'] as const)('that stopped at %s is finished as its own, also after a restart', async (step) => {
    failOnce(step);
    expect(await cleanupPackagePeers(deps())).toEqual([]);
    expect((await storage.getFederationPeer(PIER))?.status).toBe('depeering');
    await restart();
    await cycle();
    expect(await removedByOperator(storage, peerOfPier)).toBe(false);
    expect(await noted()).toBe(0);
  });

  it('that stopped before its row was stored is finished as its own', async () => {
    failOnce('saveFederationPeer');
    expect(await cleanupPackagePeers(deps())).toEqual([]);
    await cycle();
    expect(await removedByOperator(storage, peerOfPier)).toBe(false);
  });

  it('is finished by the next cleanup as its own, and leaves no record', async () => {
    failOnce('listAllWork');
    await cleanupPackagePeers(deps());
    expect(await cleanupPackagePeers(deps())).toEqual([PIER]);
    expect(await removedByOperator(storage, peerOfPier)).toBe(false);
    expect(await noted()).toBe(0);
  });
});

describe('a removal the operator began or took over', () => {
  const operator = () => removePeer(deps(), PIER, { emergency: true });

  it('that stopped part way waits for the operator', async () => {
    failOnce('deleteFederationPeer');
    await expect(operator()).rejects.toThrow('locked');
    await restart();
    await cycle();
    expect(await removedByOperator(storage, peerOfPier)).toBe(true);
  });

  it('stays the operator\'s when a cleanup of this node finishes it', async () => {
    failOnce('listAllWork');
    await expect(operator()).rejects.toThrow('locked');
    expect(await cleanupPackagePeers(deps())).toEqual([PIER]);
    expect(await removedByOperator(storage, peerOfPier)).toBe(true);
  });

  it('is the operator\'s when the node began it and the operator removes the peer after that, also when that stops too', async () => {
    failOnce('listAllWork');
    await cleanupPackagePeers(deps());
    await new Promise(resolve => { setTimeout(resolve, 5); });
    failOnce('listAllWork');
    await expect(operator()).rejects.toThrow('locked');
    await cycle();
    expect(await removedByOperator(storage, peerOfPier)).toBe(true);
  });
});
