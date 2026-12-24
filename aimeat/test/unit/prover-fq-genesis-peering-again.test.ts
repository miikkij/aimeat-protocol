/**
 * @file test/unit/prover-fq-genesis-peering-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator removes a genesis peering and makes it again while a sync round with that server runs: the end
 *   of the old round leaves the new peering's subscription, which the operator has just saved, where it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fq-genesis-peering-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, expect, it, vi } from 'vitest';

/** What the operator does while the peer is still answering the round's catalogue push. */
let meanwhile: (() => Promise<void>) | null = null;
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async (url: string) => {
    if (url.endsWith('/genesis-catalogue-ingest') && meanwhile) { const act = meanwhile; meanwhile = null; await act(); }
    const json = { data: { entries: [{ id: 'svc', name: 'svc', type: 'csm' }], catalogue_hash: 'h' } };
    return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createGenesisPeeringService } from '../../src/services/genesis/peering.js';
import { createGenesisSyncService } from '../../src/services/genesis/sync.js';
import { GENESIS_CACHE_OWNER, GENESIS_SUBSCRIPTION_TAG, genesisSubscriptionKey } from '../../src/services/genesis/memory-cache.js';

const PEER = 'genesis-far';
let storage: Storage;
let config: AimeatConfig;
/** What PUT /v1/federation/genesis-peer/:id/subscriptions writes. */
const subscribe = async () => {
  const now = new Date().toISOString();
  await storage.setMemory({ key: genesisSubscriptionKey(PEER), ownerGaii: GENESIS_CACHE_OWNER, value: { prefixes: ['shared.'], updated_at: now }, visibility: 'public', tags: [GENESIS_SUBSCRIPTION_TAG], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
};

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: 'unit-fq-again', crossFederationEnabled: true, maxGenesisPeers: 10 } as AimeatConfig;
});

it('keeps the subscription of a peering through an ordinary round', async () => {
  const peering = createGenesisPeeringService(config, storage);
  await peering.approvePeering((await peering.requestPeering(PEER, 'https://far.test', 'k')).id);
  await subscribe();
  await createGenesisSyncService(config, storage)!.syncNow();
  expect(await storage.getMemory(GENESIS_CACHE_OWNER, genesisSubscriptionKey(PEER))).not.toBeNull();
});

it('keeps the subscription of a peering made again while the old round ran', async () => {
  const peering = createGenesisPeeringService(config, storage);
  const make = async () => { const p = await peering.requestPeering(PEER, 'https://far.test', 'k'); await peering.approvePeering(p.id); return p.id; };
  const old = await make();
  meanwhile = async () => { await peering.removePeering(old); await make(); await subscribe(); };

  await createGenesisSyncService(config, storage)!.syncNow();

  expect((await storage.listGenesisPeers({ status: 'active' })).map(p => p.genesisNodeId)).toEqual([PEER]);
  expect(await storage.getMemory(GENESIS_CACHE_OWNER, genesisSubscriptionKey(PEER))).not.toBeNull();
});
