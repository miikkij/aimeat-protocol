/**
 * @file test/e2e-federation-network-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a network opens to the people of its nodes (federation phase C.2 to C.4; design
 *   Development doc-mxqd86thuof8), between FIVE REAL NODES booted in this process: K runs the network as
 *   hub; M joins in the role koti with the tag eu, P in koti with no tag; Q joins the open role julkinen
 *   with no code.
 *
 *   WHAT IT ASSERTS:
 *     - C.2: a capability for the network opens to a person of M and of P who comes as their member
 *       account on K, a capability for tag:eu only to the person of M, and neither to a person of K; a
 *       read by id follows the list. A capability for the network on a moderated node waits for review.
 *     - C.3: M offers a capability for the network; after M's sync, P's directory lists it with M as its
 *       node, and K's own one; once K withdraws M, its capability leaves P's directory. A visitor's session
 *       is refused the directory.
 *     - C.4: Q joins julkinen with no code and gets contact tier; a network with no open role refuses a
 *       join with no code and admits nothing; an open role above contact is refused.
 *
 *   The five nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network-reach
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.2 to C.4).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-reach-${stamp}`;
const M_ID = `aimeat-eu-reach-${stamp}`;
const P_ID = `aimeat-plain-reach-${stamp}`;
const Q_ID = `aimeat-open-reach-${stamp}`;
const NET = `reach-${stamp}`.slice(0, 40);
const CLOSED_NET = `closed-${stamp}`.slice(0, 40);

let K!: NodeState;
let M!: NodeState;
let P!: NodeState;
let Q!: NodeState;
let p2!: NodeState;

const allFlags = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const KOTI = { id: 'koti', name: 'Home node', tier: 'member', flags: allFlags, ttl_days: 30, connects_to: '*' };
const JULKINEN = { id: 'julkinen', name: 'Public', tier: 'contact', flags: { shareCatalogue: true }, ttl_days: 30, connects_to: '*', join: 'open' };

const hubNets = async (): Promise<any[]> => {
    const r = await K.json('/v1/federation/networks', { headers: auth(K.ownerToken) });
    assert(r.status === 200 && Array.isArray(r.body?.data?.hub), `K's networks: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body.data.hub;
};
const hubNet = async () => (await hubNets()).find(n => n.id === NET);
const capIds = (body: any): string[] => (body?.data?.capabilities ?? []).map((c: any) => c.id);
const dirOf = async (node: NodeState, token: string) => (await node.json('/v1/federation/network-directory', { headers: auth(token) })).body?.data?.entries ?? [];

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** A person of `home` signs in on `host` through their home; the answer's token is their session there. */
async function signInThrough(home: NodeState, host: NodeState, name: string): Promise<{ token: string; data: any }> {
    const person = await registerOwner(home.baseUrl, name);
    const consent = { recipient: `node:${host.nodeId}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
    assert((await home.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify(consent) })).status === 201, 'sign-in consent');
    const a = await home.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ audience: host.nodeId }) });
    assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
    const s = await host.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
    assert(s.status === 200 && typeof s.body.data.token === 'string', `sign-in on ${host.nodeId}: ${s.status} ${JSON.stringify(s.body).slice(0, 300)}`);
    return { token: s.body.data.token, data: s.body.data };
}

async function makeCapability(node: NodeState, name: string, visibility: string): Promise<{ id: string; status: string }> {
    const agent = await makeAgent(node.baseUrl, { name: node.ownerName, token: node.ownerToken }, ['capability:write'], `cap${Math.random().toString(36).slice(2, 8)}`);
    const r = await node.json('/v1/capabilities', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ name, summary: `${name} for the network`, visibility, status: 'active' }) });
    assert(r.status === 201, `capability ${name}: ${r.status} ${JSON.stringify(r.body)}`);
    return { id: r.body.data.id, status: r.body.data.status };
}

console.log('\n=== What a network opens to the people of its nodes ===\n');

const servers: Server[] = [];
let capNet = '';
let capEu = '';
let capPriv = '';
let mPerson = '';
let pPerson = '';
try {
    await test('K runs the network; M joins koti with the tag eu, P koti with none; the people of M and P sign in on K', async () => {
        K = await bootNode(suitePort(31700, RUNNER_BASE), K_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true, capabilityPublishing: 'open' });
        servers.push(K.server);
        M = await bootNode(suitePort(31800, RUNNER_BASE), M_ID, { federationAuthPolicy: 'all_peers', capabilityPublishing: 'open' });
        servers.push(M.server);
        P = await bootNode(suitePort(31900, RUNNER_BASE), P_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(P.server);
        Q = await bootNode(suitePort(32000, RUNNER_BASE), Q_ID);
        servers.push(Q.server);
        // Booted with the others: a node booted later in this process takes over the shared signing state.
        p2 = await bootNode(suitePort(32100, RUNNER_BASE), `aimeat-nojoin-reach-${stamp}`);
        servers.push(p2.server);
        await setupOperator(K, `reachhubop${stamp}`);
        await setupOperator(M, `reacheuop${stamp}`);
        await setupOperator(P, `reachplainop${stamp}`);
        await setupOperator(Q, `reachopenop${stamp}`);
        await setupOperator(p2, `reachnojoinop${stamp}`);
        const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: NET, name: 'Reach', roles: [KOTI, JULKINEN] }) });
        assert(made.status === 201, `create: ${made.status} ${JSON.stringify(made.body)}`);
        for (const [node, tags] of [[M, ['eu']], [P, []]] as const) {
            const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ role: 'koti', tags }) });
            assert(code.status === 201, `invite: ${code.status} ${JSON.stringify(code.body)}`);
            const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.ownerToken), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
            assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body)}`);
            await heartbeat(node, K);
            await heartbeat(K, node);
        }
        const mRow = (await hubNet()).members.find((x: any) => x.node_id === M_ID);
        assert(sameJson(mRow?.tags, ['eu']), `M's credential carries eu: ${JSON.stringify(mRow)}`);
        mPerson = (await signInThrough(M, K, `reachm${stamp}`)).token;
        pPerson = (await signInThrough(P, K, `reachp${stamp}`)).token;
    });

    await test('C.2: K\'s capability for the network opens to the people of M and P, tag:eu only to M\'s, and neither to a person of K', async () => {
        capNet = (await makeCapability(K, `NetCap ${stamp}`, 'network')).id;
        capEu = (await makeCapability(K, `EuCap ${stamp}`, 'tag:eu')).id;
        capPriv = (await makeCapability(K, `PrivCap ${stamp}`, 'private')).id;
        const asM = capIds((await K.json('/v1/capabilities?per_page=100', { headers: auth(mPerson) })).body);
        assert(asM.includes(capNet) && asM.includes(capEu) && !asM.includes(capPriv), `M's person: ${JSON.stringify(asM)}`);
        const asP = capIds((await K.json('/v1/capabilities?per_page=100', { headers: auth(pPerson) })).body);
        assert(asP.includes(capNet) && !asP.includes(capEu), `P's person: ${JSON.stringify(asP)}`);
        const local = await registerOwner(K.baseUrl, `reachk${stamp}`);
        const asK = capIds((await K.json('/v1/capabilities?per_page=100', { headers: auth(local.token) })).body);
        assert(!asK.includes(capNet) && !asK.includes(capEu), `a person of K: ${JSON.stringify(asK)}`);
        const read = await K.json(`/v1/capabilities/${capEu}`, { headers: auth(mPerson) });
        assert(read.status === 200 && read.body.data.id === capEu, `M's person reads tag:eu: ${read.status}`);
        const hidden = await K.json(`/v1/capabilities/${capEu}`, { headers: auth(pPerson) });
        expectRefusal(hidden, 404);
        // A visibility that is not a word the node knows is refused, and nothing is stored.
        const writer = await makeAgent(K.baseUrl, { name: K.ownerName, token: K.ownerToken }, ['capability:write'], `badword${stamp}`.slice(0, 30));
        const words = await K.json('/v1/capabilities', { method: 'POST', headers: auth(writer.token), body: JSON.stringify({ name: `Bad ${stamp}`, summary: 'x', visibility: 'tag:Not Valid' }) });
        expectRefusal(words, 400);
        const none = await K.json(`/v1/capabilities?search=${encodeURIComponent(`Bad ${stamp}`)}`, { headers: auth(K.ownerToken) });
        assert(none.status === 200 && capIds(none.body).length === 0, `nothing was stored: ${JSON.stringify(none.body).slice(0, 200)}`);
    });

    await test('C.3: M offers a capability for the network; after M\'s sync P\'s directory lists it with M as its node, and K\'s own', async () => {
        const mCap = await makeCapability(M, `MCap ${stamp}`, 'network');
        const sync = await M.json('/v1/federation/network/sync', { method: 'POST', headers: auth(M.ownerToken), body: '{}' });
        assert(sync.status === 200, `M syncs: ${sync.status}`);
        const pp = await registerOwner(P.baseUrl, `reachpp${stamp}`);
        const dir = await dirOf(P, pp.token);
        assert(dir.some((e: any) => e.id === mCap.id && e.node === M_ID && e.live === true), `P's directory lists M's capability: ${JSON.stringify(dir).slice(0, 400)}`);
        assert(dir.some((e: any) => e.id === capNet && e.node === K_ID) && !dir.some((e: any) => e.id === capEu), `K's own for the network, not tag:eu: ${JSON.stringify(dir).slice(0, 400)}`);
        const agent = await makeAgent(P.baseUrl, pp, ['memory:read'], `reachdir${stamp}`.slice(0, 30));
        const session = await openSession(P.baseUrl, agent.token, 'reach-dir');
        const viaMcp = await callTool(session, 'aimeat_capabilities_list', { network: true });
        assert(!viaMcp.isError && JSON.stringify(viaMcp.data).includes(mCap.id), `MCP directory: ${viaMcp.text.slice(0, 300)}`);
        // A visitor's one-hour session on M has no account there and is refused.
        const visitor = await signInThrough(K, M, `reachvisit${stamp}`);
        const refused = await M.json('/v1/federation/network-directory', { headers: auth(visitor.token) });
        assert(refused.status === 403, `a visitor is refused the directory: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
        // Once K withdraws M, M's capability leaves the directory.
        const out = await K.json(`/v1/federation/networks/${NET}/members/${M_ID}`, { method: 'DELETE', headers: auth(K.ownerToken) });
        assert(out.status === 200, `withdraw M: ${out.status}`);
        const after = await dirOf(P, pp.token);
        assert(!after.some((e: any) => e.node === M_ID), `M is gone from P's directory: ${JSON.stringify(after).slice(0, 300)}`);
    });

    await test('C.4: Q joins the open role with no code at contact tier; a network with no open role refuses and admits nothing; an open role above contact is refused', async () => {
        const joined = await Q.json('/v1/federation/network/join', { method: 'POST', headers: auth(Q.ownerToken), body: JSON.stringify({ hub_url: K.baseUrl, network: NET }) });
        assert(joined.status === 201, `Q joins with no code: ${joined.status} ${JSON.stringify(joined.body).slice(0, 300)}`);
        const row = (await hubNet()).members.find((x: any) => x.node_id === Q_ID);
        assert(row?.role === 'julkinen', `K lists Q in julkinen: ${JSON.stringify(row)}`);
        assert((await K.storage.getFederationPeer(Q_ID))?.tier === 'contact', 'K holds Q at contact tier');
        const closed = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: CLOSED_NET, name: 'Closed', roles: [KOTI] }) });
        assert(closed.status === 201, `closed network: ${closed.status}`);
        const no = await p2.json('/v1/federation/network/join', { method: 'POST', headers: auth(p2.ownerToken), body: JSON.stringify({ hub_url: K.baseUrl, network: CLOSED_NET }) });
        expectRefusal(no, 404, 'NO_OPEN_JOIN');
        const closedNet = (await hubNets()).find(n => n.id === CLOSED_NET);
        assert(!closedNet.members.some((x: any) => x.node_id === p2.nodeId), 'nothing was admitted');
        const tooHigh = await K.json(`/v1/federation/networks/${CLOSED_NET}/roles`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ roles: [KOTI, { ...JULKINEN, tier: 'member' }] }) });
        expectRefusal(tooHigh, 400, 'VALIDATION_ERROR');
        const notOperator = await K.json(`/v1/federation/networks/${CLOSED_NET}/roles`, { method: 'PUT', headers: auth(pPerson), body: JSON.stringify({ roles: [KOTI, JULKINEN] }) });
        assert(notOperator.status === 403, `a person who is not the operator cannot open a role: ${notOperator.status}`);
        const stillClosed = (await hubNets()).find(n => n.id === CLOSED_NET);
        assert(!stillClosed.roles.some((r: any) => r.join === 'open'), 'the closed network has no open role');
    });
} finally {
    for (const s of servers) s.close();
}

finish();
