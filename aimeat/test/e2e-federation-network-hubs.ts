/**
 * @file test/e2e-federation-network-hubs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two hubs that run networks of ONE ID, and two members of both, as four real nodes
 *   booted in this process: the findings L1 to L4 of federation phase 4 (doc-mxmp8be9l8tj), before
 *   the agreement between networks is built on them.
 *
 *   WHAT IT ASSERTS:
 *     - L2: a one-time code carries the fingerprint of its hub's key. A code whose fingerprint names
 *       another key is refused HUB_KEY_MISMATCH before the joining node says anything: no
 *       membership, and the code stays unused for the real join.
 *     - L1: A joins K1's network "acme" and K2's network "acme" and holds both. A connect that does
 *       not name the hub is refused NETWORK_AMBIGUOUS on REST and on the node MCP, and no link is
 *       made; one that names it works, through REST and through the CLI dispatch run against A.
 *     - L4: a link two networks make gets what both give: A's link to B gains memory copying when
 *       the second network, whose role allows it, connects them. When K1 withdraws B, A's link keeps
 *       what K2 gives; when K2 withdraws B too, the link is parked.
 *     - L3: after a sync, each membership says when its hub last confirmed, in a signed status,
 *       that the versions it holds are current (`hub_seen_at`).
 *     - L1: A leaves K2's network by naming the hub, and keeps K1's.
 *
 *   The four nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network-hubs
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, findings L1 to L4).
 */
import type { Server } from 'node:http';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/tool-dispatch/index.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K1_ID = `aimeat-hub-one-${stamp}`;
const K2_ID = `aimeat-hub-two-${stamp}`;
const A_ID = `aimeat-member-a-${stamp}`;
const B_ID = `aimeat-member-b-${stamp}`;
const NET = `acme-${stamp}`.slice(0, 40);

let K1!: NodeState;
let K2!: NodeState;
let A!: NodeState;
let B!: NodeState;

const peerOf = async (node: NodeState, id: string) => node.storage.getFederationPeer(id);
const invite = (hub: NodeState, role: string) =>
  hub.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(hub.ownerToken), body: JSON.stringify({ role }) });
const join = (node: NodeState, hub: NodeState, code: string) =>
  node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.ownerToken), body: JSON.stringify({ hub_url: hub.baseUrl, code }) });
const status = async (node: NodeState) => (await node.json('/v1/federation/networks', { headers: auth(node.ownerToken) })).body.data;
const withdraw = (hub: NodeState, nodeId: string) => hub.json(`/v1/federation/networks/${NET}/members/${nodeId}`, { method: 'DELETE', headers: auth(hub.ownerToken) });
const sync = (node: NodeState) => node.json('/v1/federation/network/sync', { method: 'POST', headers: auth(node.ownerToken) });

console.log('\n=== Two hubs, networks of one id, members of both (federation phase 4, L1 to L4) ===\n');

const servers: Server[] = [];
try {
  await test('K1, K2, A and B boot, and both hubs create a network of the same id', async () => {
    K1 = await bootNode(suitePort(32100, RUNNER_BASE), K1_ID);
    K2 = await bootNode(suitePort(32200, RUNNER_BASE), K2_ID);
    A = await bootNode(suitePort(32300, RUNNER_BASE), A_ID);
    B = await bootNode(suitePort(32400, RUNNER_BASE), B_ID);
    servers.push(K1.server, K2.server, A.server, B.server);
    for (const [n, name] of [[K1, 'k1op'], [K2, 'k2op'], [A, 'aop'], [B, 'bop']] as const) await setupOperator(n, `${name}${stamp}`);
    for (const hub of [K1, K2]) {
      const r = await hub.json('/v1/federation/networks', { method: 'POST', headers: auth(hub.ownerToken), body: JSON.stringify({ id: NET, name: `Acme of ${hub.nodeId}` }) });
      assert(r.status === 201, `create on ${hub.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
    }
  });

  await test('L2: a code names its hub\'s key; a code with another key is refused before anything is said, and stays usable', async () => {
    const r = await invite(K1, 'sisainen');
    assert(r.status === 201 && /~[A-Za-z0-9_-]{22}$/.test(r.body.data.code), `the code carries a fingerprint: ${r.body.data?.code}`);
    const [token] = r.body.data.code.split('~');
    const forged = await join(A, K1, `${token}~${'A'.repeat(22)}`);
    expectRefusal(forged, 409, 'HUB_KEY_MISMATCH');
    assert((await status(A)).member.length === 0, 'A holds no membership after the refusal');
    assert(!(await peerOf(K1, A_ID)), 'K1 never heard from A');
    const real = await join(A, K1, r.body.data.code);
    assert(real.status === 201 && real.body.data.network.hub === K1_ID, `the same code joins with its own fingerprint: ${real.status} ${JSON.stringify(real.body)}`);
  });

  await test('L1: A joins K2\'s network of the same id and holds both memberships', async () => {
    const code = (await invite(K2, 'sisainen')).body.data.code;
    const j = await join(A, K2, code);
    assert(j.status === 201 && j.body.data.network.hub === K2_ID, `join K2: ${j.status} ${JSON.stringify(j.body)}`);
    const mine = (await status(A)).member.filter((m: any) => m.id === NET);
    assert(mine.length === 2 && mine.some((m: any) => m.hub === K1_ID) && mine.some((m: any) => m.hub === K2_ID), `A holds both: ${JSON.stringify(mine.map((m: any) => m.hub))}`);
    // B is a partner in K1's network (no memory copying) and internal in K2's (memory copying).
    assert((await join(B, K1, (await invite(K1, 'kumppani')).body.data.code)).status === 201, 'B joins K1 as partner');
    assert((await join(B, K2, (await invite(K2, 'sisainen')).body.data.code)).status === 201, 'B joins K2 as internal');
  });

  await test('L1: a connect that does not name the hub is refused on REST and on MCP, and no link is made', async () => {
    const rest = await A.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET, member_url: B.baseUrl }) });
    expectRefusal(rest, 409, 'NETWORK_AMBIGUOUS');
    const opAgent = await makeAgent(A.baseUrl, { name: A.ownerName, token: A.ownerToken }, ['operator:admin']);
    const op = await openSession(A.baseUrl, opAgent.token, 'A operator');
    const mcp = await callTool(op, 'aimeat_federation_network', { action: 'connect', network: NET, member_url: B.baseUrl });
    assert(mcp.isError && mcp.text.includes('NETWORK_AMBIGUOUS'), `MCP refuses too: ${mcp.text.slice(0, 300)}`);
    assert(!(await peerOf(A, B_ID)) && !(await peerOf(B, A_ID)), 'no link was made on either side');
  });

  await test('L4: A connects to B through K1 (REST), then through K2 (CLI dispatch): the link gains what K2\'s roles give', async () => {
    const one = await A.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET, hub: K1_ID, member_url: B.baseUrl }) });
    assert(one.status === 200 && one.body.data.node_id === B_ID, `connect through K1: ${one.status} ${JSON.stringify(one.body)}`);
    const after1 = await peerOf(A, B_ID);
    assert(after1?.status === 'active' && after1.replicateMemory === false, `K1's partner role copies no memory: ${JSON.stringify({ s: after1?.status, r: after1?.replicateMemory })}`);
    const def = CONNECT_CLI_TOOLS.find(d => d.name === 'aimeat_federation_network');
    assert(def, 'the CLI dispatch has the tool');
    const opAgent = await makeAgent(A.baseUrl, { name: A.ownerName, token: A.ownerToken }, ['operator:admin']);
    const client = new AimeatClient(A.baseUrl, opAgent.token);
    const two = await def.handler({ client, config: { node_url: A.baseUrl, agent: opAgent.name, owner: A.ownerName }, agentPath: encodeURIComponent(opAgent.name) },
      { action: 'connect', network: NET, hub: K2_ID, member_url: B.baseUrl } as never);
    assert(two.ok && client.lastStatus === 200, `connect through K2 on the CLI dispatch: ${client.lastStatus} ${JSON.stringify(two).slice(0, 300)}`);
    const ab = await peerOf(A, B_ID);
    const ba = await peerOf(B, A_ID);
    assert(ab?.status === 'active' && ab.replicateMemory === true, `A's link has what both give: ${JSON.stringify({ s: ab?.status, r: ab?.replicateMemory })}`);
    assert(ba?.status === 'active' && ba.replicateMemory === true, `B's link too: ${JSON.stringify({ s: ba?.status, r: ba?.replicateMemory })}`);
    const conns = (await status(A)).member.filter((m: any) => m.id === NET).map((m: any) => m.connections.find((c: any) => c.node_id === B_ID));
    assert(conns.length === 2 && conns.every((c: any) => c && !c.dropped), `both networks record the relation: ${JSON.stringify(conns)}`);
  });

  await test('L3: after a sync each membership says when its hub last confirmed the versions it holds', async () => {
    const before = Date.now();
    const s = await sync(A);
    assert(s.status === 200, `sync: ${s.status}`);
    const mine = s.body.data.member.filter((m: any) => m.id === NET);
    assert(mine.length === 2 && mine.every((m: any) => m.hub_seen_at && Math.abs(Date.parse(m.hub_seen_at) - before) < 60_000), `fresh: ${JSON.stringify(mine.map((m: any) => [m.hub, m.hub_seen_at]))}`);
  });

  await test('L4: K1 withdraws B; A\'s link keeps what K2 gives, and B is dropped only in K1\'s record', async () => {
    const rev = await withdraw(K1, B_ID);
    assert(rev.status === 200, `withdraw on K1: ${rev.status} ${JSON.stringify(rev.body)}`);
    assert((await sync(A)).status === 200, 'A syncs');
    const ab = await peerOf(A, B_ID);
    assert(ab?.status === 'active' && ab.replicateMemory === true, `the link stays with K2's part: ${JSON.stringify({ s: ab?.status, r: ab?.replicateMemory })}`);
    const st = (await status(A)).member;
    const viaK1 = st.find((m: any) => m.id === NET && m.hub === K1_ID).connections.find((c: any) => c.node_id === B_ID);
    const viaK2 = st.find((m: any) => m.id === NET && m.hub === K2_ID).connections.find((c: any) => c.node_id === B_ID);
    assert(viaK1?.dropped === 'revoked' && !viaK2?.dropped, `dropped in K1's record only: ${JSON.stringify({ viaK1, viaK2 })}`);
  });

  await test('L4: K2 withdraws B too, and A\'s link is parked', async () => {
    assert((await withdraw(K2, B_ID)).status === 200, 'withdraw on K2');
    assert((await sync(A)).status === 200, 'A syncs');
    assert((await peerOf(A, B_ID))?.status === 'suspended', 'no network gives the link anything: parked');
  });

  await test('L1: A leaves K2\'s network by naming the hub, and keeps K1\'s', async () => {
    const left = await A.json('/v1/federation/network/leave', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET, hub: K2_ID }) });
    assert(left.status === 200 && left.body.data.hub_told === true, `leave K2: ${left.status} ${JSON.stringify(left.body)}`);
    const mine = (await status(A)).member.filter((m: any) => m.id === NET);
    assert(mine.length === 1 && mine[0].hub === K1_ID, `A keeps K1's: ${JSON.stringify(mine.map((m: any) => m.hub))}`);
    assert((await peerOf(A, K1_ID))?.status === 'active', 'the link to K1 stays');
    assert(!(await status(K2)).hub[0].members.some((m: any) => m.node_id === A_ID), 'K2 no longer lists A');
  });
} finally {
  for (const s of servers) s.close();
}
finish();
