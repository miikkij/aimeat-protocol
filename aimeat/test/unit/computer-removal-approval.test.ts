/**
 * @file test/unit/computer-removal-approval.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent on a computer approves another agent of its owner, or its own return, in the moment
 *   its computer is removed. The approval gives no working credential then, at whichever step of the request
 *   the removal lands. Beside it the designed use: with no removal the approval gives a token that works.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-removal-approval.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security reading of the customer's own agent computer).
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
import { agentsRouter } from '../../src/routes/agents.js';
import { recordPlacement } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE = 'aimeat-approval-cut-test';
const MAKER = `maker#alice@${NODE}`;
const caller = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;
let real: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
/** The route's own storage call the removal runs in front of, once. */
let cutBefore: ((method: string, args: unknown[]) => boolean) | null = null;
let deviceCode = '';

beforeEach(async () => {
    setThisNodeId(null);
    real = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', sameOwnerAutoApprove: true } as AimeatConfig;
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    initSessionAuth(real, config);
    initRevocationStorage(real, NODE);
    await initStats();
    const past = new Date(Date.now() - 60_000).toISOString();
    await real.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await real.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
    await real.createAgent({
        name: 'maker', owner: 'alice', gaii: MAKER, publicKey: 'key-on-the-computer', trustScore: 50, status: 'active', identityVersion: 1,
        morselBalance: 0, capabilities: [], defaultScopes: ['memory:read', 'agent:write'], createdAt: past, updatedAt: past, lastSeen: past,
    } as unknown as AgentRecord);
    await recordPlacement({ config, storage: real }, 'alice', ['maker'], 'lost-pc');
    cutBefore = null; deviceCode = '';
    const held = new Proxy(real, {
        get(target, prop) {
            const v = Reflect.get(target, prop) as unknown;
            if (typeof v !== 'function') return v;
            const fn = v as (...a: unknown[]) => Promise<unknown>;
            return async (...a: unknown[]) => {
                if (prop === 'createDeviceAuth') deviceCode = (a[0] as { deviceCode: string }).deviceCode;
                if (cutBefore?.(String(prop), a)) {
                    cutBefore = null;
                    await new Promise(r => setTimeout(r, 5));
                    expect(await removeComputer({ config, storage: real }, caller, 'lost-pc', { inPerson: true })).toMatchObject({ ok: true });
                    await new Promise(r => setTimeout(r, 5));
                }
                return fn.apply(target, a);
            };
        },
    }) as Storage;
    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    app.use(agentsRouter(config, held));
    server = await new Promise<http.Server>(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.closeAllConnections(); await new Promise(res => server.close(res)); });

const send = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
};
/** The maker asks for `name`, and the poll for its credentials follows, as a computer does it. Answers whether they work. */
async function approve(name: string): Promise<{ status: number; works: boolean; key?: string }> {
    const sessionId = generateSessionId();
    const token = await issueJWT({ sub: MAKER, owner: 'alice', node: NODE, roles: ['agent'], scopes: ['memory:read', 'agent:write'] }, 3600, sessionId);
    await real.createSession({ sessionId, gaii: MAKER, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() } as never);
    const asked = await send('/v1/agents/device-authorize', { owner: 'alice', agent_name: name, scopes: ['memory:read', 'agent:write'] }, token);
    const poll = await send('/v1/agents/device-token', { device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
    const got = JSON.stringify(poll.body).match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)?.[0];
    if (!got) return { status: asked.status, works: false };
    // A token that works can make the next agent.
    const used = await send('/v1/agents/device-authorize', { owner: 'alice', agent_name: 'probe', scopes: ['memory:read'] }, got);
    return { status: asked.status, works: used.status === 200 && !!(await real.getAgent(`probe#alice@${NODE}`)) };
}

describe('an agent approves while its computer is removed', () => {
    for (const name of ['fresh', 'maker']) {
        const what = name === 'maker' ? 'its own return' : 'a new agent';
        it(`with no removal, the approval of ${what} gives a token that works`, async () => {
            expect(await approve(name)).toEqual({ status: 200, works: true });
        });
        const steps: Array<[string, (m: string, a: unknown[]) => boolean]> = [
            ['before the request is stored', m => m === 'createDeviceAuth'],
            ['before the token\'s session is stored', m => m === 'createSession'],
            ...(name === 'maker' ? [['before the new key is written', (m: string, a: unknown[]) => m === 'updateAgent' && 'publicKey' in (a[1] as object)] as [string, (m: string, a: unknown[]) => boolean]] : []),
        ];
        for (const [when, at] of steps) {
            it(`a removal ${when} leaves the approval of ${what} with nothing that works`, async () => {
                cutBefore = at;
                expect(await approve(name)).toEqual({ status: 401, works: false });
                expect(cutBefore).toBeNull();
            });
        }
    }
});
