/**
 * @file test/unit/peer-stays-private.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer the operator made private stays out of the public directory when the server comes back
 *   with a new key and the operator approves it. A peer that was never hidden is listed as before, and a
 *   contact, private because of its tier, is listed when it is admitted as a member.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/peer-stays-private.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { coerceTier, deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { decidePeeringRequest } from '../../src/services/federation/decide-request.js';

const { storageOf } = twoProviders(['sqlite']);

async function newKeyApproved(held: { tier: string; peerMode?: 'federation' | 'private'; status?: string }): Promise<{ live?: string; stored?: string; tier?: string }> {
  const storage = storageOf('sqlite');
  const config = { ...loadConfig().config, nodeId: 'unit-stays-private' } as AimeatConfig;
  const nodeId = `peer-${randomUUID().slice(0, 8)}`;
  const [before, after] = [await generateKeyPair(), await generateKeyPair()];
  const at = new Date().toISOString();
  const tier = coerceTier(held.tier);
  const flags = deriveTierFlags(tier);
  const peer = {
    nodeId, url: 'https://old.example', publicKey: before.publicKey, status: held.status ?? 'offline', addedAt: at, lastSeen: at,
    ...flags, tier, peerMode: held.peerMode ?? flags.peerMode,
  } as PeerInfo;
  const peers = new Map([[nodeId, peer]]);
  await storage.saveFederationPeer(peer);
  const id = `peer-req-${randomUUID().slice(0, 12)}`;
  await storage.createPeeringRequest({
    id, fromNodeUrl: 'https://new.example', fromNodeId: nodeId, toNodeId: config.nodeId, targetUrl: 'https://new.example',
    publicKey: after.publicKey, message: '', status: 'pending', createdAt: at, updatedAt: at,
  });
  const out = await decidePeeringRequest({ storage, config, peers }, id, { decision: 'approve', replace_key: before.publicKey }, 'alice');
  expect(out).toMatchObject({ ok: true });
  const stored = await storage.getFederationPeer(nodeId);
  expect(stored?.publicKey).toBe(after.publicKey);
  return { live: peers.get(nodeId)?.peerMode, stored: stored?.peerMode, tier: stored?.tier };
}

describe('a peer that comes back with a new key', () => {
  it('stays private when the operator had made it private', async () => {
    expect(await newKeyApproved({ tier: 'member', peerMode: 'private' })).toEqual({ live: 'private', stored: 'private', tier: 'member' });
  });

  it('stays private also when the operator had parked it', async () => {
    expect(await newKeyApproved({ tier: 'visiting', peerMode: 'private', status: 'suspended' })).toMatchObject({ live: 'private', stored: 'private' });
  });

  it('is listed when nobody had hidden it', async () => {
    expect(await newKeyApproved({ tier: 'member' })).toMatchObject({ live: 'federation', stored: 'federation' });
  });

  it('is listed as a member when it was private only because it was a contact', async () => {
    expect(await newKeyApproved({ tier: 'contact' })).toEqual({ live: 'federation', stored: 'federation', tier: 'member' });
  });
});
