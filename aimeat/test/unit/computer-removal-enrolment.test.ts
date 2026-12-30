/**
 * @file test/unit/computer-removal-enrolment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description a computer is removed while its connector sends the
 *   cards of a new agent. The enrolment passed its sign-in check before the removal, stores the key after
 *   it and finds no live connector to record the agent on, so the removed computer holds a working key and
 *   no computer in the list names it. The tunnel is a stub that holds one principal until it is closed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-removal-enrolment.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-30 — The agent of such an enrolment waits again.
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
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { setActiveConnectTunnelManager, type ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { registerAgentV2EnrolRoute } from '../../src/routes/agents-v2/enrolment.js';
import { registerAgentV2TokenRoute } from '../../src/routes/agents-v2/token.js';
import { cardUri, jwksUri } from '../../src/services/agent/card.js';
import { listConnectors, recordPlacement, syncConnectors, wantedInstalls } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { cardFor, makeKey, mintWith, signWith, type TestKey } from '../helpers/enrol-daemon.js';

const NODE = 'aimeat-enrol-removal-test';
const SEAT = `seat#alice@${NODE}`;
const WORKER = `worker#alice@${NODE}`;
const caller = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;
let real: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let live: string[] = [];
let removeInside = false;
let removed: unknown = null;
const remove = () => removeComputer({ config, storage: real }, caller, 'lost-pc', { inPerson: true, connected: true });

beforeEach(async () => {
    setThisNodeId(null);
    real = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
    const k = await generateKeyPair();
    await initNodeKeys(k.publicKey, k.privateKey);
    initSessionAuth(real, config);
    initRevocationStorage(real, NODE);
    await initStats();
    const past = new Date(Date.now() - 60_000).toISOString();
    await real.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await real.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
    const agent = (name: string, more: Record<string, unknown>) => real.createAgent({
        name, owner: 'alice', gaii: `${name}#alice@${NODE}`, publicKey: `key-${name}`, trustScore: 50, status: 'active', identityVersion: 1,
        morselBalance: 0, capabilities: [], defaultScopes: ['memory:read', 'agent:write'], createdAt: past, updatedAt: past, lastSeen: past, ...more,
    } as unknown as AgentRecord);
    await agent('seat', {});
    await agent('worker', { publicKey: '', identityVersion: 2, enrolledAt: null, defaultScopes: ['memory:read'] });
    live = [SEAT]; removeInside = false; removed = null;
    setActiveConnectTunnelManager({
        daemonsForOwner: () => (live.length ? [{ installId: 'lost-pc', principals: [...live], runModes: ['spawn'], name: 'Lost PC', features: null }] : []),
        isOnline: (g: string) => live.includes(g), isConnected: (g: string) => live.includes(g),
        closeForGaii: (g: string) => { live = live.filter(p => p !== g); return 1; },
    } as unknown as ConnectTunnelManager);
    await syncConnectors({ config, storage: real }, 'alice');
    await real.createAgentEnrolmentGrant({ id: 'grant-1', owner: 'alice', agents: ['worker'], kind: 'create', createdBy: `alice@${NODE}`, createdAt: past, expiresAt: new Date(Date.now() + 60_000).toISOString(), usedAt: null, usedBy: null } as never);
    const held = new Proxy(real, {
        get(target, prop) {
            const v = Reflect.get(target, prop) as unknown;
            if (typeof v !== 'function') return v;
            const fn = v as (...a: unknown[]) => Promise<unknown>;
            return async (...a: unknown[]) => {
                if (prop === 'consumeAgentEnrolmentGrant' && removeInside) { removeInside = false; removed = await remove(); }
                return fn.apply(target, a);
            };
        },
    }) as Storage;
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    const router = express.Router();
    registerAgentV2EnrolRoute(router, config, held);
    registerAgentV2TokenRoute(router, config, real);
    app.use(router);
    server = await new Promise<http.Server>(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { setActiveConnectTunnelManager(null); server.closeAllConnections(); await new Promise(res => server.close(res)); });

async function enrol(key: TestKey) {
    const sessionId = generateSessionId();
    const token = await issueJWT({ sub: SEAT, owner: 'alice', node: NODE, roles: ['agent'], scopes: ['memory:read', 'agent:write'] }, 3600, sessionId);
    await real.createSession({ sessionId, gaii: SEAT, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() } as never);
    const card = await signWith(cardFor({ name: 'worker', gaii: WORKER, display_name: 'worker', description: 'Watches.', scopes: ['memory:read'],
        card_url: cardUri(config.baseUrl, WORKER), jwks_url: jwksUri(config.baseUrl, WORKER) }, 'alice', NODE, key), key);
    const res = await fetch(`${base}/v1/agents/v2/enrol`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ grant_id: 'grant-1', cards: [card] }) });
    return { status: res.status, body: await res.json() as any };
}

describe('a computer removed while its connector enrols an agent', () => {
    it('control: an agent enrolled before the removal loses its key with the computer', async () => {
        const key = await makeKey();
        const out = await enrol(key);
        expect(out.status, JSON.stringify(out.body)).toBe(200);
        expect((await mintWith(base, NODE, WORKER, key)).status).toBe(200);
        expect(await remove()).toMatchObject({ ok: true });
        expect((await mintWith(base, NODE, WORKER, key)).status).not.toBe(200);
    });

    it('leaves the removed computer no working key', async () => {
        const key = await makeKey();
        removeInside = true;
        const out = await enrol(key);
        expect(removed).toMatchObject({ ok: true, data: { keys_ended: ['seat'] } });
        const mint = (await mintWith(base, NODE, WORKER, key)).status;
        const named = (await listConnectors({ config, storage: real }, 'alice')).flatMap(c => c.agents);
        // Either the key does not work, or the list still names the computer that holds it.
        expect({ enrol: out.status, keyWorks: mint === 200, listNames: named }).toEqual({ enrol: out.status, keyWorks: false, listNames: [] });
    });

    it('the agent waits again, so the owner can attach it, and the next computer to connect is not offered it', async () => {
        removeInside = true;
        expect((await enrol(await makeKey())).status).toBe(401);
        const waits = await real.getAgent(WORKER);
        expect([waits?.publicKey, waits?.enrolledAt ?? null, waits?.cardJws ?? null]).toEqual(['', null, null]);
        expect((await wantedInstalls({ config, storage: real }, 'alice')).worker).toBe('lost-pc');
        // Attached to another computer it gets its first key there, and the order is over.
        await recordPlacement({ config, storage: real }, 'alice', ['worker'], 'new-pc');
        expect(await wantedInstalls({ config, storage: real }, 'alice')).toEqual({});
    });
});
