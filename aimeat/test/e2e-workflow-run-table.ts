/**
 * @file test/e2e-workflow-run-table.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for workflow runs in their own table (storage/types/workflow-runs.ts, workflow
 *   pipelines plan landing L1): a run is a row and no memory key, survives a restart of the node and
 *   still advances, a run a node recorded in memory before the update is moved to the table at start
 *   and served by the run route, a key that is no run stays as it was and is ONE incident on the
 *   Security page (no second one at the next start), the operator's "delete" puts that key in its
 *   account's bin, and another account reads none of these runs.
 *
 *   WHY IT OWNS ITS NODE. The move happens at start, so the honest test is one database started three
 *   times, with the suite writing what an older node left between the first two starts. It runs its
 *   own node on the run's backend (test/helpers/own-node-db.ts), on port 28521.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-run-table
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-run-table
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { createStorage } from '../src/storage/storage-factory.js';

const PORT = 28521;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);
const NODE_ID = `aimeat-test-001-wrt${STAMP}`;
const WF = 'gate-flow';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); } catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const short = (v: unknown): string => String(JSON.stringify(v)).slice(0, 400);

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) as Body : { _raw: text } };
}

const db = await ownNodeDb(`wrt-${PORT}`);
let node: ChildProcess | null = null;
let log = '';

function nodeEnv(): NodeJS.ProcessEnv {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete env[k];
    Object.assign(env, db.env, {
        AIMEAT_PORT: String(PORT),
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_ADMIN_PASSWORD: `Wrt-Admin-${STAMP}-Pw!`,
        AIMEAT_LOG_LEVEL: 'info',
        AIMEAT_SMTP_HOST: '',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    });
    return env as NodeJS.ProcessEnv;
}

async function startNode(): Promise<void> {
    log = '';
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env: nodeEnv(), stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    node.stdout?.on('data', (d: Buffer) => { log += d.toString(); });
    node.stderr?.on('data', (d: Buffer) => { log += d.toString(); });
    await waitForServer(node, BASE, { label: 'the run-table node' });
}

async function stopNode(): Promise<void> {
    const running = (n: ChildProcess) => n.exitCode === null && n.signalCode === null;
    if (!node || !running(node)) return;
    const exited = once(node, 'exit');
    node.kill('SIGTERM');
    await Promise.race([exited, new Promise(r => setTimeout(r, 10_000))]);
    if (running(node)) { node.kill('SIGKILL'); await exited; }
    for (let i = 0; i < 100; i++) {
        try { await fetch(`${BASE}/v1/build`, { signal: AbortSignal.timeout(1000) }); } catch { return; }
        await new Promise(r => setTimeout(r, 150));
    }
}

/** The node's own data while it is stopped. */
async function withStorage<T>(fn: (s: Awaited<ReturnType<typeof createStorage>>) => Promise<T>): Promise<T> {
    const storage = db.provider === 'postgres-kysely'
        ? await createStorage({ provider: 'postgres-kysely', dbUrl: db.dbUrl })
        : await createStorage({ provider: 'sqlite', sqlitePath: db.sqlitePath });
    try { return await fn(storage); }
    finally { await (storage as unknown as { close?: () => unknown }).close?.(); }
}

/** A workflow with one question to its owner: a run of it parks until the owner answers. */
const WORKFLOW = {
    title: { en_US: 'Gate' }, description: { en_US: 'one question' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
        id: 'gate', description: { en_US: 'Owner approval' }, required_to_function: 'none',
        action: {
            kind: 'human-input',
            question: { header: 'Approval', prompt: 'Go on?', options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] },
            answer_to_key: `wrt.decision.${STAMP}`,
        },
    }],
};

async function waitRun(token: string, runId: string, done: (d: Body) => boolean, what: string): Promise<Body> {
    let last: Body = {};
    for (let i = 0; i < 100; i++) {
        const r = await call('GET', `/v1/workflows/${WF}/runs/${runId}`, token);
        last = r.body;
        if (r.status === 200 && done(r.body.data)) return r.body.data;
        await new Promise(res => setTimeout(res, 150));
    }
    throw new Error(`${what} never arrived: ${short(last?.data ?? last)}`);
}

const runKeyOf = (runId: string) => `workflows.run.${WF}.${runId}`;
const legacyId = `legacy-${STAMP}`;
const brokenKey = `workflows.run.${WF}.broken-${STAMP}`;

console.log('\n=== Workflow runs in their own table: a restart, the move at start, the Security page ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let runId = '';

try {
    await startNode();
    op = await registerOwner(BASE, `wrtop${STAMP}`);
    alice = await registerOwner(BASE, `wrtalice${STAMP}`);
    bob = await registerOwner(BASE, `wrtbob${STAMP}`);

    await test('a run parks on its question, and it is no memory key of its owner', async () => {
        const save = await call('PUT', `/v1/workflows/${WF}`, alice.token, WORKFLOW);
        assert(save.status === 200, `save ${save.status}: ${short(save.body?.data?.errors ?? save.body?.error)}`);
        const started = await call('POST', `/v1/workflows/${WF}/run`, alice.token, { mode: 'full' });
        assert(started.status === 200, `run ${started.status}: ${short(started.body?.error)}`);
        runId = (started.body.data.run?.runId ?? started.body.data.runId) as string;
        const run = await waitRun(alice.token, runId, d => d.status === 'waiting-step' && d.steps?.gate?.state === 'waiting-human', 'the parked question');
        assert(run.workflowId === WF, `run: ${short(run)}`);
        const mem = await call('GET', `/v1/memory/${runKeyOf(runId)}`, alice.token);
        assert(mem.status === 404, `the run is a memory key: ${mem.status}`);
    });

    await stopNode();

    // ── What a node before the update left: a run as a memory key, and a key under the prefix that is no run ──
    await withStorage(async (s) => {
        const row = await s.getWorkflowRun(alice.ghii, runId, WF);
        assert(row && row.status === 'waiting-step', `the parked run is a row of the run table: ${short(row)}`);
        const legacy = { ...row.value, runId: legacyId, status: 'done', endedAt: new Date().toISOString() };
        const at = new Date().toISOString();
        for (const [key, value] of [[runKeyOf(legacyId), legacy], [brokenKey, 'not a run']] as const) {
            await s.setMemory({ key, ownerGaii: alice.ghii, value, visibility: 'private', tags: ['workflow-run'], ttlHours: null, version: 2, createdAt: at, updatedAt: at });
        }
    });

    await startNode();

    await test('after the restart the parked run is served from the table and still advances to done', async () => {
        const before = await call('GET', `/v1/workflows/${WF}/runs/${runId}`, alice.token);
        assert(before.status === 200 && before.body.data.status === 'waiting-step', `the run after the restart: ${before.status} ${short(before.body?.data?.status ?? before.body)}`);
        const ans = await call('POST', `/v1/workflows/${WF}/runs/${runId}/steps/gate/answer`, alice.token, { picks: ['approve'] });
        assert(ans.status === 200, `answer ${ans.status}: ${short(ans.body)}`);
        await waitRun(alice.token, runId, d => d.status === 'done' && d.steps?.gate?.state === 'green', 'the run done');
    });

    await test('a run recorded in memory before the update moved at start: the run route serves it, its key is gone', async () => {
        const one = await call('GET', `/v1/workflows/${WF}/runs/${legacyId}`, alice.token);
        assert(one.status === 200 && one.body.data.runId === legacyId && one.body.data.status === 'done', `the moved run: ${one.status} ${short(one.body)}`);
        const mem = await call('GET', `/v1/memory/${runKeyOf(legacyId)}`, alice.token);
        assert(mem.status === 404, `its memory key is still there: ${mem.status}`);
        const list = await call('GET', `/v1/workflows/${WF}/runs`, alice.token);
        assert(list.status === 200, `list ${list.status}`);
        const ids = JSON.stringify(list.body.data);
        assert(ids.includes(legacyId) && ids.includes(runId), `the list holds both runs: ${ids.slice(0, 400)}`);
    });

    await test('another account reads none of these runs: 404 on each (the route looks in the caller\'s own runs), and no run in its own list', async () => {
        for (const id of [runId, legacyId]) {
            const r = await call('GET', `/v1/workflows/${WF}/runs/${id}`, bob.token);
            assert(r.status === 404, `bob read alice's run ${id}: ${r.status} ${short(r.body)}`);
            assert(!JSON.stringify(r.body).includes('waiting-human') && !JSON.stringify(r.body).includes('"gate"'), `bob was shown the run: ${short(r.body)}`);
        }
        const list = await call('GET', `/v1/workflows/${WF}/runs`, bob.token);
        assert(!JSON.stringify(list.body?.data ?? {}).includes(runId), `bob's list shows alice's run: ${short(list.body)}`);
        // POSITIVE CONTROL: the same read as alice answers 200.
        assert((await call('GET', `/v1/workflows/${WF}/runs/${runId}`, alice.token)).status === 200, 'alice reads her run');
    });

    let incidentId = '';
    let entryId = '';
    await test('the key that is no run stays as it was and is ONE incident on the Security page; a member is refused it', async () => {
        const mem = await call('GET', `/v1/memory/${brokenKey}`, alice.token);
        assert(mem.status === 200 && mem.body.data?.value === 'not a run', `the key changed: ${mem.status} ${short(mem.body)}`);
        const r = await call('GET', '/v1/admin/security/incidents', op.token);
        assert(r.status === 200, `incident list: ${r.status} ${short(r.body)}`);
        const mine = (r.body.data.incidents as Body[]).filter(i => i.type === 'workflow_run_move_left');
        assert(mine.length === 1, `incidents: ${short(mine)}`);
        const entry = (mine[0].entries as Body[]).find(e => e.where === brokenKey);
        assert(entry && entry.action === 'delete' && entry.status === 'open', `entries: ${short(mine[0].entries)}`);
        assert(!(mine[0].entries as Body[]).some(e => e.where === runKeyOf(legacyId)), 'the moved run was named as left');
        incidentId = mine[0].id; entryId = entry.id;
        const refused = await call('GET', '/v1/admin/security/incidents', bob.token);
        assert(refused.status === 403, `a member reads the Security page: ${refused.status}`);
    });

    await stopNode();
    await startNode();

    await test('a second restart names nothing again, and both runs are still served', async () => {
        const r = await call('GET', '/v1/admin/security/incidents', op.token);
        const mine = (r.body.data.incidents as Body[]).filter(i => i.type === 'workflow_run_move_left');
        assert(mine.length === 1, `a second incident was opened: ${short(mine)}`);
        for (const id of [runId, legacyId]) {
            const one = await call('GET', `/v1/workflows/${WF}/runs/${id}`, alice.token);
            assert(one.status === 200 && one.body.data.status === 'done', `run ${id} after the second restart: ${one.status} ${short(one.body?.data?.status)}`);
        }
    });

    await test('the operator deletes the key: it goes to the account\'s bin, and the incident resolves', async () => {
        const decided = await call('POST', `/v1/admin/security/incidents/${incidentId}/resolve`, op.token, { name: entryId, resolution: 'delete' });
        assert(decided.status === 200, `decide ${decided.status}: ${short(decided.body)}`);
        const mem = await call('GET', `/v1/memory/${brokenKey}`, alice.token);
        assert(mem.status === 404, `the key is still readable: ${mem.status}`);
        const r = await call('GET', '/v1/admin/security/incidents', op.token);
        const after = (r.body.data.incidents as Body[]).find(i => i.id === incidentId);
        assert(after?.status === 'resolved', `incident: ${short(after)}`);
    });
} catch (err) {
    failed++;
    console.error(`  ❌ setup: ${(err as Error).message}\n${log.slice(-3000)}`);
} finally {
    await stopNode();
}

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
