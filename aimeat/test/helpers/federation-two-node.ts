/**
 * @file test/helpers/federation-two-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The world a federation suite needs when the shared test node cannot be it: two whole
 *   AIMEAT nodes booted IN-PROCESS on ports of their own, and a node:http peer holding an Ed25519
 *   keypair the suite controls.
 *
 *   WHY A REAL SECOND NODE. Half of the federation code only runs when something on the other end
 *   answers, and the shared runner node has exactly one of itself. Two in-process nodes cost about a
 *   second and give a genuine socket between them, so a refused signature is refused over the wire
 *   rather than in a stub.
 *
 *   WHY A THIRD, FAKE PEER. A node cannot hand a suite its own private key, so nothing driven
 *   through two real nodes can present a settlement SIGNED as a peer. The fake peer's key is the
 *   suite's, and its `modes` switch lets the far end answer 500 on demand — which is how a failure
 *   branch gets a real non-2xx instead of a mocked return value. Every request it receives is
 *   recorded in `seen`, so an OUTBOUND body can be held to what the signing code claims to send.
 *
 *   ONE NODE ID, ONE NODE KEY. Since 2026-09-03 the key file path carries the node id
 *   ($HOME/.aimeat/nodes/<nodeId>/node-key.json), so two nodes booted here sign as themselves.
 *   Give each suite node ids of its own and assert the two public keys differ, or a cross-node
 *   signature test proves nothing.
 *
 * @structure NodeState · bootNode() · setupOperator() · addPeer() · startFakePeer() with `modes`
 *   and `seen` · makeJson()/auth() request helpers
 * @usage
 *   const A = await bootNode(28322, 'aimeat-test-001-seta', { packageFederationEnabled: true });
 *   const fake = await startFakePeer();
 *   await addPeer(A, 'aimeat-fake-001', fake.url, peerPublicKey);
 * @version-history
 *   2026-12-15 — The fake peer answers a provider's action with pacing 0 and refuses a work step (401, or 500
 *     with modes.work 'fail'), for work between two servers (federation phase 5.3).
 *   2026-12-03 — makeJson signs a request sent as a node of this process with that node's ML-DSA-65
 *     request signature, as the node's own peerFetch does (auth/pq-request.ts).
 *   2026-10-23 — setupOperator registers through owner-login.ts setupOperator (a password and the
 *     password sign-in); POST /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   2026-10-16 — `modes.trust`: the fake peer answers POST /v1/federation/trust-advisory with 201, or
 *     403 when set to 'refuse', so a suite can see a peer refuse a trust notice (QA audit S6-06).
 *   2026-10-15 — The fake peer refuses /v1/work/request without a credential, as a real node does (feature-list audit 165).
 *   v1.3.0 — 2026-09-26 — `modes.work` makes the fake peer answer POST /v1/work/request with a 500, so
 *     a suite can route a call to a far end that answers with an error.
 *   v1.2.0 — 2026-09-26 — The fake peer records the relay claim it received (`relayClaim`, the claim's
 *     JSON decoded), so a suite can read who the claim names as the caller.
 *   v1.1.0 — 2026-09-16 — The fake peer records the Authorization header it received.
 *   v1.0.0 — 2026-09-08 — Extracted from test/e2e-federation-settlements-sync.ts.
 */

import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createServer } from '../../src/server.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { ownNodeDb } from './own-node-db.js';
import { setupOperator as registerOperator } from './owner-login.js';
import { pqRequestHeaders, PQ_SIGNATURE_HEADER } from '../../src/auth/pq-request.js';

export type Json = (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;

/** Bearer header, spelled once. */
export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

export function sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
}

export function makeJson(baseUrl: string): Json {
    return async (path, opts: RequestInit = {}) => {
        const url = `${baseUrl}${path}`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers as Record<string, string> | undefined) };
        // A request a suite sends as a node of this process (x-source-node, or a source field in the
        // body) carries that node's ML-DSA-65 request signature, as the node's own peerFetch adds it
        // (auth/pq-request.ts); a peer refuses a pinned sender's request without it. One the suite
        // signed itself keeps its own.
        if (!headers[PQ_SIGNATURE_HEADER]) Object.assign(headers, pqRequestHeaders(url, { method: opts.method ?? 'GET', body: opts.body, headers }));
        const res = await fetch(url, { ...opts, headers });
        const ct = res.headers.get('content-type') ?? '';
        const body = res.status === 204 ? null : ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
        return { status: res.status, body };
    };
}

export interface NodeState {
    server: Server;
    config: AimeatConfig;
    storage: Storage;
    baseUrl: string;
    nodeId: string;
    adminPw: string;
    ownerName: string;
    ownerGhii: string;
    ownerToken: string;
    /** This node's own Ed25519 identity: the key it signs federation traffic with. */
    nodeKey: { publicKey: string; privateKey: string };
    json: Json;
}

function fail(msg: string): never { throw new Error(msg); }

/**
 * Boot one node in this process. `overrides` is applied to the config AFTER loadConfig, which is
 * where a flag the shipped default keeps off (packageFederationEnabled, say) is turned on.
 */
export async function bootNode(
    port: number, nodeId: string, overrides: Partial<AimeatConfig> = {},
): Promise<NodeState> {
    const adminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(port);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
    process.env.AIMEAT_NODE_ID = nodeId;
    process.env.AIMEAT_BASE_URL = `http://localhost:${port}`;
    // A suite makes far more calls than a person would, and one 429 mid-run hides every assertion
    // after it. Same reasoning as the AIMEAT_RL_* block in .env.test.sqlite.
    process.env.AIMEAT_RL_GLOBAL = '100000';
    process.env.AIMEAT_RL_AUTH = '10000';
    process.env.AIMEAT_RL_MEMORY = '10000';

    const { config } = loadConfig({});
    config.port = port;
    config.nodeId = nodeId;
    config.baseUrl = `http://localhost:${port}`;
    config.devMode = true;
    config.testMode = true;
    config.adminPassword = adminPw;
    // The node follows the run's backend, one database per port (test/helpers/own-node-db.ts).
    Object.assign(config, (await ownNodeDb(String(port), { memory: true })).config);
    Object.assign(config, overrides);

    const { app, storage } = await createServer(config);
    const server = await new Promise<Server>(resolve => { const s = app.listen(port, () => resolve(s)); });

    // initializeNode() is fired without being awaited by service-init, so the keypair can land a
    // tick or two after createServer() resolves. Both halves are needed: this node signs with the
    // private one, a peer pins the public one.
    let nodeKey: { publicKey: string; privateKey: string } | null = null;
    for (let i = 0; i < 100 && !nodeKey; i++) {
        nodeKey = await storage.getNodeKey();
        if (!nodeKey) await sleep(20);
    }
    if (!nodeKey) fail(`node ${nodeId} never produced a node keypair`);

    return {
        server, config, storage, baseUrl: `http://localhost:${port}`, nodeId, adminPw,
        ownerName: '', ownerGhii: '', ownerToken: '', nodeKey, json: makeJson(`http://localhost:${port}`),
    };
}

/** Register the node's first owner through the admin setup door, which always grants operator. */
export async function setupOperator(node: NodeState, ownerName: string): Promise<void> {
    const op = await registerOperator(node.baseUrl, node.adminPw, ownerName);
    node.ownerName = ownerName;
    node.ownerToken = op.token;
    node.ownerGhii = `${ownerName}@${node.nodeId}`;
}

/** Register a peer and activate it, in the two calls the operator routes actually take. */
export async function addPeer(
    node: NodeState, nodeId: string, url: string, publicKey: string, tune: Record<string, unknown> = {},
): Promise<void> {
    const add = await node.json('/v1/federation/peers', {
        method: 'POST', headers: auth(node.ownerToken),
        body: JSON.stringify({ node_id: nodeId, url, public_key: publicKey }),
    });
    if (add.status !== 201) fail(`add peer ${nodeId} on ${node.nodeId}: ${add.status} ${JSON.stringify(add.body)}`);
    const put = await node.json(`/v1/federation/peers/${nodeId}`, {
        method: 'PUT', headers: auth(node.ownerToken), body: JSON.stringify({ status: 'active', ...tune }),
    });
    if (put.status !== 200) fail(`activate peer ${nodeId} on ${node.nodeId}: ${put.status} ${JSON.stringify(put.body)}`);
}

// ─── The fake peer: a real socket with a key the suite holds ──────────────────

/** What the far end answers. A suite flips these to turn a happy path into a refusal. */
export const modes = {
    settle: 'ok' as 'ok' | 'fail',
    catalogue: 'ok' as 'ok' | 'resync' | 'fail',
    replicate: 'ok' as 'ok' | 'fail',
    work: 'ok' as 'ok' | 'fail',
    trust: 'ok' as 'ok' | 'refuse',
};

/** Every request the fake peer received, so an outbound body can be held to what was claimed. */
export const seen: { path: string; method: string; body: any; authorization?: string; relayClaim?: any }[] = [];

/** The relay claim a request carried, decoded from its base64url JSON; undefined when there was none. */
function relayClaimOf(req: http.IncomingMessage): unknown {
    const raw = req.headers['x-relay-claim'];
    const encoded = Array.isArray(raw) ? raw[0] : raw;
    if (!encoded) return undefined;
    try { return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')); } catch { return { _undecodable: encoded }; }
}

function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise(resolve => {
        let raw = '';
        req.on('data', c => { raw += c.toString(); });
        req.on('end', () => resolve(raw));
    });
}
function send(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
}

/**
 * A peer on an ephemeral loopback port. Every door here is one the code under test actually calls;
 * anything else gets a 200 echo, which is what makes it usable as a relay target for any path.
 *
 * GET /v1/federation/templates refuses on purpose: a sync loop has a per-peer HTTP-error branch and
 * this is the peer that exercises it. A suite that wants a served listing uses a real second node.
 */
export function startFakePeer(): Promise<{ server: Server; url: string }> {
    const server = http.createServer((req, res) => {
        void (async () => {
            const path = (req.url ?? '').split('?')[0];
            const raw = await readBody(req);
            let parsed: unknown;
            try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = { _unparsed: raw }; }
            seen.push({ path, method: req.method ?? '', body: parsed, authorization: req.headers.authorization, relayClaim: relayClaimOf(req) });

            if (path === '/v1/federation/settle') {
                if (modes.settle === 'fail') { send(res, 500, { ok: false, error: { code: 'PEER_BROKEN' } }); return; }
                send(res, 200, { ok: true, data: { settled: true } });
                return;
            }
            if (path === '/v1/federation/catalogue-sync') {
                if (modes.catalogue === 'fail') { send(res, 500, { ok: false, error: { code: 'PEER_BROKEN' } }); return; }
                send(res, 200, { ok: true, data: { synced: 1, updated: 0, resync_required: modes.catalogue === 'resync' } });
                return;
            }
            if (path === '/v1/federation/replicate') {
                if (modes.replicate === 'fail') { send(res, 500, { ok: false, error: { code: 'PEER_BROKEN' } }); return; }
                send(res, 200, { ok: true, data: { stored: true } });
                return;
            }
            if (path === '/v1/federation/templates') { send(res, 404, { ok: false, error: { code: 'NOT_FOUND' } }); return; }
            if (path === '/v1/federation/trust-advisory') {
                if (modes.trust === 'refuse') { send(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: 'Not taking notices' } }); return; }
                send(res, 201, { ok: true, data: { stored: true } });
                return;
            }
            if (path === '/v1/work/request') {
                if (modes.work === 'fail') { send(res, 500, { ok: false, error: { code: 'PEER_BROKEN' } }); return; }
                // A real node answers this route only to a signed-in caller (requireAuth), and a node
                // forwarding work carries no credential of the far node's. Answering 201 to anything
                // made cross-node work look built (feature-list audit 165).
                if (!req.headers.authorization) { send(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }); return; }
                send(res, 201, { ok: true, data: { tracking_code: 'tc-fake-001' } });
                return;
            }
            // Work between two servers (federation phase 5.3): the provider's action is read for its
            // pacing amount (0 here), and a step is refused as a real node refuses a step it cannot
            // read: the fake signs no acknowledgement, so the asking node cancels and gives back.
            if (path.startsWith('/v1/actions/')) { send(res, 200, { ok: true, data: { pricing: { toll_morsels: 0 } } }); return; }
            if (path === '/v1/federation/work') {
                if (modes.work === 'fail') { send(res, 500, { ok: false, error: { code: 'PEER_BROKEN' } }); return; }
                send(res, 401, { ok: false, error: { code: 'INVALID_SIGNATURE', message: 'The work step is not signed with the key this node holds for its sender.' } });
                return;
            }
            if (path.startsWith('/v1/agents/')) { send(res, 200, { ok: true, data: { agent: { gaii: decodeURIComponent(path.slice(11)) } } }); return; }
            if (path === '/v1/federation/route') { send(res, 200, { ok: true, data: { relayed: true } }); return; }
            send(res, 200, { ok: true, data: { echo: path } });
        })();
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as AddressInfo).port;
            resolve({ server, url: `http://127.0.0.1:${port}` });
        });
    });
}
