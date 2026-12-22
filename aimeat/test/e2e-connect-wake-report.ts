/**
 * @file test/e2e-connect-wake-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The real `aimeat connect serve --http` daemon says what woke an agent. GET
 *   /local/wake/next answers `wake` beside `woke`: per kind how many deliveries came live and how many
 *   again in a reconnect backlog, and how many were new to the daemon (crewaimeat recommendation 01,
 *   2026-12-20: a spawner started an empty worker on every reconnect for agents that listen only for
 *   tasks, because one unread owner message came back in every backlog and the wake could not say so).
 *
 *   A TCP relay sits between the daemon and the node, so the connection is cut and restored without
 *   restarting either. Designed uses: the first backlog reports the message as new; after each cut
 *   the same message wakes the agent again, reported as not new (it is still unread, and the backlog
 *   is its only second chance); one backlog frame is one wake; a live task is reported as a live,
 *   new task; a runtime that reads only `woke` still gets it; an inbound message (sent, or a change
 *   request on a task) wakes the agent when it is written, as a live, new message; a stopped agent
 *   is not woken by one, and the start brings it in the backlog; a v2 task and a v2 turn wake the
 *   agent as `v2`, and they, a cancel of the v2 task and a mark on the agent's message wait on
 *   /local/notices/next, the last two without a wake of their own.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=connect-wake-report
 * @version-history
 *   v1.2.1 — 2026-12-22 — The daemon's start is awaited with waitForDaemon, and a wake that must come
 *     with WAKE_MS: a `pnpm ready` run was red at a fixed 30 s on a loaded machine and green alone. A
 *     daemon that does not start ends the suite with its one reason. No assertion on a report changes.
 *   v1.2.0 — 2026-12-21 — v2 turns and tasks, a v2 task's cancel and a mark on the agent's message reach
 *     /local/notices/next and the wake report (suositus 12 part D; red before: no wake, no route).
 *   v1.1.0 — 2026-12-20 — An inbound message is pushed live (`agent.message`); the stop rule holds it
 *     (wish-omistajan-viesti-her-tt-agentin-heti-liittimen-kautta).
 *   v1.0.1 — 2026-12-20 — The daemon is stopped through a function, so the file type-checks (check:test-types).
 *   v1.0.0 — 2026-12-20 — Initial (wish-liittimen-her-tys-kertoo-mik-her-tti-suositus-01-solmu-ja-li).
 */
import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stringify as yamlStringify } from 'yaml';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { waitForDaemon } from './helpers/wait-for-daemon.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** How long a wake or a notice that MUST come may take. It ends at the delivery, so only a failure waits it out. */
const WAKE_MS = 60_000;
const stamp = Date.now();
const home = resolve(process.cwd(), `test/.tmp-wake-home-${stamp}`);

// ── The relay: every byte between the daemon and the node, and a way to cut it ──
const sockets = new Set<net.Socket>();
const nodeUrl = new URL(BASE);
const relay = net.createServer((client) => {
  const up = net.connect(Number(nodeUrl.port), nodeUrl.hostname);
  for (const s of [client, up]) sockets.add(s);
  client.pipe(up); up.pipe(client);
  const done = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up); };
  for (const s of [client, up]) { s.on('error', done); s.on('close', done); }
});
await new Promise<void>(r => relay.listen(0, '127.0.0.1', () => r()));
const relayPort = (relay.address() as net.AddressInfo).port;
const cut = () => { for (const s of [...sockets]) s.destroy(); };

let daemon: ChildProcess | null = null;
let out = '';
let loop = '';
let secret = '';
let agentName = '';
let agentGaii = '';
let ownerToken = '';
let messageId = '';
let agentToken = '';
let liveTaskId = '';
let ownerGhii = '';

async function nextNotice(waitMs: number) {
  const r = await fetch(`${loop}/local/notices/next?wait=${waitMs}`, { headers: { Authorization: `Bearer ${secret}`, 'X-Aimeat-Agent': agentName } });
  return { status: r.status, body: r.status === 204 ? null : await r.json() as any };
}

async function park(waitMs: number) {
  const r = await fetch(`${loop}/local/wake/next?wait=${waitMs}`, { headers: { Authorization: `Bearer ${secret}`, 'X-Aimeat-Agent': agentName } });
  return { status: r.status, body: r.status === 204 ? null : await r.json() as any };
}

console.log('\n=== Connector wake report ===\n');

await test('Setup: an owner message waits for an agent, and the daemon starts behind a relay', async () => {
  const owner = await registerOwner(BASE, `wake${stamp}`);
  ownerToken = owner.token;
  ownerGhii = owner.ghii;
  const agent = await makeAgent(BASE, owner, ['*'], 'waker');
  agentName = agent.name;
  agentGaii = agent.gaii;
  agentToken = agent.token;
  const sent = await json(`/v1/agents/${agentName}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ direction: 'inbound', content: 'A message nobody reads.' }),
  });
  assert(sent.status === 201, `send: ${sent.status} ${JSON.stringify(sent.body)}`);
  messageId = sent.body.data.message.id;

  mkdirSync(join(home, 'tokens'), { recursive: true });
  mkdirSync(join(home, 'agents', agentName), { recursive: true });
  writeFileSync(join(home, 'tokens', `${agentName}@${owner.name}.token`), agent.token, 'utf-8');
  writeFileSync(join(home, 'agents', agentName, 'config.yaml'), yamlStringify({ agent: agentName, owner: owner.name, node_url: `http://127.0.0.1:${relayPort}`, primary: true }), 'utf-8');
  daemon = spawn(process.execPath, [...nodeEntryArgs(), 'connect', 'serve', '--http'], { cwd: process.cwd(), env: { ...process.env, AIMEAT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  daemon.stdout?.on('data', d => { out += d; });
  daemon.stderr?.on('data', d => { out += d; });
  const disc = await waitForDaemon(daemon, home, () => out);
  loop = `http://127.0.0.1:${disc.port}`;
  secret = disc.secret;
});

// Read through a function: at the top level TypeScript narrows `daemon` to its initial null,
// because the assignment happens inside a test callback.
const stopDaemon = (): void => { daemon?.kill(); };
async function end(): Promise<never> {
  stopDaemon();
  await sleep(500);
  relay.close();
  rmSync(home, { recursive: true, force: true });
  return finish();
}
// Every test below talks to the daemon, so without one the setup's failure is the whole result.
if (!loop) await end();

await test('The first backlog wakes the agent once and reports the message as new', async () => {
  const r = await park(WAKE_MS);
  assert(r.status === 200 && r.body.data.woke === true, `wake: ${r.status} ${JSON.stringify(r.body)}`);
  const w = r.body.data.wake;
  // A new agent may also hold a task of its own (the node's first test task): counted under `task`.
  assert(w.source === 'backlog' && w.new === 1 + w.kinds.task.new && w.kinds.message.backlog === 1 && w.kinds.message.new === 1, `report: ${JSON.stringify(w)}`);
  assert(['task', 'record', 'dm', 'message', 'definition', 'cancelled'].every(k => k in w.kinds), `six kinds: ${Object.keys(w.kinds)}`);
  assert((await park(300)).status === 204, 'a second wake for the same frame');
});

for (let round = 1; round <= 3; round++) {
  await test(`Cut ${round}: the unread message wakes the agent again, once, reported as not new`, async () => {
    cut();
    const r = await park(WAKE_MS);
    assert(r.status === 200, `no wake after the reconnect: ${r.status}\n${out.slice(-600)}`);
    const w = r.body.data.wake;
    assert(w.source === 'backlog' && w.new === 0 && w.kinds.message.backlog === 1 && w.kinds.message.new === 0, `report: ${JSON.stringify(w)}`);
    assert(w.reconnects === round + 1, `reconnects: ${w.reconnects}`);
    assert((await park(300)).status === 204, 'one backlog frame woke the agent twice');
    // Read back on the node: the message is still unread, which is why it is announced again.
    const inbox = await json(`/v1/agents/${agentName}/messages/inbox`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(inbox.body.data.messages.some((m: any) => m.id === messageId && m.status === 'pending'), `inbox: ${JSON.stringify(inbox.body).slice(0, 200)}`);
  });
}

await test('Another owner cannot write to the agent, and learns nothing of what it listens for', async () => {
  const bob = await registerOwner(BASE, `wakeb${stamp}`);
  const res = await json(`/v1/agents/${encodeURIComponent(agentGaii)}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${bob.token}` },
    body: JSON.stringify({ direction: 'inbound', content: 'From someone else.' }),
  });
  expectRefusal(res, 403, 'ACCESS_DENIED');
  assert(!JSON.stringify(res.body).includes('agent_reads_messages'), `the refusal carries the listening answer: ${JSON.stringify(res.body).slice(0, 200)}`);
  const inbox = await json(`/v1/agents/${agentName}/messages/inbox`, { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(!JSON.stringify(inbox.body).includes('From someone else.'), 'the refused message reached the inbox');
  assert((await park(300)).status === 204, 'the refused message woke the agent');
});

await test('A live task is reported as a live, new task', async () => {
  const waiter = park(WAKE_MS);
  await sleep(300);
  const created = await json(`/v1/agents/${agentName}/tasks`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ title: 'Wake report task', description: 'live', status: 'queued' }),
  });
  assert(created.status === 201, `task: ${created.status}`);
  const r = await waiter;
  assert(r.status === 200, `no wake for the task: ${r.status}`);
  const w = r.body.data.wake;
  assert(w.source === 'live' && w.new === 1 && w.kinds.task.live === 1 && w.kinds.message.backlog === 0, `report: ${JSON.stringify(w)}`);
  liveTaskId = created.body.data.task.id;
  const read = await json(`/v1/agents/${agentName}/tasks/${liveTaskId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(read.body.data?.status === 'queued' || read.body.data?.task?.status === 'queued', `task read: ${JSON.stringify(read.body).slice(0, 200)}`);
});

// ── An inbound message wakes the agent when it is written, not at the next reconnect ──
// Red on the source before 2026-12-20: the node pushed nothing for a message, so the park timed out
// (204) and the message reached the daemon only in the next backlog, up to an hour later.

await test('An owner message written while the connector is connected wakes the agent at once, as a live, new message', async () => {
  const waiter = park(WAKE_MS);
  await sleep(300);
  const sent = await json(`/v1/agents/${agentName}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ direction: 'inbound', content: 'Read this now.' }),
  });
  assert(sent.status === 201, `send: ${sent.status}`);
  const r = await waiter;
  assert(r.status === 200, `no live wake for the message: ${r.status}\n${out.slice(-600)}`);
  const w = r.body.data.wake;
  assert(w.source === 'live' && w.new === 1 && w.kinds.message.live === 1 && w.kinds.message.new === 1 && w.kinds.message.backlog === 0, `report: ${JSON.stringify(w)}`);
  assert(w.reconnects === 4, `a reconnect carried it, not a push: ${w.reconnects}`);
  // Read back as the agent reads it: the message waits in its own inbox.
  const inbox = await json(`/v1/agents/${agentName}/messages/inbox`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(inbox.body.data.messages.some((m: any) => m.id === sent.body.data.message.id && m.content === 'Read this now.'), `agent inbox: ${JSON.stringify(inbox.body).slice(0, 300)}`);
});

await test('The owner asking for changes on a task wakes the agent with the message at once', async () => {
  const proposed = await json(`/v1/agents/${agentName}/tasks/${liveTaskId}/propose-todos`, {
    method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ todos: [{ title: 'Write the report', verification: 'The report exists' }] }),
  });
  assert(proposed.status === 200, `propose: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 200)}`);
  await park(300); // whatever the proposal itself sent
  const waiter = park(WAKE_MS);
  await sleep(300);
  const asked = await json(`/v1/agents/${agentName}/tasks/${liveTaskId}/request-changes`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ message: 'Shorter, please.' }),
  });
  assert(asked.status === 200, `request-changes: ${asked.status} ${JSON.stringify(asked.body).slice(0, 200)}`);
  const r = await waiter;
  assert(r.status === 200, `no live wake for the change request: ${r.status}`);
  assert(r.body.data.wake.kinds.message.live === 1 && r.body.data.wake.kinds.message.new === 1, `report: ${JSON.stringify(r.body.data.wake)}`);
  const inbox = await json(`/v1/agents/${agentName}/messages/inbox`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(inbox.body.data.messages.some((m: any) => m.content === 'Shorter, please.' && m.linkedTaskId === liveTaskId), `agent inbox: ${JSON.stringify(inbox.body).slice(0, 300)}`);
});

await test('A message to a stopped agent does not wake it; the start brings it in the backlog', async () => {
  const stopped = await json(`/v1/agents/${agentName}/stop`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: '{}' });
  assert(stopped.status === 200, `stop: ${stopped.status} ${JSON.stringify(stopped.body).slice(0, 200)}`);
  await park(500); // whatever the stop itself sent
  const sent = await json(`/v1/agents/${agentName}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ direction: 'inbound', content: 'While you were stopped.' }),
  });
  assert(sent.status === 201, `send: ${sent.status}`);
  const quiet = await park(1500);
  assert(quiet.status === 204, `a stopped agent was woken: ${JSON.stringify(quiet.body)}`);
  const started = await json(`/v1/agents/${agentName}/start`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: '{}' });
  assert(started.status === 200, `start: ${started.status}`);
  const r = await park(WAKE_MS);
  assert(r.status === 200 && r.body.data.wake.kinds.message.backlog >= 1 && r.body.data.wake.kinds.message.new >= 1, `after the start: ${JSON.stringify(r.body?.data?.wake)}`);
});

// ── The agent v2 deliveries and a mark on the agent's message reach the runtime ──
// Red on the source before 2026-12-21: the daemon's onDeliver had no branch for these kinds and no
// line for a kind it did not know, so each was dropped without a word (suositus 12, part D).

let v2TaskId = '';

await test('A v2 task assigned to the agent wakes it as v2, and its notice waits on /local/notices/next', async () => {
  const waiter = park(WAKE_MS);
  await sleep(300);
  const made = await json('/v1/agents/v2/tasks', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ assignedTo: agentGaii, input: [{ kind: 'text', text: 'A v2 piece of work.' }] }),
  });
  assert(made.status === 201, `v2 task: ${made.status} ${JSON.stringify(made.body?.error)}`);
  v2TaskId = made.body.data.task.taskId;
  const r = await waiter;
  assert(r.status === 200, `no wake for the v2 task: ${r.status}\n${out.slice(-600)}`);
  const w = r.body.data.wake;
  assert(w.kinds.v2?.live === 1 && w.kinds.v2?.new === 1 && w.new === 1, `report: ${JSON.stringify(w)}`);
  const n = await nextNotice(0);
  assert(n.status === 200 && n.body.data.kind === 'v2.task.assigned' && n.body.data.id === v2TaskId && n.body.data.new === true
    && n.body.data.event.taskId === v2TaskId, `notice: ${n.status} ${JSON.stringify(n.body)}`);
  // Read back on the node as the agent: the task is there and still working.
  const read = await json(`/v1/agents/v2/tasks/${v2TaskId}`, { headers: { Authorization: `Bearer ${agentToken}` } });
  assert(read.status === 200 && read.body.data.task.status === 'working', `agent read: ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`);
});

await test('A v2 turn to the agent wakes it as v2, with the turn\'s id on the notice', async () => {
  const waiter = park(WAKE_MS);
  await sleep(300);
  const sent = await json('/v1/agents/v2/messages', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ to: agentGaii, parts: [{ kind: 'text', text: 'One turn about the work.' }] }),
  });
  assert(sent.status === 201, `v2 message: ${sent.status} ${JSON.stringify(sent.body?.error)}`);
  const r = await waiter;
  assert(r.status === 200 && r.body.data.wake.kinds.v2.live === 1, `report: ${r.status} ${JSON.stringify(r.body?.data?.wake)}`);
  const n = await nextNotice(0);
  const messageIdV2 = sent.body.data.message?.messageId ?? sent.body.data.messageId;
  assert(n.status === 200 && n.body.data.kind === 'v2.message' && n.body.data.id === messageIdV2, `notice: ${JSON.stringify(n.body)} sent ${JSON.stringify(sent.body.data).slice(0, 200)}`);
});

await test('The caller cancelling the v2 task reaches the agent as v2.task.updated, counted and queued without a wake of its own', async () => {
  const cancel = await json(`/v1/agents/v2/tasks/${v2TaskId}/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(cancel.status === 200, `cancel: ${cancel.status} ${JSON.stringify(cancel.body?.error)}`);
  // The node marks the update with the task's state, so it is not taken for the assignment the
  // daemon acknowledged under the task id; before, the node skipped it as already acknowledged.
  const n = await nextNotice(WAKE_MS);
  assert(n.status === 200 && n.body.data.kind === 'v2.task.updated' && n.body.data.event.taskId === v2TaskId && n.body.data.event.status === 'cancelled',
    `notice: ${n.status} ${JSON.stringify(n.body)}\n${out.slice(-400)}`);
  assert((await park(500)).status === 204, 'an update woke the agent on its own');
});

await test('A mark on a message the agent wrote reaches it as a reaction notice, counted and queued without a wake of its own', async () => {
  const dm = await json('/v1/messages', { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: JSON.stringify({ to: ownerGhii, body: 'Please confirm the draft.' }) });
  assert(dm.status === 201, `dm: ${dm.status} ${JSON.stringify(dm.body?.error)}`);
  const dmId = dm.body.data.message?.id ?? dm.body.data.message_id;
  const marked = await json(`/v1/messages/${encodeURIComponent(dmId)}/reactions`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ reaction: '✓' }) });
  assert(marked.status === 201, `react: ${marked.status} ${JSON.stringify(marked.body?.error)}`);
  const n = await nextNotice(WAKE_MS);
  assert(n.status === 200 && n.body.data.kind === 'dm.reaction' && n.body.data.event.reaction === '✓' && n.body.data.event.reactorGhii === ownerGhii,
    `notice: ${n.status} ${JSON.stringify(n.body)}`);
  assert((await park(500)).status === 204, 'a mark woke the agent on its own');
  // The update and the mark were counted, and the next wake carries them.
  const waiter = park(WAKE_MS);
  await sleep(300);
  await json(`/v1/agents/${agentName}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ direction: 'inbound', content: 'Anything else?' }) });
  const w = (await waiter).body?.data?.wake;
  assert(w?.kinds.v2.live === 1 && w.kinds.reaction.live === 1 && w.kinds.message.live === 1, `report: ${JSON.stringify(w)}`);
  assert((await nextNotice(0)).status === 204, 'a notice was queued twice');
  assert(!/does not handle/.test(out), `the daemon logged one of these as unknown:\n${out.slice(-600)}`);
});

await end();
