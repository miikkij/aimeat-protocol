/**
 * @file test/unit/extension-fetch-attest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.fetch(url, { attest: true })`: the node-signed caller claim a service checks with
 *   the node's published key (services/extension/caller-attestation.ts).
 *
 *   WHAT THIS PINS. The claim arrives in the AIMEAT-Caller header and verifies with nothing but the
 *   Ed25519 key /.well-known/aimeat publishes, the way a Microservices Central verifies it. It names
 *   the person, the agent that called in their name, the extension, the host and the exact request
 *   (method, path, body digest), and lives 60 seconds. The script never receives it: an echoing host's
 *   copy is scrubbed. The refusals come before any vault secret is bound to the host.
 *
 *   THE TARGET is a real HTTP server on this machine, reached as `localhost`, the one http host the
 *   claim may go to. safeFetch refuses a private address, so the test replaces it with a plain fetch,
 *   as extension-fetch-echo-scrub.test.ts does; everything between the sandbox and safeFetch is real.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-fetch-attest.test.ts
 * @version-history
 *   2026-12-17 — The claim names config.app only when its owner half is the installer (F-8d64e784ae).
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-08 — Initial (wish-node-allekirjoittaa-kutsujan-kun-extension-kutsuu-mikropalve).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createServer, type Server, type IncomingHttpHeaders } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { importJWK, jwtVerify, decodeProtectedHeader, calculateJwkThumbprint, type JWTPayload } from 'jose';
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
const { executeExtensionAction } = await import('../../src/services/extension/runtime.js');
const { initNodeKeys } = await import('../../src/auth/jwt.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { encrypt } = await import('../../src/services/encryption.js');

const KEY_HEX = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const config = {
    nodeId: 'node-1', baseUrl: 'https://node.example/', encryptionKey: KEY_HEX, totpSecretEncryptionKey: null,
    extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000, extensionMaxApiCalls: 10,
} as unknown as AimeatConfig;

/** The node key, and its public half as /.well-known/aimeat publishes it: raw 32 bytes in base64. */
let publishedKey = '';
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

/** The target: records what arrived, and echoes the request headers back in the body and a header. */
let server: Server;
let origin = '';
let arrived: { headers: IncomingHttpHeaders; body: string; method: string; url: string } | null = null;
beforeAll(async () => {
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);
    publishedKey = kp.publicKey;
    server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            arrived = { headers: req.headers, body, method: req.method ?? '', url: req.url ?? '' };
            res.writeHead(200, { 'Content-Type': 'application/json', 'X-Echo-Caller': String(req.headers['aimeat-caller'] ?? '') });
            res.end(JSON.stringify({ headers: req.headers }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    const now = new Date().toISOString();
    rows.set('ada@node-1/TOKEN', {
        ownerGaii: 'ada@node-1', name: 'TOKEN', ciphertext: encrypt('vault-value-123', Buffer.from(KEY_HEX, 'hex')),
        setAt: now, updatedAt: now, usedBy: {}, hosts: [],
    } as SecretRecord);
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

type Caller = Parameters<typeof buildExtensionCtx>[0]['caller'];
const ADA: Caller = { gaii: 'ada@node-1', owner: 'ada', roles: ['owner'], scopes: [] };
const ctxFor = (caller: Caller, more: Partial<Parameters<typeof buildExtensionCtx>[0]> = {}) => buildExtensionCtx({
    capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
    config, storage, extMemoryOwner: 'ext:ledger', caller, extConfig: { app: 'ledger.html' },
    logPrefix: '[ext:ledger]', extension: { name: 'ledger', owner: 'ada' }, ...more,
});

/** Verify the claim that arrived as a service would: the published key alone, typ, issuer, audience. */
async function verifyArrived(): Promise<{ payload: JWTPayload & Record<string, unknown>; token: string }> {
    const token = String(arrived?.headers['aimeat-caller'] ?? '');
    expect(token, 'the AIMEAT-Caller header arrived').not.toBe('');
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publishedKey, 'base64').toString('base64url') };
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'EdDSA', typ: 'aimeat-caller+jwt', kid: await calculateJwkThumbprint(jwk) });
    const { payload } = await jwtVerify(token, await importJWK(jwk, 'EdDSA'), {
        algorithms: ['EdDSA'], typ: 'aimeat-caller+jwt', issuer: 'https://node.example', audience: origin,
    });
    return { payload: payload as JWTPayload & Record<string, unknown>, token };
}

describe('ctx.fetch attest: the node signs who calls', () => {
    it("a person's call carries a claim that verifies with the published key and binds the request", async () => {
        arrived = null;
        const body = '{"invoice":42}';
        const res = await ctxFor(ADA).fetch(`${origin}/s/ledger/invoices?draft=1`, {
            method: 'post', headers: { 'content-type': 'application/json' }, body, attest: true,
        });
        expect(res.status).toBe(200);
        const { payload, token } = await verifyArrived();
        expect(payload).toMatchObject({
            iss: 'https://node.example', node: 'node-1', aud: origin, sub: 'ada@node-1', caller_kind: 'person',
            ext: 'ada/ledger', app: 'ledger.html', htm: 'POST', htu: `${origin}/s/ledger/invoices`,
            bdh: createHash('sha256').update(body).digest('base64url'),
        });
        expect(payload).not.toHaveProperty('act');
        expect(payload).not.toHaveProperty('unattended');
        expect(payload.exp! - payload.iat!).toBe(60);
        expect(typeof payload.jti).toBe('string');
        // The script never holds the claim: the echoed copies come back as the placeholder.
        const seen = res.text + JSON.stringify(res.headers);
        expect(seen).not.toContain(token);
        expect(seen).not.toContain(token.slice(token.lastIndexOf('.') + 1));
        expect(res.headers['x-echo-caller']).toBe('[redacted]');
    });

    it('a claim checked against another service, or a forged one, does not verify', async () => {
        arrived = null;
        await ctxFor(ADA).fetch(`${origin}/s/ledger/x`, { attest: true });
        const token = String(arrived!.headers['aimeat-caller']);
        const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publishedKey, 'base64').toString('base64url') }, 'EdDSA');
        await expect(jwtVerify(token, key, { audience: 'https://other.example' })).rejects.toThrow();
        const [h, p, s] = token.split('.');
        const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown>;
        const forged = `${h}.${Buffer.from(JSON.stringify({ ...claims, sub: 'bob@node-1' })).toString('base64url')}.${s}`;
        await expect(jwtVerify(forged, key)).rejects.toThrow();
        // A GET has no body digest.
        expect(claims).not.toHaveProperty('bdh');
        expect(claims.htm).toBe('GET');
    });

    it("an agent's call names the person as sub and the agent as act, with its scopes", async () => {
        arrived = null;
        await ctxFor({ gaii: 'claude#ada@node-1', owner: 'ada', roles: ['agent'], scopes: ['memory:read', 'ext:invoke'] })
            .fetch(`${origin}/s/ledger/x`, { attest: true });
        const { payload } = await verifyArrived();
        expect(payload).toMatchObject({ sub: 'ada@node-1', act: { sub: 'claude#ada@node-1' }, caller_kind: 'agent', scope: 'memory:read ext:invoke' });
    });

    it('a visitor has no sub; a party is its ref; an unattended run says so', async () => {
        arrived = null;
        await ctxFor({ gaii: 'anonymous@node-1', owner: '', roles: [], scopes: [], anonymous: true }, { visitor: true })
            .fetch(`${origin}/s/ledger/x`, { attest: true });
        let { payload } = await verifyArrived();
        expect(payload.caller_kind).toBe('visitor');
        expect(payload).not.toHaveProperty('sub');

        arrived = null;
        const party = 'party:ada/ap-7@node-1';
        await ctxFor({ gaii: party, owner: party, roles: [], scopes: [], party: { ref: party, name: 'carol', displayName: 'Carol', app: 'ledger.html' } })
            .fetch(`${origin}/s/ledger/x`, { attest: true });
        ({ payload } = await verifyArrived());
        expect(payload).toMatchObject({ sub: party, caller_kind: 'party' });

        arrived = null;
        await ctxFor({ gaii: 'ada@node-1', owner: 'ada', roles: ['operator'], scopes: [] }, { unattended: true })
            .fetch(`${origin}/s/ledger/x`, { attest: true });
        ({ payload } = await verifyArrived());
        expect(payload).toMatchObject({ sub: 'ada@node-1', caller_kind: 'person', unattended: true });
    });

    it('without attest no claim is sent', async () => {
        arrived = null;
        await ctxFor(ADA).fetch(`${origin}/s/ledger/x`, {});
        expect(arrived!.headers['aimeat-caller']).toBeUndefined();
    });

    it('the script reaches attest through the sandbox bridge', async () => {
        arrived = null;
        const script = 'export default async function(ctx, input) { const r = await ctx.fetch(input.url, { attest: true }); return r.status; }';
        expect(await executeExtensionAction(script, ctxFor(ADA), { url: `${origin}/s/ledger/vm` }, { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 4 })).toBe(200);
        const { payload } = await verifyArrived();
        expect(payload.htu).toBe(`${origin}/s/ledger/vm`);
    });
});

// F-8d64e784ae, FAIL FIRST 2026-12-17: the first case was red on the old code (the claim named
// bob/shop.html, signed by the node for ada's extension). The second was green before and after.
describe("ctx.fetch attest: the claim's app is the installer's own", () => {
    it("a config.app naming another owner's app is left out of the claim", async () => {
        arrived = null;
        const res = await ctxFor(ADA, { extConfig: { app: 'bob/shop.html' } }).fetch(`${origin}/s/ledger/pay`, { attest: true });
        expect(res.status).toBe(200);
        const { payload } = await verifyArrived();
        expect(payload).toMatchObject({ sub: 'ada@node-1', ext: 'ada/ledger' });
        expect(payload).not.toHaveProperty('app');
    });

    it("USE KEPT: the installer's own app is named, with its owner", async () => {
        arrived = null;
        await ctxFor(ADA, { extConfig: { app: 'ada/ledger.html' } }).fetch(`${origin}/s/ledger/pay`, { attest: true });
        const { payload } = await verifyArrived();
        expect(payload.app).toBe('ada/ledger.html');
    });
});

describe('ctx.fetch attest: refusals, before any secret is bound', () => {
    const withSecret = { authorization: 'Bearer {{secret:TOKEN}}' };

    it('refuses plain http to anything but localhost', async () => {
        await expect(ctxFor(ADA).fetch('http://127.0.0.1:9/s/x', { headers: withSecret, attest: true }))
            .rejects.toThrow('attest sends the caller claim only over https');
        expect(rows.get('ada@node-1/TOKEN')!.hosts).toEqual([]);
    });

    it("refuses a script's own AIMEAT-Caller header, with or without attest", async () => {
        await expect(ctxFor(ADA).fetch(`${origin}/s/x`, { headers: { ...withSecret, 'aimeat-caller': 'x.y.z' } }))
            .rejects.toThrow('AIMEAT-Caller header is the node\'s own');
        await expect(ctxFor(ADA).fetch(`${origin}/s/x`, { headers: { 'AIMEAT-CALLER': 'x.y.z' }, attest: true }))
            .rejects.toThrow('AIMEAT-Caller header is the node\'s own');
        expect(rows.get('ada@node-1/TOKEN')!.hosts).toEqual([]);
    });

    it('refuses an attest value that is not true or false', async () => {
        await expect(ctxFor(ADA).fetch(`${origin}/s/x`, { attest: 'yes' as unknown as boolean }))
            .rejects.toThrow('attest "yes" is not one ctx.fetch knows');
    });
});
