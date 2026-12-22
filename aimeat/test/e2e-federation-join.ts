/**
 * @file test/e2e-federation-join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's join of another node (services/federation/join.ts), between TWO REAL NODES
 *   booted in this process: J joins T, then K. T is a current node, so it takes an introduction only when it names
 *   T (the audience proof), which is what the stub-served join tests could not see: the join route had
 *   signed with a key of its own and sent no audience, and every node from 3.27.0 refused it.
 *
 *   WHAT IT ASSERTS:
 *     - J's operator joins T over REST at tier contact; T holds a waiting request from J under the key J's
 *       own card publishes; the answer's `next` says what happens.
 *     - T's operator approves and switches J on; J then keeps T at tier contact, not member.
 *     - J's operator agent joins K over MCP at tier visiting; K holds the request, J keeps its side at that tier.
 *     - The MCP tool aimeat_admin_federation_join and the REST door refuse and say what to do: a tier the
 *       door does not know, an address that is not an AIMEAT node, and a node that is a peer already.
 *     - The command aimeat join (cli/federation-join.ts), run as itself on J's storage, signs with J's own
 *       key, waits while C's operator approves, and saves C at the tier given; a tier it does not know and
 *       a peer already end in false with nothing changed.
 *
 *   The three nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-join
 * @version-history
 *   v1.1.0 — 2026-12-22 — The command aimeat join, against a fourth node C.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { Server } from 'node:http';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const J_ID = `aimeat-joiner-${stamp}`;
const T_ID = `aimeat-target-${stamp}`;
const K_ID = `aimeat-third-${stamp}`;
const C_ID = `aimeat-cli-${stamp}`;

let J!: NodeState;
let T!: NodeState;
let K!: NodeState;
let C!: NodeState;

/** The peers of `node` as its operator reads them. */
async function peersOf(node: NodeState): Promise<Array<{ node_id: string; tier?: string; status?: string; public_key?: string }>> {
    const r = await node.json('/v1/federation/peers', { headers: auth(node.ownerToken) });
    return (r.body?.data?.peers ?? []) as Array<{ node_id: string; tier?: string; status?: string; public_key?: string }>;
}
async function until(ok: () => Promise<boolean>, ms = 8000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await ok()) return true; await new Promise(r => setTimeout(r, 200)); }
    return ok();
}

console.log('\n=== An operator joins another node ===\n');

const servers: Server[] = [];
try {
    await test('J, T, K and C boot, each with its operator', async () => {
        J = await bootNode(suitePort(31700, RUNNER_BASE), J_ID);
        servers.push(J.server);
        T = await bootNode(suitePort(31800, RUNNER_BASE), T_ID);
        servers.push(T.server);
        K = await bootNode(suitePort(31900, RUNNER_BASE), K_ID);
        servers.push(K.server);
        // All four boot before any sign-in: when C booted later in this process, J's operator token was
        // refused as expired or revoked afterwards (seen 2026-12-22), so no boot follows a sign-in here.
        C = await bootNode(suitePort(32000, RUNNER_BASE), C_ID);
        servers.push(C.server);
        await setupOperator(J, `joinop${stamp}`);
        await setupOperator(T, `targop${stamp}`);
        await setupOperator(K, `thirdop${stamp}`);
        await setupOperator(C, `cliop${stamp}`);
    });

    let requestId = '';
    await test('REST: J\'s operator joins T at tier contact; T waits with J\'s own key, and the answer says what happens next', async () => {
        const r = await J.json('/v1/admin/federation/join', { method: 'POST', headers: auth(J.ownerToken), body: JSON.stringify({ genesis_url: T.baseUrl, tier: 'contact' }) });
        assert(r.status === 200 && r.body.data?.target_node_id === T_ID && r.body.data?.tier === 'contact', `join: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
        assert(typeof r.body.data?.next === 'string' && r.body.data.next.includes(J_ID), `next names this node's id for the other operator: ${r.body.data?.next}`);
        const card = await J.json('/.well-known/aimeat');
        const waiting = await T.json('/v1/admin/peering/requests', { headers: auth(T.ownerToken) });
        const req = ((waiting.body?.data?.requests ?? []) as Array<{ id: string; from_node_id: string; status: string }>).find(x => x.from_node_id === J_ID);
        assert(!!req && req.status === 'pending', `T holds a waiting request from J: ${JSON.stringify(waiting.body?.data).slice(0, 400)}`);
        const stored = await T.storage.getPeeringRequest(req!.id);
        assert(stored?.publicKey === card.body.data.public_key, `the request carries the key J's card publishes: ${stored?.publicKey} vs ${card.body.data.public_key}`);
        requestId = req!.id;
    });

    await test('T\'s operator approves and switches J on; J keeps T at tier contact', async () => {
        const decided = await T.json(`/v1/admin/peering/requests/${encodeURIComponent(requestId)}`, {
            method: 'PUT', headers: auth(T.ownerToken), body: JSON.stringify({ decision: 'approve' }),
        });
        assert(decided.status === 200, `approve: ${decided.status} ${JSON.stringify(decided.body?.error)}`);
        const on = await T.json('/v1/federation/peer/activate', { method: 'POST', headers: auth(T.ownerToken), body: JSON.stringify({ peer_node_id: J_ID }) });
        assert(on.status === 200, `activate: ${on.status} ${JSON.stringify(on.body?.error)}`);
        assert(await until(async () => (await peersOf(J)).some(p => p.node_id === T_ID && p.tier === 'contact' && p.status === 'active')),
            `J keeps T as an active contact: ${JSON.stringify((await peersOf(J)).find(p => p.node_id === T_ID))}`);
    });

    await test('MCP: J\'s operator agent joins K at tier visiting; K waits with a request from J', async () => {
        const agent = await makeAgent(J.baseUrl, { name: J.ownerName, token: J.ownerToken }, ['operator:admin', 'memory:read'], `joinmcp${stamp}`.slice(0, 30));
        const session = await openSession(J.baseUrl, agent.token, 'federation-join-mcp');
        const r = await callTool(session, 'aimeat_admin_federation_join', { url: K.baseUrl, tier: 'visiting' });
        assert(!r.isError && r.data?.target_node_id === K_ID && r.data?.tier === 'visiting', `join over MCP: ${r.text.slice(0, 400)}`);
        const waiting = await K.json('/v1/admin/peering/requests', { headers: auth(K.ownerToken) });
        const req = ((waiting.body?.data?.requests ?? []) as Array<{ id: string; from_node_id: string; status: string }>).find(x => x.from_node_id === J_ID);
        assert(!!req && req.status === 'pending', `K holds a waiting request from J: ${JSON.stringify(waiting.body?.data).slice(0, 300)}`);
        const mine = await J.storage.getPeeringRequest(r.data.request_id);
        assert(mine?.tier === 'visiting' && mine.status === 'approved', `J keeps its side of the request at tier visiting: ${JSON.stringify(mine)}`);
    });

    await test('MCP and REST: the refusals say what to do, and nothing is added', async () => {
        const agent = await makeAgent(J.baseUrl, { name: J.ownerName, token: J.ownerToken }, ['operator:admin', 'memory:read'], `joinagent${stamp}`.slice(0, 30));
        const session = await openSession(J.baseUrl, agent.token, 'federation-join');
        const before = (await peersOf(J)).length;
        const badTier = await J.json('/v1/admin/federation/join', { method: 'POST', headers: auth(J.ownerToken), body: JSON.stringify({ url: T.baseUrl, tier: 'genesis' }) });
        expectRefusal(badTier, 400, 'INVALID_INPUT');
        assert(String(badTier.body?.error?.message).includes('contact'), `the tiers are named: ${badTier.body?.error?.message}`);
        const notNode = await callTool(session, 'aimeat_admin_federation_join', { url: `${T.baseUrl}/v1/nothing-here` });
        assert(notNode.isError && /DISCOVERY_FAILED|NOT_AIMEAT/.test(notNode.text), `not an AIMEAT node: ${notNode.text.slice(0, 300)}`);
        const again = await callTool(session, 'aimeat_admin_federation_join', { url: T.baseUrl, tier: 'member' });
        assert(again.isError && again.text.includes('ALREADY_PEER') && again.text.includes('Federation page'), `a peer already, and where to change it: ${again.text.slice(0, 300)}`);
        const after = await peersOf(J);
        assert(after.length === before && after.find(p => p.node_id === T_ID)?.tier === 'contact', 'no peer was added and T stays a contact');
    });

    await test('CLI: aimeat join, run as itself against J, waits for C\'s approval and saves C at tier member under C\'s key', async () => {
        const { runFederationJoin } = await import('../src/cli/federation-join.js');
        const running = runFederationJoin(J.config, C.baseUrl, 'en', { tier: 'member', storage: J.storage });
        // C's operator approves while the command waits.
        let reqId = '';
        assert(await until(async () => {
            const w = await C.json('/v1/admin/peering/requests', { headers: auth(C.ownerToken) });
            reqId = ((w.body?.data?.requests ?? []) as Array<{ id: string; from_node_id: string }>).find(x => x.from_node_id === J_ID)?.id ?? '';
            return !!reqId;
        }), 'C holds a request from J');
        const stored = await C.storage.getPeeringRequest(reqId);
        const card = await J.json('/.well-known/aimeat');
        assert(stored?.publicKey === card.body.data.public_key, `the command signs with J's own key, the one its card publishes: ${stored?.publicKey} vs ${card.body.data.public_key}`);
        const decided = await C.json(`/v1/admin/peering/requests/${encodeURIComponent(reqId)}`, {
            method: 'PUT', headers: auth(C.ownerToken), body: JSON.stringify({ decision: 'approve' }),
        });
        assert(decided.status === 200, `approve: ${decided.status} ${JSON.stringify(decided.body?.error)}`);
        const joined = await Promise.race([running, new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 40_000))]);
        assert(joined === true, `the command says it joined: ${String(joined)}`);
        const cCard = await C.json('/.well-known/aimeat');
        const peer = await J.storage.getFederationPeer(C_ID);
        assert(peer?.tier === 'member' && peer.publicKey === cCard.body.data.public_key,
            `J keeps C at tier member under C's own key: ${JSON.stringify(peer && { tier: peer.tier, key: peer.publicKey })}`);
    });

    await test('CLI: a tier the command does not know, and a peer already, end in false and change nothing', async () => {
        const { runFederationJoin } = await import('../src/cli/federation-join.js');
        const before = await J.storage.listFederationPeers();
        assert(await runFederationJoin(J.config, C.baseUrl, 'en', { tier: 'genesis', storage: J.storage }) === false, 'tier genesis is refused');
        assert(await runFederationJoin(J.config, C.baseUrl, 'en', { tier: 'contact', storage: J.storage }) === false, 'C is a peer already');
        const after = await J.storage.listFederationPeers();
        assert(after.length === before.length && after.find(p => p.nodeId === C_ID)?.tier === 'member', 'C stays a member and nothing was added');
    });

    await test('The join is operator-only', async () => {
        const someone = await J.json('/v1/admin/federation/join', { method: 'POST', body: JSON.stringify({ url: T.baseUrl }) });
        assert(someone.status === 401, `no sign-in: ${someone.status}`);
        const r = await J.json('/v1/federation/peers', { headers: auth(J.ownerToken) });
        const peers = (r.body?.data?.peers ?? []) as Array<{ node_id: string }>;
        assert(peers.filter(p => p.node_id === T_ID).length === 1, `nothing changed: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    });
} finally {
    for (const s of servers) s.close();
}

finish();
