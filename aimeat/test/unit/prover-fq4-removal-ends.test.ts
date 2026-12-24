/**
 * @file test/unit/prover-fq4-removal-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two ends of a peering that leave nothing of the peer public, on SQLite and PostgreSQL: a ban that another
 *   process of the node ran while this one stored the peer's catalogue, and a ban of a peer that is in its grace.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq4-removal-ends.test.ts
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
import { refreshPeers } from '../../src/services/federation/peer-end.js';
import { reloadPeers } from '../../src/services/federation/peer-reload.js';
import { crossCatalogueEntries } from '../../src/services/genesis/cross-catalogue.js';

requirePostgresWhenAsked('prover-fq4-removal-ends');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq4-ends';

describe.each(names)('a peer that is banned [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  /** The live peer list of this process, which stores the peer's catalogue. */
  let peers: Map<string, PeerInfo>;
  let server: Server;
  let base = '', peerId = '';
  let keys: { publicKey: string; privateKey: string };
  let whileStoring: (() => Promise<unknown>) | null = null;

  beforeEach(async () => {
    storage = storageOf(provider);
    whileStoring = null;
    config = { ...loadConfig().config, nodeId: NODE, depeeringGracePeriodHours: 72, federationCatalogueMaxPerPeer: 5000 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    keys = await generateKeyPair();
    const at = new Date().toISOString();
    await storage.saveFederationPeer({ nodeId: peerId, url: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', tier: 'member' } as never);
    peers = await listOfAProcess();
    const watched = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (p !== 'createAction' || typeof v !== 'function') return typeof v === 'function' ? v.bind(t) : v;
        return async (row: unknown) => {
          const act = whileStoring; whileStoring = null;
          await act?.();
          return (v as (r: unknown) => unknown).call(t, row);
        };
      },
    });
    const app = express();
    app.use(express.json());
    const router = Router();
    registerCatalogueTrustRoutes(router, config, watched, peers);
    app.use(router);
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  /** The peer list a process of the node loads from the shared storage. */
  const listOfAProcess = async (): Promise<Map<string, PeerInfo>> => {
    const list = new Map<string, PeerInfo>();
    await reloadPeers(storage, list, NODE);
    for (const id of [...list.keys()]) if (id !== peerId) list.delete(id);
    return list;
  };
  const listed = async () => (await crossCatalogueEntries({ config, storage, peers }, { source: 'federated' })).filter(e => e.source_node === peerId).length;
  const memory = async (prefix: string) => (await storage.listAllMemory({ prefix: `${prefix}:${peerId}:` })).items;
  afterEach(async () => {
    await new Promise(r => { server.close(r); });
    for (const a of await storage.listActions()) if (a.id.startsWith(`${peerId}:`)) await storage.deleteAction(a.id, a.providerGaii);
    for (const m of [...await memory('replica'), ...await memory('expiring')]) await storage.deleteMemory(m.ownerGaii, m.key);
    await storage.deleteFederationPeer(peerId);
  });
  const sync = async () => {
    const p = { source_node: peerId, actions: [{ id: 'svc', provider_gaii: `tool#bob@${peerId}`, display_name: 'Service' }], since_timestamp: '2026-12-01T00:00:00.000Z', catalogue_hash: 'h' };
    const signed = JSON.stringify(p);
    return (await fetch(`${base}/v1/federation/catalogue-sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...p, signature: await sign(keys.privateKey, signed), ...await deliveryProof(keys.privateKey, signed, NODE) }) })).status;
  };

  it.each(['this process', 'another process of the node'])('has no action listed when %s banned it while its catalogue was stored', async (by) => {
    const theirs = by === 'this process' ? peers : await listOfAProcess();
    whileStoring = async () => { expect(await removePeer({ config, storage, peers: theirs }, peerId, { emergency: true, reason: 'ban' })).toMatchObject({ ok: true, body: { deleted: true } }); };
    expect(await sync()).toBe(200);
    expect(whileStoring).toBeNull();
    // The other process's event arrives, and this one drops the peer (server-bootstrap/bus-relay-start.ts).
    await refreshPeers({ config, storage, peers });
    expect(peers.has(peerId)).toBe(false);
    expect(await listed()).toBe(0);
  }, 60_000);

  it.each([false, true])('has no memory copy left when it was in its grace: %s', async (inGrace) => {
    const at = new Date().toISOString();
    await storage.setMemory({ key: `replica:${peerId}:note`, ownerGaii: `tool#bob@${peerId}`, value: 'v', visibility: 'public', tags: [`replica:${peerId}`], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    if (inGrace) await removePeer({ config, storage, peers }, peerId, { emergency: false });
    expect(await removePeer({ config, storage, peers }, peerId, { emergency: true, reason: 'ban' })).toMatchObject({ ok: true, body: { deleted: true } });
    expect([...await memory('replica'), ...await memory('expiring')].map(m => `${m.visibility} ${m.key.split(':')[0]}`)).toEqual([]);
  }, 60_000);
});
