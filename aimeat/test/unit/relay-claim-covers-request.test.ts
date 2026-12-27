/**
 * @file test/unit/relay-claim-covers-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a relayed request must prove (services/federation/relay-claim.ts, middleware/relay-gate.ts), over
 *   real HTTP with the body parser server.ts uses (security review portion 46):
 *   1. The claim covers the body and the hop count: a changed body, an added body and a changed or
 *      removed X-Relay-Hops are refused, and the claim is not used up by the attempt.
 *   2. The body is compared as the bytes that came. A body whose bytes were not kept is refused.
 *   3. A claim without these fields (a server of an older version) works as before.
 *   4. A peer whose ML-DSA-65 key is pinned signs its relays with it too; one with no pin does not have to.
 * @usage cd aimeat && pnpm exec vitest run test/unit/relay-claim-covers-request.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46: F-490f491028, F-374d6dbdd9).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign, type NodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { PQ_SIGNATURE_HEADER, PQ_TIMESTAMP_HEADER, pqRequestMessage } from '../../src/auth/pq-request.js';
import { buildRelayClaim, RELAY_HEADERS } from '../../src/services/federation/relay-claim.js';
import { relayGate } from '../../src/middleware/relay-gate.js';

const HERE = 'aimeat-rcv-self';
const RELAY = 'aimeat-rcv-relay';
let storage: Storage;
let server: Server;
let base = '';
let host = '';
let relayKey: { publicKey: string; privateKey: string };
let pq: NodeMlDsaKey;
const peers = new Map<string, PeerInfo>();

/** The claim the relaying node makes, with the code that node runs. */
const claim = (path: string, over: { method?: string; body?: string | null; hops?: number } = {}) =>
  buildRelayClaim({ getNodeKey: async () => relayKey } as unknown as Storage, { nodeId: RELAY } as AimeatConfig,
    { audience: HERE, method: 'POST', path, caller: `alice@${RELAY}`, ...over }) as Promise<Record<string, string>>;
/** The post-quantum headers over the request as it is sent. */
const pqHeaders = (path: string, body: string, key: NodeMlDsaKey = pq, method = 'POST') => {
  const at = new Date().toISOString();
  return { [PQ_SIGNATURE_HEADER]: mlDsaSign(key, pqRequestMessage(method, host, path, at, Buffer.from(body))), [PQ_TIMESTAMP_HEADER]: at };
};
async function send(path: string, headers: Record<string, string>, body?: string, method = 'POST') {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-From': RELAY, ...headers }, ...(body !== undefined ? { body } : {}) });
  const json = await res.json() as { ran?: boolean; got?: unknown; error?: { code: string; message: string } };
  return { status: res.status, code: json.error?.code, message: json.error?.message, got: json.got };
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  relayKey = await generateKeyPair();
  pq = deriveNodeMlDsaKey(relayKey.privateKey);
  const config = { ...loadConfig().config, nodeId: HERE, federationRelayClaim: 'required' } as AimeatConfig;
  const app = express();
  // As server.ts: the raw bytes are kept beside a post-quantum signature and beside a relay claim.
  // /not-kept is a path whose parser does not keep them.
  app.use((req, res, next) => {
    const keep = (typeof req.headers[PQ_SIGNATURE_HEADER] === 'string' || typeof req.headers[RELAY_HEADERS.claim] === 'string') && req.path !== '/not-kept'
      ? { verify: (r: unknown, _res: unknown, buf: Buffer) => { (r as { rawBody?: Buffer }).rawBody = Buffer.from(buf); } } : {};
    express.json({ limit: '5mb', ...keep } as never)(req, res, next);
  });
  app.use(relayGate(config, storage, peers));
  app.use((req, res) => { res.json({ ran: true, got: req.body ?? null }); });
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = `http://${host}`;
}, 60_000);
afterAll(async () => {
  await new Promise(r => { server.close(r); });
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});
beforeEach(async () => {
  // No server listens at the peer's address, so its ML-DSA-65 key cannot be read there.
  const row = { nodeId: RELAY, url: 'http://127.0.0.1:9', publicKey: relayKey.publicKey, status: 'active', allowRouting: true, addedAt: new Date().toISOString(), lastSeen: new Date().toISOString() } as unknown as PeerInfo;
  peers.set(RELAY, row);
  await storage.saveFederationPeer(row as never);
});
const pin = () => { Object.assign(peers.get(RELAY)!, { pqPublicKey: pq.publicKey, pqPinnedAt: new Date().toISOString() }); };

describe('the claim covers the body and the hop count', () => {
  const PATH = '/v1/federation/route';
  const body = JSON.stringify({ target_node: 'aimeat-rcv-far', method: 'GET', path: '/v1/health', max_hops: 2 });

  it('lets the request through as it was sent, a large body too', async () => {
    const out = await send(PATH, { ...await claim(PATH, { body, hops: 2 }), 'X-Relay-Hops': '2', ...pqHeaders(PATH, body) }, body);
    expect(out).toMatchObject({ status: 200, got: JSON.parse(body) });
    const large = JSON.stringify({ text: 'ä'.repeat(400_000) });
    const headers = await claim(PATH, { body: large, hops: 2 });
    expect(headers[RELAY_HEADERS.claim].length).toBeLessThan(1000);
    expect((await send(PATH, { ...headers, 'X-Relay-Hops': '2', ...pqHeaders(PATH, large) }, large)).status).toBe(200);
  });

  it('refuses a changed body, and the claim still works for the right one', async () => {
    const headers = { ...await claim(PATH, { body, hops: 2 }), 'X-Relay-Hops': '2' };
    const changed = body.replace('aimeat-rcv-far', 'aimeat-rcv-bad');
    expect(await send(PATH, { ...headers, ...pqHeaders(PATH, body) }, changed)).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    // The same fields written another way are other bytes.
    expect(await send(PATH, { ...headers, ...pqHeaders(PATH, body) }, body.replace('{', '{ '))).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    expect((await send(PATH, { ...headers, ...pqHeaders(PATH, body) }, body)).status).toBe(200);
  });

  it('compares the body of a peer that has no post-quantum key yet too: the right one passes, a changed one does not', async () => {
    const headers = { ...await claim(PATH, { body, hops: 2 }), 'X-Relay-Hops': '2' };
    expect(await send(PATH, headers, body.replace('aimeat-rcv-far', 'aimeat-rcv-bad'))).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    expect(await send(PATH, headers, body)).toMatchObject({ status: 200, got: JSON.parse(body) });
  });

  it('refuses a body whose bytes were not kept, and never compares its parsed form', async () => {
    expect(await send('/not-kept', { ...await claim('/not-kept', { body, hops: 2 }), 'X-Relay-Hops': '2' }, body)).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
  });

  it('refuses a changed or a missing hop count', async () => {
    const headers = { ...await claim(PATH, { body, hops: 2 }), ...pqHeaders(PATH, body) };
    expect(await send(PATH, { ...headers, 'X-Relay-Hops': '9' }, body)).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    expect(await send(PATH, headers, body)).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    expect((await send(PATH, { ...headers, 'X-Relay-Hops': '2' }, body)).status).toBe(200);
  });

  it('refuses a body added to a request that was signed without one', async () => {
    const del = { ...await claim('/v1/things/1', { method: 'DELETE', body: null, hops: 1 }), 'X-Relay-Hops': '1' };
    expect(await send('/v1/things/1', del, '{"all":true}', 'DELETE')).toMatchObject({ status: 403, code: 'RELAY_CLAIM_MISMATCH' });
    expect((await send('/v1/things/1', del, undefined, 'DELETE')).status).toBe(200);
    const get = { ...await claim('/v1/health', { method: 'GET', body: null, hops: 1 }), 'X-Relay-Hops': '1' };
    expect((await send('/v1/health', get, undefined, 'GET')).status).toBe(200);
    const empty = { ...await claim('/v1/things', { body: null, hops: 1 }), 'X-Relay-Hops': '1' };
    expect((await send('/v1/things', empty)).status).toBe(200);
  });

  it('takes a claim of an older server, which names neither, as before', async () => {
    expect((await send(PATH, { ...await claim(PATH), 'X-Relay-Hops': '2' }, body)).status).toBe(200);
  });
});

describe('the post-quantum signature of a relay', () => {
  const PATH = '/v1/federation/route';
  const body = JSON.stringify({ target_node: 'aimeat-rcv-far', path: '/v1/health' });

  it('is asked from a peer whose key is pinned, before the claim is used up', async () => {
    pin();
    const headers = await claim(PATH);
    expect(await send(PATH, headers, body)).toMatchObject({ status: 403, code: 'PQ_SIGNATURE_REQUIRED' });
    const other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    expect(await send(PATH, { ...headers, ...pqHeaders(PATH, body, other) }, body)).toMatchObject({ status: 403, code: 'PQ_SIGNATURE_INVALID' });
    expect((await send(PATH, { ...headers, ...pqHeaders(PATH, body) }, body)).status).toBe(200);
    // One signed claim is still worth one request.
    expect(await send(PATH, { ...headers, ...pqHeaders(PATH, body) }, body)).toMatchObject({ status: 403 });
  });

  it('is not asked from a peer that never sent one', async () => {
    expect((await send(PATH, await claim(PATH), body)).status).toBe(200);
  });

  it('a forged Ed25519 signature is refused before the pin is looked at', async () => {
    pin();
    const headers = await claim(PATH);
    const stranger = await generateKeyPair();
    const forged = await sign(stranger.privateKey, Buffer.from(headers[RELAY_HEADERS.claim], 'base64url').toString('utf-8'));
    expect(await send(PATH, { ...headers, [RELAY_HEADERS.signature]: forged, ...pqHeaders(PATH, body) }, body)).toMatchObject({ status: 403, code: 'RELAY_CLAIM_UNSIGNED' });
  });
});
