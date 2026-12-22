/**
 * @file test/e2e-agent-reads-decided.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three agent reads Jouni decided on 2026-12-16 (Lifecycle Central), on REST and the node MCP:
 *     A. A group DM thread an agent reaches only through its owner
 *        (decision-an-agent-reads-its-owner-s-group-dm-copies-with-messages-rea, F-e1ef85b283): the agent
 *        reads the owner's copies only with messages:read-as-owner. Without the word it reads the
 *        messages it sent there, the others are counted in owner_messages_withheld with the permission
 *        ask, and the group's members answer as a group that does not exist. It read the owner's whole
 *        thread. An agent named in the group reads it as before; sending into the group is unchanged.
 *        GET /v1/messages/agent-thread/{id}, aimeat_dm_thread, GET /v1/messages/groups/{id},
 *        aimeat_dm_group_get.
 *     B. A sibling agent reads a task's detail by the list's rule
 *        (decision-a-sibling-agent-reads-a-task-s-detail-by-the-same-rule-as-th): another agent of the
 *        same owner holding task:read and agent:write lists an agent's tasks, and now reads one of them
 *        and its events. It was refused. GET /v1/agents/{name}/tasks/{id}, .../events, aimeat_task_get.
 *     C. A stopped agent's DM inbox holds what arrived while it was stopped
 *        (decision-a-stopped-agent-s-dm-inbox-holds-the-messages-that-arrived-w): the agent's own inbox
 *        ends at its stop and says agent_stopped; the message appears after a start; the owner's read is
 *        unchanged. It was handed to the stopped agent. GET /v1/messages/agent-inbox, aimeat_dm_inbox.
 *   Every refusal is followed by a read that shows the thing is there for whoever may read it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-reads-decided
 * @version-history
 *   2026-12-16 — Initial (security review portion 20, the decisions of 2026-12-16).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';

type Body = Record<string, any>;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => json<Body>(path, { headers: auth(token) });
const send = (method: string, path: string, token: string, body?: unknown) => json<Body>(path, {
    method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const bodies = (list: Body[] | undefined) => (list ?? []).map(m => m.body);

const stamp = Date.now() % 10_000_000;

console.log('\n=== Agent reads decided on 2026-12-16 ===\n');

let alice = { name: '', ghii: '', token: '' };
let bob = { name: '', ghii: '', token: '' };
let carol = { name: '', ghii: '', token: '' };

await test('Setup: alice, bob and carol', async () => {
    // The first owner on a fresh node is its operator; these are ordinary accounts.
    await registerOwner(BASE, `ard${stamp}`);
    const a = await registerOwner(BASE, `ara${stamp}`);
    const b = await registerOwner(BASE, `arb${stamp}`);
    const c = await registerOwner(BASE, `arc${stamp}`);
    alice = { name: a.name, ghii: a.ghii, token: a.token };
    bob = { name: b.name, ghii: b.ghii, token: b.token };
    carol = { name: c.name, ghii: c.ghii, token: c.token };
});

// ── A. A group thread an agent reaches only through its owner ────────────────────────────────────

let member: McpAgent; let quiet: McpAgent; let confidant: McpAgent;
let quietMcp: McpSession; let memberMcp: McpSession;
let groupId = '';
const OPENING = `Opening words ${stamp}`; const MEMBER_SAYS = `The member speaks ${stamp}`; const QUIET_SAYS = `The quiet one speaks ${stamp}`;

await test('A0. Setup: alice opens a group with her agent "member"; the member and her agent "quiet" (not named) write in it', async () => {
    member = await makeAgent(BASE, alice, ['messages:read', 'messages:send'], `mem${stamp}`);
    quiet = await makeAgent(BASE, alice, ['messages:read', 'messages:send'], `qui${stamp}`);
    confidant = await makeAgent(BASE, alice, ['messages:read', 'messages:read-as-owner'], `cnf${stamp}`);
    quietMcp = await openSession(BASE, quiet.token, 'ard-quiet');
    memberMcp = await openSession(BASE, member.token, 'ard-member');
    const made = await send('POST', '/v1/messages/groups', alice.token, { members: [member.gaii], subject: `Plans ${stamp}`, body: OPENING });
    assert(made.status === 201, `group: ${show(made)}`);
    groupId = made.body.data.conversation_id;
    const m = await send('POST', '/v1/messages', member.token, { conversation_id: groupId, body: MEMBER_SAYS });
    assert(m.status === 201, `member send: ${show(m)}`);
    // Sending into the group is unchanged: an owner's agent acts for the owner (ruling of 2026-10-21).
    const q = await send('POST', '/v1/messages', quiet.token, { conversation_id: groupId, body: QUIET_SAYS });
    assert(q.status === 201, `quiet send: ${show(q)}`);
    // Read back: alice in person reads all three.
    const t = await get(`/v1/messages/conversations/${encodeURIComponent(groupId)}`, alice.token);
    const said = bodies(t.body.data?.messages);
    assert(t.status === 200 && [OPENING, MEMBER_SAYS, QUIET_SAYS].every(s => said.includes(s)), `alice's thread: ${show(t)}`);
});

await test('A1. "quiet" reads its own message in the thread; alice\'s copies are withheld and counted, with the permission ask', async () => {
    const r = await get(`/v1/messages/agent-thread/${encodeURIComponent(groupId)}`, quiet.token);
    assert(r.status === 200, `thread: ${show(r)}`);
    const said = bodies(r.body.data.messages);
    assert(said.includes(QUIET_SAYS), `its own message is missing: ${show(r)}`);
    assert(!said.includes(OPENING) && !said.includes(MEMBER_SAYS), `it read alice's copies: ${show(r)}`);
    assert(r.body.data.owner_messages_withheld === 2 && typeof r.body.data.note === 'string', `the withheld count and the ask: ${show(r)}`);
    const t = await callTool(quietMcp, 'aimeat_dm_thread', { conversation_id: groupId });
    assert(!t.isError && t.text.includes(QUIET_SAYS) && !t.text.includes(OPENING) && !t.text.includes(MEMBER_SAYS), `aimeat_dm_thread: ${t.text.slice(0, 300)}`);
    assert(t.data.owner_messages_withheld === 2, `the tool counts the withheld: ${t.text.slice(0, 300)}`);
});

await test('A2. "quiet" asking for the group\'s members is told there is no such group, on REST and MCP; alice still reads it', async () => {
    expectRefusal(await get(`/v1/messages/groups/${encodeURIComponent(groupId)}`, quiet.token), 404, 'CONVERSATION_NOT_FOUND');
    const t = await callTool(quietMcp, 'aimeat_dm_group_get', { conversation_id: groupId });
    assert(t.isError && t.text.startsWith('CONVERSATION_NOT_FOUND'), `aimeat_dm_group_get: ${t.text.slice(0, 200)}`);
    const own = await get(`/v1/messages/groups/${encodeURIComponent(groupId)}`, alice.token);
    assert(own.status === 200 && own.body.data.participants.includes(member.gaii), `alice reads the group: ${show(own)}`);
});

await test('A3. Kept: the named member reads the whole thread and the group, on REST and MCP', async () => {
    const r = await get(`/v1/messages/agent-thread/${encodeURIComponent(groupId)}`, member.token);
    const said = bodies(r.body.data?.messages);
    assert(r.status === 200 && [OPENING, MEMBER_SAYS, QUIET_SAYS].every(s => said.includes(s)) && !r.body.data.owner_messages_withheld, `member thread: ${show(r)}`);
    const g = await get(`/v1/messages/groups/${encodeURIComponent(groupId)}`, member.token);
    assert(g.status === 200 && g.body.data.conversation_id === groupId, `member group: ${show(g)}`);
    const t = await callTool(memberMcp, 'aimeat_dm_group_get', { conversation_id: groupId });
    assert(!t.isError && t.data.conversation_id === groupId, `member tool: ${t.text.slice(0, 200)}`);
});

await test('A4. Kept: an agent holding messages:read-as-owner reads alice\'s copies and the group', async () => {
    const r = await get(`/v1/messages/agent-thread/${encodeURIComponent(groupId)}`, confidant.token);
    const said = bodies(r.body.data?.messages);
    assert(r.status === 200 && [OPENING, MEMBER_SAYS, QUIET_SAYS].every(s => said.includes(s)), `confidant thread: ${show(r)}`);
    const g = await get(`/v1/messages/groups/${encodeURIComponent(groupId)}`, confidant.token);
    assert(g.status === 200 && g.body.data.conversation_id === groupId, `confidant group: ${show(g)}`);
});

// ── B. A sibling reads a task's detail by the list's rule ─────────────────────────────────────────

let worker: McpAgent; let manager: McpAgent; let bystander: McpAgent; let carolAgent: McpAgent;
let managerMcp: McpSession; let carolMcp: McpSession;
let taskId = '';

await test('B0. Setup: alice gives her agent "worker" a task; "manager" holds task:read and agent:write, "bystander" task:read without agent:write', async () => {
    worker = await makeAgent(BASE, alice, ['task:read', 'task:write', 'messages:read'], `wrk${stamp}`);
    manager = await makeAgent(BASE, alice, ['task:read', 'agent:write'], `mgr${stamp}`);
    bystander = await makeAgent(BASE, alice, ['task:read', 'task:write'], `bys${stamp}`);
    carolAgent = await makeAgent(BASE, carol, ['*'], `cag${stamp}`);
    managerMcp = await openSession(BASE, manager.token, 'ard-manager');
    carolMcp = await openSession(BASE, carolAgent.token, 'ard-carol');
    const made = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/tasks`, alice.token, { title: `Report ${stamp}`, description: 'The weekly report' });
    assert(made.status === 201, `task: ${show(made)}`);
    taskId = made.body.data.task.id;
    // Read back: the manager lists it, the rule the detail now follows.
    const list = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks`, manager.token);
    assert(list.status === 200 && (list.body.data.tasks as Body[]).some(t => t.id === taskId), `manager list: ${show(list)}`);
});

await test('B1. The manager reads the task, its events and aimeat_task_get', async () => {
    const one = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${taskId}`, manager.token);
    assert(one.status === 200 && one.body.data.task.id === taskId, `manager detail: ${show(one)}`);
    const events = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${taskId}/events`, manager.token);
    assert(events.status === 200, `manager events: ${show(events)}`);
    const t = await callTool(managerMcp, 'aimeat_task_get', { task_id: taskId });
    assert(!t.isError && (t.data.task ?? t.data).id === taskId, `manager tool: ${t.text.slice(0, 200)}`);
});

await test('B2. task:read without agent:write, and another owner\'s agent, are still refused; alice reads the task unchanged', async () => {
    expectRefusal(await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${taskId}`, bystander.token), 403);
    const c = await callTool(carolMcp, 'aimeat_task_get', { task_id: taskId });
    assert(c.isError && !c.text.includes(`Report ${stamp}`), `carol's agent: ${c.text.slice(0, 200)}`);
    const own = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${taskId}`, alice.token);
    assert(own.status === 200 && own.body.data.task.title === `Report ${stamp}`, `alice reads it: ${show(own)}`);
});

await test('B3. Kept: the worker reads its own task', async () => {
    const one = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${taskId}`, worker.token);
    assert(one.status === 200 && one.body.data.task.id === taskId, `worker: ${show(one)}`);
});

// ── C. A stopped agent's DM inbox ─────────────────────────────────────────────────────────────

let inboxer: McpAgent; let inboxerMcp: McpSession; let inboxConv = '';
const BEFORE = `Before the stop ${stamp}`; const DURING = `While stopped ${stamp}`;

await test('C0. Setup: bob writes to alice\'s agent "inboxer", alice stops it, and bob writes again', async () => {
    inboxer = await makeAgent(BASE, alice, ['messages:read', 'messages:send'], `inb${stamp}`);
    inboxerMcp = await openSession(BASE, inboxer.token, 'ard-inboxer');
    const first = await send('POST', '/v1/messages', bob.token, { to: inboxer.gaii, body: BEFORE });
    assert(first.status === 201, `first: ${show(first)}`);
    const before = await get('/v1/messages/agent-inbox', inboxer.token);
    assert(before.status === 200 && bodies(before.body.data.messages).includes(BEFORE), `the inbox before the stop: ${show(before)}`);
    inboxConv = (before.body.data.messages as Body[]).find(m => m.body === BEFORE)!.conversationId;
    const stopped = await send('POST', `/v1/agents/${encodeURIComponent(inboxer.name)}/stop`, alice.token);
    assert(stopped.status === 200, `stop: ${show(stopped)}`);
    await new Promise(r => setTimeout(r, 20));
    const second = await send('POST', '/v1/messages', bob.token, { to: inboxer.gaii, body: DURING });
    assert(second.status === 201, `second: ${show(second)}`);
});

await test('C1. The stopped agent\'s own inbox keeps the earlier message, leaves the new one out and says agent_stopped, on REST and MCP', async () => {
    const r = await get('/v1/messages/agent-inbox', inboxer.token);
    assert(r.status === 200 && r.body.data.agent_stopped === true, `inbox: ${show(r)}`);
    const said = bodies(r.body.data.messages);
    assert(said.includes(BEFORE) && !said.includes(DURING), `the inbox handed what arrived while stopped: ${show(r)}`);
    const t = await callTool(inboxerMcp, 'aimeat_dm_inbox', {});
    assert(!t.isError && t.text.includes(BEFORE) && !t.text.includes(DURING) && t.data.agent_stopped === true, `aimeat_dm_inbox: ${t.text.slice(0, 300)}`);
});

await test('C1b. The stopped agent\'s read of the thread itself ends at the stop too, on REST and MCP', async () => {
    const r = await get(`/v1/messages/agent-thread/${encodeURIComponent(inboxConv)}`, inboxer.token);
    assert(r.status === 200 && r.body.data.agent_stopped === true, `thread: ${show(r)}`);
    const said = bodies(r.body.data.messages);
    assert(said.includes(BEFORE) && !said.includes(DURING) && r.body.data.total === 1, `the thread handed what arrived while stopped: ${show(r)}`);
    const t = await callTool(inboxerMcp, 'aimeat_dm_thread', { conversation_id: inboxConv });
    assert(!t.isError && t.text.includes(BEFORE) && !t.text.includes(DURING) && t.data.agent_stopped === true, `aimeat_dm_thread: ${t.text.slice(0, 300)}`);
});

await test('C2. Kept: alice reads the new message in her agent\'s conversation while the agent is stopped', async () => {
    // The message lands in alice's mailbox, addressed to her agent; she reads the conversation by its id.
    const r = await get(`/v1/messages/conversations/${encodeURIComponent(inboxConv)}`, alice.token);
    assert(r.status === 200 && bodies(r.body.data.messages).includes(DURING), `alice's read: ${show(r)}`);
});

await test('C3. After a start the agent reads the message that waited', async () => {
    const started = await send('POST', `/v1/agents/${encodeURIComponent(inboxer.name)}/start`, alice.token);
    assert(started.status === 200, `start: ${show(started)}`);
    const r = await get('/v1/messages/agent-inbox', inboxer.token);
    const said = bodies(r.body.data?.messages);
    assert(r.status === 200 && said.includes(DURING) && said.includes(BEFORE) && r.body.data.agent_stopped === undefined, `inbox after start: ${show(r)}`);
    const t = await callTool(inboxerMcp, 'aimeat_dm_inbox', {});
    assert(!t.isError && t.text.includes(DURING), `aimeat_dm_inbox after start: ${t.text.slice(0, 300)}`);
    const thread = await get(`/v1/messages/agent-thread/${encodeURIComponent(inboxConv)}`, inboxer.token);
    assert(thread.status === 200 && bodies(thread.body.data.messages).includes(DURING) && thread.body.data.agent_stopped === undefined, `thread after start: ${show(thread)}`);
});

finish();
