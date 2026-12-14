/**
 * @file test/e2e-federation-journey.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation phases 1 to 3 as one journey between three real nodes, each its own
 *   process with its own database, as in production (test/helpers/federation-processes.ts): K, the
 *   hub of a network; H, a person's home; V, a node where the person works in a team. Nothing is set
 *   up by writing to a database: every step is the call an operator, a person or their AI makes.
 *
 *   THE JOURNEY:
 *     1. Phase 1, the network. K's operator creates a network whose internal role lets a link carry a
 *        sign-in, and gives H and V a one-time code each. Both join, and H links to V through the
 *        network with no operator approving the pair.
 *     2. Phase 2, the member account. Alice of H signs in on V through her home: V makes her a member
 *        account. V's admin adds her to a team by her home address and gives her the team's workspace.
 *     3. Phase 3, one MCP for the network. V tells H which teams she is in. Her AI on H, connected to
 *        H only, is asked once for her leave, then lists, reads and writes V's workspace and finds V's
 *        document through discovery on H. The same works on every surface: the node MCP, the CLI
 *        dispatch run against H (what `aimeat connect` runs) with `node`, and REST as the person in
 *        person, each read back, and for each kind of agent sign-in (its key, device authorization, an MCP
 *        OAuth token); an agent of hers that may only read is refused a write, and V holds
 *        nothing new. Both nodes record the call.
 *     4. The hub's view. K sees which members are behind and ties an AIMEAT group to the network.
 *     5. The ends. Alice erases her account on H, and V erases her member account. K withdraws V, and
 *        H's link to V is parked at H's next sync, and V leaves the network's group.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts): run it with .env.test.sqlite and with
 *   .env.test.postgres-kysely.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-journey
 * @version-history
 *   v1.3.0 — 2026-12-14 — Phase 4: her persistent identifier is the same on H and on V, on REST, MCP and the
 *     CLI dispatch; H answers her log and V keeps none of its own for her.
 *   v1.2.0 — 2026-12-14 — An agent connected by device authorization and an MCP OAuth token each work
 *     on V through H, read back as the person (testing rule of 2026-12-14: every principal).
 *   v1.1.0 — 2026-12-14 — The CLI dispatch and REST surfaces with read-back, and a refusal followed by a
 *     read that shows nothing changed (testing rule of 2026-12-14).
 *   v1.0.0 — 2026-12-14 — Initial (federation phases 1 to 3 proven end to end).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type McpAgent } from './helpers/mcp-session.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { mcpPkce, authorizeParams, tokenParams } from './helpers/mcp-oauth-pkce.js';
import * as ed from '@noble/ed25519';
import { CONNECT_CLI_TOOLS } from '../src/tool-dispatch/index.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-fj-${stamp}`;
const H_ID = `aimeat-home-fj-${stamp}`;
const V_ID = `aimeat-visit-fj-${stamp}`;
const NET = `acme-${stamp}`.slice(0, 40);
const DOC_TITLE = `Cloudberry plan ${stamp}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function eventually(label: string, check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await sleep(250);
  }
  assert(false, `${label}: not reached in ${ms / 1000} s`);
}

/** The template roles, with the internal role allowed to carry a sign-in: the operator's choice here. */
const ROLES = [
  { id: 'sisainen', name: 'Internal', tier: 'member', ttl_days: 30, connects_to: '*',
    flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true, allowFederatedAuth: true } },
  { id: 'kumppani', name: 'Partner', tier: 'member', ttl_days: 30, connects_to: ['sisainen'],
    flags: { shareCatalogue: true, allowMessaging: true, allowSettlement: true, allowRouting: true } },
];

let K!: NodeProcess;
let H!: NodeProcess;
let V!: NodeProcess;
let alice = { name: '', token: '', ghii: '' };
let orgId = '';
let ws = '';
let session!: McpSession;
let aiAgent!: McpAgent;
let groupId = '';
let aliceOnV = '';
let personId = '';

/** Run one CLI dispatch definition as `aimeat connect` does, against H, with the agent's own token. */
async function dispatch(agent: McpAgent, tool: string, input: Record<string, unknown>) {
  const def = CONNECT_CLI_TOOLS.find(d => d.name === tool);
  assert(def, `${tool} has no CLI dispatch definition`);
  const client = new AimeatClient(H.baseUrl, agent.token);
  const resp = await def.handler({ client, config: { node_url: H.baseUrl, agent: agent.name, owner: alice.name }, agentPath: encodeURIComponent(agent.name) }, input as never);
  return { resp, status: client.lastStatus };
}

console.log('\n=== Federation phases 1 to 3: one journey between three real nodes ===\n');

try {
  await test('K, H and V start as nodes of their own, each with its own database and operator', async () => {
    const policy = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' };
    [K, H, V] = await Promise.all([
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K_ID, operatorName: `fjhubop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: H_ID, operatorName: `fjhomeop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: V_ID, operatorName: `fjvisitop${stamp}`, env: { ...policy, AIMEAT_FEDERATION_MEMBER_ACCOUNTS: 'true' } }),
    ]);
    for (const n of [K, H, V]) {
      const card = await n.json('/.well-known/aimeat');
      assert(card.status === 200 && JSON.stringify(card.body).includes(n.nodeId), `${n.nodeId} answers its own card: ${card.status}`);
    }
  });

  // ─── Phase 1: the network ───
  await test('phase 1: K creates a network, H and V join with one-time codes, and H links to V through it by itself', async () => {
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: 'Acme', roles: ROLES }) });
    assert(made.status === 201, `create network: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
    for (const node of [H, V]) {
      const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: 'sisainen' }) });
      assert(code.status === 201 && code.body.data.code, `code for ${node.nodeId}: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
      const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
      assert(joined.status === 201 && joined.body.data.network.role === 'sisainen', `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 300)}`);
    }
    const linked = await H.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ network: NET, member_url: V.baseUrl }) });
    assert(linked.status === 200 && linked.body.data.node_id === V_ID && linked.body.data.tier === 'member', `H links to V: ${linked.status} ${JSON.stringify(linked.body).slice(0, 300)}`);
    const hv = (await H.json('/v1/federation/peers', { headers: auth(H.operator.token) })).body?.data?.peers?.find((p: any) => (p.node_id ?? p.nodeId) === V_ID);
    const vh = (await V.json('/v1/federation/peers', { headers: auth(V.operator.token) })).body?.data?.peers?.find((p: any) => (p.node_id ?? p.nodeId) === H_ID);
    assert(hv?.status === 'active' && vh?.status === 'active', `both hold an active link: H→V ${hv?.status}, V→H ${vh?.status}`);
    assert((hv.allow_federated_auth ?? hv.allowFederatedAuth) === true && (vh.allow_federated_auth ?? vh.allowFederatedAuth) === true, `the internal role lets the link carry a sign-in: ${JSON.stringify({ hv: hv.allow_federated_auth, vh: vh.allow_federated_auth })}`);
  });

  // ─── Phase 2: the member account ───
  await test('phase 2: Alice of H signs in on V through her home and gets a member account; her password never goes to V', async () => {
    const p = await registerOwner(H.baseUrl, `fjalice${stamp}`);
    alice = { name: p.name, token: p.token, ghii: `${p.name}@${H_ID}` };
    const consent = await H.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' }) });
    assert(consent.status === 201, `she lets V sign her in: ${consent.status} ${JSON.stringify(consent.body?.error)}`);
    const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ audience: V_ID }) });
    assert(a.status === 200 && a.body.data.attestation, `H signs an attestation for V: ${a.status} ${JSON.stringify(a.body).slice(0, 300)}`);
    assert(!JSON.stringify(a.body).includes('E2eOwnerPass'), 'the attestation carries no password');
    const s = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
    assert(s.status === 200 && s.body.data.member_account === true && s.body.data.home_ghii === alice.ghii, `member account on V: ${s.status} ${JSON.stringify(s.body?.data ?? s.body).slice(0, 300)}`);
    const owners = await V.json('/v1/admin/owners', { headers: auth(V.operator.token) });
    const row = (owners.body?.data?.owners ?? []).find((o: any) => o.home_ghii === alice.ghii);
    assert(row && String(row.managed_by ?? row.managedBy).startsWith(`federation:${H_ID}`), `V's operator sees the account managed by H: ${JSON.stringify(row)}`);
    aliceOnV = s.body.data.token;
  });

  await test('phase 4: her persistent identifier is the same on H and on V, read on REST, MCP and the CLI dispatch', async () => {
    const home = await H.json('/v1/identity', { headers: auth(alice.token) });
    assert(home.status === 200 && /^ap1-/.test(home.body.data.person_id) && home.body.data.member_account === false && home.body.data.address === alice.ghii,
      `H answers her identifier: ${home.status} ${JSON.stringify(home.body?.data ?? home.body)}`);
    personId = home.body.data.person_id;
    const onV = await V.json('/v1/identity', { headers: auth(aliceOnV) });
    assert(onV.status === 200 && onV.body.data.person_id === personId && onV.body.data.member_account === true && onV.body.data.home.node_id === H_ID,
      `V's member account holds the same identifier: ${onV.status} ${JSON.stringify(onV.body?.data ?? onV.body)}`);
    const log = await V.json(`/v1/federation/person/${personId}/log`);
    assert(log.status === 404, `V keeps no home log for her: ${log.status}`);
    const fromH = await H.json(`/v1/federation/person/${personId}/log`);
    assert(fromH.status === 200 && fromH.body.data.log.id === personId && fromH.body.data.log.entries.length === 1, `H answers her log: ${fromH.status} ${JSON.stringify(fromH.body).slice(0, 300)}`);
    const agent = await makeAgent(H.baseUrl, alice, ['memory:read'], `fjid${stamp}`.slice(0, 30));
    const mcp = await callTool(await openSession(H.baseUrl, agent.token, 'fj-id'), 'aimeat_account_move', { action: 'status' });
    assert(!mcp.isError && mcp.data.person_id === personId, `MCP status: ${mcp.text.slice(0, 300)}`);
    const cli = await dispatch(agent, 'aimeat_account_move', { action: 'status' });
    assert(cli.resp.ok && (cli.resp.data as any)?.person_id === personId, `CLI status: ${cli.status} ${JSON.stringify(cli.resp).slice(0, 300)}`);
    // Refusals: no session, and an agent of hers without the read permission; her identifier is unchanged after.
    const none = await H.json('/v1/identity');
    assert(none.status === 401, `no session: ${none.status}`);
    const noRead = await makeAgent(H.baseUrl, alice, ['organism:read'], `fjnoid${stamp}`.slice(0, 30));
    const refused = await H.json('/v1/identity', { headers: auth(noRead.token) });
    assert(refused.status === 403, `an agent without memory:read: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    assert((await H.json('/v1/identity', { headers: auth(alice.token) })).body.data.person_id === personId, 'her identifier is unchanged');
  });

  await test('phase 2: V\'s admin adds her to a team by her home address and gives her the team\'s workspace', async () => {
    const made = await V.json('/v1/organisms', { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ name: `Journey team ${stamp}`, description: 'A team across nodes', type: 'team', visibility: 'private' }) });
    assert(made.status === 201, `organism: ${made.status} ${JSON.stringify(made.body?.error)}`);
    orgId = made.body.data.organism.id;
    const vAgent = await makeAgent(V.baseUrl, V.operator, ['organism:read', 'organism:write', 'organism:invite', 'memory:read', 'memory:write'], `fjadmin${stamp}`.slice(0, 30));
    const vs = await openSession(V.baseUrl, vAgent.token, 'fj-v-admin');
    const w = await callTool(vs, 'aimeat_workspace_create', { organism_id: orgId, name: 'Team notes', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } });
    assert(!w.isError && w.data.ws, `workspace: ${w.text.slice(0, 300)}`);
    ws = w.data.ws;
    const doc = await callTool(vs, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'plan', value: { title: DOC_TITLE, markdown: 'Pick them in July.' } });
    assert(!doc.isError, `document: ${doc.text.slice(0, 300)}`);
    await callTool(vs, 'aimeat_workspace_publish', { organism_id: orgId, ws, space: 'notes', id: 'plan' });
    const add = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ ghii: alice.ghii, role: 'member' }) });
    assert(add.status === 201, `add by home address: ${add.status} ${JSON.stringify(add.body).slice(0, 300)}`);
    const owners = await V.json('/v1/admin/owners', { headers: auth(V.operator.token) });
    const member = (owners.body?.data?.owners ?? []).find((o: any) => o.home_ghii === alice.ghii);
    const grant = await callTool(vs, 'aimeat_workspace_member_grant', { organism_id: orgId, ws, grantee: member.name, role: 'contributor' });
    assert(!grant.isError, `workspace grant: ${grant.text.slice(0, 300)}`);
  });

  // ─── Phase 3: one MCP for the network ───
  await test('phase 3: V tells H which team she is in, and her membership map on H names it', async () => {
    let map: any = null;
    await eventually('the map on H names V\'s team', async () => {
      const r = await H.json('/v1/memory/federation.memberships', { headers: auth(alice.token) });
      map = r.body?.data?.value ?? r.body?.data?.record?.value ?? null;
      return !!map?.nodes?.[V_ID]?.organisms?.some((o: any) => o.id === orgId);
    });
  });

  await test('phase 3: her AI on H, connected to H only, is asked once for her leave and then works in V\'s workspace', async () => {
    aiAgent = await makeAgent(H.baseUrl, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write'], `fjclaude${stamp}`.slice(0, 30));
    session = await openSession(H.baseUrl, aiAgent.token, 'fj-alice-ai');
    const first = await callTool(session, 'aimeat_workspace_list', { organism_id: orgId });
    assert(first.isError && first.text.startsWith('CONSENT_REQUIRED') && first.text.includes(`/v1/allow?act_node=${V_ID}`), `asked for her leave: ${first.text.slice(0, 300)}`);
    const leave = await H.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
    assert(leave.status === 201, `she allows it: ${leave.status} ${JSON.stringify(leave.body?.error)}`);
    const list = await callTool(session, 'aimeat_workspace_list', { organism_id: orgId });
    assert(!list.isError && list.data.node === V_ID && JSON.stringify(list.data.result).includes(ws), `list on V: ${list.text.slice(0, 300)}`);
    const read = await callTool(session, 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['plan'] });
    assert(!read.isError && JSON.stringify(read.data.result).includes('Pick them in July.'), `read on V: ${read.text.slice(0, 300)}`);
    const write = await callTool(session, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'from-alice', value: { title: 'From Alice', markdown: 'Written from my home.' } });
    assert(!write.isError && write.data.node === V_ID, `write on V: ${write.text.slice(0, 300)}`);
    const back = await callTool(session, 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['from-alice'] });
    assert(JSON.stringify(back.data.result ?? '').includes('Written from my home.'), `the document is on V: ${back.text.slice(0, 300)}`);
  });

  await test('phase 3, the CLI dispatch run against H: the agent writes on V with node, and reads it back the same way', async () => {
    const write = await dispatch(aiAgent, 'aimeat_workspace_write', { node: V_ID, organism_id: orgId, ws, space: 'notes', id: 'from-cli', value: { title: 'From the CLI', markdown: 'Written through aimeat connect.' } });
    assert(write.resp.ok && write.status === 200 && (write.resp.data as any)?.node === V_ID, `CLI write on V: ${write.status} ${JSON.stringify(write.resp).slice(0, 300)}`);
    const read = await dispatch(aiAgent, 'aimeat_workspace_read', { node: V_ID, organism_id: orgId, ws, ids: ['from-cli'] });
    assert(read.resp.ok && JSON.stringify(read.resp.data).includes('Written through aimeat connect.'), `CLI read-back on V: ${read.status} ${JSON.stringify(read.resp).slice(0, 300)}`);
  });

  await test('phase 3, REST as the person in person: she reads on V what her AI wrote through the CLI', async () => {
    const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_read', input: { organism_id: orgId, ws, ids: ['from-cli'] } }) });
    assert(r.status === 200 && r.body.data.node === V_ID && JSON.stringify(r.body.data.result).includes('Written through aimeat connect.'), `REST read on V: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  });

  await test('phase 3, an agent she connected by device authorization writes on V through H\'s MCP, and she reads it back', async () => {
    const device = await connectAgentByDevice(H.baseUrl, { owner: alice.name, ownerToken: alice.token, name: `fjdevice${stamp}`.slice(0, 30), scopes: ['organism:read', 'organism:write', 'memory:read', 'memory:write'] });
    const s = await openSession(H.baseUrl, device.token, 'fj-device');
    const write = await callTool(s, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'from-device', value: { title: 'From the device', markdown: 'Written by a device agent.' } });
    assert(!write.isError && write.data.node === V_ID, `device write on V: ${write.text.slice(0, 300)}`);
    const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_read', input: { organism_id: orgId, ws, ids: ['from-device'] } }) });
    assert(r.status === 200 && JSON.stringify(r.body.data?.result).includes('Written by a device agent.'), `read-back on V: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  });

  await test('phase 3, her AI signed in to H\'s MCP with an OAuth token reads and writes on V, and she reads it back', async () => {
    const client = await H.json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: `fj-oauth-${stamp}`, redirect_uris: [] }) });
    assert(client.status === 201, `mcp register ${client.status}: ${JSON.stringify(client.body?.error)}`);
    const at = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(aiAgent.gaii + H_ID + at), Buffer.from(aiAgent.privateKey, 'base64'));
    const pkce = mcpPkce(H.baseUrl);
    const q = new URLSearchParams({ response_type: 'code', client_id: client.body.client_id, gaii: aiAgent.gaii, signature: Buffer.from(sig).toString('base64'), timestamp: at, ...authorizeParams(pkce) });
    const code = (await H.json(`/v1/mcp/authorize?${q}`)).body?.code as string;
    assert(typeof code === 'string' && code.length > 0, 'an authorization code');
    const tok = await H.json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: client.body.client_id, client_secret: client.body.client_secret, ...tokenParams(pkce) }) });
    assert(tok.status === 200 && typeof tok.body.access_token === 'string', `mcp token ${tok.status}: ${JSON.stringify(tok.body)}`);
    const s = await openSession(H.baseUrl, tok.body.access_token, 'fj-oauth');
    const read = await callTool(s, 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['from-device'] });
    assert(!read.isError && JSON.stringify(read.data.result).includes('Written by a device agent.'), `OAuth read on V: ${read.text.slice(0, 300)}`);
    const write = await callTool(s, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'from-oauth', value: { title: 'From OAuth', markdown: 'Written with an OAuth token.' } });
    assert(!write.isError && write.data.node === V_ID, `OAuth write on V: ${write.text.slice(0, 300)}`);
    const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_read', input: { organism_id: orgId, ws, ids: ['from-oauth'] } }) });
    assert(r.status === 200 && JSON.stringify(r.body.data?.result).includes('Written with an OAuth token.'), `read-back on V: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  });

  await test('phase 3, a refusal: an agent of hers that may only read is refused a write on V, and V holds nothing new', async () => {
    const reader = await makeAgent(H.baseUrl, alice, ['organism:read', 'memory:read'], `fjreader${stamp}`.slice(0, 30));
    const refused = await dispatch(reader, 'aimeat_workspace_write', { node: V_ID, organism_id: orgId, ws, space: 'notes', id: 'refused', value: { title: 'x', markdown: 'should not exist' } });
    assert(!refused.resp.ok && refused.status === 403 && JSON.stringify(refused.resp).includes('SCOPE_DENIED'), `refused: ${refused.status} ${JSON.stringify(refused.resp).slice(0, 300)}`);
    const index = await callTool(session, 'aimeat_workspace_read', { organism_id: orgId, ws });
    assert(!index.isError && !JSON.stringify(index.data.result).includes('"refused"'), `nothing new on V: ${index.text.slice(0, 300)}`);
  });

  await test('phase 3: discovery on H finds V\'s document, naming V', async () => {
    const d = await callTool(session, 'aimeat_discover', { q: 'Cloudberry', scope: 'shared' });
    assert(!d.isError, `discover: ${d.text.slice(0, 300)}`);
    const other = d.data.other_servers;
    assert(other?.entries?.some((e: any) => e.node === V_ID && JSON.stringify(e).includes('Cloudberry')), `found on V: ${JSON.stringify(other).slice(0, 500)}`);
  });

  await test('phase 3: both nodes record the forwarded calls, each with the other node\'s signature', async () => {
    let hRows: any[] = [];
    let vRows: any[] = [];
    await eventually('the usage rows on H and V', async () => {
      hRows = (await H.json('/v1/admin/usage/calls?surface=federation&limit=50', { headers: auth(H.operator.token) })).body?.data?.calls ?? [];
      vRows = (await V.json('/v1/admin/usage/calls?surface=federation&limit=50', { headers: auth(V.operator.token) })).body?.data?.calls ?? [];
      return hRows.some(r => r.coordinate === `aimeat_workspace_write@${V_ID}`) && vRows.some(r => r.coordinate === `aimeat_workspace_write@${H_ID}`);
    });
    const out = hRows.find(r => r.coordinate === `aimeat_workspace_write@${V_ID}` && r.outcome === 'ok');
    const inn = vRows.find(r => r.meta?.request_id === out?.meta?.request_id);
    assert(out && inn && out.meta.receipt_signature && out.meta.receipt_signature === inn.meta.receipt_signature && out.meta.home_signature === inn.meta.home_signature,
      `one call, two signatures on both nodes: ${JSON.stringify({ out: out?.meta, inn: inn?.meta })}`);
  });

  // ─── The hub's view ───
  await test('hub: K sees in one call which members hold the newest rules, and a member that did not sync is behind', async () => {
    for (const n of [H, V]) {
      const s = await n.json('/v1/federation/network/sync', { method: 'POST', headers: auth(n.operator.token) });
      assert(s.status === 200, `${n.nodeId} syncs: ${s.status}`);
    }
    let hub = (await K.json('/v1/federation/networks', { headers: auth(K.operator.token) })).body.data.hub[0];
    assert(hub.behind.length === 0, `nobody behind after both synced: ${JSON.stringify(hub.member_status)}`);
    const put = await K.json(`/v1/federation/networks/${NET}/roles`, { method: 'PUT', headers: auth(K.operator.token), body: JSON.stringify({ roles: ROLES }) });
    assert(put.status === 200, `publish the next rules: ${put.status}`);
    await H.json('/v1/federation/network/sync', { method: 'POST', headers: auth(H.operator.token) });
    hub = (await K.json('/v1/federation/networks', { headers: auth(K.operator.token) })).body.data.hub[0];
    assert(hub.behind.includes(V_ID) && !hub.behind.includes(H_ID), `V is behind, H is not: ${JSON.stringify(hub.member_status)}`);
  });

  await test('hub: K ties an AIMEAT group to the network, and both members are in it by themselves', async () => {
    const r = await K.json(`/v1/federation/networks/${NET}/distribution`, { method: 'PUT', headers: auth(K.operator.token), body: JSON.stringify({ group: 'new' }) });
    assert(r.status === 200 && r.body.data.added === 2, `group: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    groupId = r.body.data.group;
    const g = await K.json(`/v1/package-distribution/groups/${groupId}`, { headers: auth(K.operator.token) });
    const ids = (g.body?.data?.members ?? []).map((m: any) => m.node_id);
    assert(ids.includes(H_ID) && ids.includes(V_ID), `the group's members: ${g.status} ${JSON.stringify(ids)}`);
  });

  // ─── The ends ───
  await test('end: Alice erases her account on H, and V erases her member account', async () => {
    const del = await H.json(`/v1/owners/${alice.name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(del.status === 200, `erase on H: ${del.status} ${JSON.stringify(del.body).slice(0, 300)}`);
    await eventually('the member account is gone on V', async () => {
      const owners = await V.json('/v1/admin/owners', { headers: auth(V.operator.token) });
      return !(owners.body?.data?.owners ?? []).some((o: any) => o.home_ghii === alice.ghii);
    });
  });

  await test('end: K withdraws V; H parks its link to V at its next sync, and V leaves the network\'s group', async () => {
    const rev = await K.json(`/v1/federation/networks/${NET}/members/${V_ID}`, { method: 'DELETE', headers: auth(K.operator.token) });
    assert(rev.status === 200, `withdraw V: ${rev.status} ${JSON.stringify(rev.body).slice(0, 300)}`);
    const s = await H.json('/v1/federation/network/sync', { method: 'POST', headers: auth(H.operator.token) });
    assert(s.status === 200, `H syncs: ${s.status}`);
    const hv = (await H.json('/v1/federation/peers', { headers: auth(H.operator.token) })).body?.data?.peers?.find((p: any) => (p.node_id ?? p.nodeId) === V_ID);
    assert(hv?.status === 'suspended', `H parked its link to V: ${hv?.status}`);
    const g = await K.json(`/v1/package-distribution/groups/${groupId}`, { headers: auth(K.operator.token) });
    const ids = (g.body?.data?.members ?? []).map((m: any) => m.node_id);
    assert(!ids.includes(V_ID) && ids.includes(H_ID), `V left the group, H stays: ${JSON.stringify(ids)}`);
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(H), stopNodeProcess(V)]);
}

finish();
