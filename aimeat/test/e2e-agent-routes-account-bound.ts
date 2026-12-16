/**
 * @file test/e2e-agent-routes-account-bound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The top-level agent routes act on the agent and the task they name, and only within the
 *   caller's own account (security review portion 20).
 *
 *   F-80e636f18f: POST /v1/agents/:name/refusals/decline declined another account's refusals when the
 *   path named that account's agent by its whole GAII, and told its agent "no". Now 403, and the
 *   other account's refusals stay open; the owner's own decline still works.
 *   F-2617bdc2c3: the owner's PATCH of a task sent the signed task.updated webhook to the agent the
 *   path named, which could be another account's agent. Now it goes to the task's own agent only.
 *   F-97c8086f67: an app grant holding task:write rated a task and replaced the owner's own rating.
 *   Now 403; the owner and the owner's other agent still rate.
 *   F-139801b64a: a deduplicated create answered the whole existing task to an app grant that may
 *   create work but not read tasks. Now it gets the id, the status and the creation time.
 *   Coherence C1: an agent asking GET /v1/agents/me/skill-bundle/version and /v1/agents/me/ai-keys about
 *   itself got 403 and 404. Now 200, as by its name; another account's agent is still refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-agent-routes-account-bound
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 20).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const APP_HTML = '<!DOCTYPE html><html><body>orders work</body></html>';

/** The note of a refusal is written after the 403 is sent, so a read polls briefly for it. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string): Promise<T> {
    let last: T | undefined;
    for (let i = 0; i < 50; i++) {
        last = await read();
        if (ok(last)) return last;
        await sleep(100);
    }
    throw new Error(`${what}: never true, last read ${JSON.stringify(last).slice(0, 300)}`);
}

// ── A loopback receiver: each agent's webhook posts to its own path ──
interface Delivery { path: string; event: string; body: any }
const received: Delivery[] = [];
const receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c.toString(); });
    req.on('end', () => {
        let body: any;
        try { body = JSON.parse(raw); } catch { body = { _raw: raw }; }
        received.push({ path: req.url ?? '', event: String(req.headers['x-aimeat-event'] ?? ''), body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
    });
});
await new Promise<void>(r => receiver.listen(0, '127.0.0.1', () => r()));
const hookUrl = (path: string) => `http://127.0.0.1:${(receiver.address() as AddressInfo).port}${path}`;
const updatesFor = (path: string, taskId: string) => received.filter(d => d.path === path && d.event === 'task.updated' && d.body?.data?.task_id === taskId);

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let aliceWorker: McpAgent;
let aliceHelper: McpAgent;
let bobAgent: McpAgent;

console.log('\n=== Agent routes stay within the caller\'s account (portion 20) ===\n');

await test('0. setup: alice with a worker and a helper agent, bob with an agent', async () => {
    alice = await registerOwner(BASE, `arb${stamp}a`);
    bob = await registerOwner(BASE, `arb${stamp}b`);
    aliceWorker = await makeAgent(BASE, alice, ['task:read', 'task:write', 'memory:read'], `worker${stamp}`);
    aliceHelper = await makeAgent(BASE, alice, ['task:read', 'task:write', 'memory:read'], `helper${stamp}`);
    bobAgent = await makeAgent(BASE, bob, ['memory:read'], `bobbot${stamp}`);
});


// ── F-80e636f18f: the decline names an agent of the caller's own account ──

const bobRefusals = async () => {
    const r = await json(`/v1/agents/${enc(bobAgent.name)}/refusals`, { headers: auth(bob.token) });
    assert(r.status === 200, `bob reads his agent's refusals: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.refusals as Array<{ needed: string[]; declined?: boolean }>;
};

await test('1a. bob\'s agent is refused a call, and the refusal is open on bob\'s side', async () => {
    const r = await json('/v1/ai-transparency/mine', { headers: auth(bobAgent.token) });
    expectRefusal(r, 403, 'SCOPE_DENIED');
    const open = await eventually(bobRefusals, list => list.length > 0, 'bob\'s agent has a refusal');
    assert(open.every(f => f.declined !== true), `a fresh refusal is not declined: ${JSON.stringify(open)}`);
});

await test('1b. alice declines bob\'s refusals by his agent\'s whole GAII: 403, and bob\'s refusals stay open', async () => {
    const r = await json(`/v1/agents/${enc(bobAgent.gaii)}/refusals/decline`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    expectRefusal(r, 403, 'ACCESS_DENIED');
    const after = await bobRefusals();
    assert(after.length > 0 && after.every(f => f.declined !== true), `bob's refusals after alice's call: ${JSON.stringify(after)}`);
});

await test('1c. an agent identity that does not exist answers the same 403, not 404', async () => {
    const r = await json(`/v1/agents/${enc(`ghost${stamp}#${bob.name}@${bobAgent.gaii.split('@')[1]}`)}/refusals/decline`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    expectRefusal(r, 403, 'ACCESS_DENIED');
    const after = await bobRefusals();
    assert(after.every(f => f.declined !== true), `bob's refusals: ${JSON.stringify(after)}`);
});

await test('1d. use kept: bob declines his own agent\'s refusals, and his agent reads them declined', async () => {
    const r = await json(`/v1/agents/${enc(bobAgent.name)}/refusals/decline`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(r.status === 200 && r.body.data.declined >= 1, `bob's own decline: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const own = await json(`/v1/agents/${enc(bobAgent.name)}/refusals`, { headers: auth(bobAgent.token) });
    assert(own.status === 200 && (own.body.data.refusals as Array<{ declined?: boolean }>).some(f => f.declined === true), `the agent's read: ${JSON.stringify(own.body).slice(0, 300)}`);
});

// ── F-2617bdc2c3: the owner's PATCH tells the task's own agent ──

let patchTaskId = '';
await test('2a. both agents have a webhook; alice queues a task on her worker', async () => {
    const a = await json(`/v1/agents/${enc(aliceWorker.name)}/webhook`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ url: hookUrl('/alice') }) });
    assert(a.status === 200, `alice webhook: ${a.status} ${JSON.stringify(a.body?.error)}`);
    const b = await json(`/v1/agents/${enc(bobAgent.name)}/webhook`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ url: hookUrl('/bob') }) });
    assert(b.status === 200, `bob webhook: ${b.status} ${JSON.stringify(b.body?.error)}`);
    const t = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title: `Plan ${stamp}`, status: 'queued' }) });
    assert(t.status === 201, `task: ${t.status} ${JSON.stringify(t.body?.error)}`);
    patchTaskId = t.body.data.task.id;
});

await test('2b. alice PATCHes her task through bob\'s agent\'s path: bob\'s agent gets no task.updated, alice\'s worker does', async () => {
    const r = await json(`/v1/agents/${enc(bobAgent.gaii)}/tasks/${patchTaskId}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ title: `Injected ${stamp}` }) });
    assert(r.status === 200, `PATCH: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const own = await eventually(async () => updatesFor('/alice', patchTaskId), list => list.length > 0, 'the worker\'s task.updated');
    assert(own[0].body.data.title === `Injected ${stamp}`, `the worker's event: ${JSON.stringify(own[0].body).slice(0, 300)}`);
    await sleep(500);
    assert(updatesFor('/bob', patchTaskId).length === 0, `bob's agent got alice's event: ${JSON.stringify(updatesFor('/bob', patchTaskId))}`);
    const read = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${patchTaskId}`, { headers: auth(alice.token) });
    assert(read.status === 200 && read.body.data.task.title === `Injected ${stamp}`, `alice's task after PATCH: ${JSON.stringify(read.body).slice(0, 200)}`);
});

// ── F-97c8086f67: an app grant does not rate ──

let doneTaskId = '';
let rwApp = '';
await test('3a. setup: a done task on alice\'s worker, rated by alice, and an app grant with task:read and task:write', async () => {
    const t = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title: `Poem ${stamp}`, status: 'queued' }) });
    assert(t.status === 201, `task: ${t.status} ${JSON.stringify(t.body?.error)}`);
    doneTaskId = t.body.data.task.id;
    const s = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/start`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(s.status === 200, `start: ${s.status} ${JSON.stringify(s.body?.error)}`);
    const c = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/complete`, { method: 'POST', headers: auth(aliceWorker.token), body: JSON.stringify({ message: 'done' }) });
    assert(c.status === 200, `complete: ${c.status} ${JSON.stringify(c.body?.error)}`);
    const rate = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/rate`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ stars: 5, context: 'creative' }) });
    assert(rate.status === 200 && rate.body.data.task.rating.raterType === 'human-owner', `alice's rating: ${rate.status} ${JSON.stringify(rate.body).slice(0, 300)}`);
    rwApp = await appGrantToken(alice, `arb${stamp}rw.html`, 'task:read task:write', APP_HTML, BASE);
});

const storedRating = async () => {
    const r = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}`, { headers: auth(alice.token) });
    assert(r.status === 200, `read task: ${r.status}`);
    return r.body.data.task.rating as { stars: number; raterType: string };
};

await test('3b. the app grant rates the task: 403, and alice\'s own rating stays', async () => {
    const r = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/rate`, { method: 'POST', headers: auth(rwApp), body: JSON.stringify({ stars: 1, context: 'creative' }) });
    expectRefusal(r, 403, 'ACCESS_DENIED');
    const kept = await storedRating();
    assert(kept.stars === 5 && kept.raterType === 'human-owner', `rating after the app's call: ${JSON.stringify(kept)}`);
});

await test('3c. use kept: alice\'s other agent rates the task, and the rating is its', async () => {
    const r = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/rate`, { method: 'POST', headers: auth(aliceHelper.token), body: JSON.stringify({ stars: 4, context: 'creative' }) });
    assert(r.status === 200, `the helper's rating: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const now = await storedRating();
    assert(now.stars === 4 && now.raterType === 'agent', `rating after the helper: ${JSON.stringify(now)}`);
});

await test('3d. the task\'s own agent still may not rate itself', async () => {
    const r = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${doneTaskId}/rate`, { method: 'POST', headers: auth(aliceWorker.token), body: JSON.stringify({ stars: 5, context: 'creative' }) });
    expectRefusal(r, 403, 'FORBIDDEN');
    assert((await storedRating()).stars === 4, 'the self-rating changed the rating');
});

// ── F-139801b64a: a deduplicated create answers what the caller may read ──

const KEY = `dedupe-${stamp}`;
let liveTaskId = '';
await test('4a. alice orders work with an idempotency key; an app that may only create work orders the same', async () => {
    const t = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title: `Secret plan ${stamp}`, description: 'The quarterly numbers', idempotency_key: KEY }) });
    assert(t.status === 201, `alice's order: ${t.status} ${JSON.stringify(t.body?.error)}`);
    liveTaskId = t.body.data.task.id;
    const writeOnly = await appGrantToken(alice, `arb${stamp}w.html`, 'task:write', APP_HTML, BASE);
    const d = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { method: 'POST', headers: auth(writeOnly), body: JSON.stringify({ title: 'Anything', idempotency_key: KEY }) });
    assert(d.status === 200 && d.body.data.deduplicated === true && d.body.data.existing_task_id === liveTaskId, `dedupe: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
    const task = d.body.data.task as Record<string, unknown>;
    assert(task.id === liveTaskId && typeof task.status === 'string', `the handle: ${JSON.stringify(task)}`);
    assert(task.title === undefined && task.description === undefined, `the app read the task it may not read: ${JSON.stringify(task).slice(0, 300)}`);
    const list = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { headers: auth(writeOnly) });
    expectRefusal(list, 403);
    // Read back as alice: her task is as she wrote it, and the app's call queued no second one.
    const read = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks/${liveTaskId}`, { headers: auth(alice.token) });
    assert(read.status === 200 && read.body.data.task.title === `Secret plan ${stamp}`, `alice's task: ${read.status} ${JSON.stringify(read.body?.data?.task).slice(0, 200)}`);
    const mine = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks?q=${enc('Anything')}`, { headers: auth(alice.token) });
    assert(mine.status === 200 && mine.body.data.total === 0, `the app's call queued a task: ${JSON.stringify(mine.body?.data).slice(0, 200)}`);
});

await test('4b. use kept: alice ordering the same again gets the whole task', async () => {
    const d = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title: `Secret plan ${stamp}`, idempotency_key: KEY }) });
    assert(d.status === 200 && d.body.data.deduplicated === true, `dedupe: ${d.status}`);
    assert(d.body.data.task.title === `Secret plan ${stamp}` && d.body.data.task.description === 'The quarterly numbers', `alice's answer: ${JSON.stringify(d.body.data.task).slice(0, 300)}`);
    const list = await json(`/v1/agents/${enc(aliceWorker.name)}/tasks?q=${enc(`Secret plan ${stamp}`)}`, { headers: auth(alice.token) });
    assert(list.status === 200 && list.body.data.total === 1, `one task with that title: ${JSON.stringify(list.body?.data).slice(0, 200)}`);
});

// ── Coherence C1: /v1/agents/me/... reaches the agent's own skill bundle and AI settings ──

await test('5a. the worker reads its own skill bundle version and AI settings through /v1/agents/me', async () => {
    const v = await json('/v1/agents/me/skill-bundle/version', { headers: auth(aliceWorker.token) });
    assert(v.status === 200 && typeof v.body.data.version === 'string', `me/skill-bundle/version: ${v.status} ${JSON.stringify(v.body).slice(0, 300)}`);
    const byName = await json(`/v1/agents/${enc(aliceWorker.name)}/skill-bundle/version`, { headers: auth(aliceWorker.token) });
    assert(byName.status === 200 && byName.body.data.version === v.body.data.version, `by name: ${byName.status}`);
    const k = await json('/v1/agents/me/ai-keys', { headers: auth(aliceWorker.token) });
    assert(k.status === 200 && k.body.data.agent === aliceWorker.name, `me/ai-keys: ${k.status} ${JSON.stringify(k.body).slice(0, 300)}`);
    const kn = await json(`/v1/agents/${enc(aliceWorker.name)}/ai-keys`, { headers: auth(aliceWorker.token) });
    assert(kn.status === 200 && kn.body.data.agent === aliceWorker.name, `ai-keys by name: ${kn.status}`);
});

await test('5b. alice in person reads her worker\'s bundle by its whole GAII; another account\'s agent stays refused', async () => {
    const own = await json(`/v1/agents/${enc(aliceWorker.gaii)}/skill-bundle/version`, { headers: auth(alice.token) });
    assert(own.status === 200, `alice by whole GAII: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const other = await json(`/v1/agents/${enc(bobAgent.gaii)}/skill-bundle/version`, { headers: auth(alice.token) });
    expectRefusal(other, 403, 'ACCESS_DENIED');
    const otherByAgent = await json(`/v1/agents/${enc(bobAgent.gaii)}/skill-bundle/version`, { headers: auth(aliceWorker.token) });
    expectRefusal(otherByAgent, 403, 'ACCESS_DENIED');
    const keys = await json(`/v1/agents/${enc(bobAgent.gaii)}/ai-keys`, { headers: auth(alice.token) });
    expectRefusal(keys, 404, 'NOT_FOUND');
    const bobKeys = await json(`/v1/agents/${enc(bobAgent.name)}/ai-keys`, { headers: auth(bob.token) });
    assert(bobKeys.status === 200 && bobKeys.body.data.agent === bobAgent.name, `bob's own read after alice's: ${bobKeys.status}`);
});

receiver.close();
finish();
