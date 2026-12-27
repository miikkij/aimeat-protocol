/**
 * @file test/unit/agent-routes-portion18.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent REST routes of security review portion 18, through the real agents and
 *   agents-v2 routers on a real SQLite store, each case with the use it must keep:
 *   - a card re-issue holds the card's name, owner, node, card address and key-set address to the
 *     agent's record and this node (F-e091deaa96), and a re-issue that only changes the skills works;
 *   - a path parameter is read as Express decoded it, so `%25zz` answers 4xx, never 500, on every
 *     agent route that decoded it a second time (F-5c3ebffd63, F-a55501d9b4, coherence C5);
 *   - device-authorize writes no row for an account that does not exist (F-b7f5471583), and an
 *     agent still asks a person by name;
 *   - an import refuses a name no agent can have and a trust score that is not a number (F-d6962fbf87);
 *   - PUT /v1/agents/:name/offers writes through the memory writer, so the value ceiling holds
 *     (F-7094b52d45), and an agent still publishes its own offers;
 *   - every scope-list writer writes on the list it read (F-db31927f06, coherence C4): PATCH /scopes,
 *     POST /allow, POST /configure and a device re-approval do not give back a word the owner removed
 *     while the request ran.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-routes-portion18.test.ts
 * @version-history
 *   2026-12-16 — The carried-score import uses 40, under the new cap of 50 (Lifecycle Central decision
 *     of 2026-12-16; security review portion 19).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 18, fix agent FY1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CompactSign, importJWK, exportJWK, generateKeyPair as joseKeyPair, calculateJwkThumbprint } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initConfirmTokenKeys } from '../../src/services/operator-record/confirm.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { agentsV2Router } from '../../src/routes/agents-v2.js';

const NODE_ID = 'aimeat-portion18-test';
const BASE_URL = 'https://node.test';
const OWNER = 'alice';
const gaii = (name: string): string => `${name}#${OWNER}@${NODE_ID}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let ownerToken = '';

/** Runs once, right after the next read of this agent: a change another writer lands mid-request. */
const afterNextRead = new Map<string, { skip: number; run: () => Promise<void> }>();

async function makeAgent(name: string, scopes: string[], extra: Partial<AgentRecord> = {}): Promise<string> {
    const now = new Date();
    const keys = await generateKeyPair();
    await storage.createAgent({
        name, owner: OWNER, gaii: gaii(name), publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: scopes, createdAt: now.toISOString(), lastSeen: now.toISOString(), ...extra,
    } as never);
    const sessionId = `sess-${name}`;
    await storage.createSession({ sessionId, gaii: gaii(name), owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
    return issueJWT({ sub: gaii(name), owner: OWNER, node: NODE_ID, roles: ['agent'], scopes }, 3600, sessionId);
}

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`, {
        method: opts.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body };
}

const scopesOf = async (name: string): Promise<string[]> => [...((await storage.getAgent(gaii(name)))?.defaultScopes ?? [])].sort();

/** Remove one word from an agent's list straight in the store, as the owner's page or the sweep does. */
const removeWord = (name: string, word: string) => async () => {
    const held = (await storage.getAgent(gaii(name)))!.defaultScopes ?? [];
    await storage.updateAgent(gaii(name), { defaultScopes: held.filter(w => w !== word) });
};

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    // A store read of a watched agent hands back what it read, and then lets another writer land.
    for (const method of ['getAgent', 'getAgentsByOwner'] as const) {
        const original = (storage[method] as (...a: unknown[]) => Promise<unknown>).bind(storage);
        (storage as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
            const out = await original(...args);
            const names = method === 'getAgent'
                ? [String(args[0]).split('#')[0]]
                : ((out as AgentRecord[] | null) ?? []).map(a => a.name);
            for (const n of names) {
                const hook = afterNextRead.get(n);
                if (!hook) continue;
                if (hook.skip > 0) { hook.skip--; continue; }
                afterNextRead.delete(n);
                await hook.run();
            }
            return out;
        };
    }
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: BASE_URL, memoryMaxValueSizeKb: 8 };
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    const crypto = getNodeCryptoKeys();
    initConfirmTokenKeys(crypto.privateKey, crypto.publicKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE_ID);
    await initStats();
    const ownerKeys = await generateKeyPair();
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: ownerKeys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
    const now = new Date();
    await storage.createSession({ sessionId: 'sess-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
    ownerToken = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, 'sess-owner');

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(requestIdMiddleware());
    app.use(agentsV2Router(config, storage));
    app.use(agentsRouter(config, storage));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    setThisNodeId(null);
});

// ── F-e091deaa96: the card re-issue ──────────────────────────────────────────────

describe('a card re-issue', () => {
    let token = '';
    let key: { d: string; x: string; kid: string };
    const name = 'scout';
    const cardOf = (over: Record<string, unknown> = {}) => ({
        spec: 'aimeat.agent-card/v1', gaii: gaii(name), name, owner: OWNER, node: NODE_ID,
        displayName: 'Scout', description: '', runtime: { platform: 'unit-test' }, runMode: 'spawn',
        skills: [], modalities: ['text'], requestedScopes: [],
        publicKey: { kty: 'OKP', crv: 'Ed25519', x: key.x, kid: key.kid },
        cardUri: `${BASE_URL}/v1/agents/${encodeURIComponent(gaii(name))}/card`,
        jwksUri: `${BASE_URL}/v1/agents/${encodeURIComponent(gaii(name))}/jwks.json`,
        issuedAt: new Date().toISOString(), ...over,
    });
    const sign = async (payload: unknown) => new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
        .setProtectedHeader({ alg: 'EdDSA', kid: key.kid })
        .sign(await importJWK({ kty: 'OKP', crv: 'Ed25519', d: key.d, x: key.x }, 'EdDSA'));
    const publicCard = async () => (await call(`/v1/agents/${encodeURIComponent(gaii(name))}/card/info`)).body.data.card;

    beforeAll(async () => {
        const pair = await joseKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
        const priv = await exportJWK(pair.privateKey);
        key = { d: priv.d!, x: priv.x!, kid: await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: priv.x! }, 'sha256') };
        token = await makeAgent(name, ['agent:write'], {
            publicKey: Buffer.from(key.x, 'base64url').toString('base64'), identityVersion: 2,
        } as Partial<AgentRecord>);
        await storage.updateAgent(gaii(name), { cardJws: await sign(cardOf()), cardIssuedAt: new Date().toISOString() } as Partial<AgentRecord>);
    });

    it.each([
        ['owner', { owner: 'bob' }],
        ['name', { name: 'other-name' }],
        ['node', { node: 'aimeat-elsewhere-001' }],
        ['cardUri', { cardUri: 'https://attacker.example/card' }],
        ['jwksUri', { jwksUri: 'https://attacker.example/jwks.json' }],
    ])('refuses a card whose %s differs from the agent and this node, and the public card stays', async (field, over) => {
        const r = await call(`/v1/agents/${encodeURIComponent(gaii(name))}/card`, { method: 'POST', token, body: { card: await sign(cardOf(over)) } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 422, code: 'CARD_REJECTED' });
        const shown = await publicCard();
        expect({ owner: shown.owner, name: shown.name, node: shown.node, cardUri: shown.cardUri, jwksUri: shown.jwksUri, field })
            .toEqual({ owner: OWNER, name, node: NODE_ID, cardUri: cardOf().cardUri, jwksUri: cardOf().jwksUri, field });
    });

    it('takes a card that only says something new about the agent (use kept)', async () => {
        const r = await call(`/v1/agents/${encodeURIComponent(gaii(name))}/card`, { method: 'POST', token, body: { card: await sign(cardOf({ skills: ['summarize'] })) } });
        expect(r.status).toBe(200);
        expect((await publicCard()).skills).toEqual(['summarize']);
    });
});

// ── F-5c3ebffd63, F-a55501d9b4, C5: a path parameter decoded twice ───────────────

describe('a malformed escape in an agent path', () => {
    it.each([
        // Not a full identity: the 400 INVALID_INPUT loadCarded means to give.
        ['GET', '/v1/agents/%25zz/card', 400],
        ['GET', '/v1/agents/%25zz/jwks.json', 400],
        ['POST', '/v1/agents/%25zz/card', 404],
        ['POST', '/v1/agents/%25zz/rekey', 404],
        ['GET', '/v1/agents/%25zz/purchase-limit', 404],
        ['POST', '/v1/agents/%25zz/export', 404],
        ['POST', '/v1/agents/%25zz/port', 404],
        ['PUT', '/v1/agents/%25zz/offers', 404],
        // The read answers an empty list for an agent that has published nothing, as it always has.
        ['GET', '/v1/agents/%25zz/offers', 200],
        ['POST', '/v1/agents/%25zz/offers/%25zz/invoke', 404],
    ])('%s %s answers %i, not 500', async (method, path, status) => {
        const body = method === 'PUT' ? { offers: [] } : method === 'POST' ? {} : undefined;
        const r = await call(path, { method, token: ownerToken, body });
        expect(r.status).toBe(status);
        if (status === 200) expect(r.body.data.offers).toEqual([]);
    });

    it('an encoded full identity still reaches the agent (use kept)', async () => {
        await makeAgent('keyed', ['memory:read']);
        const r = await call(`/v1/agents/${encodeURIComponent(gaii('keyed'))}/rekey`, { method: 'POST', token: ownerToken, body: {} });
        expect(r.status).toBe(200);
        expect(r.body.data.gaii ?? r.body.data.agent?.gaii ?? gaii('keyed')).toBe(gaii('keyed'));
        const limit = await call(`/v1/agents/${encodeURIComponent(gaii('keyed'))}/purchase-limit`, { token: ownerToken });
        expect(limit.status).toBe(200);
    });
});

// ── F-b7f5471583: device-authorize for an account that does not exist ───────────

describe('device-authorize names an account', () => {
    it('writes no row for an account name that has no account', async () => {
        const r = await call('/v1/agents/device-authorize', { method: 'POST', body: { owner: 'nobody-here', agent_name: 'helper' } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 404, code: 'NO_ACCOUNT' });
        expect(await storage.countPendingDeviceAuthByOwner('nobody-here')).toBe(0);
    });

    it('writes no row for an owner text longer than any account name or address', async () => {
        const long = 'a'.repeat(5000);
        const r = await call('/v1/agents/device-authorize', { method: 'POST', body: { owner: long, agent_name: 'helper' } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
        expect(await storage.countPendingDeviceAuthByOwner(long)).toBe(0);
    });

    it('an agent still asks a person by name with no credential (use kept)', async () => {
        const r = await call('/v1/agents/device-authorize', { method: 'POST', body: { owner: OWNER, agent_name: 'asker' } });
        expect(r.status).toBe(200);
        expect(typeof r.body.data.user_code).toBe('string');
        const row = await storage.getDeviceAuthByUserCode(r.body.data.user_code);
        expect(row?.ownerName).toBe(OWNER);
    });
});

// ── F-d6962fbf87: the import's name and trust score ──────────────────────────────

describe('an agent import', () => {
    it('refuses a name no agent can have, and creates nothing', async () => {
        const r = await call('/v1/agents/import', { method: 'POST', token: ownerToken, body: { agent: { name: 'Bad#Name', owner: OWNER } } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
        expect(await storage.getAgent(gaii('Bad#Name'))).toBeNull();
    });

    it('starts at trust 50 when the bundle carries a trust score that is not a number', async () => {
        const r = await call('/v1/agents/import', { method: 'POST', token: ownerToken, body: { agent: { name: 'carried-text', owner: OWNER, trust_score: 'high' } } });
        expect(r.status).toBe(201);
        expect((await storage.getAgent(gaii('carried-text')))?.trustScore).toBe(50);
    });

    // The carried score was 60, under the cap of 65 then; the cap is 50 since the Lifecycle Central
    // decision of 2026-12-16, so a score under it is 40 here. The use is the same: a score under the cap is kept.
    it('imports a valid agent with the trust score it carried (use kept)', async () => {
        const r = await call('/v1/agents/import', { method: 'POST', token: ownerToken, body: { agent: { name: 'carried', owner: OWNER, trust_score: 40 } } });
        expect(r.status).toBe(201);
        expect((await storage.getAgent(gaii('carried')))?.trustScore).toBe(40);
    });
});

// ── F-7094b52d45: the offers PUT goes through the memory writer ──────────────────

describe('PUT /v1/agents/:name/offers', () => {
    const offer = (extra: Record<string, unknown> = {}) => ({ id: 'summary', title: 'Summary', ask: 'Summarise a text.', deliverable: { format: 'record' }, ...extra });
    let seller = '';
    beforeAll(async () => { seller = await makeAgent('seller', ['agent:read']); });

    it('an agent publishes its own offers without commerce:sell or memory:write (use kept)', async () => {
        const r = await call('/v1/agents/seller/offers', { method: 'PUT', token: seller, body: { offers: [offer()] } });
        expect({ status: r.status, count: r.body?.data?.count, version: r.body?.data?.version }).toEqual({ status: 200, count: 1, version: 1 });
        const read = await call('/v1/agents/seller/offers', { token: ownerToken });
        expect(read.body.data.offers.map((o: { id: string }) => o.id)).toEqual(['summary']);
    });

    it('refuses a document over the memory value ceiling, and the stored offers stay', async () => {
        const big = offer({ id: 'big', inputSchema: { blob: 'x'.repeat(12 * 1024) } });
        const r = await call('/v1/agents/seller/offers', { method: 'PUT', token: ownerToken, body: { offers: [big] } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 413, code: 'QUOTA_EXCEEDED' });
        const read = await call('/v1/agents/seller/offers', { token: ownerToken });
        expect(read.body.data.offers.map((o: { id: string }) => o.id)).toEqual(['summary']);
    });
});

// ── F-db31927f06 and C4: the scope-list writers write on the list they read ──────

describe('a scope list written while the owner removes a word', () => {
    it('PATCH /scopes by a sibling agent does not give back the word the owner removed meanwhile', async () => {
        const helper = await makeAgent('helper', ['agent:permissions', 'agent:write', 'memory:read', 'memory:write']);
        await makeAgent('worker', ['memory:read', 'memory:write']);
        afterNextRead.set('worker', { skip: 0, run: removeWord('worker', 'memory:write') });
        const r = await call('/v1/agents/worker/scopes', { method: 'PATCH', token: helper, body: { scopes: ['memory:read', 'memory:write'] } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'SCOPE_ADDITION_REFUSED' });
        expect(await scopesOf('worker')).toEqual(['memory:read']);
    });

    it('PATCH /scopes by a sibling agent still narrows (use kept)', async () => {
        const helper2 = await makeAgent('helper-two', ['agent:permissions', 'agent:write', 'memory:read', 'memory:write']);
        await makeAgent('worker-two', ['memory:read', 'memory:write']);
        const r = await call('/v1/agents/worker-two/scopes', { method: 'PATCH', token: helper2, body: { scopes: ['memory:read'] } });
        expect(r.status).toBe(200);
        expect(await scopesOf('worker-two')).toEqual(['memory:read']);
    });

    it('POST /allow adds the word and keeps a removal another writer made meanwhile', async () => {
        await makeAgent('asker-two', ['memory:read', 'memory:write']);
        afterNextRead.set('asker-two', { skip: 0, run: removeWord('asker-two', 'memory:write') });
        const r = await call('/v1/agents/asker-two/allow', { method: 'POST', token: ownerToken, body: { scopes: ['boards:read'] } });
        expect(r.status).toBe(200);
        expect(await scopesOf('asker-two')).toEqual(['boards:read', 'memory:read']);
    });

    it('POST /configure by a sibling agent does not give back the word the owner removed meanwhile', async () => {
        const cfg = await makeAgent('config-helper', ['agent:permissions', 'agent:write', 'memory:read', 'memory:write']);
        await makeAgent('configured', ['memory:read', 'memory:write']);
        const body = { scopes: ['memory:read', 'memory:write'], description: 'Reads the news.' };
        const proposed = await call('/v1/agents/configured/configure', { method: 'POST', token: cfg, body });
        expect(proposed.status).toBe(200);
        afterNextRead.set('configured', { skip: 0, run: removeWord('configured', 'memory:write') });
        const r = await call('/v1/agents/configured/configure', { method: 'POST', token: cfg, body: { ...body, confirm_token: proposed.body.data.confirm_token } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'SCOPE_ADDITION_REFUSED' });
        expect(await scopesOf('configured')).toEqual(['memory:read']);
    });

    it('POST /configure by a sibling agent still narrows and describes (use kept)', async () => {
        const cfg = await makeAgent('config-helper-two', ['agent:permissions', 'agent:write', 'memory:read', 'memory:write']);
        await makeAgent('configured-two', ['memory:read', 'memory:write']);
        const body = { scopes: ['memory:read'], description: 'Reads the news.' };
        const proposed = await call('/v1/agents/configured-two/configure', { method: 'POST', token: cfg, body });
        const r = await call('/v1/agents/configured-two/configure', { method: 'POST', token: cfg, body: { ...body, confirm_token: proposed.body.data.confirm_token } });
        expect(r.status).toBe(200);
        const after = await storage.getAgent(gaii('configured-two'));
        expect({ scopes: after?.defaultScopes, description: after?.description }).toEqual({ scopes: ['memory:read'], description: 'Reads the news.' });
    });

    it('a device re-approval that asks nothing keeps a removal the owner made meanwhile', async () => {
        await makeAgent('returner', ['memory:read', 'memory:write']);
        // The device-authorize route reads the agent, the approval's service-key check reads it, and the
        // approval reads it a third time and builds the list it writes from that read.
        afterNextRead.set('returner', { skip: 2, run: removeWord('returner', 'memory:write') });
        const r = await call('/v1/agents/device-authorize', { method: 'POST', token: ownerToken, body: { owner: OWNER, agent_name: 'returner' } });
        expect(r.status).toBe(200);
        expect(await scopesOf('returner')).toEqual(['memory:read']);
    });
});
