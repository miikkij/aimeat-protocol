/**
 * @file test/unit/ucp-platform-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a UCP platform nobody knows can do with its signature and its profile document
 *   (services/ucp/http-signatures.ts, services/ucp/platform-profile.ts).
 *
 *   A P-256 signature (r, s) has a second valid form (r, n - s) that anybody can compute without
 *   the key. A state-changing request is taken once, so the two forms are spent as one signature
 *   (F-fa68a9fcd9). A profile document is named by the
 *   caller, so the cache keeps only the fields the node reads, of a bounded length, for a bounded
 *   number of profiles (F-0ca0a9f5fc).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ucp-platform-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-fa68a9fcd9, F-0ca0a9f5fc).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../src/config.js';

const net = vi.hoisted(() => ({ profiles: {} as Record<string, unknown>, fetched: [] as string[] }));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  safeFetch: async (url: string) => {
    net.fetched.push(url);
    const doc = net.profiles[url];
    return doc === undefined ? new Response('no', { status: 404 }) : new Response(JSON.stringify(doc), { status: 200 });
  },
}));

const { acceptCredential } = await import('../../src/auth/credential-strategies.js');
const { signMessage } = await import('../../src/services/ucp/http-signatures.js');
const { platformProfile, resetPlatformProfileCache } = await import('../../src/services/ucp/platform-profile.js');

const PROFILE = 'https://platform.example/ucp.json';
const config = { nodeId: 'node-a.example', baseUrl: 'https://node-a.example', commerceEnabled: true } as unknown as AimeatConfig;
const admit = acceptCredential('ucp-platform', { config });
/** The order of the P-256 group. */
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function platform(type: 'ec' | 'ed25519'): { kid: string; privateKey: KeyObject; jwk: Record<string, unknown> } {
  const pair = type === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('ed25519');
  return { kid: 'plat-1', privateKey: pair.privateKey, jwk: { ...pair.publicKey.export({ format: 'jwk' }), kid: 'plat-1' } };
}

const BODY = JSON.stringify({ line_items: [{ item: { id: 'offer:x/y' } }] });
function request(signature: Record<string, string>): Request {
  const headers: Record<string, string> = {
    host: 'node-a.example', 'content-type': 'application/json', 'ucp-agent': `profile="${PROFILE}"`,
    ...Object.fromEntries(Object.entries(signature).map(([k, v]) => [k.toLowerCase(), v])),
  };
  return {
    method: 'POST', protocol: 'https', originalUrl: '/ucp/2026-08-25/checkout-sessions', headers, rawBody: Buffer.from(BODY), body: JSON.parse(BODY),
    header: (n: string) => headers[n.toLowerCase()], get: (n: string) => headers[n.toLowerCase()],
  } as unknown as Request;
}
const signedBy = (p: { kid: string; privateKey: KeyObject }, created: number): Record<string, string> => signMessage({
  method: 'POST', url: 'https://node-a.example/ucp/2026-08-25/checkout-sessions',
  headers: { 'content-type': 'application/json', 'ucp-agent': `profile="${PROFILE}"` },
}, BODY, p, created);
const nowS = (): number => Math.floor(Date.now() / 1000);

/** The same signature with s replaced by n - s: valid for the same message and key. */
function otherForm(signature: string): string {
  const raw = Buffer.from(/=:([^:]+):/.exec(signature)![1]!, 'base64');
  const s = BigInt(`0x${raw.subarray(32).toString('hex')}`);
  const flipped = Buffer.concat([raw.subarray(0, 32), Buffer.from((N - s).toString(16).padStart(64, '0'), 'hex')]);
  return `sig1=:${flipped.toString('base64')}:`;
}

beforeEach(() => { net.profiles = {}; net.fetched.length = 0; resetPlatformProfileCache(); });
afterEach(() => { vi.useRealTimers(); });

/** What the route's middleware answered: null when it admitted the request, else the refusal. */
async function take(req: Request): Promise<{ status: number; code: string } | null> {
  let answer: { status: number; code: string } | null = null;
  const res = { status: (status: number) => ({ json: (b: { code: string }) => { answer = { status, code: b.code }; } }) } as unknown as Response;
  let admitted = false;
  await admit(req, res, () => { admitted = true; });
  expect(admitted).toBe(answer === null);
  return answer;
}

describe('a signed request that changes something is taken once', () => {
  it('the second form of the same P-256 signature is the same request', async () => {
    const p = platform('ec');
    net.profiles[PROFILE] = { keys: [p.jwk] };
    const h = signedBy(p, nowS());
    expect(await take(request(h))).toBeNull();
    expect(await take(request({ ...h, Signature: otherForm(h.Signature!) }))).toEqual({ status: 401, code: 'signature_replayed' });
  });

  it('use kept: two buyers of one item in the same second are two requests of the platform', async () => {
    const p = platform('ec');
    net.profiles[PROFILE] = { keys: [p.jwk] };
    const at = nowS();
    expect(await take(request(signedBy(p, at)))).toBeNull();
    expect(await take(request(signedBy(p, at)))).toBeNull();
  });

  it('use kept: a new signature by the same platform is taken, with both key types', async () => {
    for (const type of ['ec', 'ed25519'] as const) {
      resetPlatformProfileCache();
      const p = platform(type);
      net.profiles[PROFILE] = { keys: [p.jwk] };
      expect(await take(request(signedBy(p, nowS() - 1)))).toBeNull();
      expect(await take(request(signedBy(p, nowS() - 2)))).toBeNull();
    }
  });
});

describe('the platform profile cache', () => {
  it('keeps of a profile only the fields the node reads, and none longer than a key can be', async () => {
    const p = platform('ec');
    net.profiles[PROFILE] = {
      ucp: { version: 'v'.repeat(5_000), capabilities: {} },
      keys: [{ ...p.jwk, note: 'n'.repeat(50_000) }, { ...p.jwk, kid: 'k'.repeat(50_000) }],
    };
    const profile = await platformProfile(PROFILE);
    expect(JSON.stringify(profile).length).toBeLessThan(1_000);
    expect(profile!.keys).toEqual([{ kid: 'plat-1', kty: p.jwk.kty, crv: p.jwk.crv, x: p.jwk.x, y: p.jwk.y }]);
  });

  it('a stranger naming many profiles does not make the node fetch a known one again', async () => {
    net.profiles[PROFILE] = { keys: [] };
    for (let i = 0; i < 500; i++) await platformProfile(`https://stranger-${i}.example/p`);
    await platformProfile(PROFILE);
    await platformProfile('https://stranger-500.example/p');
    await platformProfile(PROFILE);
    expect(net.fetched.filter((u) => u === PROFILE)).toHaveLength(1);
  });

  it('use kept: the webhook address and the version of an ordinary profile are read', async () => {
    net.profiles[PROFILE] = { ucp: { version: '2026-08-25', capabilities: { 'dev.ucp.shopping.order': [{ config: { webhook_url: 'https://platform.example/hooks' } }] } }, keys: [] };
    expect(await platformProfile(PROFILE)).toMatchObject({ version: '2026-08-25', webhookUrl: 'https://platform.example/hooks' });
  });
});
