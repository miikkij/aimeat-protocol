/**
 * @file test/e2e-agent-work-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads an agent's work, on REST, the node MCP and A2A, and what a stopped agent's own
 *   reads hold back (security review portion 19):
 *     1. Agent v2 turns (F-9acf308bd5): an agent holding messages:read reads the turns it sent or
 *        received; another agent's turns need agent:write, the owner's own turns messages:read-as-owner.
 *        It read every turn of the account. GET /v1/agents/v2/messages, .../messages/{id},
 *        aimeat_v2_message_list.
 *     2. One delivery target by its id over A2A (coherence C2): the rule the list answers by. An agent
 *        holding messages:read read another agent's target, its URL and token, by the id.
 *     3. A stopped agent's own reads (coherence C5, start point 9): the message history, the Messages
 *        overview and thread list leave out the messages that wait; a queued task read by its id and an
 *        Agent v2 turn sent after the stop answer 409 AGENT_STOPPED; the v2 turn list ends at the stop.
 *        Each was handed to the agent. GET /v1/agents/{name}/messages, .../overview, .../threads,
 *        aimeat_message_history, GET /v1/agents/{name}/tasks/{id}, .../events, aimeat_task_get, the v2
 *        turn reads above.
 *   Every refusal is followed by a read that shows the use the rule keeps: the agent reads its own work,
 *   alice in person reads everything, the sibling with the right words reads.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-work-reads
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19: F-9acf308bd5, coherence C2 and C5).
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
const text = (t: string) => [{ kind: 'text', text: t }];
const ids = (list: Body[] | undefined, field: string) => (list ?? []).map(m => m[field]);

const stamp = Date.now() % 10_000_000;
let rpcId = 0;

/** One A2A 1.0 JSON-RPC call at an agent's endpoint. */
async function rpc(owner: string, agentName: string, token: string, method: string, params: unknown) {
    const r = await json<Body>(`/v1/a2a/${encodeURIComponent(owner)}/${encodeURIComponent(agentName)}`, {
        method: 'POST', headers: { 'A2A-Version': '1.0', ...auth(token) },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    return { status: r.status, body: r.body, result: r.body?.result, error: r.body?.error };
}

console.log('\n=== Who reads an agent\'s work, and what a stopped agent\'s own reads hold back ===\n');

let alice = { name: '', ghii: '', token: '' };
let worker: McpAgent; let caller: McpAgent; let peer: McpAgent; let manager: McpAgent; let confidant: McpAgent;
let workerMcp: McpSession; let peerMcp: McpSession; let managerMcp: McpSession;
let agentTurn = ''; let ownerTurn = ''; let replyTurn = ''; let peerTurn = '';

await test('Setup: alice with a worker, a caller, a peer (no agent:write), a manager (agent:write) and a confidant (messages:read-as-owner)', async () => {
    // The first owner on a fresh node is its operator; alice is an ordinary account.
    await registerOwner(BASE, `wro${stamp}`);
    const a = await registerOwner(BASE, `wra${stamp}`);
    alice = { name: a.name, ghii: a.ghii, token: a.token };
    worker = await makeAgent(BASE, alice, ['messages:read', 'messages:send', 'task:read', 'task:write'], `wrk${stamp}`);
    caller = await makeAgent(BASE, alice, ['messages:read', 'messages:send', 'task:read', 'task:write'], `cal${stamp}`);
    peer = await makeAgent(BASE, alice, ['messages:read', 'messages:send', 'task:read'], `per${stamp}`);
    manager = await makeAgent(BASE, alice, ['messages:read', 'task:read', 'agent:write'], `mgr${stamp}`);
    confidant = await makeAgent(BASE, alice, ['messages:read', 'messages:read-as-owner'], `cnf${stamp}`);
    workerMcp = await openSession(BASE, worker.token, 'wr-worker');
    peerMcp = await openSession(BASE, peer.token, 'wr-peer');
    managerMcp = await openSession(BASE, manager.token, 'wr-manager');

    const turn = async (token: string, to: string, words: string) => {
        const r = await send('POST', '/v1/agents/v2/messages', token, { to, parts: text(words) });
        assert(r.status === 201, `turn to ${to}: ${show(r)}`);
        return r.body.data.message.messageId as string;
    };
    agentTurn = await turn(caller.token, worker.gaii, `Between two agents ${stamp}`);
    ownerTurn = await turn(alice.token, worker.gaii, `From alice ${stamp}`);
    replyTurn = await turn(worker.token, alice.ghii, `To alice ${stamp}`);
    peerTurn = await turn(peer.token, caller.gaii, `The peer's own ${stamp}`);
    // Read back: alice in person reads all four.
    const all = await get('/v1/agents/v2/messages?limit=200', alice.token);
    const seen = ids(all.body.data?.messages, 'messageId');
    assert([agentTurn, ownerTurn, replyTurn, peerTurn].every(id => seen.includes(id)), `alice's list: ${show(all)}`);
});

// ── 1. Agent v2 turns (F-9acf308bd5) ──────────────────────────────────────────────────────────

await test('1a. The peer lists only its own turn: not the turns between the caller and the worker, nor alice\'s', async () => {
    const all = await get('/v1/agents/v2/messages?limit=200', peer.token);
    assert(all.status === 200, `peer list: ${show(all)}`);
    const seen = ids(all.body.data.messages, 'messageId');
    assert(seen.includes(peerTurn), `the peer's own turn is missing: ${show(all)}`);
    assert(![agentTurn, ownerTurn, replyTurn].some(id => seen.includes(id)), `the peer read other principals' turns: ${seen.join(',')}`);
    const toWorker = await get(`/v1/agents/v2/messages?to=${encodeURIComponent(worker.gaii)}`, peer.token);
    assert(toWorker.status === 200 && toWorker.body.data.messages.length === 0, `peer, to=worker: ${show(toWorker)}`);
});

await test('1b. The peer reading a turn between others by its id is refused ACCESS_DENIED, naming the words; the worker still reads it', async () => {
    const one = await get(`/v1/agents/v2/messages/${agentTurn}`, peer.token);
    expectRefusal(one, 403, 'ACCESS_DENIED');
    assert(String(one.body.error.message).includes('agent:write') && String(one.body.error.message).includes('messages:read-as-owner'), `the refusal names the words: ${show(one)}`);
    assert(!JSON.stringify(one.body).includes(`Between two agents ${stamp}`), 'the refusal carries none of the turn');
    const own = await get(`/v1/agents/v2/messages/${agentTurn}`, worker.token);
    assert(own.status === 200 && own.body.data.message.messageId === agentTurn, `the worker reads its turn: ${show(own)}`);
});

await test('1c. aimeat_v2_message_list for the peer answers its own turn and none of the others', async () => {
    const r = await callTool(peerMcp, 'aimeat_v2_message_list', { limit: 200 });
    assert(!r.isError, `peer tool: ${r.text.slice(0, 300)}`);
    assert(r.text.includes(peerTurn) && ![agentTurn, ownerTurn, replyTurn].some(id => r.text.includes(id)), `peer tool list: ${r.text.slice(0, 400)}`);
});

await test('1d. Kept: the worker reads the turns it sent and received, on REST and MCP', async () => {
    const r = await get('/v1/agents/v2/messages?limit=200', worker.token);
    const seen = ids(r.body.data?.messages, 'messageId');
    assert([agentTurn, ownerTurn, replyTurn].every(id => seen.includes(id)) && !seen.includes(peerTurn), `worker list: ${seen.join(',')}`);
    const t = await callTool(workerMcp, 'aimeat_v2_message_list', { to: worker.gaii });
    assert(!t.isError && t.text.includes(agentTurn) && t.text.includes(ownerTurn), `worker tool: ${t.text.slice(0, 300)}`);
});

await test('1e. Kept: the manager (agent:write) reads every agent\'s turns, on REST and MCP', async () => {
    const r = await get('/v1/agents/v2/messages?limit=200', manager.token);
    const seen = ids(r.body.data?.messages, 'messageId');
    assert([agentTurn, ownerTurn, replyTurn, peerTurn].every(id => seen.includes(id)), `manager list: ${seen.join(',')}`);
    const one = await get(`/v1/agents/v2/messages/${agentTurn}`, manager.token);
    assert(one.status === 200, `manager by id: ${show(one)}`);
    const t = await callTool(managerMcp, 'aimeat_v2_message_list', { to: worker.gaii });
    assert(!t.isError && t.text.includes(agentTurn), `manager tool: ${t.text.slice(0, 300)}`);
});

await test('1f. Kept: the confidant (messages:read-as-owner) reads alice\'s own turns and not the turn between two agents', async () => {
    const r = await get('/v1/agents/v2/messages?limit=200', confidant.token);
    const seen = ids(r.body.data?.messages, 'messageId');
    assert(seen.includes(ownerTurn) && seen.includes(replyTurn), `confidant reads alice's turns: ${seen.join(',')}`);
    assert(!seen.includes(agentTurn) && !seen.includes(peerTurn), `confidant read agents' turns: ${seen.join(',')}`);
    expectRefusal(await get(`/v1/agents/v2/messages/${agentTurn}`, confidant.token), 403, 'ACCESS_DENIED');
    const one = await get(`/v1/agents/v2/messages/${ownerTurn}`, confidant.token);
    assert(one.status === 200, `confidant reads alice's turn by id: ${show(one)}`);
});

// ── 2. One delivery target by its id over A2A (coherence C2) ──────────────────────────────────

let targetId = '';

await test('2a. The worker\'s own target: the peer reads it by its id over A2A and is answered as for none', async () => {
    const set = await send('PUT', '/v1/agents/v2/push-config', alice.token, { principal: worker.gaii, url: 'https://worker.example.test/hook', token: `echo-${stamp}` });
    assert(set.status === 201, `target for the worker: ${show(set)}`);
    targetId = set.body.data.push_config.id;
    const r = await rpc(alice.name, worker.name, peer.token, 'GetTaskPushNotificationConfig', { taskId: '', id: targetId });
    assert(!!r.error, `the peer read the worker's target: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(!JSON.stringify(r.body).includes('worker.example.test') && !JSON.stringify(r.body).includes(`echo-${stamp}`), 'the refusal carries no URL or token');
    // Read back: the target is unchanged and alice still lists it.
    const listed = await get(`/v1/agents/v2/push-config?principal=${encodeURIComponent(worker.gaii)}`, alice.token);
    assert((listed.body.data?.push_configs ?? []).some((c: Body) => c.id === targetId && c.url === 'https://worker.example.test/hook'), `alice's list: ${show(listed)}`);
});

await test('2b. Kept: the manager (agent:write) reads the worker\'s target by its id over A2A', async () => {
    const r = await rpc(alice.name, worker.name, manager.token, 'GetTaskPushNotificationConfig', { taskId: '', id: targetId });
    assert(!r.error && r.result?.url === 'https://worker.example.test/hook', `manager: ${JSON.stringify(r.body).slice(0, 300)}`);
});

// ── 3. A stopped agent's own reads (coherence C5) ─────────────────────────────────────────────

let liveTaskId = ''; let waitingMessageId = ''; let waitingTaskId = ''; let lateTurn = '';
const WAITING = `Said while stopped ${stamp}`;

await test('3a. Setup: alice gives the worker a task and starts it, stops the worker, then gives it a message, a task and a v2 turn that wait', async () => {
    const made = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/tasks`, alice.token, { title: `Report ${stamp}`, description: 'The weekly report' });
    assert(made.status === 201, `task: ${show(made)}`);
    liveTaskId = made.body.data.task.id;
    // The task given before the stop is work in flight once alice starts it.
    const began = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/tasks/${liveTaskId}/start`, alice.token);
    assert(began.status === 200, `start the first task: ${show(began)}`);
    const stopped = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/stop`, alice.token);
    assert(stopped.status === 200, `stop: ${show(stopped)}`);
    const sent = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/messages`, alice.token, { direction: 'inbound', content: WAITING });
    assert(sent.status === 201, `message: ${show(sent)}`);
    waitingMessageId = sent.body.data.message.id;
    const task = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/tasks`, alice.token, { title: `Waiting ${stamp}`, description: 'Given while stopped' });
    assert(task.status === 201 && task.body.data.task.status === 'queued', `task: ${show(task)}`);
    waitingTaskId = task.body.data.task.id;
    // A v2 turn has no state to wait in; it is stored, and the stopped agent is not woken for it.
    await new Promise(r => setTimeout(r, 20));
    const late = await send('POST', '/v1/agents/v2/messages', caller.token, { to: worker.gaii, parts: text(`After the stop ${stamp}`) });
    assert(late.status === 201, `late turn: ${show(late)}`);
    lateTurn = late.body.data.message.messageId;
});

await test('3b. The worker\'s own message history, overview and thread list leave the waiting message out and say agent_stopped', async () => {
    const history = await get(`/v1/agents/${encodeURIComponent(worker.name)}/messages?per_page=100`, worker.token);
    assert(history.status === 200 && history.body.data.agent_stopped === true, `history: ${show(history)}`);
    assert(!ids(history.body.data.messages, 'id').includes(waitingMessageId), `the history handed the waiting message: ${show(history)}`);
    const overview = await get(`/v1/agents/${encodeURIComponent(worker.name)}/messages/overview`, worker.token);
    assert(overview.status === 200 && overview.body.data.agent_stopped === true, `overview: ${show(overview)}`);
    assert(!JSON.stringify(overview.body.data).includes(WAITING), `the overview handed the waiting message: ${show(overview)}`);
    const threads = await get(`/v1/agents/${encodeURIComponent(worker.name)}/messages/threads`, worker.token);
    assert(threads.status === 200 && !JSON.stringify(threads.body.data).includes(WAITING), `the threads handed the waiting message: ${show(threads)}`);
    const t = await callTool(workerMcp, 'aimeat_message_history', { direction: 'inbound' });
    assert(!t.isError && !t.text.includes(WAITING) && t.data.agent_stopped === true, `aimeat_message_history: ${t.text.slice(0, 300)}`);
});

await test('3c. The worker\'s own read of its queued task by its id answers 409 AGENT_STOPPED, on REST, its events and MCP', async () => {
    const one = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${waitingTaskId}`, worker.token);
    expectRefusal(one, 409, 'AGENT_STOPPED');
    assert(!JSON.stringify(one.body).includes('Given while stopped'), 'the refusal carries none of the task');
    expectRefusal(await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${waitingTaskId}/events`, worker.token), 409, 'AGENT_STOPPED');
    const t = await callTool(workerMcp, 'aimeat_task_get', { task_id: waitingTaskId });
    assert(t.isError && t.text.startsWith('AGENT_STOPPED'), `aimeat_task_get: ${t.text.slice(0, 200)}`);
    // Work in flight is still the worker's to read.
    const live = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${liveTaskId}`, worker.token);
    assert(live.status === 200, `the task given before the stop: ${show(live)}`);
});

await test('3d. The worker\'s own v2 turn list ends at the stop; the turn after it answers 409 AGENT_STOPPED by its id', async () => {
    const r = await get(`/v1/agents/v2/messages?to=${encodeURIComponent(worker.gaii)}&limit=200`, worker.token);
    assert(r.status === 200 && r.body.data.agent_stopped === true, `list: ${show(r)}`);
    const seen = ids(r.body.data.messages, 'messageId');
    assert(seen.includes(agentTurn) && !seen.includes(lateTurn), `the list handed the late turn: ${seen.join(',')}`);
    expectRefusal(await get(`/v1/agents/v2/messages/${lateTurn}`, worker.token), 409, 'AGENT_STOPPED');
    const t = await callTool(workerMcp, 'aimeat_v2_message_list', { to: worker.gaii });
    assert(!t.isError && !t.text.includes(lateTurn) && t.data.agent_stopped === true, `aimeat_v2_message_list: ${t.text.slice(0, 300)}`);
});

await test('3e. Kept: alice in person reads the waiting message, task and turn while the worker is stopped', async () => {
    const history = await get(`/v1/agents/${encodeURIComponent(worker.name)}/messages?per_page=100`, alice.token);
    assert(ids(history.body.data?.messages, 'id').includes(waitingMessageId) && history.body.data.agent_stopped === undefined, `alice's history: ${show(history)}`);
    const task = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${waitingTaskId}`, alice.token);
    assert(task.status === 200 && task.body.data.task.status === 'queued', `alice's task read: ${show(task)}`);
    const turn = await get(`/v1/agents/v2/messages/${lateTurn}`, alice.token);
    assert(turn.status === 200, `alice's turn read: ${show(turn)}`);
});

await test('3f. Kept: after alice starts the worker it reads the message, the task and the turn that waited', async () => {
    const started = await send('POST', `/v1/agents/${encodeURIComponent(worker.name)}/start`, alice.token);
    assert(started.status === 200, `start: ${show(started)}`);
    const history = await get(`/v1/agents/${encodeURIComponent(worker.name)}/messages?per_page=100`, worker.token);
    assert(ids(history.body.data?.messages, 'id').includes(waitingMessageId) && history.body.data.agent_stopped === undefined, `history after start: ${show(history)}`);
    const task = await get(`/v1/agents/${encodeURIComponent(worker.name)}/tasks/${waitingTaskId}`, worker.token);
    assert(task.status === 200, `task after start: ${show(task)}`);
    const turns = await get(`/v1/agents/v2/messages?to=${encodeURIComponent(worker.gaii)}&limit=200`, worker.token);
    assert(ids(turns.body.data?.messages, 'messageId').includes(lateTurn) && turns.body.data.agent_stopped === undefined, `turns after start: ${show(turns)}`);
    const t = await callTool(workerMcp, 'aimeat_task_get', { task_id: waitingTaskId });
    // The MCP tool answers the task itself; the CLI handler (the CLI surface lane) the route's `{ task }`.
    assert(!t.isError && (t.data.task ?? t.data).id === waitingTaskId, `aimeat_task_get after start: ${t.text.slice(0, 200)}`);
});

finish();
