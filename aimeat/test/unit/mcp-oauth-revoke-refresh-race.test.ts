/**
 * @file test/unit/mcp-oauth-revoke-refresh-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover proof for commit 35ee65d96: a refresh token revoke that reads the row
 *   before a concurrent refresh rotates it ends the grant (oauth-token-revoke.ts: "Ended also when a
 *   refresh rotated the row away between the read and the delete, so the rotated row of the same grant
 *   goes too"). The refresh writes its new row after endMcpGrant deleted the grant's rows, and
 *   keepRefreshRow does not ask whether the grant was ended, so the new row stands and renews; once the
 *   grant's revocation row expires, the chain mints access tokens the MCP endpoint takes again.
 *   The interleaving is forced on the real OAuth routes by holding two storage calls.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-oauth-revoke-refresh-race.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — The contract after the fix: the racing refresh is refused (invalid_grant), its
 *     row is read back as gone, and nothing of the grant renews after the revocation row expires.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run on 35ee65d96).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { mcpRouter } from '../../src/mcp/index.js';

const NODE_ID = 'aimeat-mcp-revoke-race-test';
const BASE_URL = 'https://node.test';
const MCP_RESOURCE = `${BASE_URL}/v1/mcp`;
const OWNER = 'alice';
const GAII = `claude#${OWNER}@${NODE_ID}`;

interface Gate { reached: Promise<void>; release: () => void; wait: () => Promise<void> }
function gate(): Gate {
    let reach!: () => void; let release!: () => void;
    const reached = new Promise<void>(r => { reach = r; });
    const released = new Promise<void>(r => { release = r; });
    return { reached, release, wait: async () => { reach(); await released; } };
}
let holdDelete: Gate | null = null;
let holdCreate: Gate | null = null;
/** The token hash of the last refresh row a route wrote, so a test reads that row back. */
let lastCreatedHash = '';

let real: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let agentPrivateKey = '';
let clientId = '';
let clientSecret = '';

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
}
async function mcpStatus(token: string): Promise<number> {
    const res = await fetch(`${base}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'race-test', version: '1' } } }),
    });
    await res.text();
    return res.status;
}
async function redeem(): Promise<{ access: string; refresh: string }> {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const timestamp = new Date().toISOString();
    const signature = await sign(agentPrivateKey, GAII + NODE_ID + timestamp);
    const qs = new URLSearchParams({
        response_type: 'code', client_id: clientId, gaii: GAII, signature, timestamp,
        code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_RESOURCE,
    });
    const a = await call('GET', `/v1/mcp/authorize?${qs}`);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const r = await call('POST', '/v1/mcp/token', {
        grant_type: 'authorization_code', code: a.body.code, code_verifier: verifier, resource: MCP_RESOURCE,
        client_id: clientId, client_secret: clientSecret,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { access: r.body.access_token, refresh: r.body.refresh_token };
}
const refresh = (token: string) => call('POST', '/v1/mcp/token', {
    grant_type: 'refresh_token', refresh_token: token, client_id: clientId, client_secret: clientSecret, resource: MCP_RESOURCE,
});
const revoke = (token: string) => call('POST', '/v1/mcp/token/revoke', { token, token_type_hint: 'refresh_token' });

beforeAll(async () => {
    setThisNodeId(null);
    real = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: BASE_URL };
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    initSessionAuth(real as unknown as Storage, config);
    initRevocationStorage(real as unknown as Storage, NODE_ID);
    await initStats();
    const past = new Date(Date.now() - 60_000).toISOString();
    const ownerKeys = await generateKeyPair();
    await real.createOwner({ name: OWNER, displayName: OWNER, publicKey: ownerKeys.publicKey, roles: ['owner'], createdAt: past } as never);
    await real.createGHII({
        username: OWNER, nodeId: NODE_ID, ghii: `${OWNER}@${NODE_ID}`, displayName: OWNER,
        ownerName: OWNER, totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past,
    } as never);
    const keys = await generateKeyPair();
    agentPrivateKey = keys.privateKey;
    await real.createAgent({
        name: 'claude', owner: OWNER, gaii: GAII, publicKey: keys.publicKey, trustScore: 50,
        morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: past, lastSeen: past,
    } as never);
    // The routes get the real storage, with two calls that can be held to force one interleaving.
    const held = new Proxy(real, {
        get(target, prop) {
            if (prop === 'deleteOAuthRefreshToken') {
                return async (h: string) => { const g = holdDelete; if (g) { holdDelete = null; await g.wait(); } return target.deleteOAuthRefreshToken(h); };
            }
            if (prop === 'createOAuthRefreshToken') {
                return async (row: never) => {
                    const g = holdCreate; if (g) { holdCreate = null; await g.wait(); }
                    lastCreatedHash = (row as { tokenHash: string }).tokenHash;
                    return target.createOAuthRefreshToken(row);
                };
            }
            const v = (target as unknown as Record<string | symbol, unknown>)[prop];
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
    });
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(mcpRouter(config, held as unknown as Storage, new Map()));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const reg = await call('POST', '/v1/mcp/register', { client_name: 'race-test', redirect_uris: ['https://client.example/cb'] });
    clientId = reg.body.client_id;
    clientSecret = reg.body.client_secret;
}, 60_000);

afterAll(async () => {
    vi.useRealTimers();
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    setThisNodeId(null);
});

describe('a refresh token revoke that races a refresh of the same token', () => {
    it('ends the grant, so the row the refresh writes does not stand', async () => {
        const g = await redeem();

        // 1. The revoke reads the row (it names the grant) and is held before its delete.
        const deleteGate = gate();
        holdDelete = deleteGate;
        const revoking = revoke(g.refresh);
        await deleteGate.reached;

        // 2. The refresh of the same token deletes the row and is held before it writes the new one.
        const createGate = gate();
        holdCreate = createGate;
        const refreshing = refresh(g.refresh);
        await createGate.reached;

        // 3. The revoke goes on: its delete finds nothing, and it ends the grant (endMcpGrant).
        deleteGate.release();
        const revoked = await revoking;
        expect(revoked.status).toBe(200);

        // 4. The refresh writes its row; the grant was ended meanwhile, so the row is taken back and the
        //    refresh is refused (keepRefreshRow, after the fix of this proof).
        createGate.release();
        const renewed = await refreshing;
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(400);
        expect(renewed.body.error).toBe('invalid_grant');

        // What the change promises (oauth-token-revoke.ts): "the rotated row of the same grant goes too".
        expect(lastCreatedHash, 'the refresh wrote a row').not.toBe('');
        const rowAfter = await real.getOAuthRefreshToken(lastCreatedHash);
        expect(rowAfter, 'the grant\'s new refresh row stands after the revoke answered 200').toBeNull();
        // And the access token the grant issued before is refused on the MCP endpoint.
        expect(await mcpStatus(g.access), 'the grant\'s earlier access token').toBe(401);
    });

    it('nothing of the grant renews once its revocation row expires', async () => {
        const g = await redeem();
        const deleteGate = gate(); holdDelete = deleteGate;
        const revoking = revoke(g.refresh); await deleteGate.reached;
        const createGate = gate(); holdCreate = createGate;
        const refreshing = refresh(g.refresh); await createGate.reached;
        deleteGate.release(); expect((await revoking).status).toBe(200);
        createGate.release();
        const renewed = await refreshing;
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(400);
        const written = lastCreatedHash;
        // Two hours later, after the node's routine cleanup of expired revocations, no row of the grant is
        // left to renew, and the original refresh token is not taken either.
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3600_000 });
        await real.cleanExpiredRevocations();
        expect(await real.getOAuthRefreshToken(written), 'no row of the ended grant').toBeNull();
        const later = await refresh(g.refresh);
        expect(later.status, `refresh with the original token: ${JSON.stringify(later.body)}`).toBe(400);
        vi.useRealTimers();
    });
});
