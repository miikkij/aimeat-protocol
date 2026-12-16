/**
 * @file test/e2e-agent-reads-own-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three agent reads that answered past a rule their twins keep (security review portion 20).
 *
 *   Coherence C3 (the notice of POST /v1/admin/skill-bundles/:platform/notify is the message): GET /v1/agents/:name/inbox (the consolidated inbox a runtime polls) and GET
 *   .../messages/overview handed an agent its messages without the content risk marks GET
 *   .../messages/inbox and GET .../messages give the same messages. Now each message carries them.
 *   Coherence C5: a stopped agent's own GET .../activity/log and .../activity/overview listed the events
 *   of the tasks waiting for it, which its task list leaves out. Now they are left out of its own read;
 *   the owner's read is unchanged.
 *   F-93b62d6a59, the decision of 2026-12-16 (A2A task reads ask the same rule as REST): GET
 *   /v1/agents/v2/tasks[/:id] and aimeat_v2_task_get / aimeat_v2_task_list asked only task:read, so an
 *   agent read every task of its account. Now an agent reads the tasks it created or works on, and
 *   another agent's with task:read and agent:write, on REST and MCP alike.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-agent-reads-own-rules
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 20).
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const enc = encodeURIComponent;

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let worker: McpAgent;

console.log('\n=== Agent reads keep the rules their twins keep (portion 20) ===\n');

await test('0. setup: an operator, alice and her worker agent', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `aro${stamp}op`);
    alice = await registerOwner(BASE, `aro${stamp}a`);
    worker = await makeAgent(BASE, alice, ['task:read', 'task:write', 'memory:read'], `worker${stamp}`);
});

// ── C3: content risk marks on the consolidated inbox and the Messages overview ──

let noticeId = '';
await test('1a. the operator tells the worker to install its bundle; GET .../messages/inbox hands the notice with its content risk field', async () => {
    // The worker reports no platform, so it is one of the `generic` agents the notice goes to; the
    // notice is a pending inbound message whose sender is the operator, another person than alice.
    const r = await json('/v1/admin/skill-bundles/generic/notify', { method: 'POST', headers: auth(operator.token), body: '{}' });
    assert(r.status === 200 && r.body.data.notified >= 1, `notify: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const inbox = await json(`/v1/agents/${enc(worker.name)}/messages/inbox`, { headers: auth(worker.token) });
    assert(inbox.status === 200, `messages/inbox: ${inbox.status}`);
    const m = (inbox.body.data.messages as Array<Record<string, any>>).find(x => x.senderGaii === operator.ghii);
    assert(m && m.content_risk && m.content_risk.v === 1, `the operator's message on messages/inbox: ${JSON.stringify(inbox.body.data).slice(0, 400)}`);
    noticeId = m.id;
});

await test('1b. GET /v1/agents/:name/inbox carries the same content risk field on the pending message', async () => {
    const r = await json(`/v1/agents/${enc(worker.name)}/inbox`, { headers: auth(worker.token) });
    assert(r.status === 200, `inbox: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const m = (r.body.data.pending_messages as Array<Record<string, any>>).find(x => x.id === noticeId);
    assert(m !== undefined && m.from === operator.ghii, `the notice is pending: ${JSON.stringify(r.body.data.pending_messages).slice(0, 300)}`);
    assert(m.content_risk?.v === 1 && m.content_risk.marked === false, `inbox pending message has no content_risk: ${JSON.stringify(m).slice(0, 300)}`);
    assert(typeof m.preview === 'string' && m.preview.length > 0, `the preview stays: ${JSON.stringify(m)}`);
});

await test('1c. GET .../messages/overview carries it on the page\'s messages', async () => {
    const r = await json(`/v1/agents/${enc(worker.name)}/messages/overview`, { headers: auth(worker.token) });
    assert(r.status === 200, `overview: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const m = (r.body.data.messages.messages as Array<Record<string, any>>).find(x => x.id === noticeId);
    assert(m && m.content_risk && m.content_risk.v === 1, `overview message has no content_risk: ${JSON.stringify(m).slice(0, 300)}`);
});

await test('1d. use kept: alice in person reads both with no field and the whole words', async () => {
    const inbox = await json(`/v1/agents/${enc(worker.name)}/inbox`, { headers: auth(alice.token) });
    const m = (inbox.body.data.pending_messages as Array<Record<string, any>>).find(x => x.id === noticeId);
    assert(inbox.status === 200 && m && m.content_risk === undefined && typeof m.preview === 'string', `alice's inbox: ${JSON.stringify(m)}`);
    const over = await json(`/v1/agents/${enc(worker.name)}/messages/overview`, { headers: auth(alice.token) });
    const o = (over.body.data.messages.messages as Array<Record<string, any>>).find(x => x.id === noticeId);
    assert(over.status === 200 && o && o.content_risk === undefined && typeof o.content === 'string', `alice's overview: ${JSON.stringify(o).slice(0, 300)}`);
});

// ── C5: a stopped agent's own activity log ──

let waitingTaskId = '';
const TITLE = `Waiting plan ${stamp}`;
const logOf = async (token: string) => {
    const r = await json(`/v1/agents/${enc(worker.name)}/activity/log?per_page=100`, { headers: auth(token) });
    assert(r.status === 200, `activity/log: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data as { events: Array<{ taskId: string; taskTitle: string }>; agent_stopped?: boolean };
};
const overviewOf = async (token: string) => {
    const r = await json(`/v1/agents/${enc(worker.name)}/activity/overview`, { headers: auth(token) });
    assert(r.status === 200, `activity/overview: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data as { log: { events: Array<{ taskId: string }> }; agent_stopped?: boolean };
};

await test('2a. alice gives the worker a task it plans and that waits; the worker\'s log lists its events', async () => {
    const t = await json(`/v1/agents/${enc(worker.name)}/tasks`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title: TITLE, status: 'queued' }) });
    assert(t.status === 201, `task: ${t.status} ${JSON.stringify(t.body?.error)}`);
    waitingTaskId = t.body.data.task.id;
    const p = await json(`/v1/agents/${enc(worker.name)}/tasks/${waitingTaskId}/propose-todos`, { method: 'POST', headers: auth(worker.token), body: JSON.stringify({ todos: [{ title: 'Read the brief', verification: 'notes written' }] }) });
    assert(p.status === 200 && p.body.data.task.status === 'queued', `propose: ${p.status} ${JSON.stringify(p.body).slice(0, 300)}`);
    assert((await logOf(worker.token)).events.some(e => e.taskId === waitingTaskId), 'the running worker reads its plan event');
});

await test('2b. alice stops the worker: its own log and overview leave the waiting task out and say agent_stopped', async () => {
    const s = await json(`/v1/agents/${enc(worker.name)}/stop`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(s.status === 200, `stop: ${s.status} ${JSON.stringify(s.body?.error)}`);
    const tasks = await json(`/v1/agents/${enc(worker.name)}/tasks`, { headers: auth(worker.token) });
    assert(tasks.status === 200 && !(tasks.body.data.tasks as Array<{ id: string }>).some(x => x.id === waitingTaskId), 'the task list holds the waiting task back');
    const log = await logOf(worker.token);
    assert(!log.events.some(e => e.taskId === waitingTaskId || e.taskTitle === TITLE), `the stopped worker's log lists the waiting task: ${JSON.stringify(log.events).slice(0, 300)}`);
    assert(log.agent_stopped === true, `the log says why: ${JSON.stringify(log).slice(0, 200)}`);
    const over = await overviewOf(worker.token);
    assert(!over.log.events.some(e => e.taskId === waitingTaskId) && over.agent_stopped === true, `the stopped worker's overview: ${JSON.stringify(over.log.events).slice(0, 300)}`);
});

await test('2c. use kept: alice in person reads the whole log and overview of her stopped worker', async () => {
    const log = await logOf(alice.token);
    assert(log.events.some(e => e.taskId === waitingTaskId && e.taskTitle === TITLE) && log.agent_stopped === undefined, `alice's log: ${JSON.stringify(log).slice(0, 300)}`);
    const over = await overviewOf(alice.token);
    assert(over.log.events.some(e => e.taskId === waitingTaskId) && over.agent_stopped === undefined, 'alice\'s overview');
    const start = await json(`/v1/agents/${enc(worker.name)}/start`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(start.status === 200, `start the worker again: ${start.status} ${JSON.stringify(start.body?.error)}`);
    assert((await logOf(worker.token)).events.some(e => e.taskId === waitingTaskId), 'started again, the worker reads the event');
});

// ── F-93b62d6a59: Agent v2 task reads on REST and MCP ask the classic task rule ──

let caller: McpAgent;
let v2worker: McpAgent;
let reader: McpAgent;
let manager: McpAgent;
let v2TaskId = '';

await test('3a. setup: alice\'s caller asks her v2 worker for work; a reader with task:read only and a manager with agent:write', async () => {
    caller = await makeAgent(BASE, alice, ['task:read', 'task:write'], `caller${stamp}`);
    v2worker = await makeAgent(BASE, alice, ['task:read', 'task:write'], `vworker${stamp}`);
    reader = await makeAgent(BASE, alice, ['task:read'], `reader${stamp}`);
    manager = await makeAgent(BASE, alice, ['task:read', 'agent:write'], `manager${stamp}`);
    const r = await json('/v1/agents/v2/tasks', { method: 'POST', headers: auth(caller.token), body: JSON.stringify({ assignedTo: v2worker.gaii, input: [{ kind: 'text', text: 'Draft the plan.' }] }) });
    assert(r.status === 201, `v2 create: ${r.status} ${JSON.stringify(r.body?.error)}`);
    v2TaskId = r.body.data.task.taskId;
});

const listedBy = async (token: string) => {
    const r = await json(`/v1/agents/v2/tasks?assigned_to=${enc(v2worker.gaii)}`, { headers: auth(token) });
    assert(r.status === 200, `v2 list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.tasks as Array<{ taskId: string }>).map(t => t.taskId);
};

await test('3b. REST: the reader, a bystander to the task, is refused it and does not list it', async () => {
    const r = await json(`/v1/agents/v2/tasks/${v2TaskId}`, { headers: auth(reader.token) });
    expectRefusal(r, 403, 'ACCESS_DENIED');
    assert(!(await listedBy(reader.token)).includes(v2TaskId), 'the reader lists the task');
});

await test('3c. MCP: the same reader is refused aimeat_v2_task_get and aimeat_v2_task_list leaves the task out', async () => {
    const s = await openSession(BASE, reader.token, 'e2e-v2-reader');
    const got = await callTool(s, 'aimeat_v2_task_get', { task_id: v2TaskId });
    assert(got.isError && got.text.includes('ACCESS_DENIED'), `aimeat_v2_task_get: ${got.text.slice(0, 200)}`);
    const list = await callTool(s, 'aimeat_v2_task_list', { assigned_to: v2worker.gaii });
    assert(!list.isError && !JSON.stringify(list.data ?? list.text).includes(v2TaskId), `aimeat_v2_task_list: ${list.text.slice(0, 300)}`);
});

await test('3d. use kept: the caller, the worker, the manager and alice read and list the task on REST and MCP', async () => {
    for (const [who, token] of [['caller', caller.token], ['worker', v2worker.token], ['manager', manager.token], ['alice', alice.token]] as const) {
        const r = await json(`/v1/agents/v2/tasks/${v2TaskId}`, { headers: auth(token) });
        assert(r.status === 200 && r.body.data.task.taskId === v2TaskId, `${who} reads: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert((await listedBy(token)).includes(v2TaskId), `${who} lists it`);
    }
    for (const [who, token] of [['caller', caller.token], ['manager', manager.token]] as const) {
        const s = await openSession(BASE, token, `e2e-v2-${who}`);
        const got = await callTool(s, 'aimeat_v2_task_get', { task_id: v2TaskId });
        assert(!got.isError && JSON.stringify(got.data ?? got.text).includes(v2TaskId), `${who} over MCP: ${got.text.slice(0, 200)}`);
    }
});

finish();
