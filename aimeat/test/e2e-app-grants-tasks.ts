/**
 * @file e2e-app-grants-tasks.ts
 * @description E2E for the app-grant TASK + WORKFLOW capability (control-plane apps, e.g. AGENCY).
 *   Proves an H-2 app grant can drive its OWN owner's agents with explicit consent, and nothing
 *   more: an app holding task:write may CREATE + START tasks for its owner's agents; task:read may
 *   LIST/GET/read events; workflow:read/write reach the owner's own workflows. An app WITHOUT the
 *   scope is 403 SCOPE_DENIED; an app can never reach an agent outside its owner's namespace. A task
 *   the owner holds without an agent (an order of an app's tool) asks the app for the same words.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx \
 *   test/run-e2e-ci.ts --test=e2e-app-grants-tasks
 * @version-history
 *   2027-01-02 — Phase 6: a task held by the owner. Phase 5 reads as owner2, whose agent has the same
 *     name, and looks at that agent's list; it asked a third account and skipped when none was made.
 *   2026-12-26 — Another account's task reads as missing: 404, was 403 (consumer accounts phase 3).
 *   2026-12-15 — Rule 2b: after the refused create the owner's task list holds no such task.
 *   v1.3.0 — 2026-11-15 — Audit M122: an app with workflow:read and the step words but not
 *     workflow:write is refused PUT and DELETE, and the owner's read-back is unchanged.
 *   v1.2.0 — 2026-10-09 — ext:invoke is an app word: an app granted it with workflow:write saves and
 *     runs a workflow with an extension step, and without it the save is refused naming the word.
 *   v1.1.0 — 2026-09-26 — work:request is an app word: an app granted it with workflow:write saves a
 *     workflow with an agent step, and without it the save is refused naming the word.
 *   v1.0.0 — 2026-07-07 — Initial (TARGET-006 AGENCY: task and workflow app-grant scopes).
 */
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner as registerPasswordOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test, expectHiddenFromOther } from './helpers/harness.js';

const owner = `taskgrant${Date.now() % 100000}`;
const owner2 = `taskgrant${(Date.now() + 7) % 100000}b`;
const FILENAME = 'agency-demo.html';
const REDIRECT = 'http://localhost:9922/callback';
const AGENT = 'commandbot';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

// PKCE (reused across grants — each authorize→consent mints its own single-use code)
const codeVerifier = randomBytes(32).toString('base64url');
const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

let ownerToken = '';
let owner2Token = '';

/** Register an owner and return its owner JWT. */
async function registerOwner(name: string): Promise<string> {
    return (await registerPasswordOwner(BASE, name)).token;
}

/** Run the full app-grant flow for `scopes` and return the app access token. */
async function grantApp(scopes: string[]): Promise<string> {
    const q = new URLSearchParams({
        app: `${owner}/${FILENAME}`, response_type: 'code', scope: scopes.join(' '),
        redirect_uri: REDIRECT, state: 'x', code_challenge: codeChallenge, code_challenge_method: 'S256',
    });
    const auth = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    assert(auth.status === 302, `authorize: ${auth.status}`);
    const rid = decodeURIComponent(/req=([^&]+)/.exec(auth.headers.get('location') ?? '')![1]);
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ request_id: rid }),
    });
    assert(con.status === 200 && con.body.ok, `consent: ${con.status} ${JSON.stringify(con.body)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: REDIRECT }),
    });
    assert(tok.status === 200 && tok.body.ok, `token: ${tok.status} ${JSON.stringify(tok.body)}`);
    return tok.body.data.access_token;
}

const createBody = (title: string) => JSON.stringify({
    title, description: 'Task created by a control-plane app on the owner\'s behalf',
    scope: [{ name: 'target', value: 'https://example.com', type: 'url' }],
    rules: ['stay in scope'],
    verification: { user_expects: 'a result', technical_checks: ['check-1'] },
    todos: [{ id: 't-1', order: 1, title: 'Do the thing', environment: 'agent', verification: 'output present' }],
    status: 'queued',
});

let appFull = '';   // task:read task:write workflow:read workflow:write
let appReadOnly = ''; // memory:read only (no task/workflow scopes)
let taskId = '';

async function main() {
    console.log('\n=== App Grant Tasks/Workflows (control-plane) E2E ===\n');

    console.log('Phase 0: Setup — owners, agent, published app, grants');
    await test('register owner + owner2 + agent + publish app', async () => {
        ownerToken = await registerOwner(owner);
        owner2Token = await registerOwner(owner2);
        // owner2 gets an agent with the SAME name to prove cross-owner confinement later.
        const a2 = await json('/v1/agents', {
            method: 'POST', headers: { Authorization: `Bearer ${owner2Token}` },
            body: JSON.stringify({ name: AGENT, owner: owner2, capabilities: ['memory'] }),
        });
        assert(a2.status === 201, `owner2 agent: ${a2.status} ${JSON.stringify(a2.body)}`);
        const a1 = await json('/v1/agents', {
            method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ name: AGENT, owner, capabilities: ['memory'] }),
        });
        assert(a1.status === 201, `owner agent: ${a1.status} ${JSON.stringify(a1.body)}`);
        const pub = await json('/v1/apps', {
            method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ filename: FILENAME, content: b64('<!DOCTYPE html><html><body>agency</body></html>'), name: 'AGENCY Demo', description: 'control plane', category: 'utility' }),
        });
        assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    });

    await test('mint two app grants: full (task+workflow) and read-only (memory:read)', async () => {
        appFull = await grantApp(['task:read', 'task:write', 'workflow:read', 'workflow:write']);
        appReadOnly = await grantApp(['memory:read']);
        assert(!!appFull && !!appReadOnly, 'both app tokens issued');
    });

    console.log('\nPhase 1: task:write — an app creates + starts a task for its OWN owner\'s agent');
    await test('app (task:write) CREATES a queued task → 201', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks`, {
            method: 'POST', headers: { Authorization: `Bearer ${appFull}` }, body: createBody('Command run 1'),
        });
        assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.data.task.status === 'queued', `status: ${r.body.data.task.status}`);
        taskId = r.body.data.task.id;
        assert(!!taskId, 'task id present');
    });

    await test('the created task is attributed to the OWNER (owner session sees it)', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks/${taskId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(r.status === 200 && r.body.data.task.id === taskId, `owner sees app-created task: ${r.status}`);
    });

    console.log('\nPhase 2: task:read — the app reads runs, detail, events');
    await test('app (task:read) LISTS the agent\'s tasks and sees the created one', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks`, { headers: { Authorization: `Bearer ${appFull}` } });
        assert(r.status === 200, `list: ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.data.tasks.some((t: any) => t.id === taskId), 'created task in the app\'s list');
    });

    await test('app (task:read) reads task DETAIL + EVENTS → 200', async () => {
        const d = await json(`/v1/agents/${AGENT}/tasks/${taskId}`, { headers: { Authorization: `Bearer ${appFull}` } });
        assert(d.status === 200 && d.body.data.task.id === taskId, `detail: ${d.status}`);
        const e = await json(`/v1/agents/${AGENT}/tasks/${taskId}/events`, { headers: { Authorization: `Bearer ${appFull}` } });
        assert(e.status === 200, `events: ${e.status} ${JSON.stringify(e.body)}`);
    });

    await test('app (task:write) STARTS the task → 200, status active (AJA HETI)', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks/${taskId}/start`, {
            method: 'POST', headers: { Authorization: `Bearer ${appFull}` },
        });
        assert(r.status === 200, `start: ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.data.task.status === 'active', `status after start: ${r.body.data.task.status}`);
    });

    console.log('\nPhase 3: workflow:read — the app reaches its own owner\'s workflows');
    await test('app (workflow:read) may GET /v1/workflows → 200', async () => {
        const r = await json('/v1/workflows', { headers: { Authorization: `Bearer ${appFull}` } });
        assert(r.status === 200, `workflows list: ${r.status} ${JSON.stringify(r.body)}`);
    });

    console.log('\nPhase 3b: work:request — the app gives an agent work through a workflow step');
    await test('an app granted workflow:write and work:request saves a new workflow with an agent step', async () => {
        // The step names the owner's agent and one of its offers, so the agent publishes one first.
        const offers = await json(`/v1/agents/${AGENT}/offers`, {
            method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ offers: [{
                id: 'fetch', title: 'Fetch', ask: 'fetch the material',
                deliverable: { format: 'document', location: { key: 'agency.raw' } },
                required_to_function: { kind: 'deterministic', key: 'agency.go', op: 'exists' },
                success_signal: { kind: 'deterministic', key: 'agency.raw', op: 'nonempty' },
            }] }),
        });
        assert(offers.status === 200, `offers: ${offers.status} ${JSON.stringify(offers.body)}`);
        const flow = {
            title: 'Agency flow', description: 'the app gives the agent work', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
            steps: [{ id: 'fetch', agent: AGENT, offer: 'fetch', description: 'Fetch', required_to_function: 'none', timeout_min: 10 }],
        };
        // Without the word, the save is refused and names it: an agent step gives an agent work.
        const refused = await json('/v1/workflows/agency-flow', { method: 'PUT', headers: { Authorization: `Bearer ${appFull}` }, body: JSON.stringify(flow) });
        assert(refused.status === 403 && /work:request/.test(refused.body?.error?.message ?? ''), `without work:request: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
        // The owner approves the word in the ordinary consent window, and the same save goes through.
        const giver = await grantApp(['workflow:read', 'workflow:write', 'work:request', 'memory:read']);
        const saved = await json('/v1/workflows/agency-flow', { method: 'PUT', headers: { Authorization: `Bearer ${giver}` }, body: JSON.stringify(flow) });
        assert(saved.status === 200 && saved.body.data.savedBy?.kind === 'app', `with work:request: ${saved.status} ${JSON.stringify(saved.body.error ?? saved.body.data?.savedBy)}`);
        // An app with every word this save costs but workflow:write is refused PUT and DELETE, and
        // the owner reads the workflow unchanged (a gate lowered to workflow:read lets both through).
        const noWrite = await grantApp(['workflow:read', 'work:request', 'memory:read']);
        const read = () => json('/v1/workflows/agency-flow', { headers: { Authorization: `Bearer ${ownerToken}` } });
        const kept = JSON.stringify((await read()).body.data);
        for (const method of ['PUT', 'DELETE']) {
            const r = await json('/v1/workflows/agency-flow', { method, headers: { Authorization: `Bearer ${noWrite}` }, ...(method === 'PUT' ? { body: JSON.stringify({ ...flow, description: 'rewritten' }) } : {}) });
            assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED' && /workflow:write/.test(r.body?.error?.message ?? ''),
                `${method} without workflow:write: expected 403 SCOPE_DENIED naming workflow:write, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
        const after = await read();
        assert(after.status === 200 && JSON.stringify(after.body.data) === kept, 'the refused PUT and DELETE left the workflow unchanged');
    });

    console.log('\nPhase 3c: ext:invoke — the app runs the owner\'s extension through a workflow step');
    await test('an app granted workflow:write and ext:invoke saves and runs a workflow with an extension step', async () => {
        // The owner's own extension, one action that answers without reaching anything.
        const ext = `grantext${Date.now() % 100000}`;
        const scripts = { ping: 'export default async function (ctx, input) { return { pong: true, at: input.at || null }; }' };
        // The manifest is YAML text, and JSON is YAML.
        const manifest = JSON.stringify({ metadata: { name: ext, version: '1.0.0', description: 'app grant ext e2e', author: 'e2e' },
            actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'ping' }] });
        const inst = await json('/v1/extensions', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ manifest, scripts }) });
        assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
        const act = await json(`/v1/extensions/${ext}/activate`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(act.status === 200, `activate: ${act.status}`);
        const flow = {
            title: 'Extension flow', description: 'the app runs the owner\'s extension', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
            steps: [{ id: 'ping', description: 'Ping', required_to_function: 'none',
                action: { kind: 'extension', extension: ext, action: 'ping', input: { at: 'e2e' }, result_to_key: 'grantext.pong' },
                success_signal: { kind: 'deterministic', key: 'grantext.pong', op: 'exists' } }],
        };
        // HOLE: before this change ext:invoke was not an app word, so no owner could grant it and an
        // app could not save this workflow at all (authorize answered 400 for the word).
        const without = await grantApp(['workflow:read', 'workflow:write', 'memory:read']);
        const refused = await json('/v1/workflows/ext-flow', { method: 'PUT', headers: { Authorization: `Bearer ${without}` }, body: JSON.stringify(flow) });
        assert(refused.status === 403 && /ext:invoke/.test(refused.body?.error?.message ?? ''), `without ext:invoke: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
        const runner = await grantApp(['workflow:read', 'workflow:write', 'memory:read', 'ext:invoke']);
        const saved = await json('/v1/workflows/ext-flow', { method: 'PUT', headers: { Authorization: `Bearer ${runner}` }, body: JSON.stringify(flow) });
        assert(saved.status === 200 && saved.body.data.savedBy?.kind === 'app', `save with ext:invoke: ${saved.status} ${JSON.stringify(saved.body.error ?? saved.body.data?.savedBy)}`);
        const started = await json('/v1/workflows/ext-flow/run', { method: 'POST', headers: { Authorization: `Bearer ${runner}` }, body: JSON.stringify({ mode: 'full' }) });
        const runId = started.body?.data?.run?.runId ?? started.body?.data?.runId;
        assert(started.status === 200 && !!runId, `run: ${started.status} ${JSON.stringify(started.body?.error ?? started.body?.data)}`);
        let run: any = null;
        for (let i = 0; i < 60; i++) {
            const r = await json(`/v1/workflows/ext-flow/runs/${runId}`, { headers: { Authorization: `Bearer ${runner}` } });
            run = r.body?.data?.run ?? r.body?.data;
            if (run && !['running', 'waiting-step'].includes(run.status)) break;
            await new Promise(res => setTimeout(res, 250));
        }
        assert(run?.status === 'done', `run status: ${run?.status} ${JSON.stringify(run?.steps ?? run)}`);
        const pong = await json('/v1/memory/grantext.pong', { headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(pong.status === 200 && JSON.stringify(pong.body.data.value).includes('pong'), `result: ${pong.status} ${JSON.stringify(pong.body.data?.value)}`);
    });

    console.log('\nPhase 4: least-privilege — no scope, no access');
    await test('app WITHOUT task:write may NOT create a task → 403 SCOPE_DENIED', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks`, {
            method: 'POST', headers: { Authorization: `Bearer ${appReadOnly}` }, body: createBody('should fail'),
        });
        assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body?.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${r.body?.error?.code}`);
        const list = await json(`/v1/agents/${AGENT}/tasks`, { headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(list.status === 200 && !JSON.stringify(list.body.data).includes('should fail'), `the refused task is on the owner's list: ${list.status} ${JSON.stringify(list.body).slice(0, 300)}`);
    });

    await test('app WITHOUT task:read may NOT list tasks → 403 SCOPE_DENIED', async () => {
        const r = await json(`/v1/agents/${AGENT}/tasks`, { headers: { Authorization: `Bearer ${appReadOnly}` } });
        assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body?.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${r.body?.error?.code}`);
    });

    await test('app WITHOUT workflow:read may NOT list workflows → 403', async () => {
        const r = await json('/v1/workflows', { headers: { Authorization: `Bearer ${appReadOnly}` } });
        assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
    });

    console.log('\nPhase 5: cross-owner confinement — the app is bound to its OWN owner\'s namespace');
    await test('app can only ever address its own owner\'s agent (owner2\'s same-named agent is unreachable)', async () => {
        // owner2 also has an agent named `commandbot`, but the app grant is owner1\'s. The task route
        // builds the target GAII under the app\'s OWN owner, so this create lands on owner1\'s agent
        // (its own), never owner2\'s — proven by the created task appearing in owner1\'s namespace.
        const r = await json(`/v1/agents/${AGENT}/tasks`, {
            method: 'POST', headers: { Authorization: `Bearer ${appFull}` }, body: createBody('own-owner only'),
        });
        assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body)}`);
        const id = r.body.data.task.id;
        // owner1 sees it; owner2, whose own agent has the same name, does NOT.
        const seenByOwner1 = await json(`/v1/agents/${AGENT}/tasks/${id}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(seenByOwner1.status === 200, `owner1 sees its task: ${seenByOwner1.status}`);
        const seenByOther = await json(`/v1/agents/${AGENT}/tasks/${id}`, { headers: { Authorization: `Bearer ${owner2Token}` } });
        expectHiddenFromOther(seenByOther, `another owner cannot read it: ${seenByOther.status}`);
        // Nor is it on the list of owner2's agent of that name, which is where a create bound to the
        // wrong owner would have put it.
        const othersList = await json(`/v1/agents/${AGENT}/tasks`, { headers: { Authorization: `Bearer ${owner2Token}` } });
        assert(othersList.status === 200 && Array.isArray(othersList.body.data.tasks), `owner2's list: ${othersList.status} ${JSON.stringify(othersList.body).slice(0, 300)}`);
        assert(!JSON.stringify(othersList.body.data.tasks).includes('own-owner only'), 'the task is on the list of owner2\'s same-named agent');
    });

    await test('app creating for a NON-EXISTENT agent name is confined (404, never another namespace)', async () => {
        const r = await json(`/v1/agents/no-such-agent-xyz/tasks`, {
            method: 'POST', headers: { Authorization: `Bearer ${appFull}` }, body: createBody('nope'),
        });
        assert(r.status === 404, `expected 404 for unknown agent, got ${r.status} ${JSON.stringify(r.body)}`);
    });

    console.log('\nPhase 6: a task the owner holds without an agent — the app needs the same words');
    /** owner2 buys an app tool that names no agent, so the order's task is held by the owner (the seller). */
    async function orderTask(): Promise<string> {
        const buy = await json('/v1/commerce/checkout-sessions', {
            method: 'POST', headers: { Authorization: `Bearer ${owner2Token}` },
            body: JSON.stringify({ items: [{ kind: 'app-tool', app: `${owner}/${FILENAME}`, tool: 'by-hand', input: { brief: 'for the seller only' } }] }),
        });
        assert(buy.status === 201, `checkout: ${buy.status} ${JSON.stringify(buy.body.error)}`);
        const done = await json(`/v1/commerce/checkout-sessions/${buy.body.data.session.id}/complete`, { method: 'POST', headers: { Authorization: `Bearer ${owner2Token}` }, body: '{}' });
        assert(done.status === 200 && done.body.data.session.fulfillment?.taskIds?.length === 1, `order: ${done.status} ${JSON.stringify(done.body.error ?? done.body.data?.session?.fulfillment)}`);
        return done.body.data.session.fulfillment.taskIds[0];
    }
    const at = (id: string, leaf = '') => `/v1/agents/${AGENT}/tasks/${id}${leaf}`;
    const as = (token: string, method: string, path: string, body?: unknown) =>
        json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    /** The task as its owner reads it, with its events. */
    const asOwner = async (id: string) => {
        const t = await as(ownerToken, 'GET', at(id)), e = await as(ownerToken, 'GET', at(id, '/events'));
        assert(t.status === 200 && e.status === 200, `the owner reads the order's task: ${t.status} ${e.status}`);
        return { task: t.body.data.task, all: JSON.stringify([t.body.data.task, e.body.data]) };
    };
    const needs = (r: { status: number; body: any }, scope: string, what: string) => assert(
        r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED' && r.body?.error?.details?.required_permission === scope,
        `${what} without ${scope}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const todos = [{ id: 't-1', order: 1, title: 'Write the brief', environment: 'agent', verification: 'a brief' }];

    await test('setup: the owner\'s app sells a tool that names no agent', async () => {
        const put = await as(ownerToken, 'POST', '/v1/memory', {
            key: `apps.${FILENAME}.tools`, visibility: 'public',
            value: { tools: [{ name: 'by-hand', description: 'The seller does this one', tollMorsels: 1 }] },
        });
        assert(put.status === 201, `manifest: ${put.status} ${JSON.stringify(put.body.error)}`);
    });

    await test('an app without task:write changes nothing on it, queued or active, and is told the word', async () => {
        const id = await orderTask();
        const queued = await asOwner(id);
        assert(queued.task.agentGaii === queued.task.ownerGaii && queued.task.status === 'queued', `held by the owner: ${JSON.stringify([queued.task.agentGaii, queued.task.status])}`);
        // task:read opens the reads and none of the writes, so the refusal is about the word and not about the app.
        const reader = await grantApp(['task:read']);
        for (const token of [appReadOnly, reader]) {
            needs(await as(token, 'PATCH', at(id), { title: 'rewritten' }), 'task:write', 'PATCH');
            needs(await as(token, 'POST', at(id, '/propose-todos'), { todos }), 'task:write', 'propose-todos');
            needs(await as(token, 'POST', at(id, '/decline'), { reason: 'no' }), 'task:write', 'decline');
        }
        assert((await asOwner(id)).all === queued.all, 'the refused calls changed the queued task');

        const plan = await as(ownerToken, 'PATCH', at(id), { todos });
        assert(plan.status === 200, `the owner writes the plan: ${plan.status} ${JSON.stringify(plan.body.error)}`);
        const started = await as(ownerToken, 'POST', at(id, '/start'));
        assert(started.status === 200, `the owner starts it: ${started.status} ${JSON.stringify(started.body.error)}`);
        const active = await asOwner(id);
        assert(active.task.status === 'active' && active.task.todos.length === 1, `active with its plan: ${JSON.stringify([active.task.status, active.task.todos])}`);
        needs(await as(reader, 'POST', at(id, '/event'), { type: 'progress', message: 'x' }), 'task:write', 'event');
        needs(await as(reader, 'PATCH', at(id, `/todos/${active.task.todos[0].id}`), { status: 'done' }), 'task:write', 'todo');
        needs(await as(reader, 'POST', at(id, '/complete'), { message: 'done' }), 'task:write', 'complete');
        needs(await as(reader, 'POST', at(id, '/fail'), { message: 'failed' }), 'task:write', 'fail');
        assert((await asOwner(id)).all === active.all, 'the refused calls changed the active task');
    });

    await test('an app without task:read does not read it or its events; with task:read it does', async () => {
        const id = await orderTask();
        const writer = await grantApp(['task:write']);
        const reader = await grantApp(['task:read']);
        for (const [token, leaf] of [[appReadOnly, ''], [appReadOnly, '/events'], [writer, ''], [writer, '/events']] as const) {
            const r = await as(token, 'GET', at(id, leaf));
            assert(r.status === 403 && !JSON.stringify(r.body).includes('for the seller only'), `read ${leaf || 'detail'}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        }
        const detail = await as(reader, 'GET', at(id));
        assert(detail.status === 200 && JSON.stringify(detail.body.data.task).includes('for the seller only'), `task:read reads it: ${detail.status} ${JSON.stringify(detail.body).slice(0, 300)}`);
        assert((await as(reader, 'GET', at(id, '/events'))).status === 200, 'task:read reads the events');
    });

    await test('kept: an app with task:write works the order through to done, and the owner reads the result', async () => {
        const id = await orderTask();
        const started = await as(appFull, 'POST', at(id, '/start'));
        assert(started.status === 200, `start: ${started.status} ${JSON.stringify(started.body.error)}`);
        const event = await as(appFull, 'POST', at(id, '/event'), { type: 'progress', message: 'half way' });
        assert(event.status === 201, `event: ${event.status} ${JSON.stringify(event.body.error)}`);
        const done = await as(appFull, 'POST', at(id, '/complete'), { message: 'The brief is written.' });
        assert(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.body.error)}`);
        const read = await asOwner(id);
        assert(read.task.status === 'done' && read.all.includes('half way') && read.all.includes('The brief is written.'), `the owner reads: ${read.all.slice(0, 400)}`);
    });

    finish();
}

main();
