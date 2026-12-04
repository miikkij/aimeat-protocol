/**
 * @file test/unit/pqc-package-requests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The package and sale requests carry the ML-DSA-65 request signature (auth/pq-request.ts)
 *   beside their Ed25519 one. They are sent with safeFetch, not peerFetch, so they did not: once a
 *   repository had pinned a node's ML-DSA-65 key, it refused that node's sales, claims, ends, pulls,
 *   attestations and listings with 401 PQ_SIGNATURE_REQUIRED (services/signed-node-request.ts).
 *
 *   WHAT THIS PINS. The headers each sender puts on the wire verify with checkPqRequest over the request
 *   as the repository receives it: the method, the host, the path with its query and the exact body.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-package-requests.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const sent: Array<{ url: string; init: RequestInit }> = [];
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  safeFetch: vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }),
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { checkPqRequest, setRequestSigningKey, PQ_SIGNATURE_HEADER } from '../../src/auth/pq-request.js';
import { signedPackageHeaders } from '../../src/services/packages/peer/package-node-auth.js';
import { saleRequest } from '../../src/services/packages/sale/package-sale-client.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';

const NODE = 'aimeat-seller-001';
const REPO = 'aimeat-repo-001';
const REPO_URL = 'https://repo.example';

let pq: ReturnType<typeof deriveNodeMlDsaKey>;
let storage: Storage;
const config = { nodeId: NODE, federationTimeoutMs: 100 } as AimeatConfig;

/** The request as the repository receives it, from what the sender put on the wire. */
function received(url: string, method: string, headers: Record<string, string>, body?: string) {
  const u = new URL(url);
  return { method, originalUrl: `${u.pathname}${u.search}`, headers: { host: u.host, ...headers }, rawBody: Buffer.from(body ?? '') };
}

beforeAll(async () => {
  const keys = await generateKeyPair();
  pq = deriveNodeMlDsaKey(keys.privateKey);
  storage = { getNodeKey: async () => keys } as unknown as Storage;
  setRequestSigningKey(pq);
});

afterAll(() => setRequestSigningKey(null));

describe('a package pull, attestation or listing', () => {
  it('carries an ML-DSA-65 signature that verifies over the GET it is sent with', async () => {
    const url = `${REPO_URL}/v1/packages/${encodeURIComponent('shop::alice')}/export?version=1.2.0`;
    const headers = await signedPackageHeaders(storage, config, 'shop::alice', REPO, url);
    expect(headers['x-signature']).toEqual(expect.any(String));
    expect(headers[PQ_SIGNATURE_HEADER]).toEqual(expect.any(String));
    expect(checkPqRequest(received(url, 'GET', headers), pq.publicKey)).toEqual({ present: true, ok: true });
    // Signed for that URL: the same headers on another package's export do not verify.
    expect(checkPqRequest(received(`${REPO_URL}/v1/packages/other/export`, 'GET', headers), pq.publicKey)).toMatchObject({ ok: false });
  });

  it('carries none when the node has no key yet, as before', async () => {
    const none = { getNodeKey: async () => null } as unknown as Storage;
    expect(await signedPackageHeaders(none, config, 'g', REPO, `${REPO_URL}/v1/federation/packages`)).toEqual({});
  });
});

describe('a sale request', () => {
  const peers = new Map<string, PeerInfo>([[REPO, { nodeId: REPO, url: REPO_URL, publicKey: 'ed', status: 'active' } as PeerInfo]]);

  it('a PUT with a body carries a signature over that body', async () => {
    sent.length = 0;
    const path = `/v1/federation/package-sales/${encodeURIComponent('shop::alice')}/entitlements/aimeat-buyer-001`;
    const out = await saleRequest({ storage, config, peers }, { repository: REPO, method: 'PUT', path, body: { updates_until: null } });
    expect(out.ok).toBe(true);
    expect(sent).toHaveLength(1);
    const { url, init } = sent[0];
    const headers = init.headers as Record<string, string>;
    expect(headers[PQ_SIGNATURE_HEADER]).toEqual(expect.any(String));
    expect(checkPqRequest(received(url, 'PUT', headers, init.body as string), pq.publicKey)).toEqual({ present: true, ok: true });
  });

  it('a GET without a body carries one too', async () => {
    sent.length = 0;
    const path = `/v1/federation/package-sales/${encodeURIComponent('shop::alice')}/config-needs`;
    await saleRequest({ storage, config, peers }, { repository: REPO, method: 'GET', path });
    const { url, init } = sent[0];
    expect(checkPqRequest(received(url, 'GET', init.headers as Record<string, string>), pq.publicKey)).toEqual({ present: true, ok: true });
  });
});
