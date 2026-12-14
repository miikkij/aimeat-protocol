/**
 * @file test/unit/pqc-request-own-host-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum request signature (auth/pq-request.ts) is bound to the receiving node
 *   and is single-use (F-93f1a2fa79).
 *   - A request signed for another node, sent here with that node's Host header, is refused: the signed
 *     host is compared with this node's own names (auth/own-host.ts), not only with the Host header.
 *   - The same signed request a second time is refused REPLAYED (services/federation/pq-peer.ts); one
 *     request asked twice in its own handling is not a replay.
 *   - The use kept: a request signed for this node passes once, and a fresh one from the same peer
 *     passes again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-request-own-host-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (F-93f1a2fa79).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { checkPqRequest, pqRequestHeaders, setRequestSigningKey, type PqSignedRequest } from '../../src/auth/pq-request.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { pqPeerRefusal } from '../../src/services/federation/pq-peer.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

const BODY = JSON.stringify({ source_node: 'peer-a', key: 'k', value: 'v' });
let a: ReturnType<typeof deriveNodeMlDsaKey>;

/** A request signed by peer-a for `url`, arriving with the Host header `host`. */
function signedFor(url: string, host = new URL(url).host): PqSignedRequest {
  const u = new URL(url);
  return {
    method: 'POST', originalUrl: `${u.pathname}${u.search}`, rawBody: Buffer.from(BODY),
    headers: { host, ...pqRequestHeaders(url, { method: 'POST', body: BODY }) },
  };
}

const pinned = (): PeerInfo => ({ nodeId: 'peer-a', url: 'https://peer-a.example', publicKey: 'ed', status: 'active', pqPublicKey: a.publicKey, pqPinnedAt: '2026-12-03T00:00:00.000Z' } as PeerInfo);
const storage = { saveFederationPeer: async () => undefined };

beforeAll(async () => {
  a = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
  setRequestSigningKey(a);
  // This process is node peer-b, at https://peer-b.example.
  registerSessionAuth(null, { nodeId: 'peer-b', baseUrl: 'https://peer-b.example' } as AimeatConfig);
});

afterAll(() => {
  setRequestSigningKey(null);
  registerSessionAuth(null, null);
});

describe('the signed host is this node', () => {
  it('a request signed for this node verifies (the use kept)', () => {
    expect(checkPqRequest(signedFor('https://peer-b.example/v1/federation/replicate'), a.publicKey)).toEqual({ present: true, ok: true });
  });

  it('a request signed for another node, sent here with that node\'s Host, is refused', () => {
    const check = checkPqRequest(signedFor('https://peer-c.example/v1/federation/replicate'), a.publicKey);
    expect(check).toMatchObject({ present: true, ok: false, reason: expect.stringMatching(/another host/) });
  });
});

describe('a signature is spent once', () => {
  it('the same signed request a second time is refused REPLAYED; a fresh one passes', async () => {
    const req = signedFor('https://peer-b.example/v1/federation/replicate');
    expect(await pqPeerRefusal(req, pinned(), { storage })).toBeNull();
    const again: PqSignedRequest = { ...req, headers: { ...req.headers } };
    expect(await pqPeerRefusal(again, pinned(), { storage })).toMatchObject({ status: 401, code: 'REPLAYED' });
    expect(await pqPeerRefusal(signedFor('https://peer-b.example/v1/federation/replicate'), pinned(), { storage })).toBeNull();
  });

  it('one request asked twice while it is handled is not a replay', async () => {
    const req = signedFor('https://peer-b.example/v1/federation/ping');
    expect(await pqPeerRefusal(req, pinned(), { storage })).toBeNull();
    expect(await pqPeerRefusal(req, pinned(), { storage })).toBeNull();
  });
});
