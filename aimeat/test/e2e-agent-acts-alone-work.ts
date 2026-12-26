/**
 * @file test/e2e-agent-acts-alone-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent does in its owner's place on the work of the account, with no person in
 *   the loop (Jouni, 2026-12-25). Per item: the agent WITH the permission does the act on REST and over
 *   MCP, the owner reads the change and the feed line that names the agent; the agent it is done to, an
 *   agent WITHOUT the permission, another owner's agent and an app are refused with the exact code, and
 *   the state is read as unchanged.
 *     1. an agent's identities in other systems: removed by the agent itself, or by a sibling holding
 *        agent:write;
 *     2. an agent's directives, which hold its budget limits: a sibling holding agent:write;
 *     3. the capability test asked for: a sibling holding agent:write;
 *     4. a task of another agent: released, sent back for changes, paused and started again, with
 *        task:write and agent:write;
 *     5. the permissions that no longer hold an agent's tasks: a sibling holding agent:write and
 *        agent:permissions-add, naming only permissions it holds;
 *     6. a goal another agent proposed: approved with task:write, and ai:use when it runs on the model;
 *     7. a structure lock its owner or a sibling set (memory:write-as-owner), and one the organism holds
 *        where the owner manages the place (organism:write); the organism's agent policy still holds it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-acts-alone-work
 * @version-history
 *   2026-12-26 — Another account's task reads as missing: 404, was 403 (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E1.1 to E1.7).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { BASE, assert, expectRefusal, finish, json, test, expectHiddenFromOther } from './helpers/harness.js';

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
async function tool(session: McpSession, name: string, args: Body): Promise<Body> {
  const r = await callTool(session, name, args);
  assert(!r.isError, `${name} ${short(args)}: ${r.text.slice(0, 300)}`);
  return r.data;
}
async function refusedTool(session: McpSession, name: string, args: Body, code: string): Promise<void> {
  const r = await callTool(session, name, args);
  assert(r.isError && r.text.includes(code), `${name} ${short(args)} is refused ${code}: ${r.text.slice(0, 300)}`);
}
/** The owner's feed says that `agent` did `act`, to the agent `name` and about `what`. */
async function onFeed(owner: RegisteredOwner, agent: McpAgent, act: string, about: { name?: string; what?: string }): Promise<void> {
  const events = ((await ok('GET', '/v1/account/events?limit=200', owner.token)).events as Body[]).filter(e => e.kind === 'agent_acted_for_you');
  const line = events.find(e => e.data?.by === agent.name && e.data?.act === act
    && (about.name === undefined || e.data?.name === about.name) && String(e.data?.what ?? '').includes(about.what ?? ''));
  assert(line, `no feed line of ${agent.name} for ${act} ${short(about)}: ${short(events.map(e => e.data))}`);
}

let alice!: RegisteredOwner, bob!: RegisteredOwner;
/** Alice's agents: `lead` holds every word the items ask, `helper` none beyond the ordinary ones. */
let lead!: McpAgent, helper!: McpAgent, worker!: McpAgent, payer!: McpAgent, bobs!: McpAgent;
let leadMcp!: McpSession, helperMcp!: McpSession, workerMcp!: McpSession;
let appToken = '';

console.log('\n=== An agent does the owner\'s acts on the account\'s work alone ===\n');

await test('Setup: alice with four agents and an app, bob with one agent', async () => {
  alice = await registerOwner(BASE, `awalice${stamp}`);
  bob = await registerOwner(BASE, `awbob${stamp}`);
  const all = ['agent:read', 'agent:write', 'agent:permissions-add', 'task:read', 'task:write', 'ai:use', 'exchange:write',
    'memory:read', 'memory:write', 'memory:write-as-owner', 'organism:read', 'organism:write'];
  const ordinary = ['agent:read', 'task:read', 'task:write', 'memory:read', 'memory:write', 'organism:read'];
  lead = await makeAgent(BASE, alice, all, `lead${stamp}`);
  helper = await makeAgent(BASE, alice, ordinary, `helper${stamp}`);
  worker = await makeAgent(BASE, alice, [...ordinary, 'agent:write', 'agent:permissions-add'], `worker${stamp}`);
  payer = await makeAgent(BASE, alice, [...ordinary, 'agent:write', 'agent:permissions-add', 'exchange:write'], `payer${stamp}`);
  bobs = await makeAgent(BASE, bob, all, `bobs${stamp}`);
  leadMcp = await openSession(BASE, lead.token, 'acts-alone-lead');
  helperMcp = await openSession(BASE, helper.token, 'acts-alone-helper');
  workerMcp = await openSession(BASE, worker.token, 'acts-alone-worker');
  await ok('PATCH', `/v1/agents/${worker.name}/task-start`, alice.token, { task_start: 'confirm' });
  const scope = 'task:write memory:write memory:read';
  appToken = await appGrantToken(alice, `awapp${stamp}.html`, scope, `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scope}"></head><body>app</body></html>`);
});

// ─── 1. Identities in other systems ───
console.log('\n1. An agent\'s identities in other systems');

const idPath = () => `/v1/agents/${worker.name}/identities`;
const ids = async (): Promise<string> =>
  ((await ok('GET', idPath(), alice.token)).identities as Body[]).map(i => i.id).sort().join(',');

await test('1a. The agent removes its own identity, and a sibling with agent:write another one, on REST and over MCP', async () => {
  await ok('PUT', idPath(), alice.token, { identities: ['u-1', 'u-2', 'u-3', 'u-4', 'u-5'].map(id => ({ system: 'okta', id })) });
  await ok('DELETE', idPath(), worker.token, { system: 'okta', id: 'u-1' });
  assert(await ids() === 'u-2,u-3,u-4,u-5', `after its own removal: ${await ids()}`);
  await tool(workerMcp, 'aimeat_agent_identities', { action: 'remove', system: 'okta', id: 'u-2' });
  await ok('DELETE', idPath(), lead.token, { system: 'okta', id: 'u-3' });
  await tool(leadMcp, 'aimeat_agent_identities', { action: 'remove', target_agent_name: worker.name, system: 'okta', id: 'u-4' });
  assert(await ids() === 'u-5', `after the sibling's: ${await ids()}`);
  await onFeed(alice, worker, 'own_identity_removed', { what: 'okta u-1' });
  await onFeed(alice, lead, 'identity_removed', { name: worker.name, what: 'okta u-3' });
});

await test('1b. REFUSED: a sibling without agent:write and another owner\'s agent; the identity stays', async () => {
  const bySibling = await call('DELETE', `/v1/agents/${worker.name}/identities`, helper.token, { system: 'okta', id: 'u-5' });
  expectRefusal(bySibling, 403, 'SCOPE_DENIED');
  await refusedTool(helperMcp, 'aimeat_agent_identities', { action: 'remove', target_agent_name: worker.name, system: 'okta', id: 'u-5' }, 'SCOPE_DENIED');
  expectRefusal(await call('DELETE', `/v1/agents/${enc(worker.gaii)}/identities`, bobs.token, { system: 'okta', id: 'u-5' }), 403, 'ACCESS_DENIED');
  assert(await ids() === 'u-5', `an identity went: ${await ids()}`);
});

// ─── 2. Directives ───
console.log('\n2. An agent\'s directives');

const dirPath = () => `/v1/agents/${worker.name}/directives`;
const purposeOf = async () => (await ok('GET', dirPath(), alice.token)).purpose as string | undefined;

await test('2a. A sibling with agent:write sets another agent\'s directives and budget, and takes them away', async () => {
  await ok('PUT', dirPath(), lead.token, { purpose: 'Writes the week report', budget_limits: { max_tasks_per_day: 4 } });
  const set = await ok('GET', dirPath(), worker.token);
  assert(set.purpose === 'Writes the week report' && set.budget_limits?.max_tasks_per_day === 4, `the agent reads: ${short(set)}`);
  await onFeed(alice, lead, 'directives_set', { name: worker.name });
  await tool(leadMcp, 'aimeat_agent_description_set', { target_agent_name: worker.name, directives: { purpose: 'Writes the month report' } });
  const after = await ok('GET', dirPath(), worker.token);
  assert(after.purpose === 'Writes the month report' && after.budget_limits?.max_tasks_per_day === 4, `only the section named changed: ${short(after)}`);
  await tool(leadMcp, 'aimeat_agent_description_set', { target_agent_name: worker.name, reset_directives: true });
  assert(!(await purposeOf()), `after the removal: ${await purposeOf()}`);
  await onFeed(alice, lead, 'directives_reset', { name: worker.name });
  await ok('PUT', dirPath(), lead.token, { purpose: 'Kept' });
  await ok('DELETE', dirPath(), lead.token);
  assert(!(await purposeOf()), 'removed on REST');
});

await test('2b. REFUSED: the agent its own, a sibling without agent:write, another owner\'s agent and an app', async () => {
  await ok('PUT', dirPath(), alice.token, { purpose: 'The owner\'s', budget_limits: { max_tasks_per_day: 2 } });
  for (const [token, code] of [[worker.token, 'ACCESS_DENIED'], [helper.token, 'SCOPE_DENIED'], [appToken, 'SCOPE_DENIED']] as const) {
    expectRefusal(await call('PUT', dirPath(), token, { budget_limits: { max_tasks_per_day: 900 } }), 403, code);
    expectRefusal(await call('DELETE', dirPath(), token), 403, code);
  }
  expectRefusal(await call('PUT', `/v1/agents/${enc(worker.gaii)}/directives`, bobs.token, { purpose: 'x' }), 403, 'ACCESS_DENIED');
  await refusedTool(workerMcp, 'aimeat_agent_description_set', { target_agent_name: worker.name, reset_directives: true }, 'ACCESS_DENIED');
  const kept = await ok('GET', dirPath(), alice.token);
  assert(kept.purpose === 'The owner\'s' && kept.budget_limits?.max_tasks_per_day === 2, `the directives changed: ${short(kept)}`);
});

// ─── 3. The capability test ───
console.log('\n3. The capability test');

const testTasks = async (agent: McpAgent): Promise<number> =>
  ((await ok('GET', `/v1/agents/${agent.name}/tasks?per_page=100`, alice.token)).tasks as Body[]).length;

await test('3a. A sibling with agent:write asks another agent to take the test; the agent gets it as a task', async () => {
  // A new agent has a task of its own from the introduction, so the count before is not zero.
  const [payerBefore, helperBefore] = [await testTasks(payer), await testTasks(helper)];
  const rest = await call('POST', `/v1/agents/${payer.name}/hello-test/request`, lead.token, {});
  assert(rest.status === 201, `ask on REST: ${rest.status} ${short(rest.body?.error)}`);
  assert(await testTasks(payer) === payerBefore + 1, `the agent has the task: ${payerBefore} to ${await testTasks(payer)}`);
  await onFeed(alice, lead, 'hello_test_asked', { name: payer.name });
  await tool(leadMcp, 'aimeat_hello_test', { action: 'request', target_agent_name: helper.name });
  assert(await testTasks(helper) === helperBefore + 1, `asked over MCP: ${helperBefore} to ${await testTasks(helper)}`);
});

await test('3b. REFUSED: the agent itself, a sibling without agent:write, another owner\'s agent', async () => {
  const path = `/v1/agents/${worker.name}/hello-test/request`;
  const before = await testTasks(worker);
  expectRefusal(await call('POST', path, worker.token, {}), 403, 'ACCESS_DENIED');
  expectRefusal(await call('POST', path, helper.token, {}), 403, 'SCOPE_DENIED');
  expectRefusal(await call('POST', `/v1/agents/${enc(worker.gaii)}/hello-test/request`, bobs.token, {}), 403, 'ACCESS_DENIED');
  assert(await testTasks(worker) === before, `a refused ask made a task: ${before} to ${await testTasks(worker)}`);
});

// ─── 4. Another agent's task ───
console.log('\n4. Another agent\'s task');

const taskPath = (id: string, leaf = '') => `/v1/agents/${worker.name}/tasks/${id}${leaf}`;
const newTask = async (title: string, status: string): Promise<string> =>
  (await ok('POST', `/v1/agents/${worker.name}/tasks`, alice.token, { title, description: title, status }, 201)).task.id as string;
const statusOf = async (id: string) => (await ok('GET', taskPath(id), alice.token)).task.status as string;
const plan = (id: string) => ok('POST', taskPath(id, '/propose-todos'), worker.token, { todos: [{ title: 'First step' }] });

await test('4a. A sibling releases a draft, sends the plan back, starts, pauses and starts again, on REST', async () => {
  const id = await newTask('Rest report', 'draft');
  await ok('POST', taskPath(id, '/queue'), lead.token, {});
  assert(await statusOf(id) === 'queued', `released: ${await statusOf(id)}`);
  await plan(id);
  await ok('POST', taskPath(id, '/request-changes'), lead.token, { message: 'Add the numbers.' });
  assert(await statusOf(id) === 'revision_requested', `sent back: ${await statusOf(id)}`);
  const inbox = (await ok('GET', `/v1/agents/${worker.name}/messages?direction=inbound`, worker.token)).messages as Body[];
  const asked = inbox.find(m => m.content === 'Add the numbers.');
  assert(asked?.sender_gaii === lead.gaii || asked?.senderGaii === lead.gaii, `the agent reads who asked: ${short(asked)}`);
  await plan(id);
  await ok('POST', taskPath(id, '/start'), lead.token, {});
  await ok('POST', taskPath(id, '/pause'), lead.token, {});
  assert(await statusOf(id) === 'paused', `paused: ${await statusOf(id)}`);
  await ok('POST', taskPath(id, '/start'), lead.token, {});
  assert(await statusOf(id) === 'active', `started again: ${await statusOf(id)}`);
  for (const act of ['task_released', 'task_changes_asked', 'task_paused', 'task_restarted']) await onFeed(alice, lead, act, { name: worker.name, what: 'Rest report' });
});

await test('4b. The same moves over MCP with aimeat_task_start', async () => {
  const id = await newTask('Tool report', 'draft');
  await tool(leadMcp, 'aimeat_task_start', { task_id: id, action: 'release' });
  await plan(id);
  await tool(leadMcp, 'aimeat_task_start', { task_id: id, action: 'request_changes', message: 'Shorter.' });
  assert(await statusOf(id) === 'revision_requested', `sent back: ${await statusOf(id)}`);
  await plan(id);
  await tool(leadMcp, 'aimeat_task_start', { task_id: id });
  await tool(leadMcp, 'aimeat_task_start', { task_id: id, action: 'pause' });
  assert(await statusOf(id) === 'paused', `paused: ${await statusOf(id)}`);
  await tool(leadMcp, 'aimeat_task_start', { task_id: id });
  assert(await statusOf(id) === 'active', `started again: ${await statusOf(id)}`);
});

await test('4c. REFUSED: the agent on its own task, a sibling with task:write alone, an app, another owner\'s agent', async () => {
  const draft = await newTask('Held draft', 'draft');
  expectRefusal(await call('POST', taskPath(draft, '/queue'), worker.token, {}), 403, 'FORBIDDEN');
  expectRefusal(await call('POST', taskPath(draft, '/queue'), helper.token, {}), 403, 'SCOPE_DENIED');
  assert(await statusOf(draft) === 'draft', `the draft moved: ${await statusOf(draft)}`);
  const id = await newTask('Held work', 'queued');
  await plan(id);
  for (const [token, code] of [[worker.token, 'FORBIDDEN'], [helper.token, 'SCOPE_DENIED'], [appToken, 'FORBIDDEN']] as const) {
    expectRefusal(await call('POST', taskPath(id, '/request-changes'), token, { message: 'x' }), 403, code);
  }
  await ok('POST', taskPath(id, '/start'), alice.token, {});
  for (const [token, code] of [[worker.token, 'FORBIDDEN'], [helper.token, 'SCOPE_DENIED'], [appToken, 'FORBIDDEN']] as const) {
    expectRefusal(await call('POST', taskPath(id, '/pause'), token, {}), 403, code);
  }
  const foreign = await call('POST', taskPath(id, '/pause'), bobs.token, {});
  expectHiddenFromOther(foreign, `another owner's agent: ${foreign.status} ${short(foreign.body)}`);
  await refusedTool(workerMcp, 'aimeat_task_start', { task_id: id, action: 'pause' }, 'FORBIDDEN');
  assert(await statusOf(id) === 'active', `a refused pause moved it: ${await statusOf(id)}`);
  await ok('POST', taskPath(id, '/pause'), alice.token, {});
  expectRefusal(await call('POST', taskPath(id, '/start'), worker.token, {}), 403, 'OWNER_MUST_START');
  expectRefusal(await call('POST', taskPath(id, '/start'), helper.token, {}), 403, 'SCOPE_DENIED');
  assert(await statusOf(id) === 'paused', `the agent let itself go on: ${await statusOf(id)}`);
});

// ─── 5. The permissions that hold a task ───
console.log('\n5. The permissions that hold a task');

const floorPath = () => `/v1/agents/${payer.name}/task-start-floor`;
const accepted = async (): Promise<string> =>
  (((await ok('GET', '/v1/agents', alice.token)).agents as Body[]).find(a => a.name === payer.name)?.task_start_floor_accepted ?? []).join(',');

await test('5a. A sibling with agent:write and agent:permissions-add names a permission it holds, on REST and over MCP', async () => {
  await ok('PATCH', floorPath(), lead.token, { task_start_floor: ['exchange:write'] });
  assert(await accepted() === 'exchange:write', `accepted: ${await accepted()}`);
  await onFeed(alice, lead, 'start_words_set', { name: payer.name, what: 'exchange:write' });
  await tool(leadMcp, 'aimeat_agent_task_start_set', { target_agent_name: payer.name, task_start_floor: [] });
  assert(await accepted() === '', `taken back: ${await accepted()}`);
  await onFeed(alice, lead, 'start_words_default', { name: payer.name });
});

await test('5b. REFUSED: for itself, a permission the caller lacks, a sibling without the words, another owner\'s agent', async () => {
  expectRefusal(await call('PATCH', floorPath(), payer.token, { task_start_floor: ['exchange:write'] }), 403, 'ACCESS_DENIED');
  expectRefusal(await call('PATCH', floorPath(), lead.token, { task_start_floor: ['exchange:write', 'outbound:send'] }), 403, 'SCOPE_NOT_HELD');
  await refusedTool(leadMcp, 'aimeat_agent_task_start_set', { target_agent_name: payer.name, task_start_floor: ['outbound:send'] }, 'SCOPE_NOT_HELD');
  expectRefusal(await call('PATCH', floorPath(), worker.token, { task_start_floor: ['exchange:write'] }), 403, 'SCOPE_NOT_HELD');
  expectRefusal(await call('PATCH', floorPath(), helper.token, { task_start_floor: ['exchange:write'] }), 403, 'SCOPE_DENIED');
  expectRefusal(await call('PATCH', `/v1/agents/${enc(payer.gaii)}/task-start-floor`, bobs.token, { task_start_floor: ['exchange:write'] }), 403, 'ACCESS_DENIED');
  assert(await accepted() === '', `a refused call let it start: ${await accepted()}`);
});

// The task of an agent that can spend money, and a plan that says it will.
const heldPath = (id: string, leaf = '') => `/v1/agents/${payer.name}/tasks/${id}${leaf}`;
const heldTask = async (title: string): Promise<string> =>
  (await ok('POST', `/v1/agents/${payer.name}/tasks`, alice.token, { title, description: title, status: 'queued' }, 201)).task.id as string;
const heldStatus = async (id: string) => (await ok('GET', heldPath(id), alice.token)).task.status as string;

await test('5c. A sibling that holds the permission starts a held task, on REST and over MCP, and starts it again after a pause', async () => {
  const rest = await heldTask('Pay the hosting');
  await ok('POST', heldPath(rest, '/start'), lead.token, {});
  assert(await heldStatus(rest) === 'active', `started: ${await heldStatus(rest)}`);
  await onFeed(alice, lead, 'task_started', { name: payer.name, what: 'Pay the hosting' });
  await ok('POST', heldPath(rest, '/pause'), lead.token, {});
  await ok('POST', heldPath(rest, '/start'), lead.token, {});
  assert(await heldStatus(rest) === 'active', `started again: ${await heldStatus(rest)}`);
  await onFeed(alice, lead, 'task_restarted', { name: payer.name, what: 'Pay the hosting' });
  const mcp = await heldTask('Pay the domain');
  await tool(leadMcp, 'aimeat_task_start', { task_id: mcp });
  assert(await heldStatus(mcp) === 'active', `started over MCP: ${await heldStatus(mcp)}`);
  const planned = await newTask('Buy paper', 'queued');
  await ok('POST', taskPath(planned, '/propose-todos'), worker.token, { todos: [{ title: 'Buy it', effects: ['spend'] }] });
  await ok('POST', taskPath(planned, '/start'), lead.token, {});
  assert(await statusOf(planned) === 'active', `a plan that spends: ${await statusOf(planned)}`);
});

await test('5d. REFUSED: the held task\'s own agent, siblings without the permission, a plan with an effect the caller cannot do, another owner\'s agent', async () => {
  const id = await heldTask('Pay the rent');
  for (const token of [payer.token, helper.token, worker.token]) {
    expectRefusal(await call('POST', heldPath(id, '/start'), token, {}), 403, 'OWNER_MUST_START');
  }
  const foreign = await call('POST', heldPath(id, '/start'), bobs.token, {});
  expectHiddenFromOther(foreign, `another owner's agent: ${foreign.status} ${short(foreign.body)}`);
  await refusedTool(workerMcp, 'aimeat_task_start', { task_id: id }, 'OWNER_MUST_START');
  assert(await heldStatus(id) === 'queued', `a refused start moved it: ${await heldStatus(id)}`);
  await ok('POST', heldPath(id, '/start'), alice.token, {});
  await ok('POST', heldPath(id, '/pause'), alice.token, {});
  expectRefusal(await call('POST', heldPath(id, '/start'), worker.token, {}), 403, 'OWNER_MUST_START');
  assert(await heldStatus(id) === 'paused', `a refused restart moved it: ${await heldStatus(id)}`);
  const mail = await newTask('Send the letters', 'queued');
  await ok('POST', taskPath(mail, '/propose-todos'), worker.token, { todos: [{ title: 'Send them', effects: ['send_as_owner'] }] });
  const sent = await call('POST', taskPath(mail, '/start'), lead.token, {});
  expectRefusal(sent, 403, 'OWNER_MUST_START');
  assert(String(sent.body.error?.message).includes('outbound:send'), `the refusal names the permission: ${short(sent.body.error)}`);
  assert(await statusOf(mail) === 'queued', `a refused start moved it: ${await statusOf(mail)}`);
});

// ─── 6. A proposed goal ───
console.log('\n6. A proposed goal');

const goalOf = async (id: string) => (await ok('GET', `/v1/goals/${id}`, alice.token)).goal as Body;
const propose = async (agent: McpAgent, statement: string, model = false): Promise<string> =>
  (await ok('POST', '/v1/goals', agent.token, { propose: true, statement, works: [model ? { title: 'Summary', runner: 'model' } : { title: 'Read it', kind: 'human', human_kind: 'answer' }] }, 201)).goal.id as string;

await test('6a. An agent approves a goal another agent proposed, on REST and over MCP; the goal names it', async () => {
  const rest = await propose(worker, `Rest goal ${stamp}`);
  await ok('POST', `/v1/goals/${rest}/actions/approve`, lead.token, {});
  const goal = await goalOf(rest);
  assert(goal.status === 'active' && goal.approved_by === lead.gaii && !!goal.approved_at, `read back: ${short({ s: goal.status, by: goal.approved_by })}`);
  await onFeed(alice, lead, 'goal_approved', { what: `Rest goal ${stamp}` });
  const mcp = await propose(worker, `Tool goal ${stamp}`);
  await tool(leadMcp, 'aimeat_goal_set', { action: 'approve', goal_id: mcp });
  assert((await goalOf(mcp)).approved_by === lead.gaii, 'approved over MCP');
  const plain = await propose(worker, `Plain goal ${stamp}`);
  await ok('POST', `/v1/goals/${plain}/actions/approve`, helper.token, {});
  assert((await goalOf(plain)).status === 'active', 'task:write is enough for a goal with no model work');
});

await test('6b. REFUSED: its proposer, an agent without ai:use on a model goal, another owner\'s agent and an app', async () => {
  const id = await propose(worker, `Model goal ${stamp}`, true);
  expectRefusal(await call('POST', `/v1/goals/${id}/actions/approve`, worker.token, {}), 403, 'FORBIDDEN');
  expectRefusal(await call('POST', `/v1/goals/${id}/actions/approve`, helper.token, {}), 403, 'SCOPE_DENIED');
  await refusedTool(workerMcp, 'aimeat_goal_set', { action: 'approve', goal_id: id }, 'FORBIDDEN');
  expectRefusal(await call('POST', `/v1/goals/${id}/actions/approve`, bobs.token, {}), 404, 'NOT_FOUND');
  expectRefusal(await call('POST', `/v1/goals/${id}/actions/approve`, appToken, {}), 403);
  assert((await goalOf(id)).status === 'proposed', `the proposal moved: ${(await goalOf(id)).status}`);
  await ok('POST', `/v1/goals/${id}/actions/approve`, alice.token, {});
  assert((await goalOf(id)).approved_by === 'owner', 'KEPT: the owner approves it in person');
});

// ─── 7. Structure locks ───
console.log('\n7. Structure locks');

const lockPath = (key: string) => `/v1/memory/${enc(key)}/schema`;
const lockOf = (key: string) => ok('GET', lockPath(key), alice.token);
const shape = (field: string, apply_to = 'exact') => ({ schema: { type: 'object', properties: { [field]: { type: 'string' } } }, apply_to });
const fieldsOf = async (key: string) => Object.keys((await lockOf(key)).schema?.properties ?? {}).join(',');

await test('7a. An agent changes and removes the owner\'s lock and a sibling\'s; the lock keeps its holder', async () => {
  const mine = `aw${stamp}.menu`, siblings = `aw${stamp}.guests`;
  await ok('PUT', lockPath(mine), alice.token, shape('one'));
  await ok('PUT', lockPath(siblings), worker.token, shape('one'));
  const holder = (await lockOf(mine)).locked_by;
  await ok('PUT', lockPath(mine), lead.token, shape('two'));
  assert(await fieldsOf(mine) === 'two' && (await lockOf(mine)).locked_by === holder, `the owner's lock: ${short(await lockOf(mine))}`);
  await onFeed(alice, lead, 'lock_set', { what: mine });
  await tool(leadMcp, 'aimeat_csm', { action: 'lock_set', key: siblings, ...shape('three') });
  const read = await tool(leadMcp, 'aimeat_csm', { action: 'lock_get', key: siblings });
  assert(read.locked_by === worker.gaii && read.schema?.properties?.three, `the sibling's lock: ${short(read)}`);
  await ok('DELETE', lockPath(mine), lead.token);
  await tool(leadMcp, 'aimeat_csm', { action: 'lock_remove', key: siblings });
  assert((await lockOf(mine)).has_schema === false && (await lockOf(siblings)).has_schema === false, 'both are gone');
  await onFeed(alice, lead, 'lock_removed', { what: siblings });
});

await test('7b. REFUSED: an agent with memory:write alone, another owner\'s agent and an app; the lock stays', async () => {
  const key = `aw${stamp}.kept`;
  await ok('PUT', lockPath(key), alice.token, shape('one'));
  expectRefusal(await call('PUT', lockPath(key), helper.token, shape('two')), 403, 'SCOPE_DENIED');
  expectRefusal(await call('DELETE', lockPath(key), helper.token), 403, 'SCOPE_DENIED');
  await refusedTool(helperMcp, 'aimeat_csm', { action: 'lock_remove', key }, 'SCOPE_DENIED');
  expectRefusal(await call('PUT', lockPath(key), bobs.token, shape('two')), 403, 'SCHEMA_LOCKED_BY_OTHER');
  expectRefusal(await call('DELETE', lockPath(key), bobs.token), 403, 'NOT_SCHEMA_OWNER');
  expectRefusal(await call('PUT', lockPath(key), appToken, shape('two')), 403, 'ACCESS_DENIED');
  expectRefusal(await call('DELETE', lockPath(key), appToken), 403, 'NOT_SCHEMA_OWNER');
  assert(await fieldsOf(key) === 'one', `the lock changed: ${await fieldsOf(key)}`);
  // KEPT: an agent with memory:write sets, changes and removes a lock of its own.
  const own = `aw${stamp}.own`;
  await ok('PUT', lockPath(own), helper.token, shape('one'));
  await ok('PUT', lockPath(own), helper.token, shape('two'));
  assert(await fieldsOf(own) === 'two' && (await lockOf(own)).locked_by === helper.gaii, 'its own lock');
  await ok('DELETE', lockPath(own), helper.token);
  assert((await lockOf(own)).has_schema === false, 'its own lock is removed');
});

await test('7c. A lock the organism holds: the agent of its creator changes it with organism:write, and the agent policy holds it', async () => {
  const made = await ok('POST', '/v1/organisms', alice.token, { name: `Acts alone ${stamp}`, type: 'project', join_policy: 'open', visibility: 'private' }, 201);
  const org = (made.organism?.id ?? made.id) as string;
  const joined = await call('POST', `/v1/organisms/${org}/join`, bob.token, {});
  assert(joined.status < 300, `bob joins: ${joined.status} ${short(joined.body?.error)}`);
  const ws = (await ok('POST', `/v1/organisms/${org}/workspaces`, bob.token, {
    name: 'Rigging', schemas: { 'shared.tasks': { type: 'object' } },
    manifest: { name: 'Rigging', kind: 'project', status: 'active', objectTypes: [{ name: 'tasks', namespace: 'shared.tasks', schemaRef: 'schema:tasks@1', writeRole: 'member', mode: 'records', cardinality: 'many' }] },
  }, 201)).ws as string;
  await ok('POST', `/v1/organisms/${org}/leave`, bob.token, {});
  const key = `organism.${org}.w.${ws}.shared.tasks`;
  const below = `${key}.t1`;
  assert((await lockOf(below)).locked_by === `organism:${org}`, `the organism holds the lock: ${short(await lockOf(below))}`);
  expectRefusal(await call('PUT', lockPath(key), helper.token, shape('two', 'prefix')), 403, 'SCOPE_DENIED');
  await ok('PUT', lockPath(key), lead.token, shape('two', 'prefix'));
  assert(await fieldsOf(below) === 'two' && (await lockOf(below)).locked_by === `organism:${org}`, `changed, and still the organism's: ${short(await lockOf(below))}`);
  // The organism decides that its agents ask before a change of structure.
  await ok('PUT', `/v1/organisms/${org}`, alice.token, { agent_policy: { level: 'L1' } });
  expectRefusal(await call('PUT', lockPath(key), lead.token, shape('three', 'prefix')), 403, 'AGENT_APPROVAL_REQUIRED');
  expectRefusal(await call('DELETE', lockPath(key), lead.token), 403, 'AGENT_APPROVAL_REQUIRED');
  assert(await fieldsOf(below) === 'two', `the policy let it through: ${await fieldsOf(below)}`);
  await ok('PUT', `/v1/organisms/${org}`, alice.token, { agent_policy: { level: null } });
  await ok('DELETE', lockPath(key), lead.token);
  assert((await lockOf(below)).has_schema === false, 'removed');
  await ok('DELETE', `/v1/organisms/${org}`, alice.token);
});

finish();
