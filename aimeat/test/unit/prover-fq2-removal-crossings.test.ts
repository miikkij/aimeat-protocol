/**
 * @file test/unit/prover-fq2-removal-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator stops the peering with a server while its catalogue is being stored, over
 *   the real route on SQLite and PostgreSQL: in the grace no action of it is listed to anyone, whether it was stored
 *   before or after the removal ran.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq2-removal-crossings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { deliveryProof } from '../../src/services/signed-node-request.js';
import { registerCatalogueTrustRoutes } from '../../src/routes/federation-sync/catalogue-trust.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { peerActionSource } from '../../src/services/federation/peer-actions.js';
import { crossCatalogueEntries } from '../../src/services/genesis/cross-catalogue.js';

requirePostgresWhenAsked('prover-fq2-removal-crossings');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq2-crossings';

describe.each(names)('a link that ends while something of the peer is stored [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let peers: Map<string, PeerInfo>;
  let server: Server;
  let base = '', peerId = '';
  let keys: { publicKey: string; privateKey: string };

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, federationCatalogueMaxPerPeer: 5000, depeeringGracePeriodHours: 72 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    keys = await generateKeyPair();
    const at = new Date().toISOString();
    const peer = { nodeId: peerId, url: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member' } as PeerInfo;
    peers = new Map([[peerId, peer]]);
    await storage.saveFederationPeer(peer as never);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    const router = Router();
    registerCatalogueTrustRoutes(router, config, storage, peers);
    app.use(router);
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise(r => { server.close(r); });
    for (const a of await storage.listActions()) if (peerActionSource(a) === peerId) await storage.deleteAction(a.id, a.providerGaii);
    await storage.deleteFederationPeer(peerId);
  });

  const send = async (path: string, payload: Record<string, unknown>): Promise<number> => {
    const signed = JSON.stringify(payload);
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, signature: await sign(keys.privateKey, signed), ...await deliveryProof(keys.privateKey, signed, NODE) }),
    });
    return res.status;
  };
  const sync = (n: number) => send('/v1/federation/catalogue-sync', {
    source_node: peerId, actions: Array.from({ length: n }, (_, i) => ({ id: `a-${i}`, provider_gaii: `tool#bob@${peerId}`, display_name: `a ${i}` })), since_timestamp: '2026-12-01T00:00:00.000Z', catalogue_hash: 'h',
  });
  const copies = async () => (await storage.listActions()).filter(a => peerActionSource(a) === peerId);
  const listed = async () => (await crossCatalogueEntries({ config, storage, peers }, { source: 'federated' })).filter(e => e.source_node === peerId).length;

  it('lists no action of a peer the operator stopped after its sync was stored', async () => {
    expect(await sync(300)).toBe(200);
    expect(await listed()).toBe(300);
    expect(await removePeer({ config, storage, peers }, peerId, { emergency: false })).toMatchObject({ ok: true, body: { status: 'depeering', expiring_actions: 300 } });
    expect(await listed()).toBe(0);
  }, 60_000);

  it('lists no action of a peer the operator stopped while its sync was being stored', async () => {
    const storing = sync(300);
    for (let i = 0; i < 500 && (await copies()).length === 0; i++) await new Promise(r => { setTimeout(r, 2); });
    expect(await removePeer({ config, storage, peers }, peerId, { emergency: false })).toMatchObject({ ok: true, body: { status: 'depeering' } });
    await storing;
    expect(peers.get(peerId)?.status).toBe('depeering');
    expect(await listed()).toBe(0);
  }, 60_000);
});
