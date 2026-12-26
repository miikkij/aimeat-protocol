/**
 * @file test/unit/extension-secret-https.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A vault secret goes to its bound host over https only (services/extension/internal/ctx.ts
 *   refuseSecretOverClearText; F-22d920a3ae). The host binding compared only the host, so a script
 *   sent the person's credential to its bound host over plain http. A secret bound to a host and sent
 *   there over http is refused and leaves the request unsent; the same call over https goes out with
 *   the value; a loopback host of this machine still takes http (a local service, the test receivers);
 *   a call with no secret over http goes out as before; a refused first use binds nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-secret-https.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-22d920a3ae).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { SecretRecord } from '../../src/storage/types/secrets.js';

const sent: Array<{ url: string; auth: string | null }> = [];
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  return {
    ...actual,
    validateOutboundUrl: vi.fn(async () => ({ valid: true })),
    safeFetch: vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
    }),
  };
});

const { buildExtensionCtx } = await import('../../src/services/extension/internal/ctx.js');
const { encrypt } = await import('../../src/services/encryption.js');

const KEY_HEX = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const config = {
  nodeId: 'node-1', encryptionKey: KEY_HEX, totpSecretEncryptionKey: null,
  extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000, extensionMaxApiCalls: 10,
} as unknown as AimeatConfig;
const OWNER = 'ada@node-1';

const rows = new Map<string, SecretRecord>();
const storage = {
  getSecret: async (owner: string, name: string) => rows.get(`${owner}/${name}`) ?? null,
  bindSecretHost: async (owner: string, name: string, host: string) => {
    const r = rows.get(`${owner}/${name}`);
    if (r && !r.hosts.length) r.hosts = [host];
    return r?.hosts ?? [];
  },
  noteSecretUse: async () => undefined,
  getMemory: async () => null,
} as unknown as Storage;

function secret(name: string, hosts: string[]): void {
  const now = new Date().toISOString();
  rows.set(`${OWNER}/${name}`, {
    ownerGaii: OWNER, name, ciphertext: encrypt('vault-value-1', Buffer.from(KEY_HEX, 'hex')),
    setAt: now, updatedAt: now, usedBy: {}, hosts,
  } as SecretRecord);
}

beforeEach(() => { rows.clear(); sent.length = 0; });

const ctx = () => buildExtensionCtx({
  capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
  config, storage, extMemoryOwner: 'ext:probe',
  caller: { gaii: OWNER, owner: 'ada', roles: ['owner'] }, extConfig: {}, logPrefix: '[ext:probe]',
  extension: { name: 'probe', owner: 'ada' },
});
const withSecret = { headers: { Authorization: 'Bearer {{secret:TOKEN}}' } };

describe('ctx.fetch sends a vault secret only over https', () => {
  it('a secret bound to a host is not sent there over plain http', async () => {
    secret('TOKEN', ['api.example']);
    const failure = await ctx().fetch('http://api.example/x', withSecret).then(() => null, (err: Error) => err);
    expect(failure?.message ?? 'ctx.fetch sent it').toMatch(/^SECRET_HTTPS:/);
    expect(sent).toEqual([]);
  });

  it('a refused first use over http binds the secret to nothing', async () => {
    secret('TOKEN', []);
    await ctx().fetch('http://first.example/x', withSecret).catch(() => undefined);
    expect(sent).toEqual([]);
    expect(rows.get(`${OWNER}/TOKEN`)!.hosts).toEqual([]);
  });

  it('the same call over https goes out with the value (the designed use)', async () => {
    secret('TOKEN', ['api.example']);
    const res = await ctx().fetch('https://api.example/x', withSecret);
    expect(res.status).toBe(200);
    expect(sent).toEqual([{ url: 'https://api.example/x', auth: 'Bearer vault-value-1' }]);
  });

  it('a loopback host of this machine still takes http', async () => {
    secret('TOKEN', ['127.0.0.1:9911']);
    expect((await ctx().fetch('http://127.0.0.1:9911/x', withSecret)).status).toBe(200);
    secret('TOKEN', ['localhost:9911']);
    expect((await ctx().fetch('http://localhost:9911/x', withSecret)).status).toBe(200);
    expect(sent.map(s => s.auth)).toEqual(['Bearer vault-value-1', 'Bearer vault-value-1']);
  });

  it('a call with no secret goes out over http as before', async () => {
    expect((await ctx().fetch('http://api.example/open', {})).status).toBe(200);
    expect(sent).toEqual([{ url: 'http://api.example/open', auth: null }]);
  });
});
