/**
 * @file test/e2e-federation-network-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two networks trust each other through a network agreement (federation phase 4, 4.4,
 *   plan doc-mxmp8be9l8tj chapter 5, decisions W9 to W11), between five real nodes, each its own
 *   process with its own database: K, the hub of network A; K2, the hub of networks B and C; H, a
 *   member of A; W, a member of B; Y, a member of C. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. The hubs run their networks; H, W and Y join theirs.
 *     2. On K a person who is neither the operator nor an owner of the network's organism is refused,
 *        a map naming a role A does not have is refused, and K holds no agreement after both.
 *     3. K proposes an agreement to K2 for A and B; K2 holds it waiting, and a person of K2 who is not
 *        its decider can neither approve, refuse nor end it; K2's operator approves it
 *        through their AI over MCP with B's map. Both hubs hold it active, doubly signed.
 *     4. H and W sync: each holds the agreement and the partner network's withdrawals.
 *     5. H connects to W across the agreement: both hold an active link, and H's record names the
 *        agreement and W's role in B mapped to A's role.
 *     6. Y, of network C, which has no agreement with A, cannot connect to H: trust does not pass on.
 *     7. K ends the agreement; after their sync H and W drop the link across it.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network-agreement
 * @version-history
 *   2026-12-26 — A stranger's approve, refuse and end answer 404 NOT_FOUND, as for no agreement.
 *   2026-12-23 — Approve and refuse at the same moment leave one state on both hubs; a refused proposal is
 *     closed on both (security review portion 47).
 *   2026-12-16 — The reader's MCP list carries `handed` (null), as the REST list (portion 17 coherence remark
 *     23). Failed on the old code at "the MCP list says handed as REST does": the field was missing.
 *   2026-12-16 — An AI of K2's operator without organism:write lists the agreements and is refused approve
 *     and refuse over MCP as on REST; the proposal still waits (security review portion 17, F-0e4baa9f97).
 *     Failed on the old code at "the reader cannot approve over MCP": the approve ran.
 *   v1.1.0 — 2026-12-14 — A stranger on K2 is refused approve, refuse and end of the waiting proposal.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish, expectHiddenFromOther } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-a-${stamp}`;
const K2_ID = `aimeat-hub-b-${stamp}`;
const H_ID = `aimeat-mem-h-${stamp}`;
const W_ID = `aimeat-mem-w-${stamp}`;
const Y_ID = `aimeat-mem-y-${stamp}`;
const NET_A = `neta-${stamp}`.slice(0, 40);
const NET_B = `netb-${stamp}`.slice(0, 40);
const NET_C = `netc-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const FLAGS = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const role = (id: string) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: FLAGS });

let K!: NodeProcess;
let K2!: NodeProcess;
let H!: NodeProcess;
let W!: NodeProcess;
let Y!: NodeProcess;
let agreementId = '';

async function joinTo(hub: NodeProcess, network: string, roleId: string, node: NodeProcess): Promise<void> {
  const code = await hub.json(`/v1/federation/networks/${network}/invites`, { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ role: roleId }) });
  assert(code.status === 201, `invite to ${network}: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: hub.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins ${network}: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}

async function memberOf(node: NodeProcess, network: string): Promise<any> {
  const status = await node.json('/v1/federation/networks', { headers: auth(node.operator.token) });
  return (status.body?.data?.member ?? []).find((m: { id: string }) => m.id === network);
}

const sync = async (node: NodeProcess) => {
  const s = await node.json('/v1/federation/network/sync', { method: 'POST', headers: auth(node.operator.token), body: '{}' });
  assert(s.status === 200, `${node.nodeId} syncs: ${s.status}`);
};

// Port blocks: 32500 and the journey's four (a lane runs one suite at a time).
console.log('\n=== Two networks under one agreement: five real nodes ===\n');

try {
  await test('the hubs run their networks; H, W and Y join theirs', async () => {
    const env = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' };
    [K, K2, H, W, Y] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `naghuba${stamp}`, env }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K2_ID, operatorName: `naghubb${stamp}`, env }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: H_ID, operatorName: `nagmemh${stamp}`, env }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: W_ID, operatorName: `nagmemw${stamp}`, env }),
      startNodeProcess({ port: suitePort(31800, RUNNER_BASE), nodeId: Y_ID, operatorName: `nagmemy${stamp}`, env }),
    ]);
    for (const [hub, id, roles] of [[K, NET_A, [role('sisainen')]], [K2, NET_B, [role('insinoori')]], [K2, NET_C, [role('vieras')]]] as const) {
      const made = await hub.json('/v1/federation/networks', { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ id, name: id, roles }) });
      assert(made.status === 201, `network ${id}: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    }
    await joinTo(K, NET_A, 'sisainen', H);
    await joinTo(K2, NET_B, 'insinoori', W);
    await joinTo(K2, NET_C, 'vieras', Y);
  });

  await test('on K a stranger and a map naming a role A lacks are refused, and K holds no agreement after both', async () => {
    const stranger = await registerOwner(K.baseUrl, `nagstranger${stamp}`);
    const list = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { headers: auth(stranger.token) });
    assert(list.status === 403 && list.body.error?.code === 'NOT_THE_DECIDER', `a stranger cannot list: ${list.status} ${JSON.stringify(list.body?.error)}`);
    const propose = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'sisainen' } }) });
    assert(propose.status === 403 && propose.body.error?.code === 'NOT_THE_DECIDER', `nor propose: ${propose.status} ${JSON.stringify(propose.body?.error)}`);
    const badMap = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'johtaja' } }) });
    assert(badMap.status === 400 && badMap.body.error?.code === 'VALIDATION_ERROR', `a role A lacks is refused: ${badMap.status} ${JSON.stringify(badMap.body?.error)}`);
    const held = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { headers: auth(K.operator.token) });
    assert(held.status === 200 && held.body.data.agreements.length === 0, `no agreement on K: ${JSON.stringify(held.body?.data)}`);
  });

  await test('K proposes; K2 holds it waiting; K2\'s operator approves through their AI; both hold it active', async () => {
    const proposed = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'sisainen' }, valid_days: 30 }) });
    assert(proposed.status === 200 && proposed.body.data.agreement.state === 'proposed', `K proposes: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 300)}`);
    agreementId = proposed.body.data.agreement.id;
    // To a person of K2 with no relation to its network the proposal answers as one that does not exist; it still waits after all three.
    const stranger = await registerOwner(K2.baseUrl, `nagstrangerb${stamp}`);
    const approve = await K2.json(`/v1/federation/agreements/${agreementId}/approve`, { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ map: { sisainen: 'insinoori' } }) });
    expectHiddenFromOther(approve, 'another account');
    assert(approve.body.error?.code === 'NOT_FOUND', `a stranger cannot approve: ${approve.status} ${JSON.stringify(approve.body?.error)}`);
    const refuseIt = await K2.json(`/v1/federation/agreements/${agreementId}/refuse`, { method: 'POST', headers: auth(stranger.token), body: '{}' });
    expectHiddenFromOther(refuseIt, 'another account');
    assert(refuseIt.body.error?.code === 'NOT_FOUND', `nor refuse: ${refuseIt.status} ${JSON.stringify(refuseIt.body?.error)}`);
    const endIt = await K2.json(`/v1/federation/agreements/${agreementId}/end`, { method: 'POST', headers: auth(stranger.token), body: '{}' });
    expectHiddenFromOther(endIt, 'another account');
    assert(endIt.body.error?.code === 'NOT_FOUND', `nor end: ${endIt.status} ${JSON.stringify(endIt.body?.error)}`);
    const still = (await K2.json(`/v1/federation/networks/${NET_B}/agreements`, { headers: auth(K2.operator.token) })).body.data.agreements.find((a: { id: string }) => a.id === agreementId);
    assert(still?.state === 'asked', `it still waits on K2: ${JSON.stringify(still).slice(0, 200)}`);
    // F-0e4baa9f97: an AI of K2's operator that its owner gave organism:read but not organism:write lists
    // the agreements, and is refused approve and refuse over MCP as on REST; the proposal still waits.
    const reader = await makeAgent(K2.baseUrl, K2.operator, ['organism:read', 'operator:admin'], `nagread${stamp}`.slice(0, 30));
    const readerSession = await openSession(K2.baseUrl, reader.token, 'nag-k2-read');
    const listed = await callTool(readerSession, 'aimeat_network_agreement', { action: 'list', network: NET_B });
    assert(!listed.isError && listed.data.agreements.some((a: { id: string }) => a.id === agreementId), `the reader lists them: ${listed.text.slice(0, 300)}`);
    // Remark 23: the MCP list is the REST list's view, `handed` included (null: nothing handed over).
    const listedOne = listed.data.agreements.find((a: { id: string }) => a.id === agreementId);
    assert(listedOne?.handed === null, `the MCP list says handed as REST does: ${JSON.stringify(listedOne).slice(0, 300)}`);
    const readerApprove = await callTool(readerSession, 'aimeat_network_agreement', { action: 'approve', agreement: agreementId, map: { sisainen: 'insinoori' } });
    assert(readerApprove.isError && /SCOPE_DENIED/.test(readerApprove.text) && /organism:write/.test(readerApprove.text), `the reader cannot approve over MCP: ${readerApprove.text.slice(0, 300)}`);
    const readerRefuse = await callTool(readerSession, 'aimeat_network_agreement', { action: 'refuse', agreement: agreementId });
    assert(readerRefuse.isError && /SCOPE_DENIED/.test(readerRefuse.text), `nor refuse: ${readerRefuse.text.slice(0, 300)}`);
    const readerRest = await K2.json(`/v1/federation/agreements/${agreementId}/approve`, { method: 'POST', headers: auth(reader.token), body: JSON.stringify({ map: { sisainen: 'insinoori' } }) });
    assert(readerRest.status === 403, `nor approve on REST: ${readerRest.status} ${JSON.stringify(readerRest.body?.error)}`);
    const stillAfterReader = (await K2.json(`/v1/federation/networks/${NET_B}/agreements`, { headers: auth(K2.operator.token) })).body.data.agreements.find((a: { id: string }) => a.id === agreementId);
    assert(stillAfterReader?.state === 'asked', `it still waits on K2 after the reader: ${JSON.stringify(stillAfterReader).slice(0, 200)}`);
    // The operator's AI: an agent of K2's operator holding the operator word.
    const ai = await makeAgent(K2.baseUrl, K2.operator, ['organism:read', 'organism:write', 'operator:admin'], `nagai${stamp}`.slice(0, 30));
    const session = await openSession(K2.baseUrl, ai.token, 'nag-k2');
    const waiting = await callTool(session, 'aimeat_network_agreement', { action: 'list', network: NET_B });
    assert(!waiting.isError && waiting.data.agreements.some((a: { id: string; state: string }) => a.id === agreementId && a.state === 'asked'), `K2 holds it waiting: ${waiting.text.slice(0, 300)}`);
    const approved = await callTool(session, 'aimeat_network_agreement', { action: 'approve', agreement: agreementId, map: { sisainen: 'insinoori' } });
    assert(!approved.isError && approved.data.agreement.state === 'active', `K2 approves: ${approved.text.slice(0, 300)}`);
    const onK = (await K.json(`/v1/federation/networks/${NET_A}/agreements`, { headers: auth(K.operator.token) })).body.data.agreements[0];
    assert(onK.state === 'active' && Object.keys(onK.signed?.signatures ?? {}).sort().join() === [K_ID, K2_ID].sort().join(), `K holds it signed by both: ${JSON.stringify(onK).slice(0, 300)}`);
  });

  await test('H and W sync: each holds the agreement and the partner network\'s withdrawals', async () => {
    await sync(H);
    await sync(W);
    const h = await memberOf(H, NET_A);
    const w = await memberOf(W, NET_B);
    assert(h?.agreements?.some((a: any) => a.id === agreementId && !a.ended && a.partner_revocations_at), `H holds it: ${JSON.stringify(h?.agreements)}`);
    assert(w?.agreements?.some((a: any) => a.id === agreementId && !a.ended && a.partner_revocations_at), `W holds it: ${JSON.stringify(w?.agreements)}`);
  });

  await test('H connects to W across the agreement, and both hold the link', async () => {
    const linked = await H.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ network: NET_A, member_url: W.baseUrl, agreement: agreementId }) });
    assert(linked.status === 200 && linked.body.data.node_id === W_ID, `H connects: ${linked.status} ${JSON.stringify(linked.body).slice(0, 300)}`);
    const h = await memberOf(H, NET_A);
    const toW = h.connections.find((c: any) => c.node_id === W_ID);
    assert(toW && toW.agreement === agreementId && toW.role === 'sisainen' && toW.partner_role === 'insinoori' && !toW.dropped, `H's record: ${JSON.stringify(toW)}`);
    const w = await memberOf(W, NET_B);
    const toH = w.connections.find((c: any) => c.node_id === H_ID);
    assert(toH && toH.agreement === agreementId && toH.role === 'insinoori' && toH.partner_role === 'sisainen' && !toH.dropped, `W's record: ${JSON.stringify(toH)}`);
  });

  await test('Y, of a network with no agreement with A, cannot connect to H', async () => {
    await sync(Y);
    const refused = await Y.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(Y.operator.token), body: JSON.stringify({ network: NET_C, member_url: H.baseUrl, agreement: agreementId }) });
    assert(refused.status === 404 && refused.body.error?.code === 'NO_AGREEMENT', `Y is refused: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    const h = await memberOf(H, NET_A);
    assert(!h.connections.some((c: any) => c.node_id === Y_ID), `H holds no link to Y: ${JSON.stringify(h.connections)}`);
  });

  await test('K ends the agreement; after their sync H and W drop the link across it', async () => {
    const ended = await K.json(`/v1/federation/agreements/${agreementId}/end`, { method: 'POST', headers: auth(K.operator.token), body: '{}' });
    assert(ended.status === 200 && ended.body.data.agreement.state === 'ended' && ended.body.data.partner_told === true, `K ends it: ${ended.status} ${JSON.stringify(ended.body).slice(0, 300)}`);
    const onK2 = (await K2.json(`/v1/federation/networks/${NET_B}/agreements`, { headers: auth(K2.operator.token) })).body.data.agreements.find((a: any) => a.id === agreementId);
    assert(onK2?.state === 'ended', `K2 holds it ended: ${JSON.stringify(onK2).slice(0, 200)}`);
    await sync(H);
    await sync(W);
    const toW = (await memberOf(H, NET_A)).connections.find((c: any) => c.node_id === W_ID);
    assert(toW?.dropped === 'agreement', `H dropped the link: ${JSON.stringify(toW)}`);
    const toH = (await memberOf(W, NET_B)).connections.find((c: any) => c.node_id === H_ID);
    assert(toH?.dropped === 'agreement', `W dropped the link: ${JSON.stringify(toH)}`);
  });

  await test('a second proposal: K2 approves and refuses it at the same moment, one of the two decides, and both hubs hold the same state', async () => {
    const proposed = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'sisainen' }, valid_days: 30 }) });
    assert(proposed.status === 200, `K proposes again: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 300)}`);
    const id = proposed.body.data.agreement.id as string;
    const decide = (what: string, body: unknown) => K2.json(`/v1/federation/agreements/${id}/${what}`, { method: 'POST', headers: auth(K2.operator.token), body: JSON.stringify(body) });
    const [approved, refused] = await Promise.all([decide('approve', { map: { sisainen: 'insinoori' } }), decide('refuse', {})]);
    assert([approved, refused].filter(r => r.status === 200).length === 1, `one decision holds: ${approved.status} ${JSON.stringify(approved.body?.error)} / ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    const wanted = approved.status === 200 ? 'active' : 'refused';
    const stateAt = async (hub: NodeProcess, network: string) =>
      (await hub.json(`/v1/federation/networks/${network}/agreements`, { headers: auth(hub.operator.token) })).body.data.agreements.find((a: { id: string }) => a.id === id)?.state;
    assert(await stateAt(K2, NET_B) === wanted && await stateAt(K, NET_A) === wanted, `both hubs say ${wanted}: K2 ${await stateAt(K2, NET_B)}, K ${await stateAt(K, NET_A)}`);
  });

  await test('a proposal that K2 refuses is closed on both hubs, and cannot be approved after', async () => {
    const proposed = await K.json(`/v1/federation/networks/${NET_A}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: NET_B, map: { insinoori: 'sisainen' }, valid_days: 30 }) });
    assert(proposed.status === 200, `K proposes: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 300)}`);
    const id = proposed.body.data.agreement.id as string;
    const refused = await K2.json(`/v1/federation/agreements/${id}/refuse`, { method: 'POST', headers: auth(K2.operator.token), body: '{}' });
    assert(refused.status === 200 && refused.body.data.agreement.state === 'refused', `K2 refuses: ${refused.status} ${JSON.stringify(refused.body).slice(0, 300)}`);
    const late = await K2.json(`/v1/federation/agreements/${id}/approve`, { method: 'POST', headers: auth(K2.operator.token), body: JSON.stringify({ map: { sisainen: 'insinoori' } }) });
    assert(late.status === 404 && late.body.error?.code === 'NOT_FOUND', `an approval after it is refused: ${late.status} ${JSON.stringify(late.body?.error)}`);
    for (const [hub, network] of [[K, NET_A], [K2, NET_B]] as const) {
      const held = (await hub.json(`/v1/federation/networks/${network}/agreements`, { headers: auth(hub.operator.token) })).body.data.agreements.find((a: { id: string }) => a.id === id);
      assert(held?.state === 'refused', `${hub.nodeId} holds it refused: ${JSON.stringify(held).slice(0, 200)}`);
    }
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(K2), stopNodeProcess(H), stopNodeProcess(W), stopNodeProcess(Y)]);
}

finish();
