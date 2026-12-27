/**
 * @file test/unit/pqc-node-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's ML-DSA-65 key (auth/node-pq-key.ts) and where it is published.
 *
 *   WHAT THIS PINS (post-quantum decision of 2026-12-03, "A post-quantum signature is Ed25519 and
 *   ML-DSA-65 side by side, both must verify").
 *   - The key is derived from the Ed25519 seed: the same node key gives the same ML-DSA key in every
 *     process, another node key gives another one, and it is the FIPS 204 key of the derived seed.
 *   - A signature verifies under the published key and nowhere else; a changed message, a changed
 *     signature or a key of the wrong size verifies nothing and throws nothing.
 *   - /.well-known/aimeat lists both keys under `public_keys`, each naming its algorithm, and keeps
 *     `public_key` as it was; both DID documents list the key as `#key-pq-1`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-node-key.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicKey, hkdfSync } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaPublicKeyProblem, mlDsaSign, mlDsaVerify, ML_DSA_65 } from '../../src/auth/node-pq-key.js';
import { createDidDocumentService } from '../../src/services/credentials/did-document.js';
import { dataspaceDidDocument } from '../../src/services/dataspace/identity.js';
import { wellknownRouter } from '../../src/routes/wellknown.js';
import { loadConfig } from '../../src/config.js';

let nodeKeys: { publicKey: string; privateKey: string };

beforeAll(async () => {
  nodeKeys = await generateKeyPair();
});

describe('the ML-DSA-65 key is derived from the node key', () => {
  it('the same node key gives the same key; another node key gives another', async () => {
    const a = deriveNodeMlDsaKey(nodeKeys.privateKey);
    // A fresh copy of the same seed string, so the per-process cache does not answer for it.
    const again = deriveNodeMlDsaKey(Buffer.from(nodeKeys.privateKey, 'base64').toString('base64').replace(/=*$/, '') + '=');
    expect(again.publicKey).toBe(a.publicKey);
    const other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    expect(other.publicKey).not.toBe(a.publicKey);
    expect(a.alg).toBe(ML_DSA_65);
    expect(Buffer.from(a.publicKey, 'base64')).toHaveLength(1952);
  });

  it('is the FIPS 204 key of the HKDF-derived seed (the same key WebCrypto raw-seed gives)', async () => {
    const seed = Buffer.from(hkdfSync('sha512', Buffer.from(nodeKeys.privateKey, 'base64'), 'aimeat-node-mldsa65-v1', 'aimeat node ML-DSA-65 key', 32));
    const wc = await crypto.subtle.importKey('raw-seed' as never, seed, { name: 'ML-DSA-65' } as never, true, ['sign']);
    const { KeyObject } = await import('node:crypto');
    const pub = createPublicKey(KeyObject.from(wc)).export({ format: 'jwk' }) as { pub: string };
    expect(deriveNodeMlDsaKey(nodeKeys.privateKey).publicJwk.pub).toBe(pub.pub);
  });

  it('refuses a value that is not a 32-byte seed', () => {
    expect(() => deriveNodeMlDsaKey(Buffer.alloc(64, 1).toString('base64'))).toThrow(/32-byte/);
  });
});

describe('sign and verify', () => {
  it('verifies under its own key only; a changed message or signature fails without a throw', async () => {
    const key = deriveNodeMlDsaKey(nodeKeys.privateKey);
    const sig = mlDsaSign(key, 'the statement');
    expect(Buffer.from(sig, 'base64')).toHaveLength(3309);
    expect(mlDsaVerify(key.publicKey, 'the statement', sig)).toBe(true);
    expect(mlDsaVerify(key.publicKey, 'the statement!', sig)).toBe(false);
    const bent = Buffer.from(sig, 'base64'); bent[100] ^= 1;
    expect(mlDsaVerify(key.publicKey, 'the statement', bent.toString('base64'))).toBe(false);
    const other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    expect(mlDsaVerify(other.publicKey, 'the statement', sig)).toBe(false);
    expect(mlDsaVerify('AAAA', 'the statement', sig)).toBe(false);
    expect(mlDsaVerify(key.publicKey, 'the statement', 'not base64 at all!')).toBe(false);
  });

  it('names what is wrong with a public key', () => {
    expect(mlDsaPublicKeyProblem(deriveNodeMlDsaKey(nodeKeys.privateKey).publicKey)).toBeNull();
    expect(mlDsaPublicKeyProblem(nodeKeys.publicKey)).toMatch(/1952 bytes/);
    expect(mlDsaPublicKeyProblem(42)).toMatch(/base64/);
  });
});

describe('where the key is published', () => {
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    const config = loadConfig().config;
    const storage = { getNodeKey: async () => nodeKeys } as never;
    const app = express();
    app.use(wellknownRouter(config, storage));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
  });

  it('/.well-known/aimeat lists both keys, each naming its algorithm, and keeps public_key', async () => {
    const body = await (await fetch(`${base}/.well-known/aimeat`)).json() as { data: Record<string, unknown> };
    const pq = deriveNodeMlDsaKey(nodeKeys.privateKey);
    expect(body.data.public_key).toBe(nodeKeys.publicKey);
    expect(body.data.public_keys).toEqual([
      { alg: 'Ed25519', public_key: nodeKeys.publicKey },
      { alg: 'ML-DSA-65', public_key: pq.publicKey, kid: pq.kid },
    ]);
  });

  it('both DID documents list the ML-DSA-65 key as #key-pq-1 with the Ed25519 key\'s relationships', () => {
    const pq = deriveNodeMlDsaKey(nodeKeys.privateKey);
    const did = 'did:web:example.org';
    const doc = createDidDocumentService(did, { kty: 'OKP', crv: 'Ed25519', x: 'x' }, pq.publicJwk).getDocument();
    expect(doc.verificationMethod.map((m) => m.id)).toEqual([`${did}#key-1`, `${did}#key-pq-1`]);
    expect(doc.verificationMethod[1].publicKeyJwk).toEqual({ kty: 'AKP', alg: 'ML-DSA-65', pub: pq.publicJwk.pub });
    expect(doc.assertionMethod).toEqual([`${did}#key-1`, `${did}#key-pq-1`]);
    // Without the key, the document is what it was.
    expect(createDidDocumentService(did, { kty: 'OKP', crv: 'Ed25519', x: 'x' }).getDocument().verificationMethod).toHaveLength(1);

    const ds = dataspaceDidDocument({ baseUrl: 'https://example.org', dataspaceParticipantId: '' } as never, { kty: 'OKP', crv: 'Ed25519', x: 'x' }, undefined, pq.publicJwk) as {
      id: string; verificationMethod: Array<{ id: string; publicKeyJwk: Record<string, string> }>; capabilityInvocation: string[];
    };
    expect(ds.verificationMethod.map((m) => m.id)).toEqual([`${ds.id}#key-1`, `${ds.id}#key-pq-1`]);
    expect(ds.verificationMethod[1].publicKeyJwk).toEqual(pq.publicJwk);
    expect(ds.capabilityInvocation).toEqual([`${ds.id}#key-1`, `${ds.id}#key-pq-1`]);
  });
});
