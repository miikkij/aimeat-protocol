/**
 * @file test/unit/prover-fq-catalogue-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one linked server leaves here when its requests cross each other or cross its removal, over the real
 *   routes on SQLite and PostgreSQL: the maximum of actions and of genesis entries per peer holds for requests that
 *   arrive together, and a peer that is banned while its catalogue is being stored leaves no copy behind.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq-catalogue-crossings.test.ts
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
import { federationGenesisRouter } from '../../src/routes/federation-genesis.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { peerActionSource } from '../../src/services/federation/peer-actions.js';
import { crossCatalogueEntries } from '../../src/services/genesis/cross-catalogue.js';

requirePostgresWhenAsked('prover-fq-catalogue-crossings');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq-crossings';
const MAX = 10;

describe.each(names)('one peer\'s catalogue [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let peers: Map<string, PeerInfo>;
  let server: Server;
  let base = '', peerId = '';
  let keys: { publicKey: string; privateKey: string };

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, crossFederationEnabled: true, federationCatalogueMaxPerPeer: MAX } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    keys = await generateKeyPair();
    const at = new Date().toISOString();
    const peer = { nodeId: peerId, url: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member' } as PeerInfo;
    peers = new Map([[peerId, peer]]);
    await storage.saveFederationPeer(peer as never);
    await storage.createGenesisPeer({ id: randomUUID(), genesisNodeId: peerId, genesisUrl: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', lastSyncAt: at, catalogueHash: '', createdAt: at, updatedAt: at });
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    const router = Router();
    registerCatalogueTrustRoutes(router, config, storage, peers);
    app.use(router);
    app.use(federationGenesisRouter(config, storage, peers));
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise(r => { server.close(r); });
    for (const a of await storage.listActions()) if (peerActionSource(a) === peerId) await storage.deleteAction(a.id, a.providerGaii);
    for (const m of await storage.listMemory('__genesis__', { prefix: `genesis:${peerId}:` })) await storage.deleteMemory('__genesis__', m.key);
    for (const g of await storage.listGenesisPeers()) if (g.genesisNodeId === peerId) await storage.deleteGenesisPeer(g.id);
    await storage.deleteFederationPeer(peerId);
  });

  const send = async (path: string, payload: Record<string, unknown>): Promise<{ status: number; body: { data?: Record<string, unknown> } }> => {
    const signed = JSON.stringify(payload);
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, signature: await sign(keys.privateKey, signed), ...await deliveryProof(keys.privateKey, signed, NODE) }),
    });
    return { status: res.status, body: await res.json() as never };
  };
  const actions = (tag: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${tag}-${i}`, provider_gaii: `tool#bob@${peerId}`, display_name: `${tag} ${i}` }));
  const sync = (tag: string, n: number) => send('/v1/federation/catalogue-sync', { source_node: peerId, actions: actions(tag, n), since_timestamp: '2026-12-01T00:00:00.000Z', catalogue_hash: 'h' });
  const push = (tag: string, n: number) => send('/v1/federation/genesis-catalogue-ingest', { source_node: peerId, entries: actions(tag, n), csms: [], catalogue_hash: 'h' });
  const copies = async () => (await storage.listActions()).filter(a => peerActionSource(a) === peerId);

  it('holds at most the maximum of actions, one sync after another', async () => {
    for (const t of ['a', 'b', 'c']) expect((await sync(t, 8)).status).toBe(200);
    expect(await copies()).toHaveLength(MAX);
  });

  it('holds at most the maximum of actions when four syncs arrive together', async () => {
    const answers = await Promise.all(['a', 'b', 'c', 'd'].map(t => sync(t, 8)));
    expect(answers.map(a => a.status)).toEqual([200, 200, 200, 200]);
    expect((await copies()).length).toBeLessThanOrEqual(MAX);
  });

  it('holds at most the maximum of genesis entries when four pushes arrive together', async () => {
    const answers = await Promise.all(['a', 'b', 'c', 'd'].map(t => push(t, 8)));
    expect(answers.map(a => a.status)).toEqual([200, 200, 200, 200]);
    expect((await storage.listMemory('__genesis__', { prefix: `genesis:${peerId}:` })).length).toBeLessThanOrEqual(MAX);
  });

  it('leaves no copy of a peer that is banned while its catalogue is being stored', async () => {
    config.federationCatalogueMaxPerPeer = 5000;
    const storing = sync('late', 300);
    for (let i = 0; i < 500 && (await copies()).length === 0; i++) await new Promise(r => { setTimeout(r, 2); });
    const removed = await removePeer({ config, storage, peers }, peerId, { emergency: true, reason: 'ban' });
    expect(removed).toMatchObject({ ok: true, body: { deleted: true } });
    await storing;
    expect(peers.has(peerId)).toBe(false);
    expect((await storage.listFederationPeers()).some(p => p.nodeId === peerId)).toBe(false);
    const listed = (await crossCatalogueEntries({ config, storage, peers }, { source: 'federated' })).filter(e => e.source_node === peerId);
    expect({ copies: (await copies()).length, listedToAnyone: listed.length }).toEqual({ copies: 0, listedToAnyone: 0 });
  }, 60_000);
});
