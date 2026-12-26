/**
 * @file test/e2e-federation-network-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Merging two networks: network B hands itself over to network A, its partner in an
 *   agreement (federation phase 4, 4.5, plan doc-mxmp8be9l8tj chapter 5.4, W13), between four real
 *   nodes, each its own process with its own database: K, the hub of network A; K2, the hub of network
 *   B; W and V, members of B. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. The hubs run their networks; W and V join B. K and K2 make an agreement for A and B, in which
 *        B's role insinoori gets A's role sisainen.
 *     2. On K2 a person who is neither the operator nor an owner of the network's organism cannot
 *        hand B over, nor withdraw the moved; nothing is handed over after both.
 *     3. K2's operator hands B over through their AI over MCP; K2 holds the handover going out, K
 *        holds it coming in.
 *     4. W syncs: it joins A in the role sisainen with no one-time code, K counts it a member, and
 *        K2 marks it as moved.
 *     5. A withdrawn member does not move: V joins A, leaves A, and K2 withdraws its B membership;
 *        when V syncs again, K refuses it with CREDENTIAL_REVOKED and V holds no A membership.
 *     6. K2's operator withdraws the memberships that moved; W, at its next round, finds its B
 *        membership withdrawn and leaves B, and stays a member of A.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network-handover
 * @version-history
 *   2026-12-26 — A stranger's hand-over and retire answer 404 NOT_FOUND, as for no agreement.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.5).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish, expectHiddenFromOther } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hoa-${stamp}`;
const K2_ID = `aimeat-hob-${stamp}`;
const W_ID = `aimeat-how-${stamp}`;
const V_ID = `aimeat-hov-${stamp}`;
const NET_A = `hoa-${stamp}`.slice(0, 40);
const NET_B = `hob-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const FLAGS = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const role = (id: string) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: FLAGS });

let K!: NodeProcess;
let K2!: NodeProcess;
let W!: NodeProcess;
let V!: NodeProcess;
let agreementId = '';

async function joinTo(hub: NodeProcess, network: string, roleId: string, node: NodeProcess): Promise<void> {
  const code = await hub.json(`/v1/federation/networks/${network}/invites`, { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ role: roleId }) });
  assert(code.status === 201, `invite to ${network}: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: hub.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins ${network}: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}

async function status(node: NodeProcess): Promise<any> {
  return (await node.json('/v1/federation/networks', { headers: auth(node.operator.token) })).body?.data;
}
const memberOf = async (node: NodeProcess, network: string) => ((await status(node))?.member ?? []).find((m: { id: string }) => m.id === network);
const hubOf = async (node: NodeProcess, network: string) => ((await status(node))?.hub ?? []).find((n: { id: string }) => n.id === network);
const agreementOn = async (node: NodeProcess, network: string) =>
  (await node.json(`/v1/federation/networks/${network}/agreements`, { headers: auth(node.operator.token) })).body?.data?.agreements?.find((a: { id: string }) => a.id === agreementId);

const sync = async (node: NodeProcess) => {
  const s = await node.json('/v1/federation/network/sync', { method: 'POST', headers: auth(node.operator.token), body: '{}' });
  assert(s.status === 200, `${node.nodeId} syncs: ${s.status}`);
};

// Port blocks: 32500 and the journey's three (a lane runs one suite at a time).
console.log('\n=== One network handed over to another: four real nodes ===\n');

try {
  await test('the hubs run their networks, W and V join B, and K and K2 make an agreement', async () => {
    const env = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' };
    [K, K2, W, V] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `nhohuba${stamp}`, env }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K2_ID, operatorName: `nhohubb${stamp}`, env }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: W_ID, operatorName: `nhomemw${stamp}`, env }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: V_ID, operatorName: `nhomemv${stamp}`, env }),
    ]);
    for (const [hub, id, r] of [[K, NET_A, 'sisainen'], [K2, NET_B, 'insinoori']] as const) {
      const made = await hub.json('/v1/federation/networks', { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ id, name: id, roles: [role(r)] }) });
      assert(made.status === 201, `network ${id}: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    }
    await joinTo(K2, NET_B, 'insinoori', W);
    await joinTo(K2, NET_B, 'insinoori', V);
    const proposed = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'sisainen' }, valid_days: 30 }) });
    assert(proposed.status === 200, `K proposes: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 300)}`);
    agreementId = proposed.body.data.agreement.id;
    const approved = await K2.json(`/v1/federation/agreements/${agreementId}/approve`, { method: 'POST', headers: auth(K2.operator.token), body: JSON.stringify({ map: { sisainen: 'insinoori' } }) });
    assert(approved.status === 200 && approved.body.data.agreement.state === 'active', `K2 approves: ${approved.status} ${JSON.stringify(approved.body).slice(0, 300)}`);
  });

  await test('on K2 a stranger can neither hand B over nor withdraw the moved, and nothing is handed over', async () => {
    const stranger = await registerOwner(K2.baseUrl, `nhostranger${stamp}`);
    const handOver = await K2.json(`/v1/federation/agreements/${agreementId}/hand-over`, { method: 'POST', headers: auth(stranger.token), body: '{}' });
    expectHiddenFromOther(handOver, 'another account');
    assert(handOver.body.error?.code === 'NOT_FOUND', `a stranger cannot hand over: ${handOver.status} ${JSON.stringify(handOver.body?.error)}`);
    const retire = await K2.json(`/v1/federation/agreements/${agreementId}/retire`, { method: 'POST', headers: auth(stranger.token), body: '{}' });
    expectHiddenFromOther(retire, 'another account');
    assert(retire.body.error?.code === 'NOT_FOUND', `nor withdraw the moved: ${retire.status} ${JSON.stringify(retire.body?.error)}`);
    const onK2 = await agreementOn(K2, NET_B);
    assert(onK2?.state === 'active' && onK2.handed === null && !onK2.handover, `nothing handed over: ${JSON.stringify(onK2).slice(0, 200)}`);
  });

  await test('K2\'s operator hands B over through their AI; K2 holds it going out, K coming in', async () => {
    const ai = await makeAgent(K2.baseUrl, K2.operator, ['organism:read', 'organism:write', 'operator:admin'], `nhoai${stamp}`.slice(0, 30));
    const session = await openSession(K2.baseUrl, ai.token, 'nho-k2');
    const handed = await callTool(session, 'aimeat_network_agreement', { action: 'hand_over', agreement: agreementId });
    assert(!handed.isError && handed.data.agreement.handover && handed.data.partner_told === true, `K2 hands over: ${handed.text.slice(0, 300)}`);
    assert((await agreementOn(K2, NET_B))?.handed === 'out', 'K2 holds it going out');
    assert((await agreementOn(K, NET_A))?.handed === 'in', 'K holds it coming in');
  });

  await test('W syncs: it joins A in the mapped role with no code, K counts it, and K2 marks it moved', async () => {
    await sync(W);
    const a = await memberOf(W, NET_A);
    assert(a && a.hub === K_ID && a.role === 'sisainen', `W is a member of A: ${JSON.stringify(a).slice(0, 300)}`);
    const onK = await hubOf(K, NET_A);
    assert(onK?.members.some((m: any) => m.node_id === W_ID && m.role === 'sisainen'), `K counts W: ${JSON.stringify(onK?.members)}`);
    const onK2 = await hubOf(K2, NET_B);
    const w = onK2?.members.find((m: any) => m.node_id === W_ID);
    assert(w?.moved_to === `${NET_A}@${K_ID}` && onK2.moved === 1, `K2 marks W moved: ${JSON.stringify(onK2?.members)}`);
  });

  await test('a withdrawn member does not move: K refuses V with CREDENTIAL_REVOKED', async () => {
    await sync(V);
    assert((await memberOf(V, NET_A))?.role === 'sisainen', 'V joined A');
    const left = await V.json('/v1/federation/network/leave', { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ network: NET_A }) });
    assert(left.status === 200, `V leaves A: ${left.status} ${JSON.stringify(left.body).slice(0, 200)}`);
    const withdrawn = await K2.json(`/v1/federation/networks/${NET_B}/members/${V_ID}`, { method: 'DELETE', headers: auth(K2.operator.token) });
    assert(withdrawn.status === 200, `K2 withdraws V: ${withdrawn.status} ${JSON.stringify(withdrawn.body).slice(0, 200)}`);
    await sync(V);
    assert(!(await memberOf(V, NET_A)), `V holds no A membership: ${JSON.stringify(await memberOf(V, NET_A)) ?? ''}`);
    const refused = (await memberOf(V, NET_B))?.agreements?.find((a: any) => a.id === agreementId)?.handover_refused;
    assert(refused?.code === 'CREDENTIAL_REVOKED', `K refused V with CREDENTIAL_REVOKED, and V's operator sees it: ${JSON.stringify(refused)}`);
    const onK = await hubOf(K, NET_A);
    assert(!onK?.members.some((m: any) => m.node_id === V_ID), `K holds no live membership for V: ${JSON.stringify(onK?.members)}`);
  });

  await test('K2 withdraws the moved; W then leaves B and stays a member of A', async () => {
    const retired = await K2.json(`/v1/federation/agreements/${agreementId}/retire`, { method: 'POST', headers: auth(K2.operator.token), body: '{}' });
    assert(retired.status === 200 && retired.body.data.withdrawn === 1 && retired.body.data.remaining === 0, `K2 withdraws W: ${retired.status} ${JSON.stringify(retired.body).slice(0, 300)}`);
    assert(((await hubOf(K2, NET_B))?.members ?? []).length === 0, 'B has no live membership');
    await sync(W);
    assert(!(await memberOf(W, NET_B)), `W left B: ${(JSON.stringify(await memberOf(W, NET_B)) ?? '').slice(0, 200)}`);
    assert((await memberOf(W, NET_A))?.role === 'sisainen', 'W stays a member of A');
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(K2), stopNodeProcess(W), stopNodeProcess(V)]);
}

finish();
