/**
 * @file test/unit/prover-fq7-late-copy-owed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory copy that could not be deleted when its server was banned goes later, on SQLite and PostgreSQL:
 *   one the ban itself met, and one POST /v1/federation/replicate stored while the ban ran (peer-end.ts settleAfterStore).
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq7-late-copy-owed.test.ts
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
import { registerMessagingRoutes } from '../../src/routes/federation-sync/messaging.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { endFinishedPeerings, refreshPeers } from '../../src/services/federation/peer-end.js';

requirePostgresWhenAsked('prover-fq7-late-copy-owed');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq7-owed';

describe.each(names)('a memory copy that could not be deleted at once when its server was banned [%s]', (provider) => {
  let storage: Storage, watched: Storage;
  let config: AimeatConfig;
  let peers: Map<string, PeerInfo>;
  let server: Server;
  let base = '', peerId = '';
  let keys: { publicKey: string; privateKey: string };
  let failing = false;
  let whileStoring: (() => Promise<unknown>) | null = null;

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, depeeringGracePeriodHours: 72 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    keys = await generateKeyPair();
    failing = false;
    whileStoring = null;
    const at = new Date().toISOString();
    const peer = { nodeId: peerId, url: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member' } as PeerInfo;
    peers = new Map([[peerId, peer]]);
    await storage.saveFederationPeer(peer as never);
    watched = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (typeof v !== 'function') return v;
        const run = v as (...a: unknown[]) => Promise<unknown>;
        if (p === 'deleteMemory') {
          return async (...args: unknown[]) => {
            if (failing && String(args[1]).startsWith(`replica:${peerId}:`)) { failing = false; throw new Error('the connection to the database was lost'); }
            return run.apply(t, args);
          };
        }
        if (p === 'createMemoryIfAbsent') {
          return async (...args: unknown[]) => {
            const act = (args[0] as { key: string }).key.startsWith(`replica:${peerId}:`) ? whileStoring : null;
            if (act) { whileStoring = null; await act(); }
            return run.apply(t, args);
          };
        }
        return run.bind(t);
      },
    });
    const app = express();
    app.use(express.json());
    const router = Router();
    registerMessagingRoutes(router, config, watched, peers);
    app.use(router);
    app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ ok: false }); });
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  const rows = async () => (await storage.listAllMemory({ prefix: `replica:${peerId}:` })).items;
  afterEach(async () => {
    await new Promise(r => { server.close(r); });
    for (const m of await rows()) await storage.deleteMemory(m.ownerGaii, m.key);
    await storage.deleteFederationPeer(peerId);
  });
  const replicate = async (): Promise<number> => {
    const p = { source_node: peerId, gaii: `tool#bob@${peerId}`, key: 'note', value: 'v', visibility: 'public', version: 1, timestamp: new Date().toISOString() };
    const signed = JSON.stringify(p);
    const res = await fetch(`${base}/v1/federation/replicate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...p, signature: await sign(keys.privateKey, signed), ...await deliveryProof(keys.privateKey, signed, NODE) }) });
    await res.text();
    return res.status;
  };
  const ban = () => removePeer({ config, storage: watched, peers }, peerId, { emergency: true, reason: 'ban' }).then(r => r.ok, () => false);
  /** Everything of the node that ends what a removal left: the heartbeat cycle and the read of the peer list. */
  const later = async () => {
    for (let i = 0; i < 2; i++) {
      await endFinishedPeerings({ config, storage: watched, peers });
      await refreshPeers({ config, storage: watched, peers });
    }
  };

  it('goes at the next cycle when the ban itself met it', async () => {
    expect(await replicate()).toBe(200);
    failing = true;
    expect(await ban()).toBe(false);
    await later();
    expect({ failing, listed: peers.has(peerId), left: (await rows()).length }).toEqual({ failing: false, listed: false, left: 0 });
  }, 60_000);

  it.each([false, true])('goes when a replicate stored it while the ban ran, its delete failed once: %s', async (fails) => {
    whileStoring = async () => { expect(await ban()).toBe(true); failing = fails; };
    await replicate();
    await later();
    expect({ whileStoring, failing, listed: peers.has(peerId) }).toEqual({ whileStoring: null, failing: false, listed: false });
    expect((await rows()).map(m => `${m.visibility} ${m.key.split(':')[0]}`)).toEqual([]);
  }, 60_000);
});
