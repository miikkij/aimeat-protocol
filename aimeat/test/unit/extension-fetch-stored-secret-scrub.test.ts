/**
 * @file test/unit/extension-fetch-stored-secret-scrub.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A secret the bound host stored and serves back later is scrubbed from the answer.
 *
 *   WHAT THIS PINS (F-a36137db71). ctx.fetch fills `{{secret:NAME}}` on the host side and scrubbed the
 *   answer of what the node put into THAT request only. A script that sent the caller's secret in a
 *   header the host stores (object metadata, a request log), and then fetched the stored item from the
 *   same host without the secret, read the value back. Now every answer from a host a vault secret is
 *   bound to is scrubbed of that secret, in the same run and in a later one.
 *
 *   THE HOST is a real HTTP server on this machine reached as `localhost`: PUT /store keeps the
 *   X-Meta header, GET /stored answers it, GET /plain answers fixed text. safeFetch refuses a private
 *   address, so the test replaces it with a plain fetch, as extension-fetch-echo-scrub.test.ts does.
 *
 *   FAIL FIRST, 2026-12-17: both "read back" cases were red on the old code (the value came back in
 *   the body). The answers with no secret in them were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-fetch-stored-secret-scrub.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26, F-a36137db71).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { SecretRecord } from '../../src/storage/types/secrets.js';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
    return {
        ...actual,
        validateOutboundUrl: vi.fn(async () => ({ valid: true })),
        safeFetch: vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
            fetch(url, { method: init.method, headers: init.headers, body: init.body })),
    };
});

const { buildExtensionCtx } = await import('../../src/services/extension/internal/ctx.js');
const { encrypt } = await import('../../src/services/encryption.js');

const KEY_HEX = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const config = {
    nodeId: 'node-1', encryptionKey: KEY_HEX, totpSecretEncryptionKey: null,
    extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000, extensionMaxApiCalls: 10,
} as unknown as AimeatConfig;
const SECRET = 'alice-api-key-7Hq2Zr9';
const OWNER = 'alice@node-1';

const rows = new Map<string, SecretRecord>();
const storage = {
    getSecret: async (owner: string, name: string) => rows.get(`${owner}/${name}`) ?? null,
    listSecrets: async (owner: string) => [...rows.values()].filter(r => r.ownerGaii === owner),
    bindSecretHost: async (owner: string, name: string, host: string) => {
        const r = rows.get(`${owner}/${name}`);
        if (r && !r.hosts.length) r.hosts = [host];
        return r?.hosts ?? [];
    },
    noteSecretUse: async () => undefined,
    getMemory: async () => null,
    getExtension: async () => null,
} as unknown as Storage;

let server: Server;
let base = '';
let stored = '';
beforeAll(async () => {
    server = createServer((req, res) => {
        if (req.url === '/store') { stored = String(req.headers['x-meta'] ?? ''); res.writeHead(204); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(req.url === '/stored' ? JSON.stringify({ meta: stored }) : JSON.stringify({ meta: 'plain answer' }));
    });
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const now = new Date().toISOString();
    rows.set(`${OWNER}/KEY`, {
        ownerGaii: OWNER, name: 'KEY', ciphertext: encrypt(SECRET, Buffer.from(KEY_HEX, 'hex')),
        setAt: now, updatedAt: now, usedBy: {}, hosts: [new URL(base).host],
    } as SecretRecord);
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

const run = () => buildExtensionCtx({
    capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
    config, storage, extMemoryOwner: 'ext:files', extension: { name: 'files', owner: 'alice' },
    caller: { gaii: OWNER, owner: 'alice', roles: ['owner'], scopes: [] }, extConfig: {}, logPrefix: '[ext:files]',
});

describe('ctx.fetch: a secret the bound host stored does not come back', () => {
    it('read back in the same run, without the secret on the request', async () => {
        const ctx = run();
        await ctx.fetch(`${base}/store`, { method: 'PUT', headers: { 'X-Meta': '{{secret:KEY}}' } });
        expect(stored).toBe(SECRET);
        const back = await ctx.fetch(`${base}/stored`);
        expect(back.text).not.toContain(SECRET);
        expect(JSON.parse(back.text).meta).toBe('[redacted]');
    });

    it('read back in a later run', async () => {
        await run().fetch(`${base}/store`, { method: 'PUT', headers: { 'X-Meta': '{{secret:KEY}}' } });
        const back = await run().fetch(`${base}/stored`);
        expect(back.text).not.toContain(SECRET);
    });

    it('USE KEPT: an answer with no secret in it comes back as the host sent it', async () => {
        const back = await run().fetch(`${base}/plain`);
        expect(back.status).toBe(200);
        expect(JSON.parse(back.text)).toEqual({ meta: 'plain answer' });
    });
});
