/**
 * @file test/unit/ai-allowance-visitor-namespace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor from a node whose id is one word (`carol@mynode`) does not write the records
 *   this node acts on for it (security review portion 31). The fallback for a one-word node keeps such
 *   records in the account's own namespace, and it is for the accounts of THAT node on that node. A
 *   visitor's record is in a namespace no principal writes, whatever its home node is called.
 *   - DENIAL: a visitor signed in through its home node's attestation raises nothing by writing its own
 *     allowance record, and a publish request it writes into its own memory is no request;
 *   - KEPT: the same visitor uses the starter it is given, its standing survives the once-only move, and
 *     an account of a one-word node keeps its records where they were.
 * @structure the visited node · the allowance · the once-only move · publish requests
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-allowance-visitor-namespace.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { aiUnitNode, chatAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';
import { HOME_ATTESTATION_KIND, homeAttestationRefusal, visitorSession } from '../../src/services/federation/home-attestation.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { aiRouter } from '../../src/routes/ai.js';
import { debitAllowance, moveAllowancesOnce, readAllowance, remainingOf } from '../../src/services/ai/allowance.js';
import { listRequestRecords, readRequestRecord, writeRequestRecord } from '../../src/services/publish-requests/records.js';

const ONE_WORD = 'mynode';
const PEERS = ['aimeat-peer-p1', ONE_WORD];
const stamp = '2026-12-01T12:00:00.000Z';

let node: AiUnitNode;
let n = 0;
let server: http.Server | null = null;
/** The visited node, giving every account a starter of 1 USD on its own key. */
const start = async (nodeId = `aimeat-visited-v${n++}`): Promise<void> => {
    providerNet.reset();
    providerNet.answer = () => chatAnswer('Hei', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.6 }, 'openai/gpt-4o');
    node = await aiUnitNode({ nodeId, settings: null, config: onNodeKey(1, { federationAuthPolicy: 'all_peers', jwtTtlSeconds: 3600 } as never) });
};
beforeEach(() => start());
afterEach(async () => {
    if (server) { server.closeAllConnections(); await new Promise<void>(r => server!.close(() => r())); server = null; }
    await node.close();
});

/** Sign carol in from `peer` as the federated sign-in does, and answer a function that posts as her. */
async function visit(peer: string): Promise<(path: string, body: unknown) => Promise<number>> {
    const own = await generateKeyPair();
    await initNodeKeys(own.publicKey, own.privateKey);
    const keys = await generateKeyPair();
    const peers = new Map([[peer, {
        nodeId: peer, url: 'https://peer.test', status: 'active', tier: 'member', allowFederatedAuth: true, publicKey: keys.publicKey,
        federationAuthScopes: ['memory:read', 'memory:write', 'ai:use'],
    }]]) as never;
    const text = JSON.stringify({
        kind: HOME_ATTESTATION_KIND, verified: true, ghii: `carol@${peer}`, owner: 'carol', display_name: 'carol', home_node: peer, home_url: 'https://peer.test',
        audience: node.config.nodeId, issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const checked = await homeAttestationRefusal(node.config, peers, text, await sign(keys.privateKey, text));
    if (!checked.ok) throw new Error(JSON.stringify(checked));
    const session = await visitorSession(node.config, checked.peer, { owner: 'carol', ghii: `carol@${peer}` });
    const app = express();
    app.use(express.json());
    app.use(async (req, _res, next) => { req.auth = await verifyJWT(String(req.headers.authorization).slice(7)) as never; next(); });
    app.use(memoryRouter(node.config, node.storage));
    app.use(aiRouter(node.config, node.storage));
    server = http.createServer(app);
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return async (path, body) => {
        const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` }, body: JSON.stringify(body) });
        await r.text();
        return r.status;
    };
}
const raised = { granted_usd: 1000, spent_usd: 0, free_granted: true, updated_at: stamp };
const allowanceKey = (ghii: string) => `ai-usage.allowance.${ghii}`;
const left = async (ghii: string) => remainingOf(await readAllowance(node.storage, node.config, ghii));

describe('the allowance of a visitor', () => {
    it.each(PEERS)('DENIAL: carol from %s writes herself 1000 USD and is refused when the starter is spent', async (peer) => {
        await moveAllowancesOnce(node.storage, node.config);
        const post = await visit(peer);
        expect(await post('/v1/memory', { key: allowanceKey(`carol@${peer}`), value: raised })).toBe(201);
        expect(await post('/v1/memory', { key: 'openrouter.settings', value: { daily_budget_usd: 50 } })).toBe(201);
        const statuses: number[] = [];
        for (let i = 0; i < 4; i++) statuses.push(await post('/v1/ai/complete', { prompt: 'hei' }));
        expect(statuses).toEqual([200, 200, 402, 402]);
        expect(providerNet.sent).toHaveLength(2);
    });

    it.each(PEERS)('DENIAL: the same before the once-only move has run (%s)', async (peer) => {
        await node.record(allowanceKey(`carol@${peer}`), raised, `carol@${peer}`);
        expect(await left(`carol@${peer}`)).toBe(1);
    });

    it.each(PEERS)('KEPT: carol from %s uses her starter, and what she spent stays spent', async (peer) => {
        await moveAllowancesOnce(node.storage, node.config);
        expect(await (await visit(peer))('/v1/ai/complete', { prompt: 'hei' })).toBe(200);
        expect(await left(`carol@${peer}`)).toBeCloseTo(0.4, 9);
        // Nothing of the record is where she can write it.
        expect(await node.storage.getMemory(`carol@${peer}`, allowanceKey(`carol@${peer}`))).toBeNull();
    });
});

describe('the once-only move', () => {
    it.each(PEERS)('KEPT: what a visitor from %s spent before the update stays spent', async (peer) => {
        const carol = `carol@${peer}`;
        await node.record(allowanceKey(carol), { granted_usd: 1, spent_usd: 0.75, free_granted: true, updated_at: stamp }, carol);
        expect(await moveAllowancesOnce(node.storage, node.config)).toMatchObject({ ran: true, moved: 1, kept: 0 });
        expect(await left(carol)).toBeCloseTo(0.25, 9);
        expect(await node.storage.getMemory(carol, allowanceKey(carol))).toBeNull();
    });

    it('KEPT: a row in an agent\'s namespace is no account\'s allowance and stays where it is', async () => {
        await node.record(allowanceKey('x'), raised, `scout#carol@${ONE_WORD}`);
        expect(await moveAllowancesOnce(node.storage, node.config)).toMatchObject({ moved: 0, kept: 1 });
    });

    it('KEPT: on a one-word node its own account stays in its own namespace, and a visitor\'s record moves', async () => {
        await node.close();
        await start(ONE_WORD);
        const alice = `alice@${ONE_WORD}`;
        const carol = 'carol@othernode';
        for (const ghii of [alice, carol]) await node.record(allowanceKey(ghii), { granted_usd: 1, spent_usd: 0.75, free_granted: true, updated_at: stamp }, ghii);
        expect(await moveAllowancesOnce(node.storage, node.config)).toMatchObject({ moved: 1, kept: 1 });
        for (const ghii of [alice, carol]) {
            await debitAllowance(node.storage, node.config, ghii, 0.05);
            expect(await left(ghii)).toBeCloseTo(0.2, 9);
        }
        await node.record(allowanceKey(carol), raised, carol);
        expect(await left(carol)).toBeCloseTo(0.2, 9);
    });
});

describe('a publish request of a visitor', () => {
    it.each(PEERS)('DENIAL: a request carol from %s writes into her own memory is no request', async (peer) => {
        const carol = `carol@${peer}`;
        expect(await (await visit(peer))('/v1/memory', { key: 'publish.requests.r1', value: { id: 'r1', state: 'approved' } })).toBe(201);
        expect(await readRequestRecord(node.storage, carol, 'r1')).toBeNull();
        expect(await listRequestRecords(node.storage, carol)).toEqual([]);
    });

    it.each(PEERS)('KEPT: one the node files for carol from %s is read back, and she cannot write over it', async (peer) => {
        const carol = `carol@${peer}`;
        await writeRequestRecord(node.storage, carol, 'r1', { id: 'r1', state: 'awaiting_owner' });
        await (await visit(peer))('/v1/memory', { key: 'publish.requests.r1', value: { id: 'r1', state: 'approved' } });
        expect(await readRequestRecord(node.storage, carol, 'r1')).toMatchObject({ state: 'awaiting_owner' });
    });
});
