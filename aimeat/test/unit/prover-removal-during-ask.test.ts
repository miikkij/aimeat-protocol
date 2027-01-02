/**
 * @file test/unit/prover-removal-during-ask.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator removes the requester's server in an emergency while an accepted fault waits for
 *   its answer (Core 2027-01 FED-15, FED-48). The removal gives the provider's share back; the call that
 *   then ends without an answer must not take it again, because no answer can come from a removed server.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-removal-during-ask.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (change-prover run on FED-48).
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const HOME = 'aimeat-unit-removal-home';
const PROV = 'aimeat-unit-removal-prov';
/** What happens on this server while the other one is asked and does not answer. */
const net = { meanwhile: null as null | (() => Promise<void>) };
vi.mock('../../src/utils/peer-fetch.js', async () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async () => {
    const run = net.meanwhile; net.meanwhile = null;
    await run?.();
    return { ok: false, reason: 'timeout', message: 'no answer' };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { acceptFaultAcross } from '../../src/services/federation/work/dispute.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { runDisputeTimeoutJob } from '../../src/services/disputes/timeout.js';

const TC = 'tc-1765000000500-eeeeeee1';
const ID = 'dispute-0123456789ad1001';
const BOB = `bob@${PROV}`;
const config = { ...loadConfig().config, nodeId: PROV, baseUrl: 'https://prov.test' } as AimeatConfig;
let prov: Storage; let peers: Map<string, PeerInfo>;
const bob = async () => (await prov.getGHII(BOB))?.morselBalance;
const close = () => { void (prov as unknown as { close?: () => void } | undefined)?.close?.(); };

beforeEach(async () => {
  close();
  prov = new SqliteStorage(':memory:') as unknown as Storage;
  peers = peerRegistry<PeerInfo>(PROV);
  const pk = await generateKeyPair(); const hk = await generateKeyPair();
  await prov.setNodeKey(pk.publicKey, pk.privateKey);
  const at = new Date().toISOString();
  const peer = {
    nodeId: HOME, url: 'https://home.test', publicKey: hk.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: false,
    replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: true, peerMode: 'federation',
    allowFederatedAuth: false, federationAuthScopes: [],
  } as PeerInfo;
  peers.set(HOME, peer);
  await prov.saveFederationPeer(peer);
  await prov.createGHII({ username: 'bob', nodeId: PROV, ghii: BOB, displayName: 'bob', verificationLevel: 0, ownerName: 'bob', totpEnabled: false, morselBalance: 50, loginCount: 0, createdAt: at, updatedAt: at } as never);
  await prov.createWork({
    trackingCode: TC, status: 'disputed', actionId: 'a', providerGaii: `worker#${BOB}`, requesterGaii: `alice@${HOME}`, input: { n: 1 },
    cost: { toll: 10, networkFee: 0, total: 10, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    federation: { side: 'provider', peerNode: HOME, via: 'peer', steps: [] },
  } as unknown as WorkRecord);
  await prov.createDispute({ id: ID, trackingCode: TC, status: 'open', openedBy: `alice@${HOME}`, reason: 'wrong', createdAt: at, updatedAt: at });
}, 60_000);
afterAll(close);

const accept = async () => acceptFaultAcross({ storage: prov, config, peers }, (await prov.getWork(TC))!, (await prov.getDispute(ID))!, BOB);
const remove = () => removePeer({ config, storage: prov, peers }, HOME, { emergency: true });
/** The operator removes the server while it is asked; `seen` gets the balance before and after the removal. */
const removedMeanwhile = (seen: unknown[]) => async () => {
  seen.push(await bob());
  expect(await remove()).toMatchObject({ ok: true });
  seen.push(await bob());
};
/** The hourly job now, and past the seven days it asks for. */
const jobs = async () => {
  for (const days of [0, 7.5, 30]) {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * 86_400_000 });
    try { await runDisputeTimeoutJob(config, prov); } finally { vi.useRealTimers(); }
  }
};

it('removed while the provider\'s own acceptance waits for the answer: the share stays with the provider', async () => {
  const seen: unknown[] = [];
  net.meanwhile = removedMeanwhile(seen);
  const answer = await accept();
  expect(answer).toMatchObject({ ok: false, code: 'PEER_UNREACHABLE', message: expect.stringContaining('are back in the provider\'s balance') });
  expect(answer).not.toMatchObject({ message: expect.stringContaining('have left your balance') });
  expect(seen).toEqual([40, 50]);   // Taken before the ask, given back by the removal.
  await jobs();
  // A second removal cannot give it back: the peer is gone.
  expect(await remove()).toMatchObject({ ok: false, status: 404 });
  expect(await bob()).toBe(50);
});

it('removed while the hourly job asks again: the share stays with the provider', async () => {
  const seen: unknown[] = [];
  expect((await accept()).ok).toBe(false);
  net.meanwhile = removedMeanwhile(seen);
  await jobs();
  expect(seen).toEqual([40, 50]);
  expect(await bob()).toBe(50);
});
