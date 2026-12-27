/**
 * @file test/unit/home-link-interrupted.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The process of a home computer stops after its link ended and before the peer the link
 *   made was removed. The next start removes that peer; it stayed for ever, and every later request to
 *   join the same AIMEAT was refused with ALREADY_PEER. A peer the operator added since then stays.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-link-interrupted.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (found by e2e-home-computer on PostgreSQL, step 12b).
 */
import { describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { resumeHomeLink } from '../../src/services/home-link/join.js';
import { listPeerOrigins, recordPeerOrigin, type PeerOrigin } from '../../src/services/peer/origin.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

const HOME = 'aimeat-unit-interrupted';
const ONLINE = 'aimeat-unit-online';
const ASKED = '2026-12-24T09:00:00.000Z';
const config = { nodeId: HOME, baseUrl: 'http://home.test' } as unknown as AimeatConfig;

/** A start of the node with an ended link and a peer under the id of the AIMEAT it had joined. */
async function startWith(origin: Pick<PeerOrigin, 'source' | 'requestedAt'>) {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const peer: PeerInfo = {
    nodeId: ONLINE, url: 'https://online.test', publicKey: 'pk', status: 'active', addedAt: ASKED, lastSeen: ASKED,
    ...deriveTierFlags('member'), tier: 'member',
  };
  await storage.saveFederationPeer(peer);
  await recordPeerOrigin(storage, { nodeId: ONLINE, by: `system@${HOME}`, url: peer.url, publicKey: 'pk', proof: 'node-card', provenAt: ASKED, ...origin });
  await storage.setMemory({
    key: 'home.link', ownerGaii: `system@${HOME}`, visibility: 'private', tags: ['home-link'], ttlHours: 0, version: 1, createdAt: ASKED, updatedAt: ASKED,
    value: { try_id: 't1', state: 'ended', url: peer.url, node_id: ONLINE, public_key: 'pk', name: 'Laptop', asked_at: ASKED, joined_at: ASKED, ended_at: ASKED, ended_why: 'removed' },
  } as never);
  const peers = new Map([[ONLINE, peer]]);
  await resumeHomeLink({ config, storage, peers });
  return { inMemory: peers.has(ONLINE), stored: !!await storage.getFederationPeer(ONLINE), origin: (await listPeerOrigins(storage)).has(ONLINE) };
}

describe('a start after a stop in the middle of an ending link', () => {
  it('removes the peer that the ended link made', async () => {
    expect(await startWith({ source: 'home-link', requestedAt: ASKED })).toEqual({ inMemory: false, stored: false, origin: false });
  });

  it('keeps a peer that the operator added under the same id after the link ended', async () => {
    expect(await startWith({ source: 'operator', requestedAt: ASKED } as never)).toEqual({ inMemory: true, stored: true, origin: true });
  });
});
