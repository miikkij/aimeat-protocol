/**
 * @file test/unit/network-handover-direction.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation phase 4, 4.5 (agreement-handover.ts), found by the change-prover run: a hub that
 *   RECEIVED the partner's handover (the partner handed its network over to this hub's network) did not
 *   hand its own network over. FED-45: "the old hub MUST mark a member as moved only to a network it
 *   handed over to"; retireMoved answers "This agreement has no handover from this hub" without one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-handover-direction.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (change-prover run); red before the fix in agreement-handover.ts v1.0.1.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { createNetwork, getHubNetwork, issueCredential, revokeMember } from '../../src/services/federation/network/store.js';
import { AGREEMENT_KIND, putAgreement, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { HANDOVER_KIND, receiveMoved, retireMoved } from '../../src/services/federation/network/agreement-handover.js';

const SQLITE_PATH = `./test/.network-handover-direction-${process.pid}.db`;
const HUB_B = 'aimeat-unit-hod-hub-b';
const HUB_A = 'aimeat-unit-hod-hub-a';
const config = { nodeId: HUB_B, baseUrl: 'https://hub-b.test', federationTimeoutMs: 100 };
const ID = 'agr-unithandoverdir01';
let storage: Storage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kpB = await generateKeyPair();
  const kpA = await generateKeyPair();
  await storage.setNodeKey(kpB.publicKey, kpB.privateKey);
  await initNodeKeys(kpB.publicKey, kpB.privateKey);
  // Hub B runs network netb with one member, bob.
  await createNetwork(storage, config, { id: 'netb', name: 'B', createdBy: 'alice' });
  await issueCredential(storage, config, 'netb', { nodeId: 'aimeat-bob', nodeUrl: 'https://bob.test', publicKey: 'kb', role: 'sisainen' });
  // An active agreement netb <-> neta, and hub A handed ITS network neta over to netb (what receiveHandover stores here).
  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id: ID, version: 1, valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(), at: new Date().toISOString(),
    sides: [
      { network: 'neta', hub: HUB_A, hub_url: 'https://hub-a.test', hub_key: kpA.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      { network: 'netb', hub: HUB_B, hub_url: 'https://hub-b.test', hub_key: kpB.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
    ],
  };
  const text = JSON.stringify(doc);
  const hoText = JSON.stringify({ kind: HANDOVER_KIND, id: ID, from: { network: 'neta', hub: HUB_A }, to: { network: 'netb', hub: HUB_B }, at: new Date().toISOString() });
  const sigA = await sign(kpA.privateKey, text);
  const sigB = await sign(kpB.privateKey, text);
  const hoSig = await sign(kpA.privateKey, hoText);
  await putAgreement(storage, ID, () => ({
    id: ID, network: 'netb', outgoing: false, state: 'active', our_map: { sisainen: 'sisainen' }, their_map: { sisainen: 'sisainen' },
    partner: { network: 'neta', hub: HUB_A, hub_url: 'https://hub-a.test', hub_key: kpA.publicKey, hub_pq_key: null },
    valid_until: doc.valid_until, proposed_at: doc.at,
    signed: { text, signatures: { [HUB_A]: { signature: sigA }, [HUB_B]: { signature: sigB } } },
    handover: { text: hoText, signature: hoSig },
  }));
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('a hub that received the partner\'s handover, and handed nothing over', () => {
  it('does not mark its own member as moved to the partner network (FED-45)', async () => {
    const out = await receiveMoved({ storage, config }, 'netb', 'aimeat-bob', 'neta');
    expect(out.ok).toBe(false);
    const bob = (await getHubNetwork(storage, 'netb'))!.members.find(m => m.nodeId === 'aimeat-bob')!;
    expect(bob.movedTo).toBeUndefined();
  });

  it('refuses retire: the agreement has no handover from this hub', async () => {
    const out = await retireMoved({ storage, config }, ID, (network, nodeId) => revokeMember(storage, config, network, nodeId));
    expect(out.ok).toBe(false);
    const bob = (await getHubNetwork(storage, 'netb'))!.members.find(m => m.nodeId === 'aimeat-bob')!;
    expect(bob.revokedAt).toBeUndefined();
  });
});
