/**
 * @file test/unit/peer-late-copies.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory copy and an action that a linked server's request stored after the operator's removal had
 *   listed the others: each gets what the removal gave the others, and a server whose link stands keeps both.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/peer-late-copies.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { settleAfterStore } from '../../src/services/federation/peer-end.js';
import { peerActionSource, storePeerCatalogue } from '../../src/services/federation/peer-actions.js';

const PEER = 'peer-late';
const THEIRS = `bob@${PEER}`, OURS = 'alice@unit-late';
let deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> };

const row = async (status: string, graceEnd?: number) => {
  const peer = {
    nodeId: PEER, url: 'https://late.test', publicKey: 'k', status, addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
    shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false,
    ...(graceEnd ? { depeerGraceEnd: new Date(graceEnd).toISOString() } : {}),
  };
  await deps.storage.saveFederationPeer(peer as never);
  deps.peers.set(PEER, peer as never);
};

/** What is left after the late store: the keys of both people's copies, and the tag of the action. */
const settled = async () => {
  await settleAfterStore(deps, PEER, 'replicas');
  await settleAfterStore(deps, PEER, 'actions');
  const keys = async (owner: string) => (await deps.storage.listMemory(owner)).map(m => m.key);
  const action = (await deps.storage.listActions()).find(a => peerActionSource(a) === PEER);
  return { theirs: await keys(THEIRS), ours: await keys(OURS), action: action?.tags ?? null };
};

beforeEach(async () => {
  deps = { config: { ...loadConfig().config, nodeId: 'unit-late' } as AimeatConfig, storage: new SqliteStorage(':memory:') as unknown as Storage, peers: new Map() };
  const now = new Date().toISOString();
  for (const ownerGaii of [THEIRS, OURS]) {
    await deps.storage.setMemory({ key: `replica:${PEER}:note`, ownerGaii, value: 'v', visibility: 'public', tags: [`replica:${PEER}`], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  }
  await storePeerCatalogue(deps, PEER, [{ id: 'svc', provider_gaii: `tool#${THEIRS}`, display_name: 'Service' }], true);
});

describe('copies stored after the removal of their server listed the others', () => {
  it('stay while the link stands, also when it is suspended', async () => {
    const kept = { theirs: [`replica:${PEER}:note`], ours: [`replica:${PEER}:note`], action: [`federated:${PEER}`] };
    await row('active');
    expect(await settled()).toEqual(kept);
    await row('suspended');
    expect(await settled()).toEqual(kept);
  });

  it('run out with the grace of a stopped server', async () => {
    await row('depeering', Date.now() + 3_600_000);
    expect(await settled()).toEqual({ theirs: [`expiring:${PEER}:note`], ours: [`expiring:${PEER}:note`], action: [`expiring:${PEER}`] });
  });

  it('go when the link is over, and a person of this node keeps their own record for the grace', async () => {
    await row('depeering', Date.now() - 1000);
    expect(await settled()).toEqual({ theirs: [], ours: [`expiring:${PEER}:note`], action: null });
  });

  it('go when the server is out of the list, its row still parked', async () => {
    await row('depeering', Date.now() + 3_600_000);
    deps.peers.delete(PEER);
    expect(await settled()).toEqual({ theirs: [], ours: [`expiring:${PEER}:note`], action: null });
  });

  it('go when the server\'s row is gone already', async () => {
    expect(await settled()).toEqual({ theirs: [], ours: [`expiring:${PEER}:note`], action: null });
  });
});
