/**
 * @file test/unit/peer-remove-networks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing a server names the networks this node runs where the server is still a member,
 *   and withdraws it from the ones the operator names in the same step (Jouni, 2026-12-23). Nothing is
 *   withdrawn unless it is named.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peer-remove-networks.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { createNetwork, getHubNetwork, issueCredential, isLiveMember, revokeMember } from '../../src/services/federation/network/store.js';
import { removePeerAndMemberships } from '../../src/services/federation-admin/peer-remove-networks.js';

const SQLITE_PATH = `./test/.peer-remove-networks-${process.pid}.db`;
const config = { nodeId: 'aimeat-unit-rm-hub', baseUrl: 'https://hub.test', federationTimeoutMs: 100, depeeringGracePeriodHours: 72 };
let storage: Storage;
let n = 0;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

/** A peer that is a member of two networks of this node, and was withdrawn from a third. */
async function setup() {
  const nodeId = `aimeat-bob-${++n}`;
  const nets = [`rm-a-${n}`, `rm-b-${n}`, `rm-c-${n}`];
  for (const id of nets) {
    await createNetwork(storage, config, { id, name: `Net ${id}`, createdBy: 'alice' });
    await issueCredential(storage, config, id, { nodeId, nodeUrl: 'https://bob.test', publicKey: `k-${nodeId}`, role: 'sisainen' });
  }
  await revokeMember(storage, config, nets[2]!, nodeId);
  const peer = { nodeId, url: 'https://bob.test', publicKey: `k-${nodeId}`, status: 'active', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), tier: 'member' } as unknown as PeerInfo;
  await storage.saveFederationPeer(peer);
  const peers = new Map([[nodeId, peer]]);
  return { nodeId, a: nets[0]!, b: nets[1]!, peers, deps: { config, storage, peers } as never };
}
const isMember = async (net: string, nodeId: string) => (await getHubNetwork(storage, net))!.members.some(m => m.nodeId === nodeId && isLiveMember(m));

describe('removing a server that is a member of this node\'s networks', () => {
  for (const emergency of [false, true]) {
    it(`names the networks it is still in, and withdraws nothing by itself (${emergency ? 'at once' : 'with grace'})`, async () => {
      const { nodeId, a, b, peers, deps } = await setup();
      const out = await removePeerAndMemberships(deps, nodeId, { emergency });
      expect(out).toMatchObject({ ok: true, body: {
        networks_still_member: [{ network: a, name: `Net ${a}`, role: 'sisainen' }, { network: b, name: `Net ${b}`, role: 'sisainen' }], networks_withdrawn: [],
      } });
      expect(await isMember(a, nodeId)).toBe(true);
      expect(peers.get(nodeId)?.status).toBe(emergency ? undefined : 'depeering');
    });

    it(`withdraws it from the networks named, and the removal stands (${emergency ? 'at once' : 'with grace'})`, async () => {
      const { nodeId, a, b, peers, deps } = await setup();
      const out = await removePeerAndMemberships(deps, nodeId, { emergency, withdrawNetworks: [a, a] });
      expect(out).toMatchObject({ ok: true, body: { networks_withdrawn: [a], networks_still_member: [{ network: b }] } });
      expect([await isMember(a, nodeId), await isMember(b, nodeId)]).toEqual([false, true]);
      expect(peers.get(nodeId)?.status).toBe(emergency ? undefined : 'depeering');
    });
  }

  it('a network this node does not run is refused before anything is done', async () => {
    const { nodeId, a, peers, deps } = await setup();
    expect(await removePeerAndMemberships(deps, nodeId, { emergency: true, withdrawNetworks: [a, 'no-such'] })).toMatchObject({ ok: false, status: 404, code: 'NETWORK_NOT_FOUND' });
    expect(await isMember(a, nodeId)).toBe(true);
    expect(peers.get(nodeId)?.status).toBe('active');
  });

  it('a server this node does not hold is not found, and stays a member', async () => {
    const { nodeId, a, peers, deps } = await setup();
    peers.delete(nodeId);
    expect(await removePeerAndMemberships(deps, nodeId, { emergency: true, withdrawNetworks: [a] })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await isMember(a, nodeId)).toBe(true);
  });

  it('a network named that the server has left already is no failure', async () => {
    const { nodeId, a, b, deps } = await setup();
    await revokeMember(storage, config, a, nodeId);
    expect(await removePeerAndMemberships(deps, nodeId, { emergency: true, withdrawNetworks: [a, b] })).toMatchObject({ ok: true, body: { networks_withdrawn: [b], networks_still_member: [] } });
  });
});
