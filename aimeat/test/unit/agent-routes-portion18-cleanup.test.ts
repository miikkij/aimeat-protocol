/**
 * @file test/unit/agent-routes-portion18-cleanup.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The clean-up remarks of security review portion 18 (agent REST routes) that change what
 *   a caller sees, through the real agents router on a real SQLite store, each case with the use it
 *   must keep:
 *   - remark 6: an agent an organisation's identity provider connected gets no permission its groups
 *     do not give, whichever writer adds it: POST /configure (asked when it proposes), a device
 *     re-approval (the word is left out of the grant) and POST /read-through, as PATCH /scopes and
 *     POST /allow already asked;
 *   - F-db31927f06 / coherence C4: POST and DELETE /read-through write on the list stored when the write
 *     lands, so a word the owner removed or added while either ran is not put back or lost;
 *   - remark 7: PATCH /scopes takes the list through the one normaliser POST /configure uses, so a list
 *     of more words than any agent can hold, or a word longer than any permission, is refused, and the
 *     owner's own editor still saves every word it has a box for;
 *   - remark 12: POST /v1/agents/verify asks whose request it is before it says anything about the
 *     request, as the ecosystem app approval does, so another account learns no status and changes
 *     nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-routes-portion18-cleanup.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 18, fix agent FY3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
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
// @ts-expect-error a browser module under public/ with no declaration file
import { expandScopes } from '../../public/views/profile/agents/scope-model.js';

const NODE_ID = 'aimeat-portion18-cleanup';
const BASE_URL = 'https://node.test';
const OWNER = 'alice';
const OTHER = 'bob';
const CONNECTION = 'conn-acme';
const gaii = (name: string, owner = OWNER): string => `${name}#${owner}@${NODE_ID}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let ownerToken = '';
let otherToken = '';

async function session(sub: string, owner: string): Promise<string> {
    const now = new Date();
    const sessionId = `sess-${sub.replace(/[^a-z0-9-]/g, '-')}`;
    await storage.createSession({ sessionId, gaii: sub, owner, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
    return sessionId;
}

async function makeAgent(name: string, scopes: string[], extra: Partial<AgentRecord> = {}): Promise<string> {
    const now = new Date();
    const keys = await generateKeyPair();
    await storage.createAgent({
        name, owner: OWNER, gaii: gaii(name), publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: scopes, createdAt: now.toISOString(), lastSeen: now.toISOString(), ...extra,
    } as never);
    return issueJWT({ sub: gaii(name), owner: OWNER, node: NODE_ID, roles: ['agent'], scopes }, 3600, await session(gaii(name), OWNER));
}

/** An agent alice's organisation connected: its groups give the `read-only` set (memory, storage, catalogue, social read). */
const managed = (scopes: string[]) => makeAgent(`managed-${Math.random().toString(36).slice(2, 8)}`, scopes,
    { managedBy: CONNECTION, managedGroups: ['staff'] } as Partial<AgentRecord>);
const nameOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).sub.split('#')[0] as string;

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

/** Runs once, right after the next read of this agent: a change another writer lands mid-request. */
const afterNextRead = new Map<string, () => Promise<void>>();
/** Change one agent's list straight in the store, as the owner's page or the operator's sweep does. */
const rewrite = (name: string, change: (held: string[]) => string[]) => async () => {
    const held = (await storage.getAgent(gaii(name)))!.defaultScopes ?? [];
    await storage.updateAgent(gaii(name), { defaultScopes: change([...held]) });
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
                afterNextRead.delete(n);
                await hook();
            }
            return out;
        };
    }
    // The organisation's connection: the group `staff` selects the read-only set (services/sso-record/scopes.ts).
    const getConnection = storage.getSsoConnection.bind(storage);
    (storage as unknown as Record<string, unknown>).getSsoConnection = async (id: string) => id === CONNECTION
        ? { id: CONNECTION, name: 'Acme', mcpAccess: { issuer: 'https://idp.acme.test', jwksUri: 'https://idp.acme.test/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }] } }
        : getConnection(id);
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: BASE_URL, ssoEnabled: true, mcpEnterpriseManagedAuth: true, maxAgentScopes: ['*'] };
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    const crypto = getNodeCryptoKeys();
    initConfirmTokenKeys(crypto.privateKey, crypto.publicKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE_ID);
    await initStats();
    for (const name of [OWNER, OTHER]) {
        const keys = await generateKeyPair();
        await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
    }
    ownerToken = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, await session(OWNER, OWNER));
    otherToken = await issueJWT({ sub: OTHER, owner: OTHER, node: NODE_ID, roles: ['owner'] }, 3600, await session(OTHER, OTHER));

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(requestIdMiddleware());
    app.use(agentsRouter(config, storage));
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    setThisNodeId(null);
});

// ── Remark 6: every writer asks what the organisation gives ──────────────────────

describe('an agent the organisation manages', () => {
    const configurer = () => makeAgent(`cfg-${Math.random().toString(36).slice(2, 8)}`,
        ['agent:permissions', 'agent:write', 'agent:permissions-add', 'memory:read', 'memory:write', 'storage:read']);

    it('POST /configure refuses a permission the groups do not give, at the proposal, and the list stays', async () => {
        const cfg = await configurer();
        const target = nameOf(await managed(['memory:read']));
        const r = await call(`/v1/agents/${target}/configure`, { method: 'POST', token: cfg, body: { scopes: ['memory:read', 'memory:write'] } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'ORGANISATION_MANAGED' });
        expect(r.body.error.message).toContain('memory:write');
        expect(await scopesOf(target)).toEqual(['memory:read']);
    });

    it('POST /configure still adds a permission the groups give (use kept)', async () => {
        const cfg = await configurer();
        const target = nameOf(await managed(['memory:read']));
        const body = { scopes: ['memory:read', 'storage:read'] };
        const proposed = await call(`/v1/agents/${target}/configure`, { method: 'POST', token: cfg, body });
        expect(proposed.status).toBe(200);
        const r = await call(`/v1/agents/${target}/configure`, { method: 'POST', token: cfg, body: { ...body, confirm_token: proposed.body.data.confirm_token } });
        expect(r.status).toBe(200);
        expect(await scopesOf(target)).toEqual(['memory:read', 'storage:read']);
    });

    it('a device re-approval leaves out a permission the groups do not give, and the approval goes through', async () => {
        const target = nameOf(await managed(['memory:read']));
        const r = await call('/v1/agents/device-authorize', { method: 'POST', token: ownerToken, body: { owner: OWNER, agent_name: target, scopes: ['memory:read', 'memory:write'] } });
        expect(r.status).toBe(200);
        expect(await scopesOf(target)).toEqual(['memory:read']);
    });

    it('a device re-approval still adds a permission the groups give (use kept)', async () => {
        const target = nameOf(await managed(['memory:read']));
        const r = await call('/v1/agents/device-authorize', { method: 'POST', token: ownerToken, body: { owner: OWNER, agent_name: target, scopes: ['memory:read', 'storage:read'] } });
        expect(r.status).toBe(200);
        expect(await scopesOf(target)).toEqual(['memory:read', 'storage:read']);
    });

    it('POST /read-through refuses the mail read the groups do not give, and the list stays', async () => {
        const target = nameOf(await managed(['connections:use', 'memory:read']));
        const r = await call(`/v1/agents/${target}/read-through`, { method: 'POST', token: ownerToken, body: {} });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'ORGANISATION_MANAGED' });
        expect(r.body.error.details?.withheld).toEqual(['connections:read-through']);
        expect(await scopesOf(target)).toEqual(['connections:use', 'memory:read']);
    });

    it('POST /read-through still gives an agent no organisation manages its mail read (use kept)', async () => {
        await makeAgent('mailer', ['connections:use']);
        const r = await call('/v1/agents/mailer/read-through', { method: 'POST', token: ownerToken, body: {} });
        expect({ status: r.status, added: r.body?.data?.added }).toEqual({ status: 200, added: true });
        expect(await scopesOf('mailer')).toEqual(['connections:read-through', 'connections:use']);
    });
});

// ── F-db31927f06 / C4: the mail read writes on the list it read ──────────────────

describe('the mail read while another writer changes the list', () => {
    it('POST /read-through does not give back a word the owner removed while it ran', async () => {
        await makeAgent('reader-one', ['connections:use', 'memory:read', 'memory:write']);
        afterNextRead.set('reader-one', rewrite('reader-one', held => held.filter(w => w !== 'memory:write')));
        const r = await call('/v1/agents/reader-one/read-through', { method: 'POST', token: ownerToken, body: {} });
        expect({ status: r.status, added: r.body?.data?.added }).toEqual({ status: 200, added: true });
        expect(await scopesOf('reader-one')).toEqual(['connections:read-through', 'connections:use', 'memory:read']);
    });

    it('DELETE /read-through does not take away a word the owner added while it ran', async () => {
        await makeAgent('reader-two', ['connections:read-through', 'connections:use', 'memory:read']);
        afterNextRead.set('reader-two', rewrite('reader-two', held => [...held, 'memory:write']));
        const r = await call('/v1/agents/reader-two/read-through', { method: 'DELETE', token: ownerToken });
        expect({ status: r.status, removed: r.body?.data?.removed }).toEqual({ status: 200, removed: true });
        expect(await scopesOf('reader-two')).toEqual(['connections:use', 'memory:read', 'memory:write']);
    });

    it('POST and DELETE /read-through still give and take the mail read, and say so (use kept)', async () => {
        await makeAgent('reader-three', ['connections:use']);
        const on = await call('/v1/agents/reader-three/read-through', { method: 'POST', token: ownerToken, body: {} });
        expect({ status: on.status, added: on.body?.data?.added, scopes: [...on.body.data.scopes].sort() })
            .toEqual({ status: 200, added: true, scopes: ['connections:read-through', 'connections:use'] });
        const again = await call('/v1/agents/reader-three/read-through', { method: 'POST', token: ownerToken, body: {} });
        expect({ status: again.status, added: again.body?.data?.added }).toEqual({ status: 200, added: false });
        const off = await call('/v1/agents/reader-three/read-through', { method: 'DELETE', token: ownerToken });
        expect({ status: off.status, removed: off.body?.data?.removed, scopes: off.body.data.scopes }).toEqual({ status: 200, removed: true, scopes: ['connections:use'] });
        expect(await scopesOf('reader-three')).toEqual(['connections:use']);
    });
});

// ── Remark 7: PATCH /scopes and POST /configure share one normaliser ─────────────

describe('PATCH /v1/agents/:name/scopes', () => {
    it('refuses a list of more words than any agent holds, and the list stays', async () => {
        await makeAgent('crowded', ['memory:read']);
        const words = Array.from({ length: 201 }, (_, i) => `area${i}:read`);
        const r = await call('/v1/agents/crowded/scopes', { method: 'PATCH', token: ownerToken, body: { scopes: words } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
        expect(await scopesOf('crowded')).toEqual(['memory:read']);
    });

    it('refuses a word longer than any permission, and the list stays', async () => {
        await makeAgent('wordy', ['memory:read']);
        const r = await call('/v1/agents/wordy/scopes', { method: 'PATCH', token: ownerToken, body: { scopes: ['memory:read', `memory:${'x'.repeat(80)}`] } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
        expect(await scopesOf('wordy')).toEqual(['memory:read']);
    });

    it("saves every word the owner's editor has a box for (use kept)", async () => {
        await makeAgent('everything', ['memory:read']);
        const words = [...expandScopes(['*'])] as string[];
        expect(words.length).toBeGreaterThan(50);
        const r = await call('/v1/agents/everything/scopes', { method: 'PATCH', token: ownerToken, body: { scopes: words } });
        expect(r.status).toBe(200);
        expect(await scopesOf('everything')).toEqual([...words].sort());
    });

    it('keeps its own code for a word past the node ceiling (use kept)', async () => {
        await makeAgent('ceilinged', ['memory:read']);
        const saved = config.maxAgentScopes;
        config.maxAgentScopes = ['memory:read'];
        try {
            const r = await call('/v1/agents/ceilinged/scopes', { method: 'PATCH', token: ownerToken, body: { scopes: ['memory:read', 'memory:write'] } });
            expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 400, code: 'INVALID_SCOPES' });
        } finally { config.maxAgentScopes = saved; }
        expect(await scopesOf('ceilinged')).toEqual(['memory:read']);
    });
});

// ── Remark 12: POST /v1/agents/verify asks whose request it is first ─────────────

describe('POST /v1/agents/verify by another account', () => {
    const request = async (code: string, status: 'pending' | 'denied', expiresInMs: number) => {
        const now = Date.now();
        await storage.createDeviceAuth({
            deviceCode: `dc-${code}`, userCode: code, ownerName: OWNER, agentName: `asker-${code.toLowerCase()}`, status,
            createdAt: new Date(now).toISOString(), expiresAt: new Date(now + expiresInMs).toISOString(), pollInterval: 5,
        });
    };

    it('learns nothing about a request already decided', async () => {
        await request('DECIDED1', 'denied', 600_000);
        const r = await call('/v1/agents/verify', { method: 'POST', body: { user_code: 'DECIDED1', action: 'approve', owner_token: otherToken } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'ACCESS_DENIED' });
        expect((await storage.getDeviceAuthByUserCode('DECIDED1'))?.status).toBe('denied');
    });

    it('neither learns that a request ran out nor marks it expired', async () => {
        await request('LAPSED01', 'pending', -1_000);
        const r = await call('/v1/agents/verify', { method: 'POST', body: { user_code: 'LAPSED01', action: 'deny', owner_token: otherToken } });
        expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'ACCESS_DENIED' });
        expect((await storage.getDeviceAuthByUserCode('LAPSED01'))?.status).toBe('pending');
    });

    it('the owner still denies their own request, and still hears that one ran out (use kept)', async () => {
        await request('OWNREQ01', 'pending', 600_000);
        const r = await call('/v1/agents/verify', { method: 'POST', body: { user_code: 'OWNREQ01', action: 'deny', owner_token: ownerToken } });
        expect({ status: r.status, state: r.body?.data?.status }).toEqual({ status: 200, state: 'denied' });
        expect((await storage.getDeviceAuthByUserCode('OWNREQ01'))?.status).toBe('denied');
        await request('OWNLATE1', 'pending', -1_000);
        const late = await call('/v1/agents/verify', { method: 'POST', body: { user_code: 'OWNLATE1', action: 'deny', owner_token: ownerToken } });
        expect({ status: late.status, code: late.body?.error?.code }).toEqual({ status: 410, code: 'EXPIRED' });
        expect((await storage.getDeviceAuthByUserCode('OWNLATE1'))?.status).toBe('expired');
    });
});
