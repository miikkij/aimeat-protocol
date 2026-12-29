/**
 * @file test/unit/computer-removal-token-renewal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/auth/refresh of an agent whose
 *   credentials are cut (removeComputer) after the sign-in check passed and before the route reads the
 *   agent record. The route compares the agent with the record it read itself, so a cut that ended before
 *   that read is not seen, and the refused token's holder gets a new one issued after the cut.
 *   The interleaving is forced on the real route by running the cut in the route's own read of the owner.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-removal-token-renewal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (found by a change-prover run).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { generateSessionId, initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth, optionalAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { authRouter } from '../../src/routes/auth.js';
import { recordPlacement } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE = 'aimeat-refresh-cut-test';
const GAII = `worker#alice@${NODE}`;
const caller = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;

let real: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
/** Which of the route's own storage calls the removal runs in, once. */
let cutIn: 'getOwner' | 'createSession' | null = null;
let removed: unknown = null;

beforeEach(async () => {
    setThisNodeId(null);
    real = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    // The sign-in check reads the real storage; only the route gets the one that runs the removal.
    initSessionAuth(real, config);
    initRevocationStorage(real, NODE);
    await initStats();
    const past = new Date(Date.now() - 60_000).toISOString();
    await real.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await real.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
    await real.createAgent({
        name: 'worker', owner: 'alice', gaii: GAII, publicKey: 'key-on-the-computer', trustScore: 50, status: 'active', identityVersion: 1,
        morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: past, updatedAt: past, lastSeen: past,
    } as unknown as AgentRecord);
    await recordPlacement({ config, storage: real }, 'alice', ['worker'], 'lost-pc');
    cutIn = null; removed = null;
    const held = new Proxy(real, {
        get(target, prop) {
            const v = Reflect.get(target, prop) as unknown;
            if (typeof v !== 'function') return v;
            const fn = v as (...a: unknown[]) => Promise<unknown>;
            return async (...a: unknown[]) => {
                if (cutIn === prop) {
                    cutIn = null;
                    removed = await removeComputer({ config, storage: real }, caller, 'lost-pc', { inPerson: true });
                    await new Promise(r => setTimeout(r, 5));
                }
                return fn.apply(target, a);
            };
        },
    });
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(optionalAuth());
    app.use(authRouter(config, held as Storage));
    server = await new Promise<http.Server>(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(res => server.close(res)); });

async function agentToken(): Promise<string> {
    const sessionId = generateSessionId();
    const token = await issueJWT({ sub: GAII, owner: 'alice', node: NODE, roles: ['agent'], scopes: ['memory:read'] }, 3600, sessionId);
    await real.createSession({ sessionId, gaii: GAII, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() } as never);
    return token;
}
const refresh = async (token: string) => {
    const res = await fetch(`${base}/v1/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
    return { status: res.status, body: await res.json() as any };
};

describe('an agent renews its token while its computer is removed', () => {
    it('control: with no removal the token renews, and after a removal the old token renews nothing', async () => {
        const token = await agentToken();
        expect((await refresh(token)).status).toBe(200);
        await removeComputer({ config, storage: real }, caller, 'lost-pc', { inPerson: true });
        expect((await refresh(token)).status).toBe(401);
    });

    it('control: a removal between the route\'s read of the agent and the new session refuses the token', async () => {
        const token = await agentToken();
        cutIn = 'createSession';
        const out = await refresh(token);
        expect(removed).toMatchObject({ ok: true, data: { keys_ended: ['worker'] } });
        expect(out.status).toBe(401);
    });

    it('a removal that ends just before the route reads the agent refuses the token too', async () => {
        const token = await agentToken();
        cutIn = 'getOwner';
        const out = await refresh(token);
        expect(removed).toMatchObject({ ok: true, data: { keys_ended: ['worker'] } });
        // What the holder of the removed computer has now: does the token it got renew again, long after the removal?
        const later = out.body?.data?.token ? (await refresh(out.body.data.token)).status : 401;
        expect({ renewal: out.status, tokenItGot: later }).toEqual({ renewal: 401, tokenItGot: 401 });
    });
});
