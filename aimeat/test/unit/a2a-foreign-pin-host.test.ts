/**
 * @file test/unit/a2a-foreign-pin-host.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which JWKS host counts as the node a foreign agent's name gives (identifyForeignCaller,
 *   services/a2a/foreign.ts). Security review portion 21, F-e0d3772bc1: any subdomain of a DNS node
 *   name counted as that node, so a party serving a JWKS on `tenant.example.org` pinned the agent name
 *   `bot#alice@example.org` by the name alone and locked out the agent whose key is published on
 *   `example.org` itself (A2A_KEY_CHANGED). Only the exact host is the node now; a subdomain's pin
 *   names its host, as any other host's does.
 *
 *   Real SQLite storage in memory; the JWKS fetch (safeFetch) is stubbed per host.
 * @usage cd aimeat && pnpm exec vitest run test/unit/a2a-foreign-pin-host.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 21).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';

type KeyLike = Parameters<CompactSign['sign']>[0];
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE_ID = `a2a-pin-${randomUUID().slice(0, 8)}`;

/** host -> the JWKS that host serves. */
const served = new Map<string, unknown>();

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  return {
    ...real,
    safeFetch: async (url: string) => {
      const body = served.get(new URL(url).hostname);
      return body ? new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response('not found', { status: 404 });
    },
  };
});

const { identifyForeignCaller, FOREIGN_HEADERS } = await import('../../src/services/a2a/foreign.js');

type TestStorage = Storage & { close(): void | Promise<void> };

interface Caller { headers(): Promise<Record<string, string>> }

/** A foreign agent named `gaii` whose key is published at https://<jwksHost>/jwks.json. */
async function makeCaller(gaii: string, jwksHost: string): Promise<Caller> {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const x = (await exportJWK(publicKey)).x as string;
  const kid = `k-${randomBytes(4).toString('hex')}`;
  served.set(jwksHost, { keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid, use: 'sig', alg: 'EdDSA' }] });
  const card = {
    spec: 'aimeat.agent-card/v1', gaii, name: 'bot', owner: 'alice', node: gaii.slice(gaii.lastIndexOf('@') + 1),
    displayName: 'bot of alice', description: 'An agent on another node.',
    runtime: { platform: 'test-harness' }, runMode: 'resident', skills: ['summarize'], modalities: ['text'], requestedScopes: [],
    publicKey: { kty: 'OKP', crv: 'Ed25519', x, kid },
    jwksUri: `https://${jwksHost}/jwks.json`, cardUri: `https://${jwksHost}/card`, issuedAt: new Date().toISOString(),
  };
  const sign = (payload: unknown, key: KeyLike) => new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'EdDSA', kid }).sign(key);
  const cardJws = await sign(card, privateKey);
  return {
    async headers() {
      const now = Math.floor(Date.now() / 1000);
      const assertion = await sign({ sub: gaii, aud: NODE_ID, iat: now, exp: now + 120, jti: randomBytes(8).toString('hex') }, privateKey);
      return { [FOREIGN_HEADERS.card]: cardJws, [FOREIGN_HEADERS.assertion]: assertion };
    },
  };
}

describe('the JWKS host that counts as the node a foreign agent names', () => {
  let storage: TestStorage;
  let config: AimeatConfig;

  beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    config = { ...loadConfig().config, nodeId: NODE_ID } as AimeatConfig;
  }, 60_000);

  afterAll(async () => { await storage.close(); });

  it('a card served from a subdomain does not take the name from the agent published on the node itself', async () => {
    const gaii = 'bot#alice@example.org';
    const tenant = await makeCaller(gaii, 'tenant.example.org');
    const first = await identifyForeignCaller(config, storage, await tenant.headers());
    // The subdomain's card still gets in, under a pin that names its host.
    expect(first.ok).toBe(true);

    const genuine = await makeCaller(gaii, 'example.org');
    const second = await identifyForeignCaller(config, storage, await genuine.headers());
    expect(second.ok ? 'ok' : second.code).toBe('ok');
    if (second.ok) expect(second.peer.hostIsNode).toBe(true);
    if (first.ok) expect(first.peer.hostIsNode).toBe(false);
    // Read back: each holds its own pin, and the tenant's next call still passes its own comparison.
    const again = await identifyForeignCaller(config, storage, await tenant.headers());
    expect(again.ok && again.firstSight).toBe(false);
    expect(again.ok).toBe(true);
  });

  it('the agent published on the node itself keeps its pin, and a new key there is still a changed key', async () => {
    const gaii = 'scribe#bob@example.net';
    const own = await makeCaller(gaii, 'example.net');
    const first = await identifyForeignCaller(config, storage, await own.headers());
    expect(first.ok && first.firstSight).toBe(true);
    const later = await identifyForeignCaller(config, storage, await own.headers());
    expect(later.ok && !later.firstSight).toBe(true);
    const rekeyed = await makeCaller(gaii, 'example.net');
    const changed = await identifyForeignCaller(config, storage, await rekeyed.headers());
    expect(changed.ok ? 'ok' : changed.code).toBe('A2A_KEY_CHANGED');
  });
});
