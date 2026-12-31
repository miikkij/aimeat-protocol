/**
 * @file test/e2e-federation-own-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person attaches their own node to a network with nobody approving it (federation phase
 *   C.1, decisions P10 and P14 of 2026-12-13; design Development doc-mxqd86thuof8), between FOUR REAL
 *   NODES booted in this process: K runs the network as hub, M is a member whose role lets its people
 *   attach own nodes, and O1 and O2 are the nodes people attach.
 *
 *   WHAT IT ASSERTS:
 *     - K's operator gives the role `koti` an own-node rule; a rule whose role outranks its holder is
 *       refused and leaves the roles as they were. K's operator sets the rule for K's own people.
 *     - A person of K makes a code (REST) with no operator; O1 joins with it, and K lists O1 with its
 *       owner and kind; the person's own list shows it; O1's credential names its owner.
 *     - Refusals, each followed by a read that shows nothing changed: a second code past the room, a
 *       kind the rule does not allow, an agent without tunnel:connect, another person removing it.
 *     - The person's agent lists over the node MCP and the CLI handler, and removes O1 over MCP: K
 *       withdraws it.
 *     - A person of M signs in on K once (member account) and makes a code there; O2 joins as their
 *       own node. When K withdraws M, K's round withdraws O2. When a person's account is closed, K's
 *       round withdraws their node.
 *
 *   The four nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-own-nodes
 * @version-history
 *   2026-12-23 — The code names the hub's key; a member's signature over the whole request (portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof, signNodeRequest } from '../src/services/signed-node-request.js';
import { signMemberRequest } from '../src/services/federation/network/member-request.js';
import { hubKeyFingerprint } from '../src/services/federation/network/documents.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { getHubNetwork, getMembership } from '../src/services/federation/network/store.js';
import { sweepOwnNodes } from '../src/services/federation-admin/own-nodes.js';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-own-${stamp}`;
const M_ID = `aimeat-home-own-${stamp}`;
const O1_ID = `aimeat-backup-own-${stamp}`;
const O2_ID = `aimeat-work-own-${stamp}`;
const NET = `own-${stamp}`.slice(0, 40);

let K!: NodeState;
let M!: NodeState;
let O1!: NodeState;
let O2!: NodeState;

const allFlags = { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true, allowFederatedAuth: true };
const KOTI = { id: 'koti', name: 'Home node', tier: 'member', flags: allFlags, ttl_days: 30, connects_to: '*', own_nodes: { kinds: ['backup', 'work'], max: 1, as_role: 'oma' } };
const OMA = { id: 'oma', name: 'Own node', tier: 'visiting', flags: { shareCatalogue: true, allowMessaging: true }, ttl_days: 30, connects_to: '*' };

const hubNet = async () => ((await K.json('/v1/federation/networks', { headers: auth(K.ownerToken) })).body.data.hub as any[]).find(n => n.id === NET);
const join = (node: NodeState, code: string) =>
    node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.ownerToken), body: JSON.stringify({ hub_url: K.baseUrl, code }) });
const codeFor = (token: string, kind: string) =>
    K.json(`/v1/federation/networks/${NET}/own-nodes`, { method: 'POST', headers: auth(token), body: JSON.stringify({ kind }) });
const ownList = async (token: string) => (await K.json('/v1/federation/own-nodes', { headers: auth(token) })).body?.data;
const liveIds = (list: any) => (list?.networks ?? []).flatMap((n: any) => n.nodes).filter((x: any) => x.live).map((x: any) => x.node_id);

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

console.log('\n=== A person attaches their own node to a network, with nobody approving it ===\n');

const servers: Server[] = [];
let p1 = { name: '', token: '' };
try {
    await test('K runs the network; the role koti lets its people attach own nodes, and a rule that outranks its holder is refused', async () => {
        K = await bootNode(suitePort(31700, RUNNER_BASE), K_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(K.server);
        M = await bootNode(suitePort(31800, RUNNER_BASE), M_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(M.server);
        O1 = await bootNode(suitePort(31900, RUNNER_BASE), O1_ID);
        servers.push(O1.server);
        O2 = await bootNode(suitePort(32000, RUNNER_BASE), O2_ID);
        servers.push(O2.server);
        await setupOperator(K, `ownhubop${stamp}`);
        await setupOperator(M, `ownhomeop${stamp}`);
        await setupOperator(O1, `ownbackop${stamp}`);
        await setupOperator(O2, `ownworkop${stamp}`);
        const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: NET, name: 'Own nodes', roles: [KOTI, OMA] }) });
        assert(made.status === 201, `create: ${made.status} ${JSON.stringify(made.body)}`);
        const koti = (await hubNet()).roles.find((r: any) => r.id === 'koti');
        assert(sameJson(koti.own_nodes, KOTI.own_nodes), `the rule is read back: ${JSON.stringify(koti)}`);
        // An own node in a role above its holder's tier would outrank the person's home node.
        const bad = await K.json(`/v1/federation/networks/${NET}/roles`, {
            method: 'PUT', headers: auth(K.ownerToken),
            body: JSON.stringify({ roles: [{ ...OMA, own_nodes: { kinds: ['backup'], max: 1, as_role: 'koti' } }, { ...KOTI, own_nodes: undefined }] }),
        });
        expectRefusal(bad, 400, 'VALIDATION_ERROR');
        const after = await hubNet();
        assert(after.rules_version === 1 && after.roles.find((r: any) => r.id === 'koti').own_nodes?.max === 1, `nothing changed: ${JSON.stringify(after.roles)}`);
    });

    await test('K\'s operator sets the rule for K\'s own people; a person of K makes a code and O1 joins as their own backup node', async () => {
        const set = await K.json(`/v1/federation/networks/${NET}/own-nodes-rule`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ own_nodes: { kinds: ['backup'], max: 1, as_role: 'oma' } }) });
        assert(set.status === 200, `rule: ${set.status} ${JSON.stringify(set.body)}`);
        assert((await hubNet()).hub_own_nodes?.as_role === 'oma', 'the hub rule is read back');
        const p = await registerOwner(K.baseUrl, `ownp1${stamp}`);
        p1 = { name: p.name, token: p.token };
        const code = await codeFor(p1.token, 'backup');
        assert(code.status === 201 && code.body.data.owner === `${p1.name}@${K_ID}` && code.body.data.role === 'oma', `code: ${code.status} ${JSON.stringify(code.body)}`);
        // The code names the hub's key: O1 joins no hub whose card answers with another key, and says nothing to it.
        const [token, print] = (code.body.data.code as string).split('~');
        assert(!!token && print === hubKeyFingerprint(K.nodeKey.publicKey), `the code carries the fingerprint of K's key: ${code.body.data.code}`);
        expectRefusal(await join(O1, `${token}~${hubKeyFingerprint(M.nodeKey.publicKey)}`), 409, 'HUB_KEY_MISMATCH');
        assert(!(await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'O1 is not a member after the refusal');
        const joined = await join(O1, code.body.data.code);
        assert(joined.status === 201, `O1 joins: ${joined.status} ${JSON.stringify(joined.body)}`);
        const row = (await hubNet()).members.find((m: any) => m.node_id === O1_ID);
        assert(row?.owner === `${p1.name}@${K_ID}` && row.own_kind === 'backup' && row.role === 'oma', `K lists O1 with its owner: ${JSON.stringify(row)}`);
        assert(liveIds(await ownList(p1.token)).includes(O1_ID), 'the person\'s own list shows O1');
        const mine = await getMembership(O1.storage, NET, K_ID);
        assert(!!mine && JSON.parse(mine.credential.text).owner === `${p1.name}@${K_ID}`, `O1's credential names its owner: ${mine?.credential.text.slice(0, 300)}`);
    });

    await test('O1 signs its whole requests at K: a request of the earlier form passes until O1 has sent that signature once, and is refused after', async () => {
        const url = `/v1/federation/networks/${NET}/documents?rules_version=0&revocations_version=0`;
        const earlier = async () => K.json(url, { headers: await signNodeRequest(O1.storage, O1.config, K_ID, { network: NET }) });
        const marked = async () => (await getHubNetwork(K.storage, NET))?.members.find(m => m.nodeId === O1_ID)?.requestSignedAt;
        assert(!await marked(), 'K has seen no whole-request signature of O1 yet');
        const before = await earlier();
        assert(before.status === 200 && before.body.data.rules_version >= 1, `a member of an older version is taken: ${before.status} ${JSON.stringify(before.body).slice(0, 200)}`);
        const sync = () => O1.json('/v1/federation/network/sync', { method: 'POST', headers: auth(O1.ownerToken), body: '{}' });
        assert((await sync()).status === 200, 'O1 syncs');
        assert(!!await marked(), 'K wrote down that O1 signs its whole requests');
        expectRefusal(await earlier(), 401, 'REQUEST_SIGNATURE_REQUIRED');
        // A signature made for another path of the same hub is not this request's.
        const moved = await signMemberRequest(O1.storage, O1.config, { network: NET, hub: K_ID }, { method: 'GET', url: `${K.baseUrl}${url}` });
        expectRefusal(await K.json(`/v1/federation/networks/${NET}/leave`, { method: 'POST', headers: moved, body: JSON.stringify({ network: NET }) }), 401, 'INVALID_REQUEST_SIGNATURE');
        assert((await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'O1 is still a member');
        const seen = async () => (await getMembership(O1.storage, NET, K_ID))?.hubSeenAt ?? '';
        const seenBefore = await seen();
        assert((await sync()).status === 200, 'O1 syncs as before');
        assert(await seen() > seenBefore, `K answered O1's sync again: ${seenBefore} → ${await seen()}`);
    });

    await test('refusals: a code past the room, a kind the rule does not allow, an agent without the word, another person removing it; nothing changes', async () => {
        const past = await codeFor(p1.token, 'backup');
        expectRefusal(past, 409, 'OWN_NODE_LIMIT');
        const otherKind = await codeFor(p1.token, 'device');
        expectRefusal(otherKind, 400, 'KIND_NOT_ALLOWED');
        // An agent of the person without tunnel:connect is refused every person route.
        const noWord = await makeAgent(K.baseUrl, p1, ['memory:read'], `ownnoword${stamp}`.slice(0, 30));
        const noCode = await codeFor(noWord.token, 'backup');
        assert(noCode.status === 403, `noCode: ${noCode.status} ${JSON.stringify(noCode.body?.error)}`);
        const noList = await K.json('/v1/federation/own-nodes', { headers: auth(noWord.token) });
        assert(noList.status === 403, `noList: ${noList.status} ${JSON.stringify(noList.body?.error)}`);
        const noRemove = await K.json(`/v1/federation/networks/${NET}/own-nodes/${O1_ID}`, { method: 'DELETE', headers: auth(noWord.token) });
        assert(noRemove.status === 403, `noRemove: ${noRemove.status} ${JSON.stringify(noRemove.body?.error)}`);
        // Another person of K cannot remove p1's node, and is refused the operator's rule.
        const p2 = await registerOwner(K.baseUrl, `ownp2${stamp}`);
        const notTheirs = await K.json(`/v1/federation/networks/${NET}/own-nodes/${O1_ID}`, { method: 'DELETE', headers: auth(p2.token) });
        expectRefusal(notTheirs, 404, 'NOT_YOUR_NODE');
        const notOperator = await K.json(`/v1/federation/networks/${NET}/own-nodes-rule`, { method: 'PUT', headers: auth(p2.token), body: JSON.stringify({ own_nodes: null }) });
        assert(notOperator.status === 403, `notOperator: ${notOperator.status} ${JSON.stringify(notOperator.body?.error)}`);
        assert((await hubNet()).hub_own_nodes?.as_role === 'oma', 'the hub rule stands');
        const list = await ownList(p1.token);
        assert(sameJson(liveIds(list), [O1_ID]), `still one own node: ${JSON.stringify(list)}`);
        assert((await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'K still lists O1');
    });

    await test('the person\'s agent lists over the node MCP and the CLI handler, and removes O1 over MCP: K withdraws it', async () => {
        const agent = await makeAgent(K.baseUrl, p1, ['tunnel:connect'], `ownagent${stamp}`.slice(0, 30));
        const session = await openSession(K.baseUrl, agent.token, 'own-nodes');
        const listed = await callTool(session, 'aimeat_own_node', { action: 'list' });
        assert(!listed.isError && liveIds(listed.data).includes(O1_ID), `MCP list: ${listed.text.slice(0, 300)}`);
        const def = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_own_node');
        assert(!!def, 'the CLI has the tool');
        const viaCli = await def!.handler({ client: new AimeatClient(K.baseUrl, agent.token), config: { node_url: K.baseUrl, agent: 'e2e', owner: p1.name }, agentPath: 'e2e' }, { action: 'list' }) as any;
        assert(liveIds(viaCli?.data ?? viaCli).includes(O1_ID), `CLI list: ${JSON.stringify(viaCli).slice(0, 300)}`);
        const removed = await callTool(session, 'aimeat_own_node', { action: 'remove', network: NET, node_id: O1_ID });
        assert(!removed.isError && removed.data.removed === O1_ID, `MCP remove: ${removed.text.slice(0, 300)}`);
        assert(!(await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'K no longer lists O1');
        assert(!liveIds(await ownList(p1.token)).includes(O1_ID), 'the person\'s list shows O1 withdrawn');
    });

    await test('a person of M signs in on K once; their member account makes a code and O2 joins as their own work node', async () => {
        const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ role: 'koti' }) });
        assert(code.status === 201, `invite M: ${code.status} ${JSON.stringify(code.body)}`);
        assert((await join(M, code.body.data.code)).status === 201, 'M joins as koti');
        await heartbeat(M, K);
        await heartbeat(K, M);
        const alice = await registerOwner(M.baseUrl, `ownalice${stamp}`);
        const consent = { recipient: `node:${K_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
        assert((await M.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify(consent) })).status === 201, 'sign-in consent');
        const a = await M.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ audience: K_ID }) });
        assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
        const s = await K.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
        assert(s.status === 200 && s.body.data.member_account === true && typeof s.body.data.token === 'string', `member account sign-in: ${s.status} ${JSON.stringify(s.body?.data ?? s.body).slice(0, 300)}`);
        const token = s.body.data.token as string;
        const made = await codeFor(token, 'work');
        assert(made.status === 201 && made.body.data.owner === `${alice.name}@${M_ID}`, `code as the member account: ${made.status} ${JSON.stringify(made.body)}`);
        assert((await join(O2, made.body.data.code)).status === 201, 'O2 joins');
        const row = (await hubNet()).members.find((m: any) => m.node_id === O2_ID);
        assert(row?.owner === `${alice.name}@${M_ID}` && row.own_kind === 'work', `K lists O2 with its owner: ${JSON.stringify(row)}`);
        const pastRoom = await codeFor(token, 'backup');
        expectRefusal(pastRoom, 409, 'OWN_NODE_LIMIT');
        assert(sameJson(liveIds(await ownList(token)), [O2_ID]), 'one own node, as before');
    });

    await test('K\'s round: when K withdraws M, its person\'s own node O2 goes; when a person of K is closed, their node goes', async () => {
        const deps = { storage: K.storage, config: K.config, peers: new Map() };
        // K runs the same round itself 20 seconds after its start (server-bootstrap/federation-rounds.ts), so on a
        // slow machine K may withdraw the node first: this round then counts 0, and the member list is what is read.
        const roundWithdraws = async (nodeId: string, what: string) => {
            const count = await sweepOwnNodes(deps);
            assert(count === 0 || count === 1, `the round withdraws at most the one node: ${count}`);
            let there = true;
            for (let i = 0; i < 50 && there; i++) {
                there = (await hubNet()).members.some((m: any) => m.node_id === nodeId);
                if (there) await new Promise(r => setTimeout(r, 100));
            }
            assert(!there, what);
        };
        assert(await sweepOwnNodes(deps) === 0, 'a round with nothing wrong withdraws nothing');
        assert((await hubNet()).members.some((m: any) => m.node_id === O2_ID), 'O2 stays while M is a member');
        const out = await K.json(`/v1/federation/networks/${NET}/members/${M_ID}`, { method: 'DELETE', headers: auth(K.ownerToken) });
        assert(out.status === 200, `withdraw M: ${out.status} ${JSON.stringify(out.body)}`);
        await roundWithdraws(O2_ID, 'O2 is gone with its person\'s home node');

        // Another person cannot take p1's withdrawn node as their own: the code is made, the node is refused.
        const p3 = await registerOwner(K.baseUrl, `ownp3${stamp}`);
        const p3code = await codeFor(p3.token, 'backup');
        assert(p3code.status === 201, `p3 code: ${p3code.status} ${JSON.stringify(p3code.body)}`);
        const taken = await join(O1, p3code.body.data.code);
        assert(taken.status === 409, `O1 is not p3's to take: ${taken.status} ${JSON.stringify(taken.body).slice(0, 300)}`);
        assert(!(await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'O1 stays out');
        // p1 attaches O1 again with a code of their own; when p1's account is closed, K's round withdraws it.
        const code = await codeFor(p1.token, 'backup');
        assert(code.status === 201, `p1 code: ${code.status} ${JSON.stringify(code.body)}`);
        const again = await join(O1, code.body.data.code);
        assert(again.status === 201, `O1 joins again as p1's own node: ${again.status} ${JSON.stringify(again.body).slice(0, 400)}`);
        assert((await hubNet()).members.some((m: any) => m.node_id === O1_ID), 'K lists O1 again');
        const off = await K.json(`/v1/admin/owners/${p1.name}/disable`, { method: 'POST', headers: auth(K.ownerToken), body: '{}' });
        assert(off.status === 200, `close p1: ${off.status} ${JSON.stringify(off.body)}`);
        await roundWithdraws(O1_ID, 'O1 is gone with its person\'s account');
        // Once p1's account is erased, not only closed, K names p1 no more on the withdrawn entries.
        const p1Ghii = `${p1.name}@${K_ID}`;
        const named = async () => ((await getHubNetwork(K.storage, NET))?.members ?? []).filter(m => m.owner === p1Ghii).length;
        assert(await named() >= 1, 'the withdrawn entries still name p1 while the account is only closed');
        const erased = await K.json(`/v1/admin/owners/${p1.name}`, { method: 'DELETE', headers: auth(K.ownerToken) });
        assert(erased.status === 200, `erase p1: ${erased.status} ${JSON.stringify(erased.body).slice(0, 200)}`);
        await sweepOwnNodes(deps);
        assert(await named() === 0, 'the withdrawn entries name p1 no more');
    });
} finally {
    for (const s of servers) s.close();
}

finish();
