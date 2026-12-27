/**
 * @file test/unit/federation-book-primary.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node book and the network policy come from the primary this node holds now, and one
 *   document cannot keep every later one out:
 *     - what a peer says on its node card is read into its known shape before the primary signs it
 *       (F-319b599352);
 *     - a primary whose peering the operator stopped writes neither document, though its key is still in
 *       the key cache (F-5e601c1af5); one that is only down does;
 *     - a version that jumps is refused and told to the operator, whose own pull with replace takes it
 *       (F-1b589842f7);
 *     - a book with nothing changed in it keeps its version from round to round.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-book-primary.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import express, { Router } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The answer each fetched address gives, by its URL. */
const answers = new Map<string, () => unknown>();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
  safeFetch: async (url: string) => {
    const body = answers.get(url);
    if (body === undefined) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify({ data: body() }), { status: 200, headers: { 'content-type': 'application/json' } });
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { assembleBook, pullBook, getActiveBook, storeActiveBook, bookSignString, verifyBookSignature, type FederationBook, type NodeCard } from '../../src/services/federation/book.js';
import { coercePolicy, getActivePolicy, policySignString, type NetworkPolicyDoc } from '../../src/services/federation/network-policy.js';
import { registerPolicyBookRoutes } from '../../src/routes/federation-peer/policy-book.js';
import { peerKeyCache } from '../../src/services/federation/helpers.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';

const LEAF = 'aimeat-unit-leaf';
const PRIMARY = 'aimeat-unit-primary';
const PRIMARY_URL = 'https://primary.example';
const servers: Server[] = [];
beforeEach(() => { answers.clear(); peerKeyCache.clear(); });
afterAll(async () => { for (const s of servers) await new Promise<void>(r => s.close(() => r())); });

const fresh = (): Storage => new SqliteStorage(':memory:') as unknown as Storage;
const leafConfig = { ...loadConfig().config, nodeId: LEAF, genesisUrl: PRIMARY_URL } as AimeatConfig;
const primaryConfig = { ...loadConfig().config, nodeId: PRIMARY, baseUrl: PRIMARY_URL, federationBookListed: false } as AimeatConfig;
const peer = (nodeId: string, url: string, publicKey = '', status = 'active'): PeerInfo => ({ nodeId, url, publicKey, status, peerMode: 'federation' } as PeerInfo);

/** A peer's card, with the moment it was made as a real node writes it: new at every read. */
let second = 0;
const card = (nodeId: string, extra: Record<string, unknown> = {}): NodeCard => ({
  node_id: nodeId, url: `https://${nodeId}.example`, listed: true, software_version: '4.0.3', node_type: 'full',
  operators: [{ ghii: `op@${nodeId}`, display_name: 'Op', avatar: null }],
  resources: { actions: 2, agents: 1, boards: 0, csms: 0, highlights: ['Weather'] },
  node_card_hash: `hash-${nodeId}`, computed_at: new Date(Date.UTC(2026, 11, 1, 0, 0, second++)).toISOString(), ...extra,
}) as NodeCard;

async function primary(status = 'active') {
  const keys = await generateKeyPair();
  const peers = new Map([[PRIMARY, peer(PRIMARY, PRIMARY_URL, keys.publicKey, status)]]);
  const book = async (version: number, extra: Partial<FederationBook> = {}) => {
    const b: FederationBook = { book_version: version, issued_by: PRIMARY, issued_at: new Date().toISOString(), nodes: [card('node-a')], ...extra };
    b.signature = await sign(keys.privateKey, bookSignString(b));
    answers.set(`${PRIMARY_URL}/v1/federation/book`, () => ({ book: b }));
    return b;
  };
  const policy = async (version: number, issuedAt = new Date().toISOString()) => {
    const p: NetworkPolicyDoc = { ...coercePolicy({}), policy_version: version, issued_by: PRIMARY, issued_at: issuedAt };
    p.signature = await sign(keys.privateKey, policySignString(p));
    answers.set(`${PRIMARY_URL}/v1/federation/network-policy`, () => ({ policy: p }));
  };
  return { keys, peers, book, policy };
}

describe('F-319b599352: a node card is read into its known shape', () => {
  it('a card with fields of a wrong type stays in the book, repaired, and the other cards are as sent', async () => {
    const storage = fresh();
    const good = card('node-a');
    answers.set('https://node-a.example/v1/federation/node-card', () => good);
    answers.set('https://node-b.example/v1/federation/node-card', () => card('node-b', {
      capabilities: { not: 'a list' }, software_version: { toString: 'x' }, url: 'javascript:alert(1)',
      operators: [{ ghii: 'alice@node-a', display_name: 'Alice' }, { ghii: 'bob@node-b', display_name: 7, avatar: null }, null],
      resources: { actions: 'many', highlights: 'none' }, later_field: { kept: true },
    }));
    const peers = new Map(['node-a', 'node-b'].map(n => [n, peer(n, `https://${n}.example`)]));

    const book = await assembleBook(primaryConfig, storage, peers);
    expect(book.nodes.map(n => n.node_id)).toEqual(['node-a', 'node-b']);
    expect(book.nodes[0]).toEqual(good);
    const b = book.nodes[1] as NodeCard & Record<string, unknown>;
    expect(b.url).toBe('https://node-b.example');
    expect(b.capabilities).toBeUndefined();
    expect(b.software_version).toBeUndefined();
    // A person of another node is not this node's operator, whatever its card says.
    expect(b.operators).toEqual([{ ghii: 'bob@node-b', display_name: 'bob@node-b', avatar: null }]);
    expect(b.resources).toEqual({ actions: 0, agents: 0, boards: 0, csms: 0, highlights: [] });
    expect(b.later_field).toEqual({ kept: true });
  });

  it('a book of a primary with older code is repaired where it is mirrored', async () => {
    const storage = fresh();
    const { peers, book } = await primary();
    await book(3, { nodes: [card('node-a'), card('node-b', { capabilities: 'all' }), 'junk' as unknown as NodeCard, card('node-a')] });
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: true, applied: true, nodes: 2 });
    const held = (await getActiveBook(storage))!;
    expect(held.nodes.map(n => [n.node_id, n.capabilities])).toEqual([['node-a', undefined], ['node-b', undefined]]);
  });

  it('a right book is kept as it was sent, signature included', async () => {
    const storage = fresh();
    const { peers, book, keys } = await primary();
    const sent = await book(3);
    await pullBook(leafConfig, storage, peers);
    const held = (await getActiveBook(storage))!;
    expect(held.signature).toBe(sent.signature);
    expect(await verifyBookSignature(keys.publicKey, held)).toBe(true);
  });
});

describe('F-5e601c1af5: only a primary whose link stands', () => {
  for (const status of ['depeering', 'suspended', 'removed'] as const) {
    it(`a primary that is ${status} here writes no book, though its key is in the cache`, async () => {
      const storage = fresh();
      const { peers, keys, book } = await primary(status);
      if (status === 'removed') peers.clear();
      peerKeyCache.set(PRIMARY, { publicKey: keys.publicKey, cachedAt: Date.now() } as never);
      await book(3);
      expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: false, status: 403, code: 'UNKNOWN_ISSUER' });
      expect(await getActiveBook(storage)).toBeNull();
    });
  }

  it('a primary that this node could not reach for a while still does', async () => {
    const storage = fresh();
    const { peers, book } = await primary('unreachable');
    await book(3);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: true, applied: true });
  });
});

describe('F-1b589842f7: one version cannot keep every later book out', () => {
  it('a jump is refused and told to the operator, and the next real book is taken', async () => {
    const storage = fresh();
    const { peers, book } = await primary();
    await book(10);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ applied: true, book_version: 10 });
    await book(Number.MAX_SAFE_INTEGER);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: false, status: 409, code: 'VERSION_JUMP' });
    expect((await getActiveBook(storage))!.book_version).toBe(10);
    expect(JSON.stringify(await listSecurityIncidents(storage, leafConfig))).toContain('PRIMARY_VERSION_JUMP');
    await book(11);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ applied: true, book_version: 11 });
  });

  it('a first book with a version no count reaches is refused too', async () => {
    const storage = fresh();
    const { peers, book } = await primary();
    await book(1e12);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: false, code: 'VERSION_JUMP' });
    expect(await getActiveBook(storage)).toBeNull();
  });

  it('a book that was taken with such a version before holds nothing back any more', async () => {
    const storage = fresh();
    const { peers, book } = await primary();
    await storeActiveBook(storage, await book(Number.MAX_SAFE_INTEGER));
    await book(12);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ applied: true, book_version: 12 });
  });

  it('the operator takes a jump that was meant, and an older book, with replace', async () => {
    const storage = fresh();
    const { peers, book } = await primary();
    await book(10);
    await pullBook(leafConfig, storage, peers);
    await book(1e12);
    expect(await pullBook(leafConfig, storage, peers, undefined, { replace: true })).toMatchObject({ applied: true, book_version: 1e12 });
    await book(4);
    expect(await pullBook(leafConfig, storage, peers, undefined, { replace: true })).toMatchObject({ applied: true, book_version: 4 });
  });

  it('a new primary starts its own count, and an older book of the same one is not taken', async () => {
    const storage = fresh();
    const { peers, book, keys } = await primary();
    await storeActiveBook(storage, { book_version: 5000, issued_by: 'aimeat-unit-former', issued_at: '2026-12-01T00:00:00.000Z', nodes: [] });
    await book(3);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ applied: true, book_version: 3 });
    await book(2);
    expect(await pullBook(leafConfig, storage, peers)).toMatchObject({ ok: true, applied: false, reason: 'not_newer' });
    expect(keys.publicKey).toBeTruthy();
  });
});

describe('a book with nothing changed in it', () => {
  it('keeps its version from round to round, and gets a new one when a card changes', async () => {
    const storage = fresh();
    const keys = await generateKeyPair();
    await storage.setNodeKey(keys.publicKey, keys.privateKey);
    let version = '4.0.3';
    // The card's computed_at is a new moment at every read, as a real node writes it.
    answers.set('https://node-a.example/v1/federation/node-card', () => card('node-a', { software_version: version }));
    const peers = new Map([['node-a', peer('node-a', 'https://node-a.example')]]);
    expect((await assembleBook(primaryConfig, storage, peers)).book_version).toBe(1);
    expect((await assembleBook(primaryConfig, storage, peers)).book_version).toBe(1);
    expect((await assembleBook(primaryConfig, storage, peers)).book_version).toBe(1);
    version = '4.0.4';
    const changed = await assembleBook(primaryConfig, storage, peers);
    expect(changed.book_version).toBe(2);
    expect(await verifyBookSignature(keys.publicKey, changed)).toBe(true);
  });

  it('is issued again after a day, so the nodes that mirror it do not call it out of date', async () => {
    const storage = fresh();
    answers.set('https://node-a.example/v1/federation/node-card', () => card('node-a'));
    const peers = new Map([['node-a', peer('node-a', 'https://node-a.example')]]);
    const first = await assembleBook(primaryConfig, storage, peers);
    await storeActiveBook(storage, { ...first, issued_at: new Date(Date.now() - 86_400_000 - 1000).toISOString() });
    expect((await assembleBook(primaryConfig, storage, peers)).book_version).toBe(2);
  });
});

describe('the network policy, on its endpoint', () => {
  async function node(peers: Map<string, PeerInfo>) {
    const storage = fresh();
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'opal', displayName: 'opal', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at } as never);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { auth: unknown }).auth = { sub: 'opal', owner: 'opal', role: 'owner', roles: ['owner', 'operator'], scopes: [] };
      next();
    });
    const router = Router();
    registerPolicyBookRoutes(router, leafConfig, storage, peers);
    app.use(router);
    const server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    servers.push(server);
    const send = async (method: string, path: string, body: Record<string, unknown> = {}) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method, headers: { 'content-type': 'application/json', authorization: 'Bearer stub' }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() as any };
    };
    const pull = (body: Record<string, unknown> = {}) => send('POST', '/v1/federation/network-policy/pull', body);
    return { storage, send, pull };
  }

  it('is taken from the primary, and not from one whose peering was stopped', async () => {
    const active = await primary();
    const a = await node(active.peers);
    await active.policy(3);
    const taken = await a.pull();
    expect([taken.status, taken.body.data?.applied], JSON.stringify(taken.body)).toEqual([200, true]);
    expect((await getActivePolicy(a.storage)).policy_version).toBe(3);

    const stopped = await primary('depeering');
    const b = await node(stopped.peers);
    peerKeyCache.set(PRIMARY, { publicKey: stopped.keys.publicKey, cachedAt: Date.now() } as never);
    await stopped.policy(4);
    const refused = await b.pull();
    expect([refused.status, refused.body.error?.code]).toEqual([403, 'UNKNOWN_ISSUER']);
    expect((await getActivePolicy(b.storage)).policy_version).toBe(0);
  });

  it('refuses a jump, and takes it when the operator says so', async () => {
    const p = await primary();
    const n = await node(p.peers);
    await p.policy(3);
    await n.pull();
    await p.policy(1e15);
    const jump = await n.pull();
    expect([jump.status, jump.body.error?.code]).toEqual([409, 'VERSION_JUMP']);
    expect((await getActivePolicy(n.storage)).policy_version).toBe(3);
    expect((await n.pull({ replace: true })).body.data?.applied).toBe(true);
    // And back to the real one after a wrong one.
    await p.policy(4);
    expect((await n.pull()).body.data?.applied).toBe(false);
    expect((await n.pull({ replace: true })).body.data?.applied).toBe(true);
    expect((await getActivePolicy(n.storage)).policy_version).toBe(4);
  });

  it('is written here with the next version, and a version that is no whole number is refused', async () => {
    const n = await node(new Map());
    const keys = await generateKeyPair();
    await n.storage.setNodeKey(keys.publicKey, keys.privateKey);
    expect((await n.send('PUT', '/v1/federation/network-policy', {})).status).toBe(200);
    expect((await n.send('PUT', '/v1/federation/network-policy', {})).status).toBe(200);
    expect((await getActivePolicy(n.storage)).policy_version).toBe(2);
    expect((await n.send('PUT', '/v1/federation/network-policy', { policy_version: 2.5 })).status).toBe(400);
    expect((await getActivePolicy(n.storage)).policy_version).toBe(2);
  });
});
