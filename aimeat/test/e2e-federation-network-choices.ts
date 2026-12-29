/**
 * @file test/e2e-federation-network-choices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The choices of the person who runs a network of servers (security review portion 47, F1b),
 *   between four real nodes, each its own process with its own database: K, the hub of network A; K2, the
 *   hub of network B; W and V, members of B. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. K approves the agreement between A and B with "ask me before a handover". K2 is not told of it.
 *     2. A person who is not a decider of A can neither change the choice nor answer a handover.
 *     3. K2 hands B over: K holds it waiting with the number of servers per role, K's operator gets one
 *        notification, and W's next round joins nothing and says that A has not decided.
 *     4. K's operator refuses through their AI over MCP: K2 reads the refusal, and W stays in B alone.
 *     5. K's operator accepts after all through the CLI handler: K2 reads it, W joins A in the mapped role
 *        with no code, and the choice has nothing left to decide.
 *     6. The rules: a preview names what differs and a digest; a publish with the digest of an old preview
 *        publishes nothing and answers the new difference; the new digest publishes; a publish with no
 *        digest still publishes and says when that ends.
 *     7. A withdrawal as always: W comes back with a code that names nobody, and, withdrawn from the open
 *        role, through that role with no code.
 *     8. A withdrawal "only with a new code": the open role and a code made before are refused, the network
 *        lists W, and a code that names W admits it and takes it off the list.
 *     9. Removing a server: the answer names the networks it is still a member of; the networks named are
 *        withdrawn in the same step; a network the node does not run is refused and nothing is removed.
 *
 *   Every choice is made on REST, through the node's MCP tool and through the tool's CLI handler in turn.
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network-choices
 * @version-history
 *   2026-12-29 — A publish with an empty body answers DIGEST_REQUIRED too (node 5.0.0).
 *   2026-12-28 — A publish without a digest is refused (node 5.0.0); the test asserted that it passed.
 *   2026-12-26 — A stranger's choice, accept and refuse answer 404 NOT_FOUND, as for no agreement; a member
 *     of the network's organism still reads NOT_THE_DECIDER.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type ToolAnswer } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { sameJson } from './helpers/same-json.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish, expectHiddenFromOther } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-nca-${stamp}`;
const K2_ID = `aimeat-ncb-${stamp}`;
const W_ID = `aimeat-ncw-${stamp}`;
const V_ID = `aimeat-ncv-${stamp}`;
const NET_A = `nca-${stamp}`.slice(0, 40);
const NET_B = `ncb-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const FLAGS = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const role = (id: string) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: FLAGS });
const OPEN = { id: 'avoin', name: 'Open', tier: 'contact', ttl_days: 30, connects_to: '*', flags: { shareCatalogue: true }, join: 'open' };

let K!: NodeProcess;
let K2!: NodeProcess;
let W!: NodeProcess;
let V!: NodeProcess;
let ai!: McpSession;
let agreementId = '';

const call = (node: NodeProcess, method: string, path: string, body?: unknown, token = node.operator.token) =>
  node.json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

const status = async (node: NodeProcess): Promise<any> => (await call(node, 'GET', '/v1/federation/networks')).body?.data;
const memberOf = async (node: NodeProcess, network: string) => ((await status(node))?.member ?? []).find((m: { id: string }) => m.id === network);
const hubOf = async (node: NodeProcess, network: string) => ((await status(node))?.hub ?? []).find((n: { id: string }) => n.id === network);
const roleIn = async (node: NodeProcess, network: string, nodeId: string) => (await hubOf(node, network))?.members.find((m: any) => m.node_id === nodeId)?.role;
const agreementOn = async (node: NodeProcess, network: string) =>
  (await call(node, 'GET', `/v1/federation/networks/${network}/agreements`)).body?.data?.agreements?.find((a: { id: string }) => a.id === agreementId);
const refusedHandover = async (node: NodeProcess) => (await memberOf(node, NET_B))?.agreements?.find((a: any) => a.id === agreementId)?.handover_refused;

const sync = async (node: NodeProcess) => {
  const s = await call(node, 'POST', '/v1/federation/network/sync', {});
  assert(s.status === 200, `${node.nodeId} syncs: ${s.status}`);
};
async function codeFor(hub: NodeProcess, network: string, roleId: string, nodeId?: string): Promise<string> {
  const code = await call(hub, 'POST', `/v1/federation/networks/${network}/invites`, { role: roleId, ...(nodeId ? { node_id: nodeId } : {}) });
  assert(code.status === 201, `invite to ${network}: ${said(code)}`);
  return code.body.data.code;
}
const join = (node: NodeProcess, hub: NodeProcess, how: { code: string } | { network: string }) =>
  call(node, 'POST', '/v1/federation/network/join', { hub_url: hub.baseUrl, ...how });

/** The operator's AI on K, through the tool's CLI handler. */
async function onCli(tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await callToolOnCli(ai, tool, args);
  assert(answer !== null, `${tool} has a CLI handler`);
  return answer!;
}

/** Write one role row of network A's organism, as its owner edits it in the workspace. */
async function editRole(r: ReturnType<typeof role>, change: Record<string, unknown>): Promise<void> {
  const net = await hubOf(K, NET_A);
  const { id, ...body } = { ...r, ...change };
  const edit = await call(K, 'POST', `/v1/organisms/${net.organism_id}/workspace/rows/network-role?ws=${net.roles_workspace}`, { row_id: id, body });
  assert(edit.status === 200, `edit the role ${id}: ${said(edit)}`);
}

console.log('\n=== What the person who runs a network of servers chooses: four real nodes ===\n');

try {
  await test('W and V join B, and K approves the agreement with "ask me before a handover"; K2 is not told of the choice', async () => {
    const env = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' };
    [K, K2, W, V] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `ncohuba${stamp}`, env }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K2_ID, operatorName: `ncohubb${stamp}`, env }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: W_ID, operatorName: `ncomemw${stamp}`, env }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: V_ID, operatorName: `ncomemv${stamp}`, env }),
    ]);
    const agent = await makeAgent(K.baseUrl, K.operator, ['organism:read', 'organism:write', 'operator:admin'], `ncoai${stamp}`.slice(0, 30));
    ai = await openSession(K.baseUrl, agent.token, 'nco-k');
    for (const [hub, id, roles] of [[K, NET_A, [role('sisainen'), OPEN]], [K2, NET_B, [role('insinoori')]]] as const) {
      const made = await call(hub, 'POST', '/v1/federation/networks', { id, name: id, roles });
      assert(made.status === 201, `network ${id}: ${said(made)}`);
    }
    for (const node of [W, V]) {
      const joined = await join(node, K2, { code: await codeFor(K2, NET_B, 'insinoori') });
      assert(joined.status === 201, `${node.nodeId} joins B: ${said(joined)}`);
    }
    const proposed = await call(K2, 'POST', `/v1/federation/networks/${NET_B}/agreements`, { partner_url: K.baseUrl, partner_network: NET_A, map: { sisainen: 'insinoori' }, valid_days: 30 });
    assert(proposed.status === 200, `K2 proposes: ${said(proposed)}`);
    agreementId = proposed.body.data.agreement.id;
    const approved = await call(K, 'POST', `/v1/federation/agreements/${agreementId}/approve`, { map: { insinoori: 'sisainen' }, ask_handover: true });
    assert(approved.status === 200 && approved.body.data.agreement.state === 'active', `K approves: ${said(approved)}`);
    assert((await agreementOn(K, NET_A))?.ask_handover === true, 'K holds the choice');
    const other = await agreementOn(K2, NET_B);
    assert(other?.state === 'active' && !('ask_handover' in other), `K2 is not told of it: ${JSON.stringify(other).slice(0, 300)}`);
  });

  await test('The choice is changed over MCP and through the CLI handler, and a person who does not decide for A changes nothing', async () => {
    const off = await callTool(ai, 'aimeat_network_agreement', { action: 'handover_choice', agreement: agreementId, ask_handover: false });
    assert(!off.isError && (await agreementOn(K, NET_A))?.ask_handover === false, `off over MCP: ${off.text.slice(0, 300)}`);
    const on = await onCli('aimeat_network_agreement', { action: 'handover_choice', agreement: agreementId, ask_handover: true });
    assert(!on.isError && (await agreementOn(K, NET_A))?.ask_handover === true, `on through the CLI: ${on.text.slice(0, 300)}`);
    const early = await call(K, 'POST', `/v1/federation/agreements/${agreementId}/handover-accept`, {});
    assert(early.status === 404 && early.body.error?.code === 'NO_HANDOVER', `nothing to accept yet: ${said(early)}`);
    const stranger = await registerOwner(K.baseUrl, `ncostranger${stamp}`);
    const headers = auth(stranger.token);
    const choice = await K.json(`/v1/federation/agreements/${agreementId}/handover-choice`, { method: 'PUT', headers, body: '{"ask_handover":false}' });
    expectHiddenFromOther(choice, 'another account');
    expectRefusal(choice, 404, 'NOT_FOUND');
    const accept = await K.json(`/v1/federation/agreements/${agreementId}/handover-accept`, { method: 'POST', headers, body: '{}' });
    expectHiddenFromOther(accept, 'another account');
    expectRefusal(accept, 404, 'NOT_FOUND');
    const refuse = await K.json(`/v1/federation/agreements/${agreementId}/handover-refuse`, { method: 'POST', headers, body: '{}' });
    expectHiddenFromOther(refuse, 'another account');
    expectRefusal(refuse, 404, 'NOT_FOUND');
    // A member of the network's organism may know of the agreement, so they read why they are refused.
    const organism = (await hubOf(K, NET_A)).organism_id;
    const member = await call(K, 'POST', `/v1/organisms/${organism}/members`, { ghii: stranger.name });
    assert(member.status === 201, `the person joins the network's organism: ${said(member)}`);
    const asMember = await K.json(`/v1/federation/agreements/${agreementId}/handover-choice`, { method: 'PUT', headers, body: '{"ask_handover":false}' });
    expectRefusal(asMember, 403, 'NOT_THE_DECIDER');
    const preview = await K.json(`/v1/federation/networks/${NET_A}/publish/preview`, { method: 'GET', headers });
    expectRefusal(preview, 403);
    const now = await agreementOn(K, NET_A);
    assert(now?.ask_handover === true && !now.handover_decision, `nothing changed: ${JSON.stringify(now).slice(0, 300)}`);
  });

  await test('K2 hands B over: it waits on K with the servers per role, the operator is told once, and W joins nothing', async () => {
    const handed = await call(K2, 'POST', `/v1/federation/agreements/${agreementId}/hand-over`, {});
    assert(handed.status === 200 && handed.body.data.agreement.handover_answer?.state === 'waiting', `K2 learns that A decides first: ${said(handed)}`);
    const again = await call(K2, 'POST', `/v1/federation/agreements/${agreementId}/hand-over`, {});
    assert(again.status === 200, `handing over twice answers the first: ${said(again)}`);
    const w = (await agreementOn(K, NET_A))?.handover_waits;
    assert(w?.joining === 2 && w.counted_from === 'hub' && w.servers.length === 1 && w.servers[0].their_role === 'insinoori' && w.servers[0].role === 'sisainen' && w.servers[0].count === 2, `K says what would join: ${JSON.stringify(w)}`);
    const inbox = (await call(K, 'GET', '/v1/notifications')).body?.data?.notifications ?? [];
    const asked = inbox.filter((n: any) => n.type === 'network_handover_ask');
    assert(asked.length === 1 && asked[0].actions?.some((a: any) => a.endpoint?.endsWith(`/agreements/${agreementId}/handover-accept`)), `one notification with its answers: ${JSON.stringify(asked).slice(0, 500)}`);
    await sync(W);
    assert(!(await memberOf(W, NET_A)) && !(await roleIn(K, NET_A, W_ID)), 'W joined nothing, on W and on K');
    assert((await memberOf(W, NET_B))?.role === 'insinoori' && await roleIn(K2, NET_B, W_ID) === 'insinoori', 'W keeps its place in B');
    assert((await refusedHandover(W))?.code === 'HANDOVER_WAITS', `W says that A has not decided: ${JSON.stringify(await refusedHandover(W))}`);
  });

  await test('K refuses through the operator\'s AI over MCP: K2 reads it, and W stays in B alone', async () => {
    const no = await callTool(ai, 'aimeat_network_agreement', { action: 'handover_refuse', agreement: agreementId });
    assert(!no.isError && no.data.partner_told === true, `refused over MCP: ${no.text.slice(0, 300)}`);
    assert((await agreementOn(K2, NET_B))?.handover_answer?.state === 'refused', 'K2 reads the refusal');
    await sync(W);
    assert(!(await memberOf(W, NET_A)) && !(await roleIn(K, NET_A, W_ID)), 'W is not in A');
    assert((await memberOf(W, NET_B))?.role === 'insinoori', 'W keeps its place in B');
    assert((await refusedHandover(W))?.code === 'HANDOVER_REFUSED', `W carries the refusal: ${JSON.stringify(await refusedHandover(W))}`);
  });

  await test('K accepts after all through the CLI handler: W joins A with no code, and nothing is left to decide', async () => {
    const yes = await onCli('aimeat_network_agreement', { action: 'handover_accept', agreement: agreementId });
    assert(!yes.isError && yes.data.partner_told === true, `accepted through the CLI: ${yes.text.slice(0, 300)}`);
    assert((await agreementOn(K2, NET_B))?.handover_answer?.state === 'accepted', 'K2 reads the yes');
    await sync(W);
    await sync(V);
    assert((await memberOf(W, NET_A))?.role === 'sisainen' && await roleIn(K, NET_A, W_ID) === 'sisainen' && await roleIn(K, NET_A, V_ID) === 'sisainen', 'W and V joined A in the mapped role');
    assert((await hubOf(K2, NET_B))?.moved === 2, 'K2 marks both moved');
    const late = await call(K, 'POST', `/v1/federation/agreements/${agreementId}/handover-refuse`, {});
    assert(late.status === 409 && late.body.error?.code === 'HANDOVER_DECIDED', `a yes is final: ${said(late)}`);
    const choice = await call(K, 'PUT', `/v1/federation/agreements/${agreementId}/handover-choice`, { ask_handover: false });
    assert(choice.status === 409 && choice.body.error?.code === 'HANDOVER_DECIDED', `the choice has nothing left to decide: ${said(choice)}`);
    assert((await agreementOn(K, NET_A))?.handover_decision?.state === 'accepted', 'K holds the yes');
  });

  await test('Rules: a publish with the digest of an old preview publishes nothing and answers the new difference; the new digest publishes', async () => {
    const before = (await hubOf(K, NET_A)).rules_version;
    await editRole(role('sisainen'), { ttl_days: 20 });
    const first = await call(K, 'GET', `/v1/federation/networks/${NET_A}/publish/preview`);
    const change = first.body?.data?.changes?.[0];
    assert(first.status === 200 && first.body.data.changes.length === 1 && change.role === 'sisainen' && change.members === 2, `the preview names the role: ${said(first)}`);
    assert(sameJson(change.fields, [{ field: 'ttl_days', from: 30, to: 20 }]) && change.text.includes('20 days'), `field by field and in words: ${JSON.stringify(change)}`);
    assert((await hubOf(K, NET_A)).rules_version === before, 'a preview publishes nothing');
    await editRole(role('sisainen'), { ttl_days: 20, name: 'Internal' });
    const stale = await call(K, 'POST', `/v1/federation/networks/${NET_A}/publish`, { digest: first.body.data.digest });
    assert(stale.status === 409 && stale.body.error?.code === 'RULES_CHANGED' && stale.body.error.details?.changes?.[0]?.fields?.length === 2, `the old digest is refused with the new difference: ${said(stale)}`);
    const still = await hubOf(K, NET_A);
    assert(still.rules_version === before && still.roles.find((r: any) => r.id === 'sisainen').ttl_days === 30, 'nothing was published');
    const second = await callTool(ai, 'aimeat_federation_network', { action: 'preview_rules', network: NET_A });
    assert(!second.isError && second.data.digest === stale.body.error.details.digest, `MCP answers the same preview: ${second.text.slice(0, 300)}`);
    const staleCli = await onCli('aimeat_federation_network', { action: 'publish_rules', network: NET_A, digest: first.body.data.digest });
    assert(staleCli.isError && staleCli.text.startsWith('RULES_CHANGED'), `the CLI handler passes the digest on: ${staleCli.text.slice(0, 200)}`);
    const done = await onCli('aimeat_federation_network', { action: 'publish_rules', network: NET_A, digest: second.data.digest });
    assert(!done.isError, `published by its digest: ${done.text.slice(0, 300)}`);
    const after = await hubOf(K, NET_A);
    const now = after.roles.find((r: any) => r.id === 'sisainen');
    assert(after.rules_version === before + 1 && now.ttl_days === 20 && now.name === 'Internal', `K holds the new rules: ${JSON.stringify(now)}`);
  });

  await test('Rules: a publish with no digest is refused on REST and MCP, and publishes nothing', async () => {
    const before = (await hubOf(K, NET_A)).rules_version;
    const r = await call(K, 'POST', `/v1/federation/networks/${NET_A}/publish`);
    assert(r.status === 400 && r.body.error?.code === 'DIGEST_REQUIRED', `refused: ${said(r)}`);
    const empty = await call(K, 'POST', `/v1/federation/networks/${NET_A}/publish`, {});
    assert(empty.status === 400 && empty.body.error?.code === 'DIGEST_REQUIRED', `an empty body: ${said(empty)}`);
    const mcp = await callTool(ai, 'aimeat_federation_network', { action: 'publish_rules', network: NET_A });
    assert(mcp.isError && mcp.text.includes('DIGEST_REQUIRED'), `MCP refuses it too: ${mcp.text.slice(0, 200)}`);
    assert((await hubOf(K, NET_A)).rules_version === before, 'the rules in force are the same');
  });

  await test('A withdrawal as always: W comes back through the open role with no code', async () => {
    const out = await call(K, 'DELETE', `/v1/federation/networks/${NET_A}/members/${W_ID}`);
    assert(out.status === 200 && out.body.data.revoked === 1 && out.body.data.rejoin === 'any', `withdrawn: ${said(out)}`);
    assert(!(await roleIn(K, NET_A, W_ID)) && (await hubOf(K, NET_A)).needs_new_code.length === 0, 'W is out, and needs no new code');
    await sync(W);
    const byCode = await join(W, K, { code: await codeFor(K, NET_A, 'avoin') });
    assert(byCode.status === 201 && await roleIn(K, NET_A, W_ID) === 'avoin', `W comes back with a code that names nobody: ${said(byCode)}`);
    const again = await call(K, 'DELETE', `/v1/federation/networks/${NET_A}/members/${W_ID}?rejoin=any`);
    assert(again.status === 200 && again.body.data.rejoin === 'any' && !(await roleIn(K, NET_A, W_ID)), `withdrawn from the open role: ${said(again)}`);
    await sync(W);
    const back = await join(W, K, { network: NET_A });
    assert(back.status === 201, `W joins with no code: ${said(back)}`);
    assert(await roleIn(K, NET_A, W_ID) === 'avoin', 'K lists W in the open role');
  });

  await test('Only with a new code: the open role and a code made before are refused, and a code that names W admits it', async () => {
    const older = await codeFor(K, NET_A, 'sisainen');
    const wrong = await call(K, 'DELETE', `/v1/federation/networks/${NET_A}/members/${W_ID}?rejoin=never`);
    assert(wrong.status === 400 && await roleIn(K, NET_A, W_ID) === 'avoin', `an unknown choice withdraws nothing: ${said(wrong)}`);
    const out = await callTool(ai, 'aimeat_federation_network', { action: 'revoke', network: NET_A, node_id: W_ID, rejoin: 'new_code' });
    assert(!out.isError && out.data.rejoin === 'new_code', `withdrawn over MCP: ${out.text.slice(0, 300)}`);
    const waits = (await hubOf(K, NET_A)).needs_new_code;
    assert(waits.length === 1 && waits[0].node_id === W_ID && waits[0].role === 'avoin', `the network lists W: ${JSON.stringify(waits)}`);
    await sync(W);
    for (const [how, name] of [[{ network: NET_A }, 'the open role'], [{ code: older }, 'a code made before']] as const) {
      const r = await join(W, K, how);
      assert(r.status === 403 && r.body.error?.code === 'MEMBER_WITHDRAWN', `${name} is refused: ${said(r)}`);
    }
    assert(!(await roleIn(K, NET_A, W_ID)) && (await hubOf(K, NET_A)).needs_new_code.length === 1, 'W is out, and K still lists it');
    const back = await join(W, K, { code: await codeFor(K, NET_A, 'sisainen', W_ID) });
    assert(back.status === 201, `the new code admits W: ${said(back)}`);
    assert(await roleIn(K, NET_A, W_ID) === 'sisainen' && (await hubOf(K, NET_A)).needs_new_code.length === 0, 'W is a member again, and off the list');
  });

  await test('Removing a server names the networks it stays in, and withdraws it from the ones asked for', async () => {
    const peers = async () => ((await call(K, 'GET', '/v1/federation/peers')).body?.data?.peers ?? []).map((p: any) => p.node_id ?? p.nodeId);
    const unknown = await call(K, 'DELETE', `/v1/federation/peers/${V_ID}?emergency=true`, { withdraw_networks: ['no-such-network'] });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NETWORK_NOT_FOUND', `a network K does not run: ${said(unknown)}`);
    assert((await peers()).includes(V_ID) && !!(await roleIn(K, NET_A, V_ID)), 'V is still a peer and a member');
    const plain = await call(K, 'DELETE', `/v1/federation/peers/${V_ID}?emergency=true`);
    const still = plain.body?.data?.networks_still_member;
    assert(plain.status === 200 && still?.length === 1 && still[0].network === NET_A && plain.body.data.networks_withdrawn.length === 0, `V is removed and named as a member: ${said(plain)}`);
    assert(!(await peers()).includes(V_ID) && !!(await roleIn(K, NET_A, V_ID)), 'the peer is gone and the membership stands');
    const both = await onCli('aimeat_admin_federation_peer_remove', { node_id: W_ID, emergency: true, withdraw_networks: [NET_A] });
    assert(!both.isError && both.data.networks_withdrawn?.[0] === NET_A && both.data.networks_still_member.length === 0, `W is removed and withdrawn: ${both.text.slice(0, 400)}`);
    assert(!(await peers()).includes(W_ID) && !(await roleIn(K, NET_A, W_ID)), 'W is neither a peer nor a member');
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(K2), stopNodeProcess(W), stopNodeProcess(V)]);
}

finish();
