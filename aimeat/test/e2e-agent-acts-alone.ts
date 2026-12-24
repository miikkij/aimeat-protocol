/**
 * @file test/e2e-agent-acts-alone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent that holds the permission for an act does it alone, with no person in the loop
 *   (Jouni, 2026-12-24). Per item: the agent WITH the permission does the act on REST and over MCP, the
 *   change is read back as the person it belongs to, and the owner's trail or feed names the agent; the
 *   agent WITHOUT it is refused with the exact code and the state is unchanged.
 *     1. the node's settings (operator:admin): each setting that an AI could only make stricter, both
 *        ways, on PUT, DELETE and aimeat_admin_config_set, with the operator's log naming the agent. An
 *        agent without it is refused on PUT, DELETE, the Consul import, the switch route and MCP, and the
 *        lockout check still refuses the agent that holds it, as it refuses the operator;
 *     2. the node's own MCP server list (operator:admin) while the node takes only the servers on it;
 *     3. starting after a stop of all agents, and a drill (agent:write), on every reach the agent may
 *        act on; the report names it. An agent that is stopped itself starts nothing (409 AGENT_STOPPED);
 *     4. classification (classification:decide): a lowering, a suggestion, a policy and an exception;
 *        the node's policy needs operator:admin as well;
 *     5. another agent's permissions and clearance (agent:permissions-add): the word itself is handed on,
 *        and a clearance is raised up to the agent's own; never its own list or its own clearance;
 *     6. help questions (help:decide): approve a draft, pass, refer, and more freedom for the AI;
 *     7. boards (social:write): every board of the owner, whichever agent made it; another owner's
 *        agent, an agent without the permission and an app without the grant are refused.
 *   The settings and the switch are put back at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-acts-alone
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 50.5 and 32.6; Jouni, 2026-12-24).
 */
import http from 'node:http';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const stamp = String(Date.now()).slice(-8);
const enc = encodeURIComponent;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: Method, path: string, token: string, body?: unknown): Promise<{ status: number; body: Body }> =>
  json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const short = (v: unknown) => JSON.stringify(v)?.slice(0, 400);
/** The answer's data, or a failure that says which call was refused and how. */
async function ok(method: Method, path: string, token: string, body?: unknown, status = 200): Promise<Body> {
  const r = await call(method, path, token, body);
  assert(r.status === status, `${method} ${path}: ${r.status} ${short(r.body?.error ?? r.body)}`);
  return r.body.data;
}
/** A tool call that has to pass; answers its data. */
async function tool(session: McpSession, name: string, args: Body): Promise<Body> {
  const r = await callTool(session, name, args);
  assert(!r.isError, `${name} ${short(args)}: ${r.text.slice(0, 300)}`);
  return r.data;
}
async function refusedTool(session: McpSession, name: string, args: Body, code: string): Promise<void> {
  const r = await callTool(session, name, args);
  assert(r.isError && r.text.includes(code), `${name} ${short(args)} is refused ${code}: ${r.text.slice(0, 300)}`);
}
/** Read until `find` answers something, for a line the node writes a few seconds after the act. */
async function eventually<T>(what: string, find: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const hit = await find();
    if (hit) return hit;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`${what} did not appear in 20 seconds`);
}
/** The owner's trail has a line of `agent` for `code` (a tool name, or a method and route). */
const onTrail = (owner: RegisteredOwner, agent: McpAgent, code: string) => eventually(`the trail line of ${agent.name} for ${code}`, async () =>
  ((await ok('GET', `/v1/build-with-you/trail?limit=500&actor=${enc(agent.gaii)}`, owner.token)).entries as Body[])
    .find(e => e.actor === agent.gaii && e.code === code && e.outcome === 'ok'));
/** The trail's code for a tool call: the tool over MCP, and the route it calls on the CLI lane (test/cli-lane.env). */
const toolCode = (tool: string, route: string) => process.env.AIMEAT_E2E_TOOL_SURFACE === 'cli' ? route : tool;
/** The owner's feed says that `agent` acted on `word`. */
const onFeed = (owner: RegisteredOwner, agent: McpAgent, word: string) => eventually(`the feed line of ${agent.name} for ${word}`, async () =>
  ((await ok('GET', '/v1/account/events?limit=200', owner.token)).events as Body[])
    .find(e => e.kind === 'ai_acted_without_asking' && e.data?.word === word && e.data?.name === agent.name));

const setConfig = (token: string, path: string, value: unknown) => call('PUT', '/v1/admin/config', token, { changes: [{ path, value }] });
const configValue = async (path: string): Promise<unknown> => (await ok('GET', '/v1/admin/config', op.token)).schema[path]?.value;

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let opAgent!: McpAgent, opPlain!: McpAgent;
let opMcp!: McpSession, opPlainMcp!: McpSession;
const touched: string[] = [];

// The outside MCP server of item 2: one tool, no session, a server object per request.
const FAR_PORT = Number(new URL(BASE).port || '40251') + 271;
const FAR_URL = `http://127.0.0.1:${FAR_PORT}/mcp`;
const farSide = http.createServer(async (req, res) => {
  const srv = new McpServer({ name: 'e2e-acts-alone', version: '1.0.0' });
  srv.registerTool('ping', { description: 'Answers pong.', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await srv.connect(transport);
  await transport.handleRequest(req, res);
});
await new Promise<void>((r) => farSide.listen(FAR_PORT, '127.0.0.1', () => r()));

console.log('\n=== An agent that holds the permission for an act does it alone ===\n');

await test('Setup: an operator with two agents, one holding operator:admin; alice, bob and carol', async () => {
  op = await setupOperator(BASE, ADMIN_PW, `aaop${stamp}`);
  alice = await registerOwner(BASE, `aaalice${stamp}`);
  bob = await registerOwner(BASE, `aabob${stamp}`);
  carol = await registerOwner(BASE, `aacarol${stamp}`);
  opAgent = await makeAgent(BASE, op, ['*', 'operator:admin', 'classification:decide', 'mcp:manage'], `aaopai${stamp}`);
  opPlain = await makeAgent(BASE, op, ['*', 'classification:decide', 'mcp:manage'], `aaopplain${stamp}`);
  opMcp = await openSession(BASE, opAgent.token, 'acts-alone-op');
  opPlainMcp = await openSession(BASE, opPlain.token, 'acts-alone-op-plain');
});

// ─── 1. The node's settings ───
console.log('\n1. The node\'s settings');

/** Each setting with two values, the second the looser one: the agent sets the first, then the second. */
const SETTINGS: Array<[string, unknown, unknown]> = [
  ['compliance.regulated_ai_modes', ['health=block'], []],
  ['classification.mode', 'all', 'off'],
  ['mcp.remote_classification_check', true, false],
  ['mcp.remote_digests', true, false],
  ['mcp.remote_registry_only', true, false],
  ['features.company_public', false, true],
  ['features.company_booking', false, true],
  ['agents.approved_client_list', ['mcp-one'], ['mcp-one', 'mcp-two']],
  ['agents.approved_clients', true, false],
  ['mcp.enterprise_managed_auth', false, true],
  ['auth.sign_in_lockout', 'on', 'off'],
  ['agents.operator_stop_all', false, true],
  ['mcp.capability_use_approval', 'ask', 'off'],
];

await test('1a. The operator\'s agent sets each setting both ways, on REST and over MCP', async () => {
  for (const [path, first, second] of SETTINGS) {
    touched.push(path);
    const rest = await setConfig(opAgent.token, path, first);
    assert(rest.status === 200 && (rest.body.data.errors ?? []).length === 0, `${path} on REST: ${rest.status} ${short(rest.body?.error ?? rest.body?.data)}`);
    const now = await configValue(path);
    assert(short(now) === short(first), `${path} reads ${short(now)} after ${short(first)}`);
    const mcp = await tool(opMcp, 'aimeat_admin_config_set', { changes: [{ path, value: second }] });
    assert((mcp.errors ?? []).length === 0, `${path} over MCP: ${short(mcp)}`);
    const then = await configValue(path);
    assert(short(then) === short(second), `${path} reads ${short(then)} after ${short(second)}`);
  }
});

await test('1b. The operator\'s log names the agent, the setting and both values of each change', async () => {
  const line = await eventually('the line of the settings change', async () =>
    ((await ok('GET', '/v1/admin/usage/calls?surface=operator&limit=2000', op.token)).calls as Body[])
      .find(c => c.coordinate === 'config.set' && c.actorGaii === opAgent.gaii && c.meta?.paths === 'agents.operator_stop_all' && String(c.meta.changes).includes('"new":"true"')));
  assert(line.ownerGhii === op.ghii || line.actorGaii.endsWith(op.ghii), `the operator behind it: ${short(line)}`);
});

await test('1c. The agent removes a saved value; the lockout check refuses it as it refuses the operator', async () => {
  const gone = await ok('DELETE', '/v1/admin/config/mcp.capability_use_approval', opAgent.token);
  assert(gone.deleted === 'mcp.capability_use_approval', `removed: ${short(gone)}`);
  for (const token of [opAgent.token, op.token]) {
    expectRefusal(await setConfig(token, 'auth.password_sign_in', 'off'), 409, 'OPERATOR_LOCKOUT');
  }
  assert(await configValue('auth.password_sign_in') === 'on', 'password sign-in is still on');
});

await test('1d. An agent of the operator without operator:admin is refused on every path, and nothing moves', async () => {
  const before = await configValue('mcp.remote_digests');
  expectRefusal(await setConfig(opPlain.token, 'mcp.remote_digests', true), 403, 'SCOPE_DENIED');
  expectRefusal(await call('DELETE', '/v1/admin/config/mcp.remote_digests', opPlain.token), 403, 'SCOPE_DENIED');
  expectRefusal(await call('POST', '/v1/admin/consul/import', opPlain.token, {}), 403, 'SCOPE_DENIED');
  expectRefusal(await call('PUT', '/v1/classification/switch', opPlain.token, { mode: 'all' }), 403, 'OPERATOR_REQUIRED');
  await refusedTool(opPlainMcp, 'aimeat_classification', { action: 'switch_set', mode: 'all' }, 'OPERATOR_REQUIRED');
  await refusedTool(opPlainMcp, 'aimeat_admin_config_set', { changes: [{ path: 'mcp.remote_digests', value: true }] }, 'SCOPE_DENIED');
  assert(await configValue('mcp.remote_digests') === before && await configValue('classification.mode') === 'off', 'a refused change moved a setting');
});

// ─── 2. The node's own MCP servers ───
console.log('\n2. The node\'s own list of MCP servers');

await test('2a. While the node takes only the servers on its list, the agent adds one on REST and one over MCP and opens it to everyone', async () => {
  await ok('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'mcp.remote_registry_only', value: true }] });
  const first = await ok('POST', '/v1/mcp-servers/node', opAgent.token, { name: `aarest${stamp}`, url: FAR_URL, availability: 'allowlist', allowlist: [] }, 201);
  await tool(opMcp, 'aimeat_mcp_attach', { name: `aamcp${stamp}`, url: FAR_URL, node: true });
  const seen = async () => ((await ok('GET', '/v1/mcp-servers', bob.token)).servers as Body[]).map(s => s.slug as string);
  assert(!(await seen()).includes(`aarest${stamp}`), 'open to nobody yet');
  await ok('PATCH', `/v1/mcp-servers/node/${first.server.id}`, opAgent.token, { availability: 'all-owners' });
  assert((await seen()).includes(`aarest${stamp}`), 'bob sees the server the agent opened');
  const rows = (await ok('GET', '/v1/mcp-servers/node', op.token)).servers as Body[];
  const second = rows.find(s => s.slug === `aamcp${stamp}`);
  assert(second, `the server added over MCP: ${short(rows.map(s => s.slug))}`);
  await onTrail(op, opAgent, 'POST /v1/mcp-servers/node');
  await onTrail(op, opAgent, toolCode('aimeat_mcp_attach', 'POST /v1/mcp-servers/node'));
  for (const id of [first.server.id, second.id]) await ok('DELETE', `/v1/mcp-servers/node/${id}`, opAgent.token);
});

await test('2b. An agent of the operator without operator:admin adds nothing', async () => {
  expectRefusal(await call('POST', '/v1/mcp-servers/node', opPlain.token, { name: `aano${stamp}`, url: FAR_URL, availability: 'all-owners' }), 403, 'SCOPE_DENIED');
  await refusedTool(opPlainMcp, 'aimeat_mcp_attach', { name: `aano${stamp}`, url: FAR_URL, node: true }, 'operator:admin');
  const rows = (await ok('GET', '/v1/mcp-servers/node', op.token)).servers as Body[];
  assert(!rows.some(s => s.slug === `aano${stamp}`), 'nothing was added');
});

// ─── 3. The start after a stop of all agents ───
console.log('\n3. The start after a stop of all agents');

let manager!: McpAgent, worker!: McpAgent, managerMcp!: McpSession, workerMcp!: McpSession;
const picture = (token: string) => ok('GET', '/v1/agent-stop', token);
const stopped = async (name: string): Promise<boolean> =>
  ((await picture(alice.token)).own.agents as Body[]).find(a => a.name === name)?.stopped === true;

await test('3a. alice\'s agent starts her agents again after a stop of all, on REST and over MCP, and the report names it', async () => {
  manager = await makeAgent(BASE, alice, ['agent:read', 'agent:write'], `aamgr${stamp}`);
  worker = await makeAgent(BASE, alice, ['memory:read', 'agent:read', 'agent:write'], `aawrk${stamp}`);
  managerMcp = await openSession(BASE, manager.token, 'acts-alone-manager');
  workerMcp = await openSession(BASE, worker.token, 'acts-alone-worker');
  await ok('POST', '/v1/agent-stop', manager.token, { reach: 'own' });
  assert(await stopped(worker.name), 'the other agent is stopped');
  const start = await ok('POST', '/v1/agent-stop/start', manager.token, { reach: 'own' });
  assert(start.changed === true && !(await stopped(worker.name)), `started on REST: ${short(start)}`);
  const report = ((await picture(alice.token)).reports as Body[]).map(r => r.report as Body).find(r => r.kind === 'stop');
  assert(report?.by === manager.gaii && report.ended?.how === 'agent' && report.ended.by === manager.gaii, `the report names the agent: ${short(report?.ended)}`);
  await tool(managerMcp, 'aimeat_agent_stop', { reach: 'own' });
  assert(await stopped(worker.name), 'stopped again');
  await tool(managerMcp, 'aimeat_agent_start', { reach: 'own' });
  assert(!(await stopped(worker.name)), 'started over MCP');
});

await test('3b. It runs a drill over MCP and on REST, and the report names it', async () => {
  const mcp = await tool(managerMcp, 'aimeat_agent_stop', { reach: 'own', drill_minutes: 1 });
  assert(mcp.report?.kind === 'drill' && mcp.report.by === manager.gaii && await stopped(worker.name), `over MCP: ${short(mcp.report)}`);
  await ok('POST', '/v1/agent-stop/start', manager.token, { reach: 'own' });
  const rest = await ok('POST', '/v1/agent-stop', manager.token, { reach: 'own', drill_minutes: 1 });
  assert(rest.report.kind === 'drill' && rest.report.by === manager.gaii, `on REST: ${short(rest.report)}`);
  await ok('POST', '/v1/agent-stop/start', manager.token, { reach: 'own' });
  assert(!(await stopped(worker.name)), 'running again');
});

await test('3c. The agent of a place\'s lead stops and starts the place; a member\'s agent is refused', async () => {
  const orgId = (await ok('POST', '/v1/organisms', alice.token, { name: `Acts alone ${stamp}`, description: 'stop', type: 'project', join_policy: 'open' }, 201)).organism.id as string;
  await ok('POST', `/v1/organisms/${orgId}/join`, bob.token, {}, 201);
  const bobMgr = await makeAgent(BASE, bob, ['agent:read', 'agent:write'], `aabobmgr${stamp}`);
  await ok('POST', '/v1/agent-stop', manager.token, { reach: 'place', organism_id: orgId });
  const place = async () => ((await picture(alice.token)).places as Body[]).find(p => p.organism_id === orgId);
  assert((await place())?.stopped === true, `the place is stopped: ${short(await place())}`);
  expectRefusal(await call('POST', '/v1/agent-stop/start', bobMgr.token, { reach: 'place', organism_id: orgId }), 403, 'ACCESS_DENIED');
  assert((await place())?.stopped === true, 'the refused start changed nothing');
  await tool(managerMcp, 'aimeat_agent_start', { reach: 'place', organism_id: orgId });
  assert((await place())?.stopped === false, 'the lead\'s agent started it');
});

await test('3d. The operator\'s agent stops and starts the node; one without operator:admin is refused', async () => {
  await ok('PUT', '/v1/admin/config', opAgent.token, { changes: [{ path: 'agents.operator_stop_all', value: true }] });
  const nodeState = async () => (await ok('GET', '/v1/admin/agent-stop', op.token)) as Body;
  for (const path of ['/v1/agent-stop', '/v1/agent-stop/start']) {
    expectRefusal(await call('POST', path, opPlain.token, { reach: 'node' }), 403, 'ACCESS_DENIED');
  }
  assert((await nodeState()).node.stopped === false, 'the refused stop changed nothing');
  await ok('POST', '/v1/agent-stop', opAgent.token, { reach: 'node' });
  assert((await nodeState()).node.stopped === true, 'the node is stopped');
  expectRefusal(await call('POST', '/v1/agent-stop/start', opPlain.token, { reach: 'node' }), 409, 'AGENT_STOPPED');
  assert((await nodeState()).node.stopped === true, 'the refused start changed nothing');
  await tool(opMcp, 'aimeat_agent_start', { reach: 'node' });
  const after = await nodeState();
  const ended = after.reports[0]?.report?.ended;
  assert(after.node.stopped === false && ended?.by === opAgent.gaii && ended.how === 'agent', `started, and the report names it: ${short(ended)}`);
});

await test('3e. An agent that is stopped itself starts nothing (409 AGENT_STOPPED); one without agent:write neither', async () => {
  const reader = await makeAgent(BASE, alice, ['agent:read'], `aardr${stamp}`);
  await ok('POST', '/v1/agent-stop', manager.token, { reach: 'own' });
  expectRefusal(await call('POST', '/v1/agent-stop/start', worker.token, { reach: 'own' }), 409, 'AGENT_STOPPED');
  expectRefusal(await call('POST', '/v1/agent-stop', worker.token, { reach: 'own', drill_minutes: 1 }), 409, 'AGENT_STOPPED');
  expectRefusal(await call('POST', `/v1/agents/${reader.name}/start`, worker.token, {}), 409, 'AGENT_STOPPED');
  await refusedTool(workerMcp, 'aimeat_agent_start', { reach: 'own' }, 'AGENT_STOPPED');
  expectRefusal(await call('POST', '/v1/agent-stop/start', reader.token, { reach: 'own' }), 403, 'SCOPE_DENIED');
  assert(await stopped(worker.name) && await stopped(reader.name), 'both are still stopped');
  await ok('POST', '/v1/agent-stop/start', manager.token, { reach: 'own' });
});

// ─── 4. Classification ───
console.log('\n4. Classification');

let decider!: McpAgent, plain!: McpAgent, deciderMcp!: McpSession, plainMcp!: McpSession;
const HIGH = 'luottamuksellinen', LOW = 'sisainen';
const K = { rest: `aa.rest.${stamp}`, mcp: `aa.mcp.${stamp}`, waits: `aa.waits.${stamp}` };
const WHY = 'The board published the figures.';
const labelRow = (key: string) => ok('GET', `/v1/classification/label?kind=memory&key=${key}`, alice.token);
const exceptions = async () => (await ok('GET', '/v1/classification/exceptions?level=owner', alice.token)).exceptions as Body[];

await test('4a. An agent holding classification:decide lowers a label on REST and over MCP; the owner\'s feed names it', async () => {
  await ok('PUT', '/v1/classification/switch', opAgent.token, { mode: 'all' });
  // memory:read-as-owner: an agent decides on what it may read, and alice keeps these records private.
  decider = await makeAgent(BASE, alice, ['*', 'memory:read-as-owner', 'classification:decide'], `aadec${stamp}`);
  plain = await makeAgent(BASE, alice, ['*', 'memory:read-as-owner'], `aapln${stamp}`);
  deciderMcp = await openSession(BASE, decider.token, 'acts-alone-decider');
  plainMcp = await openSession(BASE, plain.token, 'acts-alone-plain');
  for (const key of Object.values(K)) {
    await ok('POST', '/v1/memory', alice.token, { key, value: { note: 'figures' }, visibility: 'private' }, 201);
    await ok('PUT', '/v1/classification/label', alice.token, { kind: 'memory', key, label: HIGH });
  }
  const rest = await ok('PUT', '/v1/classification/label', decider.token, { kind: 'memory', key: K.rest, label: LOW, justification: WHY });
  assert(rest.applied === true && (await labelRow(K.rest)).label === LOW, `on REST: ${short(rest)}`);
  const mcp = await tool(deciderMcp, 'aimeat_classification', { action: 'set', key: K.mcp, label: LOW, justification: WHY });
  assert(mcp.applied === true && (await labelRow(K.mcp)).label === LOW, `over MCP: ${short(mcp)}`);
  await onFeed(alice, decider, 'classification:decide');
});

await test('4b. An agent without it only suggests and cannot accept (403 SCOPE_DENIED); the deciding agent accepts', async () => {
  const waits = await ok('PUT', '/v1/classification/label', plain.token, { kind: 'memory', key: K.waits, label: LOW, justification: WHY });
  assert(waits.applied === false, `a suggestion waits: ${short(waits)}`);
  const review = { kind: 'memory', key: K.waits, decision: 'accept', justification: WHY };
  expectRefusal(await call('POST', '/v1/classification/label/review', plain.token, review), 403, 'SCOPE_DENIED');
  await refusedTool(plainMcp, 'aimeat_classification', { action: 'review', key: K.waits, decision: 'accept', justification: WHY }, 'classification:decide');
  assert((await labelRow(K.waits)).label === HIGH, 'the label stayed');
  await tool(deciderMcp, 'aimeat_classification', { action: 'review', key: K.waits, decision: 'accept', justification: WHY });
  assert((await labelRow(K.waits)).label === LOW, 'the deciding agent accepted it');
});

await test('4c. The deciding agent makes and withdraws an exception on both surfaces, in its own name; the other is refused', async () => {
  await ok('PUT', '/v1/classification/label', alice.token, { kind: 'memory', key: K.rest, label: HIGH });
  const rest = await ok('POST', '/v1/classification/exceptions', decider.token, { kind: 'memory', key: K.rest, action: 'audience', reason: `rest ${stamp}` }, 201);
  const mcp = await tool(deciderMcp, 'aimeat_classification', { action: 'exception_set', key: K.rest, exception_action: 'leave', reason: `mcp ${stamp}` });
  const mine = (await exceptions()).filter(e => e.by === decider.gaii);
  assert(mine.length === 2 && mine.every(e => e.byKind === 'ai'), `the owner reads both, by the agent: ${short(mine)}`);
  expectRefusal(await call('POST', '/v1/classification/exceptions', plain.token, { kind: 'memory', key: K.rest, action: 'leave', reason: 'no' }), 403, 'SCOPE_DENIED');
  expectRefusal(await call('DELETE', `/v1/classification/exceptions/${enc(rest.id)}`, plain.token), 403, 'SCOPE_DENIED');
  assert((await exceptions()).filter(e => !e.withdrawnAt).length === 2, 'the refused calls changed nothing');
  await ok('DELETE', `/v1/classification/exceptions/${enc(rest.id)}`, decider.token);
  await tool(deciderMcp, 'aimeat_classification', { action: 'exception_remove', exception_id: mcp.id });
  assert((await exceptions()).every(e => !!e.withdrawnAt), 'both are withdrawn');
});

await test('4d. It loosens the owner\'s policy alone; without the permission it waits; the node\'s needs operator:admin too', async () => {
  const stored = async () => (await ok('GET', '/v1/classification/policy?level=owner', alice.token)).stored as Body | null;
  await ok('PUT', '/v1/classification/policy', alice.token, { level: 'owner', policy: { enabled: true } });
  const waits = await ok('PUT', '/v1/classification/policy', plain.token, { level: 'owner', policy: { enabled: false } });
  assert(waits.applied === false && (await stored())?.enabled === true, `a proposal waits: ${short(waits)}`);
  expectRefusal(await call('POST', '/v1/classification/policy/review', plain.token, { level: 'owner', decision: 'accept' }), 403, 'SCOPE_DENIED');
  assert((await stored())?.enabled === true, 'the refused review changed nothing');
  await tool(deciderMcp, 'aimeat_classification', { action: 'policy_review', level: 'owner', decision: 'accept' });
  assert((await stored())?.enabled === false, 'the deciding agent accepted the proposal');
  await ok('PUT', '/v1/classification/policy', decider.token, { level: 'owner', policy: { enabled: true } });
  const direct = await ok('PUT', '/v1/classification/policy', decider.token, { level: 'owner', policy: { enabled: false } });
  assert(direct.applied === true && (await stored())?.enabled === false, `on REST: ${short(direct)}`);
  const node = { level: 'node', policy: { enabled: true } };
  expectRefusal(await call('PUT', '/v1/classification/policy', opPlain.token, node), 403, 'OPERATOR_REQUIRED');
  expectRefusal(await call('PUT', '/v1/classification/policy', decider.token, node), 403, 'OPERATOR_REQUIRED');
});

// ─── 5. Another agent's permissions and clearance ───
console.log('\n5. Permissions between agents of one owner');

let adder!: McpAgent, narrower!: McpAgent, target!: McpAgent, adderMcp!: McpSession, narrowerMcp!: McpSession;
const ADD = 'agent:permissions-add';
const agentRow = async (name: string): Promise<Body> =>
  ((await ok('GET', '/v1/agents', alice.token)).agents as Body[]).find(a => a.name === name)!;
const scopesOf = async (name: string): Promise<string[]> => { const a = await agentRow(name); return a.default_scopes ?? a.scopes ?? []; };
const setScopes = (token: string, name: string, scopes: string[]) => call('PATCH', `/v1/agents/${name}/scopes`, token, { scopes });
const setClearance = (token: string, name: string, clearance: string | null) => call('PATCH', `/v1/agents/${name}/clearance`, token, { clearance });
/** aimeat_operator_agent_configure: propose, then confirm with the token it answered. */
async function configure(session: McpSession, args: Body): Promise<Body> {
  const p = await tool(session, 'aimeat_operator_agent_configure', args);
  return tool(session, 'aimeat_operator_agent_configure', { ...args, confirm_token: p.confirm_token });
}

await test('5a. An agent holding agent:permissions-add hands that word on, on REST and over MCP; the feed names both agents', async () => {
  adder = await makeAgent(BASE, alice, ['*', 'agent:permissions', ADD], `aaadd${stamp}`);
  narrower = await makeAgent(BASE, alice, ['*', 'agent:permissions'], `aanar${stamp}`);
  target = await makeAgent(BASE, alice, ['memory:read'], `aatgt${stamp}`);
  const second = await makeAgent(BASE, alice, ['memory:read'], `aatwo${stamp}`);
  adderMcp = await openSession(BASE, adder.token, 'acts-alone-adder');
  narrowerMcp = await openSession(BASE, narrower.token, 'acts-alone-narrower');
  const rest = await setScopes(adder.token, target.name, ['memory:read', ADD]);
  assert(rest.status === 200 && (await scopesOf(target.name)).includes(ADD), `on REST: ${rest.status} ${short(rest.body?.error)}`);
  await configure(adderMcp, { agent_name: second.name, scopes: ['memory:read', ADD] });
  assert((await scopesOf(second.name)).includes(ADD), 'over MCP');
  for (const to of [target, second]) {
    await eventually(`the feed line for ${to.name}`, async () => ((await ok('GET', '/v1/account/events?limit=200', alice.token)).events as Body[])
      .find(e => e.kind === 'agent_permissions_added' && e.data?.by === adder.name && e.data?.name === to.name && String(e.data?.words).includes(ADD)));
  }
});

await test('5b. It adds nothing to itself and no word it lacks; an agent without the word adds nothing', async () => {
  const own = await scopesOf(adder.name), before = await scopesOf(target.name);
  expectRefusal(await setScopes(adder.token, adder.name, [...own, 'classification:decide']), 403, 'SCOPE_ADDITION_REFUSED');
  expectRefusal(await setScopes(adder.token, target.name, [...before, 'classification:decide']), 403, 'SCOPE_NOT_HELD');
  expectRefusal(await setScopes(narrower.token, target.name, [...before, 'agent:permissions']), 403, 'SCOPE_ADDITION_REFUSED');
  await refusedTool(narrowerMcp, 'aimeat_operator_agent_configure', { agent_name: target.name, scopes: [...before, 'agent:permissions'] }, 'SCOPE_ADDITION_REFUSED');
  assert(short(await scopesOf(adder.name)) === short(own) && short(await scopesOf(target.name)) === short(before), 'the refused calls changed nothing');
});

await test('5c. It raises another agent\'s clearance up to its own, on REST and over MCP; never above it, and never its own', async () => {
  const clearance = async (name: string) => (await agentRow(name)).clearance ?? null;
  for (const [name, level] of [[adder.name, HIGH], [target.name, LOW]]) assert((await setClearance(alice.token, name, level)).status === 200, `alice sets ${name}`);
  const refused: Array<[string, string | null, string]> = [[target.name, 'erittain-luottamuksellinen', 'CLEARANCE_NOT_HELD'], [target.name, null, 'CLEARANCE_NOT_HELD'], [adder.name, null, 'ACCESS_DENIED']];
  for (const [name, level, code] of refused) expectRefusal(await setClearance(adder.token, name, level), 403, code);
  expectRefusal(await setClearance(narrower.token, target.name, HIGH), 403, 'SCOPE_DENIED');
  await refusedTool(narrowerMcp, 'aimeat_operator_agent_configure', { agent_name: target.name, clearance: HIGH }, 'SCOPE_DENIED');
  assert(await clearance(target.name) === LOW && await clearance(adder.name) === HIGH, 'the refused calls changed nothing');
  const rest = await setClearance(adder.token, target.name, HIGH);
  assert(rest.status === 200 && await clearance(target.name) === HIGH, `on REST: ${rest.status} ${short(rest.body?.error)}`);
  await setClearance(alice.token, target.name, 'julkinen');
  await configure(adderMcp, { agent_name: target.name, clearance: HIGH });
  assert(await clearance(target.name) === HIGH, 'over MCP');
  const row = await eventually('the line of the raise in alice\'s classification log', async () =>
    ((await ok('GET', '/v1/classification/audit?level=owner&action=changed', alice.token)).rows as Body[])
      .find(r => r.reader === adder.gaii && r.key === `agent.clearance:${target.gaii}` && String(r.purpose).endsWith(HIGH)));
  assert(row.readerKind === 'ai', `the log says an agent did it: ${short(row)}`);
});

// ─── 6. Help questions ───
console.log('\n6. Help questions');

let answerer!: McpAgent, helpDecider!: McpAgent, answererMcp!: McpSession, helpMcp!: McpSession;
const TOPIC = `Topic${stamp}`;
/** alice asks bob one question; answers its id. */
async function ask(question: string): Promise<string> {
  const a = await ok('POST', '/v1/help/questions', alice.token, { question, topics: [TOPIC], people: [bob.name] }, 201);
  assert(a.sent_to?.[0]?.ghii === bob.ghii, `the question went to bob: ${short(a)}`);
  return a.question.id as string;
}
const respond = (token: string, id: string, body: Body) => call('POST', `/v1/help/questions/${id}/respond`, token, body);
const asked = async (id: string): Promise<Body> => ((await ok('GET', '/v1/help/inbox?include_closed=true', alice.token)).mine as Body[]).find(q => q.id === id)!;

await test('6a. An agent holding help:decide approves a draft; one without it writes the draft and is refused the approval', async () => {
  for (const o of [bob, carol]) await ok('PUT', '/v1/help/me', o.token, { helper: true, topics: [TOPIC], ai_mode: 'draft', cap_per_week: 10 });
  answerer = await makeAgent(BASE, bob, ['help:answer'], `aaans${stamp}`);
  helpDecider = await makeAgent(BASE, bob, ['help:answer', 'help:decide'], `aahdec${stamp}`);
  answererMcp = await openSession(BASE, answerer.token, 'acts-alone-answerer');
  helpMcp = await openSession(BASE, helpDecider.token, 'acts-alone-help');
  const id = await ask('How do I set this up?');
  const draft = await respond(answerer.token, id, { answer: 'Open the settings.' });
  assert(draft.status === 200 && draft.body.data.outcome === 'drafted', `a draft: ${draft.status} ${short(draft.body)}`);
  expectRefusal(await respond(answerer.token, id, { action: 'approve' }), 403, 'SCOPE_DENIED');
  await refusedTool(answererMcp, 'aimeat_help_respond', { question_id: id, action: 'approve' }, 'help:decide');
  assert((await asked(id)).answers.length === 0, 'alice has no answer yet');
  const sent = await respond(helpDecider.token, id, { action: 'approve' });
  assert(sent.status === 200 && sent.body.data.outcome === 'answered' && (await asked(id)).answers.length === 1, `approved: ${sent.status} ${short(sent.body)}`);
  await onFeed(bob, helpDecider, 'help:decide');
});

await test('6b. It passes a question over MCP and refers one on REST; the other agent is refused both', async () => {
  const pass = await ask('Which plan fits a small team?');
  expectRefusal(await respond(answerer.token, pass, { action: 'pass' }), 403, 'SCOPE_DENIED');
  await refusedTool(answererMcp, 'aimeat_help_respond', { question_id: pass, action: 'pass' }, 'help:decide');
  assert((await tool(helpMcp, 'aimeat_help_respond', { question_id: pass, action: 'pass' })).outcome === 'passed', 'passed over MCP');
  expectRefusal(await respond(bob.token, pass, { action: 'pass' }), 409, 'ALREADY_DONE');
  const refer = await ask('Who knows the export?');
  expectRefusal(await respond(answerer.token, refer, { action: 'refer', to: carol.name }), 403, 'SCOPE_DENIED');
  const referred = await respond(helpDecider.token, refer, { action: 'refer', to: carol.name });
  assert(referred.status === 200 && referred.body.data.outcome === 'referred', `referred: ${referred.status} ${short(referred.body)}`);
  const carols = await ok('GET', '/v1/help/inbox', carol.token);
  assert(JSON.stringify(carols).includes(refer), `carol has it: ${short(carols)}`);
});

await test('6c. It lets the AI answer on its own, over MCP and on REST; the other agent does not', async () => {
  const mode = async () => (await ok('GET', '/v1/help/me', bob.token)).participant.aiMode as string;
  expectRefusal(await call('PUT', '/v1/help/me', answerer.token, { ai_mode: 'auto', auto_topics: [TOPIC] }), 403, 'SCOPE_DENIED');
  await refusedTool(answererMcp, 'aimeat_help_profile_set', { ai_mode: 'auto', auto_topics: [TOPIC] }, 'help:decide');
  assert(await mode() === 'draft', 'the level stays');
  await tool(helpMcp, 'aimeat_help_profile_set', { ai_mode: 'auto', auto_topics: [TOPIC] });
  assert(await mode() === 'auto', 'over MCP');
  await ok('PUT', '/v1/help/me', bob.token, { ai_mode: 'draft' });
  await ok('PUT', '/v1/help/me', helpDecider.token, { ai_mode: 'auto', auto_topics: [TOPIC] });
  assert(await mode() === 'auto', 'on REST');
});

// ─── 7. Boards ───
console.log('\n7. Boards');

let maker!: McpAgent, sibling!: McpAgent, reader!: McpAgent, stranger!: McpAgent;
let siblingMcp!: McpSession, strangerMcp!: McpSession, readerMcp!: McpSession;
let appToken = '';
const boardRow = async (id: string): Promise<Body | undefined> => ((await ok('GET', '/v1/boards', alice.token)).boards as Body[]).find(b => b.id === id);
const RULES = { posting: 'owner', categories: ['news'] };

/** A board made by alice's `maker` agent, with one post of alice's. */
async function board(name: string): Promise<{ id: string; post: string }> {
  const id = (await ok('POST', '/v1/boards', maker.token, { name: `${name} ${stamp}`, visibility: 'shared', allowed_gaiis: [alice.ghii] }, 201)).id as string;
  const post = (await ok('POST', `/v1/boards/${id}/posts`, maker.token, { title: 'Hello', body: 'First post' }, 201)).id as string;
  return { id, post };
}
const postThere = async (b: { id: string; post: string }) => (await call('GET', `/v1/boards/${b.id}/posts/${b.post}`, alice.token)).status;

await test('7a. Another agent of the owner changes the rules and the visibility, removes a post and deletes the board, on REST and over MCP', async () => {
  // With classification off no label narrows who a board may be shown to; 7b makes one public.
  assert((await setConfig(op.token, 'classification.mode', 'off')).status === 200, 'classification off');
  maker = await makeAgent(BASE, alice, ['social:read', 'social:write'], `aamak${stamp}`);
  sibling = await makeAgent(BASE, alice, ['social:read', 'social:write'], `aasib${stamp}`);
  reader = await makeAgent(BASE, alice, ['social:read'], `aasrd${stamp}`);
  stranger = await makeAgent(BASE, bob, ['social:read', 'social:write'], `aastr${stamp}`);
  siblingMcp = await openSession(BASE, sibling.token, 'acts-alone-sibling');
  readerMcp = await openSession(BASE, reader.token, 'acts-alone-reader');
  strangerMcp = await openSession(BASE, stranger.token, 'acts-alone-stranger');
  const a = await board('Rest board'), b = await board('Tool board');
  await ok('PATCH', `/v1/boards/${a.id}/rules`, sibling.token, { rules: RULES });
  await tool(siblingMcp, 'aimeat_board_rules_set', { board_id: b.id, rules: RULES });
  for (const x of [a, b]) assert(JSON.stringify((await boardRow(x.id))?.rules).includes('news'), `the rules of ${x.id}: ${short((await boardRow(x.id))?.rules)}`);
  await ok('PATCH', `/v1/boards/${a.id}/visibility`, sibling.token, { visibility: 'private' });
  await tool(siblingMcp, 'aimeat_board_rules_set', { board_id: b.id, visibility: 'private' });
  for (const x of [a, b]) assert((await boardRow(x.id))?.visibility === 'private', `the visibility of ${x.id}`);
  await ok('DELETE', `/v1/boards/${a.id}/posts/${a.post}`, sibling.token);
  await tool(siblingMcp, 'aimeat_board_rules_set', { board_id: b.id, remove_post_id: b.post });
  for (const x of [a, b]) assert(await postThere(x) === 404, `the post of ${x.id} is gone`);
  await ok('DELETE', `/v1/boards/${a.id}`, sibling.token);
  await tool(siblingMcp, 'aimeat_board_delete', { board_id: b.id });
  assert(!(await boardRow(a.id)) && !(await boardRow(b.id)), 'both boards are gone');
  await onTrail(alice, sibling, 'DELETE /v1/boards/:boardId');
  await onTrail(alice, sibling, toolCode('aimeat_board_delete', 'DELETE /v1/boards/:boardId'));
});

await test('7b. Another owner\'s agent, an agent without social:write and an app without the grant are refused, and the board stays', async () => {
  const b = await board('Kept board');
  await ok('PATCH', `/v1/boards/${b.id}/visibility`, sibling.token, { visibility: 'public' });
  appToken = await appGrantToken(alice, `aaboard${stamp}.html`, 'social:read', '<!doctype html><title>Boards</title>');
  const before = await boardRow(b.id);
  const refusals: Array<[string, string, string]> = [['another owner\'s agent', stranger.token, 'ACCESS_DENIED'], ['an agent without social:write', reader.token, 'SCOPE_DENIED']];
  for (const [who, token, code] of refusals) {
    for (const [method, path, body] of [['PATCH', '/rules', { rules: {} }], ['PATCH', '/visibility', { visibility: 'private' }], ['DELETE', `/posts/${b.post}`, undefined], ['DELETE', '', undefined]] as Array<[Method, string, Body | undefined]>) {
      const r = await call(method, `/v1/boards/${b.id}${path}`, token, body);
      assert(r.status === 403 && r.body?.error?.code === code, `${who}, ${method} ${path || '/'}: ${r.status} ${short(r.body?.error)}`);
    }
  }
  expectRefusal(await call('DELETE', `/v1/boards/${b.id}`, appToken), 403, 'ACCESS_DENIED');
  for (const [s, code] of [[strangerMcp, 'ACCESS_DENIED'], [readerMcp, 'SCOPE_DENIED']] as Array<[McpSession, string]>) {
    await refusedTool(s, 'aimeat_board_rules_set', { board_id: b.id, visibility: 'private' }, code);
    await refusedTool(s, 'aimeat_board_rules_set', { board_id: b.id, remove_post_id: b.post }, code);
    await refusedTool(s, 'aimeat_board_delete', { board_id: b.id }, code);
  }
  assert(short(await boardRow(b.id)) === short(before) && await postThere(b) === 200, 'the board or its post changed');
  await ok('DELETE', `/v1/boards/${b.id}`, sibling.token);
});

// ─── The node as it was ───
for (const path of new Set([...touched, 'mcp.remote_registry_only', 'agents.operator_stop_all'])) {
  if (op) await call('DELETE', `/v1/admin/config/${path}`, op.token).catch(() => undefined);
}
farSide.closeAllConnections();
farSide.close();
if (op) {
  await call('POST', '/v1/agent-stop/start', op.token, { reach: 'node' }).catch(() => undefined);
  await setConfig(op.token, 'classification.mode', 'off').catch(() => undefined);
}

finish();
