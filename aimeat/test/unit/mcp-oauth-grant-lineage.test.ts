/**
 * @file test/unit/mcp-oauth-grant-lineage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One MCP OAuth grant ends as one thing (services/mcp/oauth-grant-lineage.ts), on the real
 *   OAuth routes and the real MCP endpoint (mcpRouter) over in-memory SQLite:
 *   - F-fedea8f2e4: revoking a refresh token ends the access tokens of its grant at once (RFC 7009 §2.1);
 *     they kept working for up to an hour.
 *   - F-49be3b3e70: a refresh token the grant already rotated away, presented again past the race window,
 *     ends the whole grant (RFC 9700 §4.14.2); the copy's chain kept renewing itself.
 *   - Lead u003: a javascript:, data: or vbscript: redirect is refused at the registration, the authorize
 *     step and the consent.
 *   The uses that stay: a client signs in, refreshes and keeps working; a refresh sent twice in a race
 *   ends nothing; another sign-in of the same agent and client is untouched by this grant's end; a row
 *   from before grant ids renews and joins a grant; a native client's custom-scheme and loopback
 *   redirects register and get their code.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-oauth-grant-lineage.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — A refresh that runs while its grant ends leaves no row (F-f3a933f959).
 *   v1.0.0 — 2026-12-15 — Initial (F-fedea8f2e4, F-49be3b3e70, lead u003).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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
import { initNodeKeys, initRevocationStorage, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { hashToken } from '../../src/services/owner/session.js';
import { mcpRouter } from '../../src/mcp/index.js';
import { endMcpGrant, keepRefreshRow, newGrantId } from '../../src/services/mcp/oauth-grant-lineage.js';
import { agentCutMark } from '../../src/services/mcp/oauth-grant-cut.js';

const NODE_ID = 'aimeat-mcp-grant-lineage-test';
const BASE_URL = 'https://node.test';
const MCP_RESOURCE = `${BASE_URL}/v1/mcp`;
const OWNER = 'alice';
const GAII = `claude#${OWNER}@${NODE_ID}`;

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

/** An `initialize` on the MCP endpoint with this bearer: the status says whether the node takes the token. */
async function mcpStatus(token: string): Promise<number> {
    const res = await fetch(`${base}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'lineage-test', version: '1' } } }),
    });
    await res.text();
    return res.status;
}

/** A code over the signature path, PKCE and resource included. */
async function code(): Promise<{ code: string; verifier: string }> {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const timestamp = new Date().toISOString();
    const signature = await sign(agentPrivateKey, GAII + NODE_ID + timestamp);
    const qs = new URLSearchParams({
        response_type: 'code', client_id: clientId, gaii: GAII, signature, timestamp,
        code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_RESOURCE,
    });
    const r = await call('GET', `/v1/mcp/authorize?${qs}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { code: r.body.code, verifier };
}

const redeem = async (): Promise<{ access: string; refresh: string }> => {
    const c = await code();
    const r = await call('POST', '/v1/mcp/token', {
        grant_type: 'authorization_code', code: c.code, code_verifier: c.verifier, resource: MCP_RESOURCE,
        client_id: clientId, client_secret: clientSecret,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { access: r.body.access_token, refresh: r.body.refresh_token };
};
const refresh = (token: string) => call('POST', '/v1/mcp/token', {
    grant_type: 'refresh_token', refresh_token: token, client_id: clientId, client_secret: clientSecret, resource: MCP_RESOURCE,
});
const revoke = (token: string, hint?: string) => call('POST', '/v1/mcp/token/revoke', { token, ...(hint ? { token_type_hint: hint } : {}) });
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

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
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(mcpRouter(config, real as unknown as Storage, new Map()));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const reg = await call('POST', '/v1/mcp/register', { client_name: 'lineage-test', redirect_uris: ['https://client.example/cb'] });
    clientId = reg.body.client_id;
    clientSecret = reg.body.client_secret;
}, 60_000);

afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    setThisNodeId(null);
});

beforeEach(() => { config.refreshGraceMs = 60_000; });

describe('revoking a refresh token (F-fedea8f2e4)', () => {
    it('ends the access token of the same grant at once', async () => {
        const g = await redeem();
        expect(await mcpStatus(g.access)).toBe(200);
        expect((await revoke(g.refresh, 'refresh_token')).status).toBe(200);
        expect(await mcpStatus(g.access)).toBe(401);
        // Read back: the refresh token is gone too.
        expect((await refresh(g.refresh)).status).toBe(400);
    });

    it('ends the access token a refresh minted, when the rotated refresh token is revoked', async () => {
        const g = await redeem();
        const renewed = await refresh(g.refresh);
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
        expect(await mcpStatus(renewed.body.access_token)).toBe(200);
        await revoke(renewed.body.refresh_token);
        expect(await mcpStatus(renewed.body.access_token)).toBe(401);
        expect(await mcpStatus(g.access)).toBe(401);
    });

    it('kept: another sign-in of the same agent and client goes on working', async () => {
        const mine = await redeem();
        const other = await redeem();
        await revoke(mine.refresh, 'refresh_token');
        expect(await mcpStatus(mine.access)).toBe(401);
        expect(await mcpStatus(other.access)).toBe(200);
        const renewed = await refresh(other.refresh);
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
        expect(await mcpStatus(renewed.body.access_token)).toBe(200);
    });

    it('kept: an access token revoked on its own leaves the refresh token renewing, as before', async () => {
        const g = await redeem();
        expect((await revoke(g.access)).status).toBe(200);
        expect(await mcpStatus(g.access)).toBe(401);
        const renewed = await refresh(g.refresh);
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
        expect(await mcpStatus(renewed.body.access_token)).toBe(200);
    });
});

describe('a refresh that runs while its grant ends (F-f3a933f959)', () => {
    const row = (grantId: string) => ({ clientId, gaii: GAII, owner: OWNER, roles: ['agent'], createdAt: new Date().toISOString(), grantId });

    it('leaves no refresh row, however the two interleave', async () => {
        const mark = agentCutMark(await real.getAgent(GAII));
        const grantId = newGrantId();
        const raw = randomBytes(32).toString('hex');
        let kept: string | null | undefined;
        // The refresh writes its row the moment after the ending has deleted the rows that were there.
        const between = new Proxy(real as unknown as Storage, {
            get(target, name) {
                if (name === 'deleteOAuthRefreshTokensByGrant') return async (id: string) => {
                    const n = await real.deleteOAuthRefreshTokensByGrant(id);
                    kept = await keepRefreshRow(real as unknown as Storage, raw, row(grantId), mark);
                    return n;
                };
                const v = Reflect.get(target, name);
                return typeof v === 'function' ? v.bind(target) : v;
            },
        });
        await endMcpGrant(between, config, grantId);
        expect(kept).toMatch(/ended while its tokens were renewed/);
        expect(await real.getOAuthRefreshToken(hashToken(raw))).toBeNull();
    });

    it('kept: a refresh of a grant that goes on keeps its row while another grant ends', async () => {
        const mark = agentCutMark(await real.getAgent(GAII));
        const mine = newGrantId();
        const raw = randomBytes(32).toString('hex');
        expect(await keepRefreshRow(real as unknown as Storage, raw, row(mine), mark)).toBeNull();
        await endMcpGrant(real as unknown as Storage, config, newGrantId());
        expect((await real.getOAuthRefreshToken(hashToken(raw)))?.grantId).toBe(mine);
    });
});

describe('a rotated refresh token presented again (F-49be3b3e70)', () => {
    it('past the race window ends the whole grant, so the chain a copy started dies', async () => {
        config.refreshGraceMs = 0;
        const g = await redeem();
        // A copy of the refresh token is used first: it gets the next pair.
        const copy = await refresh(g.refresh);
        expect(copy.status, JSON.stringify(copy.body)).toBe(200);
        await pause(5);
        // The client comes back with the token it holds.
        const back = await refresh(g.refresh);
        expect(back.status).toBe(400);
        expect(back.body.error).toBe('invalid_grant');
        expect(back.body.error_description).toMatch(/already used/);
        // The copy's chain is ended: its refresh token renews nothing and its access token is refused.
        expect((await refresh(copy.body.refresh_token)).status).toBe(400);
        expect(await mcpStatus(copy.body.access_token)).toBe(401);
        expect(await mcpStatus(g.access)).toBe(401);
    });

    it('kept: a refresh sent twice in a race is refused once and ends nothing', async () => {
        const g = await redeem();
        const first = await refresh(g.refresh);
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const again = await refresh(g.refresh);
        expect(again.status).toBe(400);
        expect(again.body.error_description).toBe('Invalid refresh token');
        const next = await refresh(first.body.refresh_token);
        expect(next.status, JSON.stringify(next.body)).toBe(200);
        expect(await mcpStatus(next.body.access_token)).toBe(200);
    });

    it('kept: a client refreshes again and again, and every new access token works', async () => {
        config.refreshGraceMs = 0;
        let rt = (await redeem()).refresh;
        for (let i = 0; i < 3; i++) {
            const r = await refresh(rt);
            expect(r.status, JSON.stringify(r.body)).toBe(200);
            expect(await mcpStatus(r.body.access_token)).toBe(200);
            rt = r.body.refresh_token;
        }
    });

    it('kept: a row from before grant ids renews, joins a grant, and a reuse of it ends that grant', async () => {
        config.refreshGraceMs = 0;
        const raw = randomBytes(32).toString('hex');
        await real.createOAuthRefreshToken({
            tokenHash: hashToken(raw), clientId, gaii: GAII, owner: OWNER, roles: ['agent'], createdAt: new Date().toISOString(),
        });
        const renewed = await refresh(raw);
        expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
        const claims = await verifyJWT(renewed.body.access_token);
        expect(claims?.mcp_grant).toMatch(/^mcpg-/);
        const row = await real.getOAuthRefreshToken(hashToken(renewed.body.refresh_token));
        expect(row?.grantId).toBe(claims?.mcp_grant);
        expect(await mcpStatus(renewed.body.access_token)).toBe(200);
        await pause(5);
        expect((await refresh(raw)).status).toBe(400);
        expect(await mcpStatus(renewed.body.access_token)).toBe(401);
        expect(await real.getOAuthRefreshToken(hashToken(renewed.body.refresh_token))).toBeNull();
    });
});

describe('a script scheme as a redirect (lead u003)', () => {
    const SCRIPT_REDIRECTS = ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox(1)'];
    const clientCount = (): number => (real.db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get() as { n: number }).n;

    it('is refused at the registration, and nothing is stored', async () => {
        for (const uri of SCRIPT_REDIRECTS) {
            const before = clientCount();
            const r = await call('POST', '/v1/mcp/register', { client_name: 'script-client', redirect_uris: ['https://ok.example/cb', uri] });
            expect(r.status, uri).toBe(400);
            expect(r.body.error).toBe('invalid_redirect_uri');
            expect(clientCount(), uri).toBe(before);
        }
    });

    it('is refused at the authorize step and at the consent for a client stored before the check', async () => {
        const stored = `mcp-client-${randomBytes(8).toString('hex')}`;
        await real.createOAuthClient({ clientId: stored, clientSecret: 'x', clientName: 'old-client', redirectUris: ['javascript:alert(1)'], createdAt: new Date().toISOString() });
        const challenge = createHash('sha256').update('v'.repeat(43)).digest('base64url');
        const qs = new URLSearchParams({
            response_type: 'code', client_id: stored, redirect_uri: 'javascript:alert(1)', code_challenge: challenge,
            code_challenge_method: 'S256', resource: MCP_RESOURCE,
        });
        const authorize = await fetch(`${base}/v1/mcp/authorize?${qs}`, { redirect: 'manual' });
        expect(authorize.status).toBe(400);
        const ownerToken = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 600);
        const consent = await call('POST', '/v1/mcp/authorize-consent', {
            client_id: stored, gaii: GAII, owner_token: ownerToken, code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_RESOURCE,
        });
        expect(consent.status).toBe(400);
        expect(JSON.stringify(consent.body)).not.toContain('redirect_url');
        // Read back: no consent was recorded for that client.
        expect(await real.getOAuthApproval(stored, GAII)).toBeNull();
    });

    it('kept: a native client\'s custom scheme, an https and a loopback redirect register, and the consent sends the code to the custom one', async () => {
        const reg = await call('POST', '/v1/mcp/register', {
            client_name: 'native-client', redirect_uris: ['com.example.app:/oauth/callback', 'https://native.example/cb', 'http://localhost/callback'],
        });
        expect(reg.status, JSON.stringify(reg.body)).toBe(201);
        expect(await real.getOAuthClient(reg.body.client_id)).not.toBeNull();
        const challenge = createHash('sha256').update('w'.repeat(43)).digest('base64url');
        const ownerToken = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 600);
        const consent = await fetch(`${base}/v1/mcp/authorize-consent`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
                client_id: reg.body.client_id, redirect_uri: 'com.example.app:/oauth/callback', gaii: GAII, owner_token: ownerToken,
                code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_RESOURCE,
            }),
        });
        const body = await consent.json() as { redirect_url?: string };
        expect(consent.status, JSON.stringify(body)).toBe(200);
        expect(body.redirect_url).toMatch(/^com\.example\.app:\/oauth\/callback\?code=/);
    });
});
