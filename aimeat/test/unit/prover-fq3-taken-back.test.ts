/**
 * @file test/unit/prover-fq3-taken-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A server takes its records back while the operator stops the peering with it, over the real
 *   route on SQLite and PostgreSQL: a record this node answered as removed is not public again as a copy of the grace.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq3-taken-back.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A burst of a peer's first messages writes its proof time once: 150 writes of one
 *     row held every pooled connection, and on a slow database a call waited past the pool's limit and
 *     answered an HTML error. A call that throws is told with its error, and the removal that runs beside the calls is always awaited.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { registerRetractRoute } from '../../src/routes/federation-sync/retract.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';

requirePostgresWhenAsked('prover-fq3-taken-back');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq3-back';

describe.each(names)('the memory copies of a server that is being stopped [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let peers: Map<string, PeerInfo>;
  let server: Server;
  let base = '', peerId = '', bob = '';
  let keys: { publicKey: string; privateKey: string };

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, depeeringGracePeriodHours: 72 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    bob = `tool#bob@${peerId}`;
    keys = await generateKeyPair();
    const at = new Date().toISOString();
    const peer = { nodeId: peerId, url: `https://${peerId}.test`, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member' } as PeerInfo;
    peers = new Map([[peerId, peer]]);
    await storage.saveFederationPeer(peer as never);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    const router = Router();
    registerRetractRoute(router, config, storage, peers);
    app.use(router);
    // Express answers an HTML page for an error a route throws, with no word of it in the test's output.
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => { res.status(500).json({ thrown: err instanceof Error ? err.stack : String(err) }); });
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  const rows = async (prefix: string) => (await storage.listAllMemory({ prefix: `${prefix}:${peerId}:`, limit: 1000 })).items;
  afterEach(async () => {
    await new Promise(r => { server.close(r); });
    for (const m of [...await rows('replica'), ...await rows('expiring')]) await storage.deleteMemory(m.ownerGaii, m.key);
    await storage.deleteFederationPeer(peerId);
  });

  const post = async (path: string, payload: Record<string, unknown>, proof: Record<string, string>) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, signature: await sign(keys.privateKey, JSON.stringify(payload)), ...proof }) });
    const text = await res.text();
    if (res.status >= 500) throw new Error(`POST ${path} answered ${res.status}: ${text.slice(0, 2000)}`);
    return { status: res.status, removed: (JSON.parse(text) as { data?: { removed?: number } }).data?.removed };
  };
  const retract = async (key: string) => {
    const p = { source_node: peerId, gaii: bob, key, reason: 'deleted', timestamp: new Date().toISOString() };
    return post('/v1/federation/retract', p, await audienceProof(keys.privateKey, JSON.stringify(p), NODE));
  };
  const stop = (emergency: boolean) => removePeer({ config, storage, peers }, peerId, { emergency });

  const fill = async (): Promise<string[]> => {
    const all = Array.from({ length: 150 }, (_, i) => `note.${String(i).padStart(3, '0')}`);
    const at = new Date().toISOString();
    for (const key of all) await storage.setMemory({ key: `replica:${peerId}:${key}`, ownerGaii: bob, value: 'v', visibility: 'public', tags: [`replica:${peerId}`], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    return all;
  };
  /** How many of the records this node answered as removed are public here all the same. */
  const publicAgain = async (all: string[], answers: Array<{ status: number; removed?: number }>) => {
    const tookBack = new Set(all.filter((_, i) => answers[i]!.status === 200 && answers[i]!.removed));
    expect(tookBack.size).toBeGreaterThan(0);
    return [...await rows('replica'), ...await rows('expiring')].filter(m => m.visibility === 'public' && tookBack.has(m.key.split(':').at(-1)!)).length;
  };

  it('has no record that the server took back after the removal', async () => {
    const all = await fill();
    expect(await stop(false)).toMatchObject({ ok: true, body: { expiring_replicas: 150 } });
    expect(await publicAgain(all, await Promise.all(all.map(k => retract(k))))).toBe(0);
  }, 60_000);

  it('has no record that the server took back while the removal marked its copies', async () => {
    const all = await fill();
    // Every call and the removal end before the test does, also when one failed: a removal left running met
    // the closed database of a finished file.
    const [stopped, ...calls] = await Promise.allSettled([stop(false), ...all.map(k => retract(k))]);
    const failed = [stopped, ...calls].filter(r => r.status === 'rejected');
    expect(failed.map(r => String(r.reason))).toEqual([]);
    expect(stopped).toMatchObject({ value: { ok: true } });
    expect(await publicAgain(all, calls.map(r => (r as PromiseFulfilledResult<{ status: number; removed?: number }>).value))).toBe(0);
  }, 60_000);

  it('writes the time of the first proof once when many first messages arrive at once', async () => {
    const all = await fill();
    const save = vi.spyOn(storage, 'saveFederationPeer');
    try {
      const answers = await Promise.all(all.map(k => retract(k)));
      expect(answers.every(a => a.status === 200 && a.removed === 1)).toBe(true);
      expect(save.mock.calls.filter(c => c[1]?.fields.includes('deliveryProofAt'))).toHaveLength(1);
    } finally { save.mockRestore(); }
    expect((await storage.getFederationPeer(peerId))?.deliveryProofAt).toBeTruthy();
  }, 60_000);
});
