/**
 * @file test/e2e-refusals-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for operator routes under /v1/admin that no suite asserted a refusal
 *   from: system knowledge, the operator's memory doors, the scheduler's jobs and execution log, the
 *   system prompts' versions, the compliance register's reads and question set, the doors on one
 *   agent (reminder, onboarding skip, CORS, mint), the skill-bundle notice, custom platforms and the
 *   operator's read-only monitoring routes. For each route an owner who is not the operator gets 403
 *   ACCESS_DENIED, the operator's same call answers 2xx in the same test, and after a refused write a
 *   read shows the stored state as it was. Why: check:denial-coverage listed these routes as
 *   authenticated routes with no asserted refusal, so a gate dropped from one of them would pass the
 *   sweep unseen.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-admin
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
/** The code requireOperator answers to a principal whose account is not an operator account. */
const DENIED = 'ACCESS_DENIED';

interface Who { name: string; ghii: string; token: string }
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const enc = encodeURIComponent;
/** One request as `who`; null sends none. */
const call = (who: Who | McpAgent | null, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: who ? { Authorization: `Bearer ${who.token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let op: Who = { name: '', ghii: '', token: '' };      // the node operator
let bob: Who = { name: '', ghii: '', token: '' };     // an owner who is not the operator
let bobAgent: McpAgent;                               // an agent of bob, for the doors on one agent

console.log('\n=== Refusals: operator routes under /v1/admin (1) ===\n');

await test('setup: an operator, an owner who is not one, and an agent of that owner', async () => {
    const o = await setupOperator(BASE, ADMIN_PW, `rfop${STAMP}`);
    op = { name: o.name, ghii: o.ghii, token: o.token };
    const b = await registerOwner(BASE, `rfbob${STAMP}`);
    assert(!b.roles.includes('operator'), `the second owner came out an operator: ${short(b.roles)}`);
    bob = { name: b.name, ghii: b.ghii, token: b.token };
    bobAgent = await makeAgent(BASE, bob, ['memory:read', 'memory:write'], `rfagent${STAMP}`);
});

await test('system knowledge: import and delete are refused to a non-operator, and the package stays', async () => {
    const pkgBody = { name: `Refusal pack ${STAMP}`, content_type: 'document', entries: [{ title: 'One', content: 'alpha' }] };
    const refusedImport = await call(bob, 'POST', '/v1/admin/knowledge/import', pkgBody);
    assert(refusedImport.status === 403 && refusedImport.body?.error?.code === DENIED, `import as bob: ${refusedImport.status} ${short(refusedImport.body)}`);
    const listed = async () => {
        const l = await call(op, 'GET', `/v1/admin/knowledge?q=${enc(`Refusal pack ${STAMP}`)}`);
        assert(l.status === 200, `knowledge list: ${l.status} ${short(l.body)}`);
        return JSON.stringify(l.body.data);
    };
    assert(!(await listed()).includes(`Refusal pack ${STAMP}`), 'the refused import wrote a package');
    const made = await call(op, 'POST', '/v1/admin/knowledge/import', pkgBody);
    assert(made.status === 201, `import as operator: ${made.status} ${short(made.body)}`);
    const pkg = made.body.data.package_id as string;
    const refusedDelete = await call(bob, 'DELETE', `/v1/admin/knowledge/${pkg}`);
    assert(refusedDelete.status === 403 && refusedDelete.body?.error?.code === DENIED, `delete as bob: ${refusedDelete.status} ${short(refusedDelete.body)}`);
    assert((await listed()).includes(pkg), 'the package is gone after a refused delete');
    const del = await call(op, 'DELETE', `/v1/admin/knowledge/${pkg}`);
    assert(del.status === 200 && del.body.data.deleted === pkg, `delete as operator: ${del.status} ${short(del.body)}`);
});

await test('the operator\'s memory doors: read, search, delete and restore are refused to a non-operator', async () => {
    const key = `rfmem.${STAMP}`;
    const w = await call(bob, 'POST', '/v1/memory', { key, value: { note: 'bob keeps this' }, visibility: 'private' });
    assert(w.status === 201, `bob writes: ${w.status} ${short(w.body)}`);
    const rec = `/v1/admin/memory/${enc(bob.ghii)}/${enc(key)}`;

    const read = await call(bob, 'GET', `/v1/admin/memory/${enc(bob.ghii)}/${enc(key)}`);
    assert(read.status === 403 && read.body?.error?.code === DENIED, `read as bob: ${read.status} ${short(read.body)}`);
    const search = await call(bob, 'GET', `/v1/admin/memory/search?q=${enc('bob keeps')}`);
    assert(search.status === 403 && search.body?.error?.code === DENIED, `search as bob: ${search.status} ${short(search.body)}`);
    const opSearch = await call(op, 'GET', `/v1/admin/memory/search?q=${enc('bob keeps')}`);
    assert(opSearch.status === 200, `search as operator: ${opSearch.status} ${short(opSearch.body)}`);

    const del = await call(bob, 'DELETE', `/v1/admin/memory/${enc(bob.ghii)}/${enc(key)}`);
    assert(del.status === 403 && del.body?.error?.code === DENIED, `delete as bob: ${del.status} ${short(del.body)}`);
    const still = await call(op, 'GET', rec);
    assert(still.status === 200 && still.body.data.value?.note === 'bob keeps this' && !still.body.data.archived, `the record after a refused delete: ${still.status} ${short(still.body)}`);

    const opDel = await call(op, 'DELETE', rec);
    assert(opDel.status === 200 && opDel.body.data.deleted === true, `delete as operator: ${opDel.status} ${short(opDel.body)}`);
    const restore = await call(bob, 'POST', `/v1/admin/memory/${enc(bob.ghii)}/${enc(key)}/restore`);
    assert(restore.status === 403 && restore.body?.error?.code === DENIED, `restore as bob: ${restore.status} ${short(restore.body)}`);
    const gone = await call(bob, 'GET', `/v1/memory/${enc(key)}`);
    assert(gone.status === 404, `the record came back after a refused restore: ${gone.status} ${short(gone.body)}`);
    const opRestore = await call(op, 'POST', `${rec}/restore`);
    assert(opRestore.status === 200 && opRestore.body.data.restored === true, `restore as operator: ${opRestore.status} ${short(opRestore.body)}`);
});

await test('the scheduler: the job list, a job\'s update and delete, and the log prune are refused to a non-operator', async () => {
    const s = await call(bob, 'POST', '/v1/schedules', { kind: 'ai', cron: '0 8 * * *', display_name: `Refusal ${STAMP}`, prompt: 'Summarise the input.', enabled: true });
    assert(s.status === 201, `bob schedules: ${s.status} ${short(s.body)}`);
    const id = s.body.data.schedule.id as string;
    const job = async () => {
        const j = await call(op, 'GET', `/v1/admin/scheduler/jobs/${id}`);
        assert(j.status === 200, `job as operator: ${j.status} ${short(j.body)}`);
        return j.body.data.job;
    };

    const list = await call(bob, 'GET', '/v1/admin/scheduler/jobs');
    assert(list.status === 403 && list.body?.error?.code === DENIED, `job list as bob: ${list.status} ${short(list.body)}`);
    const opList = await call(op, 'GET', '/v1/admin/scheduler/jobs');
    assert(opList.status === 200 && (opList.body.data.jobs as any[]).some(j => j.id === id), `job list as operator: ${opList.status} ${short(opList.body)}`);

    const before = await job();
    const patch = await call(bob, 'PATCH', `/v1/admin/scheduler/jobs/${id}`, { enabled: false, cron: '0 9 * * *' });
    assert(patch.status === 403 && patch.body?.error?.code === DENIED, `update as bob: ${patch.status} ${short(patch.body)}`);
    const after = await job();
    assert(after.enabled === before.enabled && after.cron === before.cron, `the job changed after a refused update: ${short(after)}`);
    const opPatch = await call(op, 'PATCH', `/v1/admin/scheduler/jobs/${id}`, { enabled: before.enabled });
    assert(opPatch.status === 200, `update as operator: ${opPatch.status} ${short(opPatch.body)}`);

    const del = await call(bob, 'DELETE', `/v1/admin/scheduler/jobs/${id}`);
    assert(del.status === 403 && del.body?.error?.code === DENIED, `delete as bob: ${del.status} ${short(del.body)}`);
    assert((await job()).id === id, 'the job is gone after a refused delete');
    const opDel = await call(op, 'DELETE', `/v1/admin/scheduler/jobs/${id}`);
    assert(opDel.status === 200 && opDel.body.data.deleted === id, `delete as operator: ${opDel.status} ${short(opDel.body)}`);

    const logTotal = async () => {
        const l = await call(op, 'GET', '/v1/admin/scheduler/execution-log');
        assert(l.status === 200, `execution log: ${l.status} ${short(l.body)}`);
        return l.body.data.total as number;
    };
    const logBefore = await logTotal();
    const prune = await call(bob, 'DELETE', '/v1/admin/scheduler/execution-log?olderThanDays=0');
    assert(prune.status === 403 && prune.body?.error?.code === DENIED, `prune as bob: ${prune.status} ${short(prune.body)}`);
    assert(await logTotal() === logBefore, 'the execution log shrank after a refused prune');
    // The operator's prune keeps the last 3650 days, so it removes nothing a later suite reads.
    const opPrune = await call(op, 'DELETE', '/v1/admin/scheduler/execution-log?olderThanDays=3650');
    assert(opPrune.status === 200 && typeof opPrune.body.data.pruned === 'number', `prune as operator: ${opPrune.status} ${short(opPrune.body)}`);
});

await test('system prompts: versions, one version, reset and restore are refused to a non-operator', async () => {
    const all = await call(op, 'GET', '/v1/admin/prompts');
    assert(all.status === 200, `prompt list: ${all.status} ${short(all.body)}`);
    const prompts = (all.body.data.prompts ?? all.body.data) as any[];
    const first = prompts.find(p => typeof p?.id === 'string');
    assert(!!first, `no prompt to read: ${short(all.body.data)}`);
    const id = first.id as string;
    const current = async () => {
        const p = await call(op, 'GET', `/v1/admin/prompts/${enc(id)}`);
        assert(p.status === 200, `prompt ${id}: ${p.status} ${short(p.body)}`);
        return p.body.data.prompt.version as number;
    };
    // A reset by the operator makes sure the prompt has a kept version to read and restore.
    const opReset = await call(op, 'POST', `/v1/admin/prompts/${enc(id)}/reset`);
    assert(opReset.status === 200, `reset as operator: ${opReset.status} ${short(opReset.body)}`);
    const version = await current();

    const versions = await call(bob, 'GET', `/v1/admin/prompts/${enc(id)}/versions`);
    assert(versions.status === 403 && versions.body?.error?.code === DENIED, `versions as bob: ${versions.status} ${short(versions.body)}`);
    const opVersions = await call(op, 'GET', `/v1/admin/prompts/${enc(id)}/versions`);
    assert(opVersions.status === 200 && (opVersions.body.data.versions as any[]).length > 0, `versions as operator: ${opVersions.status} ${short(opVersions.body)}`);

    const one = await call(bob, 'GET', `/v1/admin/prompts/${enc(id)}/versions/${version}`);
    assert(one.status === 403 && one.body?.error?.code === DENIED, `one version as bob: ${one.status} ${short(one.body)}`);
    const opOne = await call(op, 'GET', `/v1/admin/prompts/${enc(id)}/versions/${version}`);
    assert(opOne.status === 200, `one version as operator: ${opOne.status} ${short(opOne.body)}`);

    const reset = await call(bob, 'POST', `/v1/admin/prompts/${enc(id)}/reset`);
    assert(reset.status === 403 && reset.body?.error?.code === DENIED, `reset as bob: ${reset.status} ${short(reset.body)}`);
    const restore = await call(bob, 'POST', `/v1/admin/prompts/${enc(id)}/versions/${version}/restore`);
    assert(restore.status === 403 && restore.body?.error?.code === DENIED, `restore as bob: ${restore.status} ${short(restore.body)}`);
    assert(await current() === version, 'the prompt took a new version after a refused reset or restore');
    const opRestore = await call(op, 'POST', `/v1/admin/prompts/${enc(id)}/versions/${version}/restore`);
    assert(opRestore.status === 200 && opRestore.body.data.prompt.version === version + 1, `restore as operator: ${opRestore.status} ${short(opRestore.body)}`);
});

await test('the compliance register: the draft, the use cases and the question set are refused to a non-operator', async () => {
    const draft = await call(bob, 'GET', '/v1/admin/compliance/draft');
    assert(draft.status === 403 && draft.body?.error?.code === DENIED, `draft as bob: ${draft.status} ${short(draft.body)}`);
    const opDraft = await call(op, 'GET', '/v1/admin/compliance/draft');
    assert(opDraft.status === 200, `draft as operator: ${opDraft.status} ${short(opDraft.body)}`);

    const usecases = await call(bob, 'GET', '/v1/admin/compliance/usecases');
    assert(usecases.status === 403 && usecases.body?.error?.code === DENIED, `use cases as bob: ${usecases.status} ${short(usecases.body)}`);
    const opUsecases = await call(op, 'GET', '/v1/admin/compliance/usecases');
    assert(opUsecases.status === 200, `use cases as operator: ${opUsecases.status} ${short(opUsecases.body)}`);

    const read = async () => {
        const q = await call(op, 'GET', '/v1/admin/compliance/questionnaire');
        assert(q.status === 200, `question set: ${q.status} ${short(q.body)}`);
        return q.body.data.questionnaire;
    };
    const before = await read();
    const put = await call(bob, 'PUT', '/v1/admin/compliance/questionnaire', { ...before, questions: [] });
    assert(put.status === 403 && put.body?.error?.code === DENIED, `question set as bob: ${put.status} ${short(put.body)}`);
    const after = await read();
    assert(sameJson(after, before), 'the question set changed after a refused write');
    const opPut = await call(op, 'PUT', '/v1/admin/compliance/questionnaire', before);
    assert(opPut.status === 200, `question set as operator: ${opPut.status} ${short(opPut.body)}`);
});

await test('the doors on one agent: reminder, onboarding skip, CORS and mint are refused to a non-operator', async () => {
    const inbound = async () => {
        const m = await call(bob, 'GET', `/v1/agents/${enc(bobAgent.name)}/messages?direction=inbound&per_page=100`);
        assert(m.status === 200, `the agent's messages: ${m.status} ${short(m.body)}`);
        return m.body.data.total as number;
    };
    const msgsBefore = await inbound();
    const remind = await call(bob, 'POST', `/v1/admin/agents/${enc(bobAgent.gaii)}/remind`);
    assert(remind.status === 403 && remind.body?.error?.code === DENIED, `remind as bob: ${remind.status} ${short(remind.body)}`);
    assert(await inbound() === msgsBefore, 'a message reached the agent after a refused reminder');
    const opRemind = await call(op, 'POST', `/v1/admin/agents/${enc(bobAgent.gaii)}/remind`);
    assert(opRemind.status === 200 && opRemind.body.data.reminded === true, `remind as operator: ${opRemind.status} ${short(opRemind.body)}`);
    assert(await inbound() === msgsBefore + 1, 'the operator\'s reminder did not reach the agent, so the check above proves nothing');

    const steps = async () => {
        const o = await call(bob, 'GET', `/v1/agents/${enc(bobAgent.name)}/onboarding`);
        assert(o.status === 200, `onboarding: ${o.status} ${short(o.body)}`);
        return (o.body.data.onboarding?.steps ?? o.body.data.steps) as any[];
    };
    const pending = (await steps()).find(s => s.status === 'pending');
    assert(!!pending, `no pending onboarding step: ${short(await steps())}`);
    const skip = await call(bob, 'POST', `/v1/admin/agents/${enc(bobAgent.gaii)}/onboarding/skip`, { step_id: pending.id });
    assert(skip.status === 403 && skip.body?.error?.code === DENIED, `skip as bob: ${skip.status} ${short(skip.body)}`);
    assert((await steps()).find(s => s.id === pending.id)?.status === 'pending', 'the step moved after a refused skip');
    const opSkip = await call(op, 'POST', `/v1/admin/agents/${enc(bobAgent.gaii)}/onboarding/skip`, { step_id: pending.id });
    assert(opSkip.status === 200 && opSkip.body.data.skipped === true, `skip as operator: ${opSkip.status} ${short(opSkip.body)}`);

    const origins = async () => {
        const c = await call(op, 'GET', '/v1/admin/cors/overview');
        assert(c.status === 200, `cors overview: ${c.status} ${short(c.body)}`);
        return JSON.stringify(c.body.data).includes('https://rf-bob.example');
    };
    const cors = await call(bob, 'PUT', `/v1/admin/agents/${enc(bobAgent.gaii)}/cors`, { allowed_origins: ['https://rf-bob.example'] });
    assert(cors.status === 403 && cors.body?.error?.code === DENIED, `cors as bob: ${cors.status} ${short(cors.body)}`);
    assert(!(await origins()), 'the origin was stored after a refused CORS write');
    const opCors = await call(op, 'PUT', `/v1/admin/agents/${enc(bobAgent.gaii)}/cors`, { allowed_origins: ['https://rf-bob.example'] });
    assert(opCors.status === 200, `cors as operator: ${opCors.status} ${short(opCors.body)}`);
    assert(await origins(), 'the overview does not show the origin the operator stored, so the check above proves nothing');

    const opMint = await call(op, 'POST', '/v1/admin/mint', { gaii: bobAgent.gaii, amount: 5 });
    assert(opMint.status === 200, `mint as operator: ${opMint.status} ${short(opMint.body)}`);
    const balance = opMint.body.data.new_balance as number;
    const mint = await call(bob, 'POST', '/v1/admin/mint', { gaii: bobAgent.gaii, amount: 500 });
    assert(mint.status === 403 && mint.body?.error?.code === DENIED, `mint as bob: ${mint.status} ${short(mint.body)}`);
    const again = await call(op, 'POST', '/v1/admin/mint', { gaii: bobAgent.gaii, amount: 1 });
    assert(again.status === 200 && again.body.data.new_balance === balance + 1, `the balance moved after a refused mint: ${short(again.body)}`);
});

await test('the skill-bundle notice and a custom platform are refused to a non-operator', async () => {
    const inbound = async () => (await call(bob, 'GET', `/v1/agents/${enc(bobAgent.name)}/messages?direction=inbound&per_page=100`)).body.data.total as number;
    const before = await inbound();
    // An agent registered without a platform counts as `generic`, so bob's agent is one this notice would reach.
    const notify = await call(bob, 'POST', '/v1/admin/skill-bundles/generic/notify');
    assert(notify.status === 403 && notify.body?.error?.code === DENIED, `notify as bob: ${notify.status} ${short(notify.body)}`);
    assert(await inbound() === before, 'the agent was told after a refused notice');
    const opNotify = await call(op, 'POST', '/v1/admin/skill-bundles/generic/notify');
    assert(opNotify.status === 200 && opNotify.body.data.notified >= 1, `notify as operator: ${opNotify.status} ${short(opNotify.body)}`);
    assert(await inbound() > before, 'the operator\'s notice did not reach the agent, so the check above proves nothing');

    const ids = async () => {
        const p = await call(op, 'GET', '/v1/admin/platforms');
        assert(p.status === 200, `platforms: ${p.status} ${short(p.body)}`);
        return JSON.stringify(p.body.data);
    };
    const pid = `rfplat${STAMP}`;
    const add = await call(bob, 'POST', '/v1/admin/platforms', { id: pid, display_name: 'Refusal platform' });
    assert(add.status === 403 && add.body?.error?.code === DENIED, `platform as bob: ${add.status} ${short(add.body)}`);
    assert(!(await ids()).includes(pid), 'the platform was added after a refused write');
    const opAdd = await call(op, 'POST', '/v1/admin/platforms', { id: pid, display_name: 'Refusal platform' });
    assert(opAdd.status === 201, `platform as operator: ${opAdd.status} ${short(opAdd.body)}`);
});

await test('the operator\'s read-only monitoring routes are refused to a non-operator', async () => {
    const paths = [
        '/v1/admin/agent-tasks',
        `/v1/admin/capabilities/rfcap${STAMP}/logs`,
        '/v1/admin/consul',
        '/v1/admin/federation',
        '/v1/admin/federation/relay-earnings',
        '/v1/admin/federation/sync-health',
        '/v1/admin/messages/stats',
        '/v1/admin/sharing-groups',
        '/v1/admin/translations?lang=en',
    ];
    for (const path of paths) {
        const r = await call(bob, 'GET', path);
        assert(r.status === 403 && r.body?.error?.code === DENIED, `${path} as bob: ${r.status} ${short(r.body)}`);
        const ok = await call(op, 'GET', path);
        assert(ok.status === 200, `${path} as operator: ${ok.status} ${short(ok.body)}`);
    }
    const anon = await call(null, 'GET', '/v1/admin/federation');
    assert(anon.status === 401, `the federation status without a token: ${anon.status}`);
});

finish();
