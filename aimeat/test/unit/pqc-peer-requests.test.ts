/**
 * @file test/unit/pqc-peer-requests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum half of a request between nodes (auth/pq-request.ts) and the pin of a
 *   peer's ML-DSA-65 key (services/federation/pq-peer.ts, FederationPeerRecord.pqPublicKey).
 *
 *   WHAT THIS PINS (decisions of 2026-12-03: "A post-quantum signature is Ed25519 and ML-DSA-65 side
 *   by side, both must verify" and "Once a peer has published an ML-DSA key, an Ed25519-only message
 *   from it is refused").
 *   - The signature covers the method, the host, the path, the time and the exact body: a change to
 *     any of them, or a time outside five minutes, fails it.
 *   - A peer with no pinned key and no signature passes (a peer on an older version keeps working).
 *   - Its first verified signature pins its key; after that a request without one is refused, and one
 *     signed with another key is refused.
 *   - A key read from the peer that does not verify the request is not pinned, and the request is refused.
 *   - On both storage providers the pin survives a save that carries none, and a new Ed25519 key
 *     drops it. PostgreSQL runs when DATABASE_URL is set, SQLite always.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-peer-requests.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { checkPqRequest, pqRequestHeaders, setRequestSigningKey, PQ_SIGNATURE_HEADER, type PqSignedRequest } from '../../src/auth/pq-request.js';
import { pqPeerRefusal } from '../../src/services/federation/pq-peer.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, FederationPeerRecord } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';

requirePostgresWhenAsked('pqc-peer-requests');

const URL_ = 'https://peer-b.example/v1/federation/replicate?x=1';
const BODY = JSON.stringify({ source_node: 'peer-a', key: 'k', value: 'v' });

let a: ReturnType<typeof deriveNodeMlDsaKey>;
let other: ReturnType<typeof deriveNodeMlDsaKey>;

/** The request as it arrives at peer-b, signed by whichever key is set now. */
function arriving(over: Partial<PqSignedRequest> & { url?: string; body?: string } = {}): PqSignedRequest {
  const url = over.url ?? URL_;
  const body = over.body ?? BODY;
  const u = new URL(url);
  const headers = { host: u.host, ...pqRequestHeaders(url, { method: 'POST', body }), ...(over.headers ?? {}) };
  return { method: 'POST', originalUrl: `${u.pathname}${u.search}`, headers, rawBody: Buffer.from(body), ...over, ...(over.headers ? { headers } : {}) };
}

beforeAll(async () => {
  a = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
  other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
});

afterAll(() => setRequestSigningKey(null));

describe('the request signature', () => {
  it('verifies over the request it was made for', () => {
    setRequestSigningKey(a);
    expect(checkPqRequest(arriving(), a.publicKey)).toEqual({ present: true, ok: true });
  });

  it('fails for another body, path, host or method, an old time, or another key', () => {
    setRequestSigningKey(a);
    const good = arriving();
    expect(checkPqRequest({ ...good, rawBody: Buffer.from(BODY.replace('"v"', '"w"')) }, a.publicKey)).toMatchObject({ ok: false });
    expect(checkPqRequest({ ...good, originalUrl: '/v1/federation/retract?x=1' }, a.publicKey)).toMatchObject({ ok: false });
    expect(checkPqRequest({ ...good, headers: { ...good.headers, host: 'peer-c.example' } }, a.publicKey)).toMatchObject({ ok: false });
    expect(checkPqRequest({ ...good, method: 'PUT' }, a.publicKey)).toMatchObject({ ok: false });
    expect(checkPqRequest(good, a.publicKey, Date.now() + 6 * 60_000)).toMatchObject({ ok: false, reason: expect.stringMatching(/5-minute/) });
    expect(checkPqRequest(good, other.publicKey)).toMatchObject({ ok: false });
  });

  it('is absent when the node has no key, and present: false is what the check says', () => {
    setRequestSigningKey(null);
    expect(pqRequestHeaders(URL_, { method: 'POST', body: BODY })).toEqual({});
    expect(checkPqRequest(arriving(), a.publicKey)).toEqual({ present: false });
  });
});

describe('the pin', () => {
  const peerB = (): PeerInfo => ({ nodeId: 'peer-a', url: 'https://peer-a.example', publicKey: 'ed', status: 'active' } as PeerInfo);
  const saves: PeerInfo[] = [];
  const storage = { saveFederationPeer: async (p: FederationPeerRecord) => { saves.push({ ...(p as PeerInfo) }); } };

  it('a peer with no pinned key and no signature passes', async () => {
    setRequestSigningKey(null);
    expect(await pqPeerRefusal(arriving(), peerB(), { storage, learn: async () => a.publicKey })).toBeNull();
  });

  it('the first verified signature pins the key; then a request without one is refused', async () => {
    setRequestSigningKey(a);
    const peer = peerB();
    saves.length = 0;
    expect(await pqPeerRefusal(arriving(), peer, { storage, learn: async () => a.publicKey })).toBeNull();
    expect(peer.pqPublicKey).toBe(a.publicKey);
    expect(saves).toHaveLength(1);
    expect(saves[0].pqPublicKey).toBe(a.publicKey);

    setRequestSigningKey(null);
    expect(await pqPeerRefusal(arriving(), peer, { storage })).toMatchObject({ status: 401, code: 'PQ_SIGNATURE_REQUIRED' });

    setRequestSigningKey(other);
    expect(await pqPeerRefusal(arriving(), peer, { storage })).toMatchObject({ status: 401, code: 'PQ_SIGNATURE_INVALID' });

    setRequestSigningKey(a);
    expect(await pqPeerRefusal(arriving(), peer, { storage })).toBeNull();
    expect(saves).toHaveLength(1);
  });

  it('a key that cannot be read leaves the peer unpinned; a read key that does not verify is refused and not pinned', async () => {
    setRequestSigningKey(a);
    const unread = peerB();
    expect(await pqPeerRefusal(arriving(), unread, { storage, learn: async () => null })).toBeNull();
    expect(unread.pqPublicKey ?? null).toBeNull();

    const wrong = peerB();
    expect(await pqPeerRefusal(arriving(), wrong, { storage, learn: async () => other.publicKey })).toMatchObject({ code: 'PQ_SIGNATURE_INVALID' });
    expect(wrong.pqPublicKey ?? null).toBeNull();
  });

  it('the header names the signature the check reads', () => {
    setRequestSigningKey(a);
    expect(arriving().headers[PQ_SIGNATURE_HEADER]).toEqual(expect.any(String));
  });
});

describe('the pin in storage, on both providers', () => {
  const SQLITE_PATH = `./test/.pqpin-${process.pid}.db`;
  const PG_URL = process.env.DATABASE_URL ?? '';
  const provs: Array<{ name: string; storage: Storage }> = [];

  beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  }, 60_000);

  afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = SQLITE_PATH + suffix;
      if (existsSync(p)) rmSync(p);
    }
  });

  const peerRow = (nodeId: string, extra: Partial<FederationPeerRecord> = {}): FederationPeerRecord => {
    const now = new Date().toISOString();
    return {
      nodeId, url: `https://${nodeId}.example`, publicKey: 'ed-1', status: 'active', addedAt: now, lastSeen: now,
      shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true,
      allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member',
      ...extra,
    };
  };

  it('a save without the pin keeps it; a new Ed25519 key drops it', async () => {
    for (const { name, storage } of provs) {
      const nodeId = `aimeat-pqpin-${name}`;
      const at = '2026-12-03T12:00:00.000Z';
      await storage.saveFederationPeer(peerRow(nodeId, { pqPublicKey: a.publicKey, pqPinnedAt: at }));
      const read = async () => (await storage.listFederationPeers()).find(p => p.nodeId === nodeId)!;
      expect((await read()).pqPublicKey, `${name}: stored`).toBe(a.publicKey);
      expect(new Date((await read()).pqPinnedAt!).toISOString(), `${name}: when`).toBe(at);

      await storage.saveFederationPeer(peerRow(nodeId, { status: 'active' }));
      expect((await read()).pqPublicKey, `${name}: kept by a save without it`).toBe(a.publicKey);

      await storage.saveFederationPeer(peerRow(nodeId, { publicKey: 'ed-2' }));
      expect((await read()).pqPublicKey ?? null, `${name}: dropped with a new Ed25519 key`).toBeNull();
      expect((await read()).pqPinnedAt ?? null, `${name}: its time dropped too`).toBeNull();
    }
  });

  it('a genesis peer: an update keeps the pin; an update with a new Ed25519 key drops it', async () => {
    for (const { name, storage } of provs) {
      const now = new Date().toISOString();
      const id = `00000000-0000-4000-8000-0000000000${name === 'sqlite' ? '01' : '02'}`;
      await storage.createGenesisPeer({
        id, genesisNodeId: `aimeat-pqgen-${name}`, genesisUrl: 'https://gen.example', publicKey: 'ed-1', status: 'active',
        lastSyncAt: now, catalogueHash: '', createdAt: now, updatedAt: now,
      });
      await storage.updateGenesisPeer(id, { pqPublicKey: a.publicKey, pqPinnedAt: now });
      expect((await storage.getGenesisPeer(id))?.pqPublicKey, `${name}: pinned`).toBe(a.publicKey);
      await storage.updateGenesisPeer(id, { status: 'active', publicKey: 'ed-1' });
      expect((await storage.getGenesisPeer(id))?.pqPublicKey, `${name}: kept with the same key`).toBe(a.publicKey);
      await storage.updateGenesisPeer(id, { publicKey: 'ed-2' });
      expect((await storage.getGenesisPeer(id))?.pqPublicKey ?? null, `${name}: dropped with a new key`).toBeNull();
      await storage.deleteGenesisPeer(id);
    }
  });
});
