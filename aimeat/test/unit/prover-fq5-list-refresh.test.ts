/**
 * @file test/unit/prover-fq5-list-refresh.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a process of the node does with a peer's copies when it reads its peer list again (peer-end.ts
 *   refreshPeers), on SQLite and PostgreSQL: a peer that joins again on another process keeps them, and a read that
 *   failed part way is finished by the next one.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq5-list-refresh.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { AsyncResource } from 'node:async_hooks';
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
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createBusRelay, storedRegistryVersions } from '../../src/services/process/bus-relay.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { replaceStoredPeer } from '../../src/services/peer/registry.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { refreshPeers, settleAfterStore } from '../../src/services/federation/peer-end.js';
import { reloadPeers } from '../../src/services/federation/peer-reload.js';
import { peerActionSource, storePeerCatalogue } from '../../src/services/federation/peer-actions.js';

requirePostgresWhenAsked('prover-fq5-list-refresh');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq5-refresh';

describe.each(names)('the peer list read again [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let peerId = '';
  let keys: { publicKey: string; privateKey: string };
  let server: Server | null = null;

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, federationOpenJoin: true, depeeringGracePeriodHours: 72, federationCatalogueMaxPerPeer: 5000 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    keys = await generateKeyPair();
  });
  afterEach(async () => {
    const s = server; server = null;
    if (s) await new Promise(r => { s.close(r); });
    for (const a of await storage.listActions()) if (a.id.startsWith(`${peerId}:`)) await storage.deleteAction(a.id, a.providerGaii);
    for (const p of ['replica', 'expiring']) for (const m of (await storage.listAllMemory({ prefix: `${p}:${peerId}:` })).items) await storage.deleteMemory(m.ownerGaii, m.key);
    await storage.deleteMemory(`system@${NODE}`, 'bus.registry-version.federation');
    await storage.deleteFederationPeer(peerId);
  });

  const savePeer = async (status: string, url = 'http://127.0.0.1:1') => {
    const at = new Date().toISOString();
    await storage.saveFederationPeer({ nodeId: peerId, url, publicKey: keys.publicKey, status, addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', tier: 'member' } as never);
  };
  /** The peer list of one process, with this test's peer only. */
  const listOfAProcess = async (): Promise<Map<string, PeerInfo>> => {
    const list = new Map<string, PeerInfo>();
    await reloadPeers(storage, list, NODE);
    for (const id of [...list.keys()]) if (id !== peerId) list.delete(id);
    return list;
  };
  const storeCopies = async (deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }) => {
    const at = new Date().toISOString();
    await storePeerCatalogue(deps, peerId, [{ id: 'svc', provider_gaii: `tool#bob@${peerId}`, display_name: 'Service' }], true);
    await settleAfterStore(deps, peerId, 'actions');
    await storage.setMemory({ key: `replica:${peerId}:note`, ownerGaii: `tool#bob@${peerId}`, value: 'v', visibility: 'public', tags: [`replica:${peerId}`], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await settleAfterStore(deps, peerId, 'replicas');
  };
  const held = async () => ({
    actions: (await storage.listActions()).filter(a => peerActionSource(a) === peerId).length,
    records: (await storage.listAllMemory({ prefix: `replica:${peerId}:` })).items.length,
  });

  // Another process has a connection of its own and never sees an open transaction. In this test it can
  // have one on PostgreSQL only: the SQLite provider's one connection reads its own uncommitted delete.
  const moments = provider === 'sqlite' ? ['after its row is stored'] : ['after its row is stored', 'while its row is replaced'];
  it.each(moments)('keeps the copies of a peer that joins again on another process, read %s', async (when) => {
    await savePeer('offline');
    const here = await listOfAProcess();
    const there = await listOfAProcess();
    await storeCopies({ config, storage, peers: here });
    expect(await held()).toEqual({ actions: 1, records: 1 });

    const replaced = when === 'while its row is replaced';
    let read = 0;
    let reading: Promise<void> | null = null;
    const otherProcess = new AsyncResource('another process of the node');
    const watched = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (typeof v !== 'function') return v;
        if (p !== 'saveFederationPeer' && p !== 'deleteFederationPeer') return v.bind(t);
        return async (...args: unknown[]) => {
          const out = await (v as (...x: unknown[]) => Promise<unknown>).apply(t, args);
          if (read === 0 && p === (replaced ? 'deleteFederationPeer' : 'saveFederationPeer')) {
            read++;
            // Outside this process's transaction, and never waited for without an end inside it.
            reading = otherProcess.runInAsyncScope(() => refreshPeers({ config, storage, peers: here }));
            await Promise.race([reading, new Promise(r => { setTimeout(r, 1000); })]);
          }
          return out;
        };
      },
    });
    if (replaced) {
      // What an admission under another key does with the row (introduce.ts, decide-request.ts, replace-ask.ts).
      const admitted: PeerInfo = { ...there.get(peerId)!, status: 'active' };
      there.set(peerId, admitted);
      await replaceStoredPeer(watched, admitted);
    } else {
      const app = express();
      app.use(express.json());
      const router = Router();
      registerIntroduceRoutes(router, config, watched, there);
      app.use(router);
      const s = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
      server = s;
      const url = 'http://127.0.0.1:1', timestamp = new Date().toISOString();
      const signed = `${peerId}${url}${timestamp}`;
      const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/federation/peer/introduce`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ node_id: peerId, node_url: url, public_key: keys.publicKey, role: 'contributor', signature: await sign(keys.privateKey, signed), timestamp, ...await audienceProof(keys.privateKey, signed, NODE) }),
      });
      expect({ status: res.status, body: res.status === 200 ? '' : await res.text() }).toEqual({ status: 200, body: '' });
    }
    expect(read).toBe(1);
    await reading;

    // The event of the admission arrives: the link stands on both processes.
    await refreshPeers({ config, storage, peers: here });
    expect({ here: here.has(peerId), stored: (await storage.getFederationPeer(peerId))?.status }).toEqual({ here: true, stored: 'active' });
    expect(await held()).toEqual({ actions: 1, records: 1 });
  }, 60_000);

  it.each([false, true])('leaves nothing of a peer another process banned, the first read stopped part way: %s', async (fails) => {
    await savePeer('active');
    const here = await listOfAProcess();
    let failing = fails;
    const flaky = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (typeof v !== 'function') return v;
        if (p !== 'deleteAction') return v.bind(t);
        return async (...args: unknown[]) => {
          if (failing) { failing = false; throw new Error('the connection to the database was lost'); }
          return (v as (...a: unknown[]) => Promise<unknown>).apply(t, args);
        };
      },
    });
    const deps = { config, storage: flaky, peers: here };
    const versions = storedRegistryVersions(storage, NODE);
    // As server-bootstrap/bus-relay-start.ts wires it on a node with several processes.
    const relay = createBusRelay({ wire: { send: async () => {} }, nodeId: NODE, processId: 'here', versions, reloads: [{ name: 'federation peers', domains: ['federation'], run: () => refreshPeers(deps) }] });
    await relay.resync();
    expect(await removePeer({ config, storage, peers: await listOfAProcess() }, peerId, { emergency: true, reason: 'ban' })).toMatchObject({ ok: true, body: { deleted: true } });
    // This process has not read its list again, so it still accepts the peer.
    await storeCopies(deps);
    expect(await held()).toEqual({ actions: 1, records: 1 });
    await versions.bump('federation');
    await relay.resync();
    expect({ listed: here.has(peerId), failing }).toEqual({ listed: false, failing: false });
    // The registry counts as not read after a failed read, so the next resync reads it again.
    await relay.resync();
    expect(await held()).toEqual({ actions: 0, records: 0 });
  }, 60_000);
});
