/**
 * @file test/e2e-federation-home-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person moves their home, between four real nodes, each its own process with its own
 *   database (test/helpers/federation-processes.ts): K, the hub of a network; H, Alice's home; N, the
 *   node she moves her home to; V, a node where she works in a team (federation phase 4, 4.2, plan
 *   doc-mxmp8be9l8tj, decisions W4 to W8). Nothing is set up by writing to a database: every step is
 *   the call an operator, a person or their AI makes.
 *
 *   THE JOURNEY:
 *     1. K runs a network; H, N and V join it and link to each other by themselves.
 *     2. Alice of H has a memory record, an agent with its own key and a member account on V, where
 *        V's admin puts her in a team. She signs in on N through H, so she has a member account on N.
 *     3. On N she asks to move her home there. H holds the request for her. An agent of hers cannot
 *        confirm it, on REST or on MCP, and the request still waits after.
 *     4. On H she confirms. H no longer opens her account with her password, and names her new home.
 *     5. On N her account is her home account: her identifier is the same, both her addresses are
 *        listed, her memory record and her agent arrived, and the agent signs in on N with the key it
 *        already held, under its new identifier.
 *     6. On V her member account followed her: the same account, managed by N, still in the team;
 *        her AI on N reads V's team workspace through N.
 *     7. On N she says everything arrived, and H says the move is done.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-home-move
 * @version-history
 *   2026-12-28 — An agent with account:security and an owner access token take no step of a move (Core FED-43).
 *   2026-12-25 — She confirms after the notice of her team's creation has gone out: the last step passed only
 *     when that notice was still on its way, and was red on PostgreSQL in the nightly sweep.
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-24 — Her team on H and her AI key stay there and N names the key; her approved backup computer ends (security review portion 53).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { createHash, randomBytes } from 'node:crypto';
import * as ed from '@noble/ed25519';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, OWNER_PASSWORD } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { relayAgentName } from '../src/services/federation/member-act/relay-agent.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-hm-${stamp}`;
const H_ID = `aimeat-home-hm-${stamp}`;
const N_ID = `aimeat-new-hm-${stamp}`;
const V_ID = `aimeat-visit-hm-${stamp}`;
const NET = `move-${stamp}`.slice(0, 40);
/** A record's text near the default value size (1024 kB): five of them pass the 4 MB peer answer cap. */
const BIG_CHARS = 900_000;
const SMALL_FILE = Buffer.from('The good patch is behind the old barn, past the second gate.');
/** Over two files pages (2 MB each), so it crosses the wire in three slices. */
const BIG_FILE = Buffer.from(Array.from({ length: 5 * 1024 * 1024 }, (_, i) => (i * 7 + 3) % 251));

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

const ROLES = [
  { id: 'sisainen', name: 'Internal', tier: 'member', ttl_days: 30, connects_to: '*',
    flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true, allowFederatedAuth: true } },
];

let K!: NodeProcess;
let H!: NodeProcess;
let N!: NodeProcess;
let V!: NodeProcess;
let alice = { name: '', token: '', ghii: '' };
let aliceOnN = '';
let aliceNAccount = '';
let personId = '';
let alicePat = '';
let agent!: McpAgent;
let orgId = '';
let ws = '';
/** Her own team on H, and the computer she allowed to back up her account there. */
let homeOrg = '';
let homeWs = '';
let laptop!: () => Promise<{ status: number; body: any }>;

/** Alice signs in on `node` through H, after allowing it; answers the session. */
async function signInThrough(node: NodeProcess): Promise<any> {
  const consent = await H.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ recipient: `node:${node.nodeId}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' }) });
  assert(consent.status === 201, `she lets ${node.nodeId} sign her in: ${consent.status}`);
  const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ audience: node.nodeId }) });
  assert(a.status === 200, `H attests for ${node.nodeId}: ${a.status} ${JSON.stringify(a.body).slice(0, 300)}`);
  const s = await node.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
  assert(s.status === 200 && s.body.data.member_account === true, `member account on ${node.nodeId}: ${s.status} ${JSON.stringify(s.body?.data ?? s.body).slice(0, 300)}`);
  return s.body.data;
}

// Port blocks: 32500, and the journey's three (a lane runs one suite at a time).
console.log('\n=== A person moves their home: four real nodes ===\n');

try {
  await test('K, H, N and V start as nodes of their own; K runs a network, the others join and link by themselves', async () => {
    const policy = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers', AIMEAT_FEDERATION_MEMBER_ACCOUNTS: 'true' };
    [K, H, N, V] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `hmhubop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `hmhomeop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: N_ID, operatorName: `hmnewop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: V_ID, operatorName: `hmvisitop${stamp}`, env: policy }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: 'Move', roles: ROLES }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    for (const node of [H, N, V]) {
      const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: 'sisainen' }) });
      const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
      assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
    }
    for (const [from, to] of [[H, V], [H, N], [N, V]] as const) {
      const linked = await from.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(from.operator.token), body: JSON.stringify({ network: NET, member_url: to.baseUrl }) });
      assert(linked.status === 200, `${from.nodeId} links to ${to.nodeId}: ${linked.status} ${JSON.stringify(linked.body).slice(0, 200)}`);
    }
  });

  await test('Alice of H has a record, an agent with its key, a team on V, and a member account on N', async () => {
    const p = await registerOwner(H.baseUrl, `hmalice${stamp}`);
    alice = { name: p.name, token: p.token, ghii: `${p.name}@${H_ID}` };
    const put = await H.json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: 'notes.cloudberries', value: { text: 'The good patch is behind the old barn.' } }) });
    assert(put.status === 201, `her record: ${put.status} ${JSON.stringify(put.body).slice(0, 200)}`);
    // Five records near the node's value size: together over one page's bytes and the peer answer
    // cap, so the records pages must split by size (move-home.ts recordsPage).
    for (const n of [1, 2, 3, 4, 5]) {
      const big = await H.json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `archive.part${n}`, value: { n, text: String(n).repeat(BIG_CHARS) } }) });
      assert(big.status === 201, `her large record ${n}: ${big.status} ${JSON.stringify(big.body).slice(0, 200)}`);
    }
    // A small file and one larger than a files page, so it moves in slices (move-files.ts).
    for (const [key, data] of [['notes/barn-map.txt', SMALL_FILE], ['photos/patch.bin', BIG_FILE]] as const) {
      const up = await fetch(`${H.baseUrl}/v1/storage?key=${encodeURIComponent(key)}&visibility=private`, {
        method: 'POST', headers: { ...auth(alice.token), 'Content-Type': 'application/octet-stream' }, body: data,
      });
      assert(up.status === 201, `her file ${key} on H: ${up.status} ${await up.text()}`);
    }
    agent = await makeAgent(H.baseUrl, alice, ['memory:read', 'memory:write', 'organism:read', 'organism:write'], `hmbot${stamp}`.slice(0, 30));
    const own = await H.json('/v1/memory', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ key: 'bot.notes', value: { text: 'The agent keeps its own notes.' } }) });
    assert(own.status === 201, `the agent's own record: ${own.status} ${JSON.stringify(own.body).slice(0, 200)}`);
    const id = await H.json('/v1/identity', { headers: auth(alice.token) });
    personId = id.body.data.person_id;
    assert(/^ap1-/.test(personId), `her identifier: ${JSON.stringify(id.body?.data)}`);
    const pat = await H.json('/v1/access/tokens', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ label: 'kept token', grant_owner: true, expires_in: 3600 }) });
    assert(pat.status === 201, `her access token on H: ${pat.status} ${JSON.stringify(pat.body.error)}`);
    alicePat = pat.body.data.token;
    const before = await H.json('/v1/memory/notes.cloudberries', { headers: auth(alicePat) });
    assert(before.status === 200, `her access token reads on H before the move: ${before.status} ${JSON.stringify(before.body).slice(0, 300)}`);
    await signInThrough(V);
    const team = await V.json('/v1/organisms', { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ name: `Move team ${stamp}`, description: 'A team across nodes', type: 'team', visibility: 'private' }) });
    orgId = team.body.data.organism.id;
    const vAgent = await makeAgent(V.baseUrl, V.operator, ['organism:read', 'organism:write', 'organism:invite', 'memory:read', 'memory:write'], `hmadmin${stamp}`.slice(0, 30));
    const vs = await openSession(V.baseUrl, vAgent.token, 'hm-v-admin');
    const w = await callTool(vs, 'aimeat_workspace_create', { organism_id: orgId, name: 'Team notes', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } });
    ws = w.data.ws;
    await callTool(vs, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'plan', value: { title: 'Move plan', markdown: 'Pick them in July.' } });
    await callTool(vs, 'aimeat_workspace_publish', { organism_id: orgId, ws, space: 'notes', id: 'plan' });
    const add = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ ghii: alice.ghii, role: 'member' }) });
    assert(add.status === 201, `in V's team: ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
    const member = ((await V.json('/v1/admin/owners', { headers: auth(V.operator.token) })).body?.data?.owners ?? []).find((o: any) => o.home_ghii === alice.ghii);
    await callTool(vs, 'aimeat_workspace_member_grant', { organism_id: orgId, ws, grantee: member.name, role: 'contributor' });
    // Her agent on H already works in V's team through H (federation phase 3): V holds a relay agent for it.
    const actLeave = await H.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
    assert(actLeave.status === 201, `she lets H act on V: ${actLeave.status}`);
    await eventually('H learns her team on V', async () => JSON.stringify((await H.json('/v1/memory/federation.memberships', { headers: auth(alice.token) })).body?.data?.value ?? '').includes(orgId));
    const pre = await callTool(await openSession(H.baseUrl, agent.token, 'hm-pre'), 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['plan'] });
    assert(!pre.isError && pre.data.node === V_ID, `her agent on H reads V's team before the move: ${pre.text.slice(0, 300)}`);
    const onN = await signInThrough(N);
    aliceOnN = onN.token;
    aliceNAccount = onN.ghii?.ghii ?? '';
    assert(aliceNAccount.endsWith(`@${N_ID}`), `her account on N: ${JSON.stringify(onN.ghii)}`);
  });

  await test('on H she also leads a team with a page of her agent, stored an AI key, and allowed a computer to back up her account', async () => {
    const team = await H.json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Barn team ${stamp}`, description: 'Her team at home', type: 'team', visibility: 'private' }) });
    assert(team.status === 201, `her team on H: ${team.status} ${JSON.stringify(team.body?.error)}`);
    homeOrg = team.body.data.organism.id;
    const s = await openSession(H.baseUrl, agent.token, 'hm-home-team');
    homeWs = (await callTool(s, 'aimeat_workspace_create', { organism_id: homeOrg, name: 'Barn notes', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } })).data.ws;
    await callTool(s, 'aimeat_workspace_write', { organism_id: homeOrg, ws: homeWs, space: 'notes', id: 'gate', value: { title: 'The gate', markdown: 'The second gate sticks.' } });
    await callTool(s, 'aimeat_workspace_publish', { organism_id: homeOrg, ws: homeWs, space: 'notes', id: 'gate' });
    const page = await callTool(s, 'aimeat_workspace_read', { organism_id: homeOrg, ws: homeWs, ids: ['gate'] });
    assert(!page.isError && page.text.includes('The second gate sticks.'), `the page is on H: ${page.text.slice(0, 300)}`);
    const own = await H.json('/v1/ai/providers/my-or', { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ title: 'My OpenRouter', type: 'openrouter', capabilities: { text: { enabled: true, model: 'google/gemini-2.5-flash', pool: true } } }) });
    assert(own.status === 200, `her AI provider on H: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const key = await H.json('/v1/ai/providers/my-or/key', { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ api_key: `sk-hm-${stamp}` }) });
    assert(key.status === 200, `her AI key on H: ${key.status} ${JSON.stringify(key.body?.error)}`);
    const verifier = randomBytes(32).toString('base64url');
    const allowed = await H.json('/v1/backup-computers', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Her laptop', challenge: createHash('sha256').update(verifier).digest('base64url') }) });
    assert(allowed.status === 201, `she allows her laptop: ${allowed.status} ${JSON.stringify(allowed.body?.error)}`);
    const id = allowed.body.data.computer.id as string;
    const got = await H.json(`/v1/backup-computers/${alice.name}/${id}/key`, { method: 'POST', body: JSON.stringify({ code: allowed.body.data.code, code_verifier: verifier }) });
    assert(got.status === 201, `the laptop takes its key: ${got.status} ${JSON.stringify(got.body?.error)}`);
    laptop = () => H.json(`/v1/backup-computers/${alice.name}/${id}/plan`, { headers: auth(got.body.data.key) });
    const plan = await laptop();
    assert(plan.status === 200, `the laptop plans a backup before the move: ${plan.status} ${JSON.stringify(plan.body?.error)}`);
  });

  await test('on N she asks to move her home there, and H holds the request for her', async () => {
    const start = await N.json('/v1/identity/move', { method: 'POST', headers: auth(aliceOnN), body: '{}' });
    assert(start.status === 200 && start.body.data.move.state === 'asked', `start on N: ${start.status} ${JSON.stringify(start.body).slice(0, 300)}`);
    const waits = await H.json('/v1/identity', { headers: auth(alice.token) });
    assert(waits.body.data.move.move_out?.state === 'waiting' && waits.body.data.move.move_out.to.node_id === N_ID, `H holds it: ${JSON.stringify(waits.body.data.move)}`);
    // Before she confirms she sees what would move: her records, her two files at least and her agent.
    const leaving = waits.body.data.move.move_out.leaving;
    assert(leaving && leaving.records >= 7 && leaving.files >= 2 && leaving.agents >= 1, `what would move: ${JSON.stringify(leaving)}`);
  });

  await test('a refusal: her agent cannot confirm the move, on REST or on MCP, and it still waits after', async () => {
    const rest = await H.json('/v1/identity/move/confirm', { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(rest.status === 403, `REST refuses the agent: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
    // Every other act of a move and the move key are the person's in person too.
    const refusedCancel = await H.json('/v1/identity/move/cancel', { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(refusedCancel.status === 403, `REST refuses the agent a cancel: ${refusedCancel.status}`);
    const refusedKey = await H.json('/v1/identity/move-key', { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(refusedKey.status === 403, `REST refuses the agent a move key: ${refusedKey.status}`);
    const refusedStart = await H.json('/v1/identity/move', { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(refusedStart.status === 403, `REST refuses the agent a start: ${refusedStart.status}`);
    const refusedArrived = await H.json('/v1/identity/move/arrived', { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(refusedArrived.status === 403, `REST refuses the agent an arrival: ${refusedArrived.status}`);
    // Reading the move takes memory:read: an agent without it is refused.
    const narrow = await makeAgent(H.baseUrl, alice, ['organism:read'], `hmnarrow${stamp}`.slice(0, 30));
    const read = await H.json('/v1/identity/move', { headers: auth(narrow.token) });
    assert(read.status === 403, `an agent without memory:read cannot read the move: ${read.status} ${JSON.stringify(read.body?.error)}`);
    const own = await H.json('/v1/identity/move', { headers: auth(alice.token) });
    assert(own.status === 200 && own.body.data.move_out?.state === 'waiting', `she reads it: ${own.status} ${JSON.stringify(own.body?.data).slice(0, 200)}`);
    const keyAfter = (await H.json('/v1/identity', { headers: auth(alice.token) })).body.data;
    assert(keyAfter.move_key === false, `the refused move-key call made no key: ${JSON.stringify(keyAfter).slice(0, 200)}`);
    const mcp = await callTool(await openSession(H.baseUrl, agent.token, 'hm-agent'), 'aimeat_account_move', { action: 'confirm' });
    assert(mcp.isError && (onSurface({ mcp: ['OWNER_IN_PERSON', '/v1/profile?tab=access'], cli: ['OWNER_IN_PERSON', '/v1/profile?tab=access'] })).every(s => mcp.text.includes(s)), `MCP answers the page: ${mcp.text.slice(0, 300)}`);
    const status = await callTool(await openSession(H.baseUrl, agent.token, 'hm-agent2'), 'aimeat_account_move', { action: 'status' });
    assert(!status.isError && status.data.move.move_out.state === 'waiting', `the move still waits: ${status.text.slice(0, 300)}`);
  });

  await test('a refusal: an agent with account:security and her owner access token take no step of the move, on REST or on MCP', async () => {
    const trusted = await makeAgent(H.baseUrl, alice, ['memory:read', 'account:security'], `hmtrust${stamp}`.slice(0, 30));
    const steps: Array<[string, unknown]> = [
      ['/v1/identity/move', {}], ['/v1/identity/move/confirm', {}], ['/v1/identity/move/cancel', {}],
      ['/v1/identity/move/arrived', {}], ['/v1/identity/move-key', {}], ['/v1/identity/move/with-key', { move_key: 'x' }],
    ];
    for (const [who, token] of [['the agent', trusted.token], ['the access token', alicePat]] as const) {
      for (const [path, body] of steps) {
        const r = await H.json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
        assert(r.status === 403 && r.body.error?.code === 'OWNER_IN_PERSON', `${who} is refused ${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
      }
    }
    // The MCP endpoint opens no session with an owner access token, so the agent is the one to ask there.
    const mcp = await callTool(await openSession(H.baseUrl, trusted.token, 'hm-trusted'), 'aimeat_account_move', { action: 'confirm' });
    assert(mcp.isError && mcp.text.includes('OWNER_IN_PERSON') && mcp.text.includes('/v1/profile?tab=access'), `the agent is refused on MCP: ${mcp.text.slice(0, 300)}`);
    // Nothing changed: the move waits for her, no move key was made, and her password still opens the account.
    const after = (await H.json('/v1/identity', { headers: auth(alice.token) })).body.data;
    assert(after.move.move_out?.state === 'waiting' && after.move_key === false, `the move waits and there is no key: ${JSON.stringify(after).slice(0, 300)}`);
    const login = await H.json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: alice.name, password: OWNER_PASSWORD }) });
    assert(login.status === 200, `H still opens her account: ${login.status} ${JSON.stringify(login.body?.error)}`);
  });

  await test('on H she confirms; H no longer opens her account with her password, and names her new home', async () => {
    // H sends a change of a membership 1.5 s after it (memberships.ts NOTICE_DELAY_MS). The one of her
    // team's creation goes out before she confirms, so what N learns of the team comes from the move.
    await sleep(2_500);
    const c = await H.json('/v1/identity/move/confirm', { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(c.status === 200 && c.body.data.move.state === 'confirmed', `confirm on H: ${c.status} ${JSON.stringify(c.body).slice(0, 300)}`);
    const login = await H.json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: alice.name, password: OWNER_PASSWORD }) });
    assert(login.status === 403 && login.body.error?.code === 'SIGN_IN_AT_HOME' && JSON.stringify(login.body).includes(N_ID), `password refused, new home named: ${login.status} ${JSON.stringify(login.body).slice(0, 300)}`);
    const oldPat = await H.json('/v1/memory/notes.cloudberries', { headers: auth(alicePat) });
    assert(oldPat.status === 401, `her access token on H ended with the move: ${oldPat.status} ${JSON.stringify(oldPat.body).slice(0, 200)}`);
    const oldGaii = `${agent.name}#${alice.name}@${H_ID}`;
    const ts = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(oldGaii + ts), Buffer.from(agent.privateKey, 'base64'));
    const mint = await H.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: oldGaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
    // Until N has the agent's records the agent row stays on H and the mint answers AGENT_MOVED with
    // its new address; once N said done, H removed the row and the mint finds no agent. Both refuse.
    const movedAnswer = mint.status === 403 && mint.body.error?.code === 'AGENT_MOVED' && JSON.stringify(mint.body).includes(N_ID);
    const goneAnswer = mint.status === 404 && mint.body.error?.code === 'AGENT_NOT_FOUND';
    assert(movedAnswer || goneAnswer, `her agent's key no longer mints on H: ${mint.status} ${JSON.stringify(mint.body).slice(0, 300)}`);
  });

  await test('on N her account is her home: same identifier, both addresses, her record and her agent arrived', async () => {
    await eventually('the move is done on N', async () => (await N.json('/v1/identity', { headers: auth(aliceOnN) })).body?.data?.move?.move_in?.state === 'done');
    const id = (await N.json('/v1/identity', { headers: auth(aliceOnN) })).body.data;
    assert(id.person_id === personId && id.member_account === false && id.home.node_id === N_ID && id.address === aliceNAccount, `her home is N: ${JSON.stringify(id)}`);
    assert(id.addresses[0] === alice.ghii && id.addresses.includes(aliceNAccount), `both addresses: ${JSON.stringify(id.addresses)}`);
    const rec = await N.json('/v1/memory/notes.cloudberries', { headers: auth(aliceOnN) });
    assert(rec.status === 200 && JSON.stringify(rec.body).includes('behind the old barn'), `her record on N: ${rec.status} ${JSON.stringify(rec.body).slice(0, 300)}`);
    for (const [key, data] of [['notes/barn-map.txt', SMALL_FILE], ['photos/patch.bin', BIG_FILE]] as const) {
      const got = await fetch(`${N.baseUrl}/v1/storage/${key}`, { headers: auth(aliceOnN) });
      const bytes = Buffer.from(await got.arrayBuffer());
      assert(got.status === 200 && bytes.equals(data), `her file ${key} arrived whole on N: ${got.status} ${bytes.length} of ${data.length} bytes`);
    }
    assert(id.move.move_in.counts.files >= 2 && id.move.move_in.counts.refused === 0, `the move counts her files and refused nothing: ${JSON.stringify(id.move.move_in.counts)}`);
    for (const n of [1, 2, 3, 4, 5]) {
      const big = await N.json(`/v1/memory/archive.part${n}`, { headers: auth(aliceOnN) });
      assert(big.status === 200 && big.body.data?.value?.text?.length === BIG_CHARS, `her large record ${n} arrived whole: ${big.status} ${String(big.body.data?.value?.text?.length)}`);
    }
    const newGaii = `${agent.name}#${aliceNAccount.split('@')[0]}@${N_ID}`;
    const ts = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(newGaii + ts), Buffer.from(agent.privateKey, 'base64'));
    const tok = await N.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: newGaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
    assert(tok.status === 200 && tok.body.data.token, `her agent signs in on N with its own key: ${tok.status} ${JSON.stringify(tok.body).slice(0, 300)}`);
    const mine = await N.json('/v1/memory/bot.notes', { headers: auth(tok.body.data.token) });
    assert(mine.status === 200 && JSON.stringify(mine.body).includes('its own notes'), `the agent's own record moved with it: ${mine.status} ${JSON.stringify(mine.body).slice(0, 200)}`);
  });

  await test('her laptop\'s approval on H ended with the move, and her AI key and her team\'s page stayed on H; N names the key and tells her which agents came', async () => {
    const plan = await laptop();
    assert(plan.status === 401 && plan.body.error?.code === 'UNAUTHORIZED', `the laptop is refused on H: ${plan.status} ${JSON.stringify(plan.body?.error)}`);
    const into = (await N.json('/v1/identity/move', { headers: auth(aliceOnN) })).body.data.move_in;
    const secrets = (into.not_moved ?? []).filter((k: { why: string }) => k.why === 'secret').map((k: { key: string }) => k.key);
    assert(secrets.length === 1 && secrets[0] === 'ai.apikey.provider.my-or', `N names the key she stores again: ${JSON.stringify(into.not_moved)}`);
    const keys = await N.json('/v1/memory?prefix=organism.', { headers: auth(aliceOnN) });
    assert(keys.status === 200 && !JSON.stringify(keys.body).includes(homeOrg), `no record of her team on H came to N: ${JSON.stringify(keys.body).slice(0, 300)}`);
    const bell = (await N.json('/v1/notifications', { headers: auth(aliceOnN) })).body?.data?.notifications as Array<{ type: string }>;
    const told = bell.find(n => n.type === 'home_moved_here');
    assert(!!told && JSON.stringify(told).includes(agent.name), `N tells her which agents came: ${JSON.stringify(bell).slice(0, 300)}`);
  });

  await test('on V her member account followed her: the same account, managed by N, still in the team; her AI on N reads it', async () => {
    let row: any = null;
    await eventually('V follows her to N', async () => {
      const owners = (await V.json('/v1/admin/owners', { headers: auth(V.operator.token) })).body?.data?.owners ?? [];
      row = owners.find((o: any) => String(o.managed_by ?? o.managedBy ?? '') === `federation:${N_ID}`);
      return !!row;
    });
    assert(row.home_ghii === aliceNAccount, `V names her new address: ${JSON.stringify(row)}`);
    const members = await V.json(`/v1/organisms/${orgId}/members`, { headers: auth(V.operator.token) });
    assert(JSON.stringify(members.body).includes(row.name), `still in the team: ${JSON.stringify(members.body).slice(0, 300)}`);
    // The relay agent V held for her agent follows it to its new identifier, and the old one goes.
    const oldRelay = `${relayAgentName(`${agent.name}#${alice.name}@${H_ID}`)}#${row.name}@${V_ID}`;
    const newRelay = `${relayAgentName(`${agent.name}#${aliceNAccount.split('@')[0]}@${N_ID}`)}#${row.name}@${V_ID}`;
    await eventually('V renames the relay agent', async () => {
      const relays = ((await V.json('/v1/admin/agents?limit=500', { headers: auth(V.operator.token) })).body?.data?.agents ?? []) as Array<{ gaii: string }>;
      return relays.some(a => a.gaii === newRelay) && !relays.some(a => a.gaii === oldRelay);
    });
    // Her leave for V (to sign her in) moved with her; she lets N act on V now.
    const leave = await N.json('/v1/consent', { method: 'POST', headers: auth(aliceOnN), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
    assert(leave.status === 201, `she lets N act on V: ${leave.status}`);
    await eventually('N learns her team on V', async () => JSON.stringify((await N.json('/v1/memory/federation.memberships', { headers: auth(aliceOnN) })).body?.data?.value ?? '').includes(orgId));
    const nAgent = await makeAgent(N.baseUrl, { name: aliceNAccount.split('@')[0]!, token: aliceOnN }, ['organism:read', 'memory:read'], `hmnbot${stamp}`.slice(0, 30));
    const read = await callTool(await openSession(N.baseUrl, nAgent.token, 'hm-n'), 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['plan'] });
    assert(!read.isError && read.data.node === V_ID && JSON.stringify(read.data.result).includes('Pick them in July.'), `her AI on N reads V's team: ${read.text.slice(0, 300)}`);
  });

  await test('a message to her old address reaches her on N: from a person of H and from a server where she has a member account', async () => {
    const bob = await registerOwner(H.baseUrl, `hmbob${stamp}`);
    const fromH = await H.json('/v1/messages', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ to: alice.ghii, body: `From H after the move ${stamp}` }) });
    assert(fromH.status === 201, `bob writes to her old address: ${fromH.status} ${JSON.stringify(fromH.body).slice(0, 300)}`);
    const fromV = await V.json('/v1/messages', { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ to: alice.ghii, body: `From V after the move ${stamp}` }) });
    assert(fromV.status === 201, `V's operator writes to her old address: ${fromV.status} ${JSON.stringify(fromV.body).slice(0, 300)}`);
    const seen = async () => {
      const inbox = JSON.stringify((await N.json('/v1/messages/inbox', { headers: auth(aliceOnN) })).body ?? '');
      const asks = JSON.stringify((await N.json('/v1/messages/requests', { headers: auth(aliceOnN) })).body ?? '');
      return (inbox + asks);
    };
    await eventually('both messages are in her mailbox on N', async () => {
      const all = await seen();
      return all.includes(`From H after the move ${stamp}`) && all.includes(`From V after the move ${stamp}`);
    });
  });

  await test('on N she says everything arrived, and H says the move is done', async () => {
    const arrived = await N.json('/v1/identity/move/arrived', { method: 'POST', headers: auth(aliceOnN), body: '{}' });
    assert(arrived.status === 200 && arrived.body.data.purged === true, `arrived: ${arrived.status} ${JSON.stringify(arrived.body).slice(0, 300)}`);
    // Her report on N: the server where she has a member account took her new address.
    const report = (await N.json('/v1/identity/move', { headers: auth(aliceOnN) })).body.data.move_in;
    assert((report.peers ?? []).some((p: { node: string; outcome: string }) => p.node === V_ID && p.outcome === 'followed'), `N says V followed her: ${JSON.stringify(report.peers)}`);
    const again = await N.json('/v1/identity/move', { method: 'POST', headers: auth(aliceOnN), body: '{}' });
    assert(again.status === 409 && again.body.error?.code === 'ALREADY_HOME', `N is her home now: ${again.status} ${JSON.stringify(again.body?.error)}`);
  });

  await test('after H removed its copies her team\'s page is still on H, and she reads it there from N', async () => {
    const act = await N.json('/v1/consent', { method: 'POST', headers: auth(aliceOnN), body: JSON.stringify({ recipient: `node:${H_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
    assert(act.status === 201, `she lets N act on H: ${act.status} ${JSON.stringify(act.body?.error)}`);
    await eventually('N learns her team on H', async () => JSON.stringify((await N.json('/v1/memory/federation.memberships', { headers: auth(aliceOnN) })).body?.data?.value ?? '').includes(homeOrg));
    const bot = await makeAgent(N.baseUrl, { name: aliceNAccount.split('@')[0]!, token: aliceOnN }, ['organism:read', 'memory:read'], `hmteam${stamp}`.slice(0, 30));
    const read = await callTool(await openSession(N.baseUrl, bot.token, 'hm-team'), 'aimeat_workspace_read', { organism_id: homeOrg, ws: homeWs, ids: ['gate'] });
    assert(!read.isError && read.data.node === H_ID && JSON.stringify(read.data.result).includes('The second gate sticks.'), `her AI on N reads her team's page on H: ${read.text.slice(0, 400)}`);
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(H), stopNodeProcess(N), stopNodeProcess(V)]);
}
finish();
