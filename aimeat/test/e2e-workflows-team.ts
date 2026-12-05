/**
 * @file test/e2e-workflows-team.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow: a workflow that belongs to a workspace, whose steps are done by
 *   the members it names.
 *
 *   WHAT IS PROVEN. The definition is a workspace record: a member who may write in the workspace
 *   drafts it, a manager publishes it, and only the published version runs. A member reads the
 *   workflow and its runs; a person outside the organism is told there is no such workspace. The
 *   installed copy is changed and deleted through its workspace only. A workspace workflow names a
 *   doer on every step and stays inside its workspace's keys; a personal workflow names no doer.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflows-team
 *
 *   And each step is done by the member it names: an agent step and an ai step wait until that member
 *   allows them, only that member decides, a consent taken back holds from the next step on, a changed
 *   step asks again, and a member who left does no step. A question is answered only by a member it
 *   was put to. The run is a row of the workspace with what happened in it, which a member cannot
 *   rewrite, and a row that lands starts one run of its own.
 * @version-history
 *   2026-12-05 — The chat path: a member's agent reads the workspace workflow and its owner's consents over the
 *     node MCP with organism_id and ws, is refused a publish (MANAGER_REQUIRED), and organism_id without ws is
 *     INVALID_INPUT.
 *   2026-12-05 — Doers and consents, the question's addressee, the run's row, and a run per row.
 *   2026-12-05 — Initial: draft, publish, read, and the rules a workspace workflow is saved under.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const STAMP = Date.now().toString(36).slice(-6);

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    for (let attempt = 0; attempt < 6; attempt++) {
        const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
        const ct = res.headers.get('content-type') ?? '';
        const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
        if (res.status === 429) { await sleep(2000); continue; }
        return { status: res.status, body };
    }
    throw new Error(`rate limited: ${path}`);
}

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // creates the organism and the workspace: a manager
let B: Who = { name: '', token: '' };   // a member with the contributor role
let C: Who = { name: '', token: '' };   // outside the organism
let orgId = '';
let ws = '';

const q = (): string => `organism=${orgId}&ws=${ws}`;
const key = (space: string, id: string): string => `organism.${orgId}.w.${ws}.${space}.${id}`;
const put = (who: Who, id: string, def: unknown, team = true) =>
    json(`/v1/workflows/${id}${team ? `?${q()}` : ''}`, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(def) });
const post = (who: Who, path: string, body: unknown = {}) =>
    json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const get = (who: Who, path: string) => json(path, { headers: bearer(who.token) });
const errorsOf = (r: { body: any }): string => short(r.body?.error?.details?.errors ?? r.body?.error);

/** A workflow of one question, put to the member named. */
const questionDef = (to: string, answerId: string) => ({
    title: { en_US: 'Approve an invoice' }, description: { en_US: 'One question to one member' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
        id: 'approve', description: { en_US: 'Approve' }, required_to_function: 'none', by: { owner: to },
        action: {
            kind: 'human-input', work: 'approve',
            question: { header: 'Invoice', prompt: 'Approve the invoice?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Return' }] },
            answer_to_key: key('laskut', answerId),
        },
    }],
});

console.log('\n=== A workspace workflow: drafted by a member, published by a manager, read by the members ===\n');

await test('setup: a manager, a contributor member and an outsider; an organism with one workspace', async () => {
    const a = await registerOwner(BASE, `twa${STAMP}`);
    const b = await registerOwner(BASE, `twb${STAMP}`);
    const c = await registerOwner(BASE, `twc${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; C = { name: c.name, token: c.token };
    const org = await post(A, '/v1/organisms', { name: `tw-${STAMP}`, description: 'team workflows', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Ostolaskut',
        manifest: { objectTypes: [
            { name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' },
            { name: 'saapunut', schemaRef: 'schema:saapuneet@1', namespace: 'saapuneet', backing: 'rows', writeRole: 'member', mode: 'records' },
        ] },
        // The space's lock is strict, so the schema lists what an invoice, an answer and a model's result hold.
        schemas: { laskut: { type: 'object', properties: {
            id: { type: 'string' }, toimittaja: { type: 'string' }, summa: { type: 'number' }, text: { type: 'string' },
            picks: { type: 'array', items: { type: 'string' } }, pick: { type: 'string' }, other: { type: 'string' },
            by: { type: 'string' }, byIsHuman: { type: 'boolean' }, owner: { type: 'string' }, answeredAt: { type: 'string' },
        } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    const add = await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name });
    assert(add.status === 201, `add member ${add.status}: ${short(add.body)}`);
    const grant = await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' });
    assert(grant.status === 200, `grant ${grant.status}: ${short(grant.body)}`);
});

await test('a manager saves a draft: it is a workspace record, and nothing is installed', async () => {
    const r = await put(A, 'hyvaksynta', questionDef(A.name, 'paatos-1'));
    assert(r.status === 200, `save ${r.status}: ${errorsOf(r)}`);
    assert(r.body.data.draft_version >= 1 && r.body.data.installed_version === null, `the answer: ${short(r.body.data)}`);
    const read = await get(A, `/v1/workflows/hyvaksynta?${q()}`);
    assert(read.status === 200, `read ${read.status}: ${short(read.body)}`);
    assert(read.body.data.def === null && read.body.data.installed === null, `something is installed before a publish: ${short(read.body.data)}`);
    assert(read.body.data.draft?.def?.steps?.[0]?.by?.owner === A.name, `the draft: ${short(read.body.data.draft)}`);
    // The record is in the workspace, where the members' workspace tools read it.
    const recs = await get(A, `/v1/organisms/${orgId}/workspace/records?ws=${ws}`);
    assert(recs.status === 200, `records ${recs.status}`);
    const run = await post(A, `/v1/workflows/hyvaksynta/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 404, `a draft was run: ${run.status} ${short(run.body)}`);
});

await test('a contributor member drafts too, and does not publish', async () => {
    const r = await put(B, 'toinen', questionDef(B.name, 'paatos-2'));
    assert(r.status === 200, `the member's draft ${r.status}: ${errorsOf(r)}`);
    const pub = await json(`/v1/workflows/toinen/publish?${q()}`, { method: 'POST', headers: bearer(B.token), body: '{}' });
    assert(pub.status === 403 && pub.body.error.code === 'MANAGER_REQUIRED', `the member published: ${pub.status} ${short(pub.body)}`);
});

await test('the list of workspaces with workflows is each caller\'s own, and a caller with no session gets none', async () => {
    const anon = await json('/v1/workflows/workspaces');
    assert(anon.status === 401, `a caller with no session read the workspaces: ${anon.status} ${short(anon.body)}`);
    const member = await get(B, '/v1/workflows/workspaces');
    assert(member.status === 200 && member.body.data.workspaces.some((w: any) => w.organism === orgId && w.ws === ws),
        `the member does not see the workspace: ${member.status} ${short(member.body)}`);
    const outsider = await get(C, '/v1/workflows/workspaces');
    assert(outsider.status === 200 && outsider.body.data.workspaces.length === 0, `the outsider sees a workspace: ${short(outsider.body)}`);
});

await test('a person outside the organism is told there is no such workspace', async () => {
    for (const r of [
        await get(C, `/v1/workflows?${q()}`),
        await get(C, `/v1/workflows/hyvaksynta?${q()}`),
        await put(C, 'kolmas', questionDef(C.name, 'x')),
        await post(C, `/v1/workflows/hyvaksynta/publish?${q()}`),
        await get(C, `/v1/workflows/hyvaksynta/runs?${q()}`),
    ]) assert(r.status === 404, `the outsider got ${r.status}: ${short(r.body)}`);
});

await test('the manager publishes: the published version is installed and the members read it', async () => {
    const pub = await post(A, `/v1/workflows/hyvaksynta/publish?${q()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    assert(pub.body.data.version === 1 && pub.body.data.holder === A.name, `the answer: ${short(pub.body.data)}`);
    const read = await get(B, `/v1/workflows/hyvaksynta?${q()}`);
    assert(read.status === 200, `the member's read ${read.status}: ${short(read.body)}`);
    const d = read.body.data;
    assert(d.def?.id === 'hyvaksynta' && d.def.scope?.ws === ws && d.installed?.version === 1 && d.draft === null, `the member reads: ${short(d)}`);
    assert(d.manager === false && d.may_write === true, `the member's standing: manager ${d.manager}, may_write ${d.may_write}`);
    const list = await get(B, `/v1/workflows?${q()}`);
    assert(list.status === 200, `list ${list.status}`);
    const ids = list.body.data.workflows.map((w: any) => `${w.id}:${w.installed ? 'installed' : 'draft'}`).sort();
    assert(short(ids) === short(['hyvaksynta:installed', 'toinen:draft']), `the workspace's workflows: ${short(ids)}`);
    // The manager's own list is their personal workflows: the installed copy belongs to the
    // workspace's list, and shows among their own only when asked for.
    const own = await get(A, '/v1/workflows');
    assert(own.body.data.workflows.filter((w: any) => w.scope).length === 0, `the manager's own list shows the workspace's workflow: ${short(own.body.data.workflows.map((w: any) => w.id))}`);
    const withInstalled = await get(A, '/v1/workflows?include=installed');
    const scoped = withInstalled.body.data.workflows.filter((w: any) => w.scope);
    assert(scoped.length === 1 && scoped[0].scope.id === 'hyvaksynta', `the installed copy under the manager: ${short(scoped.map((w: any) => w.id))}`);
});

await test('the installed copy changes and goes through its workspace only', async () => {
    const own = await get(A, '/v1/workflows?include=installed');
    const installedId = own.body.data.workflows.find((w: any) => w.scope?.id === 'hyvaksynta').id;
    const personal = { ...questionDef(A.name, 'paatos-1'), steps: [{ id: 'approve', description: { en_US: 'changed' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'x', options: [{ id: 'a', label: 'a' }] } } }] };
    const save = await put(A, installedId, personal, false);
    assert(save.status === 400, `a personal save changed the installed copy: ${save.status} ${short(save.body)}`);
    const del = await json(`/v1/workflows/${installedId}`, { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 409 && del.body.error.code === 'WORKSPACE_WORKFLOW', `a personal delete took the installed copy: ${del.status} ${short(del.body)}`);
    const still = await get(B, `/v1/workflows/hyvaksynta?${q()}`);
    assert(still.body.data.def?.steps?.[0]?.description?.en_US === 'Approve', `the installed definition changed: ${short(still.body.data.def?.steps)}`);
});

await test('the workspace\'s own publish, delete and reopen leave a workflow\'s record alone and name the workflow route', async () => {
    // The space's name and its namespace are both taken, as every workspace operation takes them.
    const pub = await post(A, `/v1/organisms/${orgId}/publish`, { ws, namespace: 'workflow', id: 'toinen' });
    assert(pub.status === 409 && pub.body.error.code === 'WORKFLOW_SPACE', `the workspace publish took a workflow draft: ${pub.status} ${short(pub.body)}`);
    assert(/\/v1\/workflows\/\{id\}\/publish/.test(pub.body.error.message), `the refusal names no way on: ${pub.body.error.message}`);
    const draft = await get(A, `/v1/workflows/toinen?${q()}`);
    assert(draft.status === 200 && !draft.body.data.installed && !draft.body.data.def, `the draft was installed: ${short(draft.body.data)}`);
    const del = await post(A, `/v1/organisms/${orgId}/workspace/records/delete`, { ws, namespace: 'shared.workflows', ids: ['hyvaksynta'] });
    assert(del.status === 409 && del.body.error.code === 'WORKFLOW_SPACE', `the workspace delete took a workflow's record: ${del.status} ${short(del.body)}`);
    const reopen = await post(A, `/v1/organisms/${orgId}/revert`, { ws, namespace: 'shared.workflows', id: 'hyvaksynta' });
    assert(reopen.status === 409 && reopen.body.error.code === 'WORKFLOW_SPACE', `the workspace reopen took a workflow's record: ${reopen.status} ${short(reopen.body)}`);
    const still = await get(B, `/v1/workflows/hyvaksynta?${q()}`);
    assert(still.status === 200 && !!still.body.data.installed && !!still.body.data.def, `the published workflow changed: ${short(still.body.data)}`);
});

await test('a workspace workflow names a doer on every step and stays inside its workspace', async () => {
    const base = questionDef(A.name, 'paatos-3');
    const noDoer = { ...base, steps: [{ ...base.steps[0], by: undefined }] };
    const outside = { ...base, steps: [{ ...base.steps[0], action: { ...base.steps[0].action, answer_to_key: 'notes.private.answer' } }] };
    const otherWs = { ...base, steps: [{ ...base.steps[0], action: { ...base.steps[0].action, answer_to_key: `organism.${orgId}.w.ws-other.laskut.x` } }] };
    const extension = { ...base, steps: [{ id: 'ext', description: { en_US: 'x' }, required_to_function: 'none', action: { kind: 'extension', extension: 'none', action: 'run', result_to_key: key('laskut', 'e') } }] };
    const memoryTrigger = { ...base, trigger: { kind: 'event', on: 'memory.write', match: { key: 'x.*' } } };
    for (const [what, def, word] of [
        ['a step with no doer', noDoer, 'names who answers'],
        ['a key outside the workspace', outside, 'outside the workspace'],
        ['a key of another workspace', otherWs, 'outside the workspace'],
        ['an extension step', extension, 'personal workflow'],
        ['a memory trigger', memoryTrigger, 'starts by hand'],
    ] as const) {
        const r = await put(A, 'kelvoton', def);
        assert(r.status === 400, `${what} was saved: ${r.status} ${short(r.body)}`);
        assert(errorsOf(r).includes(word), `${what} was refused for another reason: ${errorsOf(r)}`);
    }
    const personal = await put(A, `oma-${STAMP}`, { ...base, steps: [{ ...base.steps[0], action: { ...base.steps[0].action, answer_to_key: 'oma.vastaus' } }] }, false);
    assert(personal.status === 400 && errorsOf(personal).includes('workspace workflow'), `a personal workflow took a doer: ${personal.status} ${errorsOf(personal)}`);
});

await test('a member starts a run and reads it; the outsider does not', async () => {
    const run = await post(B, `/v1/workflows/hyvaksynta/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `the member's run ${run.status}: ${short(run.body)}`);
    const runId = run.body.data.runId;
    await sleep(400);
    const read = await get(B, `/v1/workflows/hyvaksynta/runs/${runId}?${q()}`);
    assert(read.status === 200, `the member's read of the run ${read.status}: ${short(read.body)}`);
    assert(read.body.data.startedBy === B.name && read.body.data.steps.approve.state === 'waiting-human', `the run: ${short({ by: read.body.data.startedBy, step: read.body.data.steps.approve.state })}`);
    const outsider = await get(C, `/v1/workflows/hyvaksynta/runs/${runId}?${q()}`);
    assert(outsider.status === 404, `the outsider read the run: ${outsider.status}`);
    const sandbox = await post(A, `/v1/workflows/hyvaksynta/run?${q()}`, { mode: 'full', target: 'sandbox' });
    assert(sandbox.status === 400, `a sandbox run of a workspace workflow started: ${sandbox.status} ${short(sandbox.body)}`);
    const cancel = await post(A, `/v1/workflows/hyvaksynta/runs/${runId}/cancel?${q()}`);
    assert(cancel.status === 200, `cancel ${cancel.status}: ${short(cancel.body)}`);
});

console.log('\n=== Each step is done by the member it names, who allows it first ===\n');

const BOT = `botb${STAMP}`;
let runId = '';

const runOf = async (who: Who, id: string, rid: string): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}?${q()}`)).body.data;
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 40): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}
const consent = (who: Who, id: string, step: string, body: unknown) =>
    json(`/v1/workflows/${id}/steps/${step}/consent?${q()}`, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const publishRecord = (who: Who, id: string, value: unknown) =>
    post(who, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'laskut', records: [{ id, value }] });

/** Two steps: the member's agent reads an invoice, then the manager approves it. */
const invoiceDef = (lue = 'Read the invoice') => ({
    title: { en_US: 'Invoice approval' }, description: { en_US: 'An agent reads, a person approves' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [
        {
            id: 'lue', agent: BOT, by: { owner: B.name }, description: { en_US: lue }, required_to_function: 'none', timeout_min: 30,
            success_signal: { kind: 'deterministic', key: key('laskut', 'l-{run}'), op: 'nonempty' },
        },
        {
            id: 'hyvaksy', after: ['lue'], by: { owner: A.name }, description: { en_US: 'Approve' }, required_to_function: 'none',
            action: {
                kind: 'human-input', work: 'approve', about_key: key('laskut', 'l-{run}'),
                question: { prompt: 'Approve the invoice?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Return' }] },
                answer_to_key: key('laskut', 'p-{run}'),
            },
        },
    ],
});

await test('publishing asks the member a step names; nobody else answers for them', async () => {
    const reg = await post(B, '/v1/agents', { name: BOT, owner: B.name, capabilities: ['memory'] });
    assert(reg.status === 201, `the member's agent ${reg.status}: ${short(reg.body)}`);
    const save = await put(A, 'lasku', invoiceDef());
    assert(save.status === 200, `save ${save.status}: ${errorsOf(save)}`);
    const pub = await post(A, `/v1/workflows/lasku/publish?${q()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    const asked = pub.body.data.consents;
    assert(asked.length === 1 && asked[0].step === 'lue' && asked[0].owner === B.name && asked[0].state === 'waiting' && asked[0].request_id,
        `the consents after the publish: ${short(asked)}`);
    const mine = await get(B, '/v1/workflows/consents');
    assert(mine.status === 200 && mine.body.data.consents.some((c: any) => c.workflow === 'lasku' && c.step === 'lue' && c.state === 'waiting' && c.agent === BOT),
        `the member's own list: ${short(mine.body.data)}`);
    // The request is one of the member's own requests, where their AI and the Notifications page meet it.
    const requests = await get(B, '/v1/publish-requests');
    assert(requests.status === 200 && JSON.stringify(requests.body.data).includes(asked[0].request_id), `the member's requests: ${short(requests.body.data)}`);
    const byManager = await consent(A, 'lasku', 'lue', { decision: 'allow' });
    assert(byManager.status === 403 && byManager.body.error.code === 'NOT_YOURS', `the manager allowed the member's step: ${byManager.status} ${short(byManager.body)}`);
    const byOutsider = await consent(C, 'lasku', 'lue', { decision: 'allow' });
    assert(byOutsider.status === 404, `the outsider reached the consent: ${byOutsider.status}`);
    const doers = (await get(B, `/v1/workflows/lasku?${q()}`)).body.data.doers;
    assert(doers.find((d: any) => d.step === 'lue')?.consent === 'waiting' && doers.find((d: any) => d.step === 'hyvaksy')?.kind === 'question',
        `the doers the page shows: ${short(doers)}`);
});

await test('the step waits for its doer until the member allows it, then goes to that member\'s agent', async () => {
    const run = await post(A, `/v1/workflows/lasku/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    runId = run.body.data.runId;
    const waiting = await until(() => runOf(A, 'lasku', runId), r => r?.steps?.lue?.state === 'waiting-doer', 'the step did not wait for its doer');
    assert(waiting.status === 'waiting-step' && waiting.steps.lue.waitingDoer?.reason === 'not-allowed' && !waiting.steps.lue.taskIds?.length,
        `the waiting step: ${short(waiting.steps.lue)}`);
    const tasksBefore = await get(B, `/v1/agents/${BOT}/tasks`);
    assert(!JSON.stringify(tasksBefore.body).includes(runId), 'the agent got a task before its owner allowed the step');
    const allow = await consent(B, 'lasku', 'lue', { decision: 'allow', days: 30 });
    assert(allow.status === 200 && allow.body.data.state === 'allowed' && allow.body.data.expires, `allow ${allow.status}: ${short(allow.body)}`);
    const going = await until(() => runOf(A, 'lasku', runId), r => r?.steps?.lue?.state === 'dispatched', 'the step did not start after the consent');
    assert(going.steps.lue.doer?.owner === B.name && going.steps.lue.doer?.agent === BOT, `the doer: ${short(going.steps.lue.doer)}`);
    // The task is the member's own: it is among their agent's tasks, not the manager's.
    const tasks = await get(B, `/v1/agents/${BOT}/tasks`);
    assert(tasks.status === 200 && JSON.stringify(tasks.body).includes(going.steps.lue.taskIds[0]), `the agent's tasks: ${short(tasks.body)}`);
});

await test('the agent produces a workspace record, and the question goes to the member it names', async () => {
    const before = await runOf(A, 'lasku', runId);
    const taskId = before.steps.lue.taskIds[0];
    const rec = await publishRecord(B, `l-${runId}`, { toimittaja: 'Pohjan Sahko Oy', summa: 1240 });
    assert(rec.status === 200, `the agent's record ${rec.status}: ${short(rec.body)}`);
    const there = (await get(B, `/v1/organisms/${orgId}/workspace/records?ws=${ws}`)).body.data?.records ?? [];
    assert(there.some((r: any) => r.id === `l-${runId}`), `the agent's record is not in the workspace: ${short(rec.body.data)} / ${short(there.map((r: any) => r.id))}`);
    const done = await post(B, `/v1/agents/${BOT}/tasks/${taskId}/complete`, { message: 'done' });
    assert(done.status === 200, `complete ${done.status}: ${short(done.body)}`);
    const asked = await until(async () => { const r = await runOf(A, 'lasku', runId); return r && { status: r.status, vars: r.vars, steps: r.steps, events: r.events }; },
        r => r?.steps?.hyvaksy?.state === 'waiting-human', 'the question was not asked');
    assert(asked.steps.lue.state === 'green' && short(asked.steps.hyvaksy.human.to) === short([A.name]), `after the agent: ${short({ lue: asked.steps.lue.state, to: asked.steps.hyvaksy.human?.to })}`);
    // The manager's list of waiting questions has it, with the record it is about; the member's has not.
    const mine = (await get(A, '/v1/workflows/pending-inputs')).body.data.inputs.filter((i: any) => i.runId === runId);
    assert(mine.length === 1 && mine[0].workflowId === 'lasku' && mine[0].ws === ws && mine[0].work === 'approve' && mine[0].aboutKey === key('laskut', `l-${runId}`),
        `the manager's waiting questions: ${short(mine)}`);
    const theirs = (await get(B, '/v1/workflows/pending-inputs')).body.data.inputs.filter((i: any) => i.runId === runId);
    assert(theirs.length === 0, `the member is listed a question put to the manager: ${short(theirs)}`);
    const wrong = await post(B, `/v1/workflows/lasku/runs/${runId}/steps/hyvaksy/answer?${q()}`, { picks: ['yes'] });
    assert(wrong.status === 403 && wrong.body.error.code === 'NOT_ASKED', `a member who was not asked answered: ${wrong.status} ${short(wrong.body)}`);
    const right = await post(A, `/v1/workflows/lasku/runs/${runId}/steps/hyvaksy/answer?${q()}`, { picks: ['yes'] });
    assert(right.status === 200, `the answer ${right.status}: ${short(right.body)}`);
    const ended = await until(async () => { const r = await runOf(B, 'lasku', runId); return r && { status: r.status, steps: r.steps, events: r.events }; },
        r => r?.status === 'done', 'the run did not end done');
    assert(ended.steps.hyvaksy.human.answer.pick === 'yes', `the answer on the run: ${short(ended.steps.hyvaksy.human)}`);
    // The answer is a workspace record every member reads.
    const recs = await get(B, `/v1/organisms/${orgId}/workspace/records?ws=${ws}`);
    const answer = (recs.body.data?.records ?? []).find((r: any) => r.id === `p-${runId}`);
    assert(answer?.value?.pick === 'yes', `the answer record in the workspace: ${short(answer)}`);
});

await test('the run is a row of the workspace, with what happened in it', async () => {
    const rows = await get(B, `/v1/organisms/${orgId}/workspace/rows/workflow-run?ws=${ws}`);
    assert(rows.status === 200, `rows ${rows.status}: ${short(rows.body)}`);
    const row = (rows.body.data.rows ?? []).find((r: any) => r.rowId === runId);
    assert(row?.rowId === runId, `the run has no row: ${short((rows.body.data.rows ?? []).map((r: any) => r.rowId))}`);
    const b = row.body;
    assert(b.status === 'done' && b.workflow === 'lasku' && b.produced === 2 && b.total === 2 && b.started_by === A.name, `the row: ${short({ ...b, events: undefined, steps: undefined })}`);
    const what = b.events.map((e: any) => e.what);
    for (const w of ['run-started', 'waiting-doer', 'doer-ready', 'step-started', 'produced', 'asked', 'answered', 'run-ended']) {
        assert(what.includes(w), `the row's events lack "${w}": ${short(what)}`);
    }
    // A member's own write to the run rows is refused: the row says what the engine saw.
    const forged = await post(B, `/v1/organisms/${orgId}/workspace/rows/workflow-run?ws=${ws}`, { rows: [{ rowId: runId, body: { status: 'forged' } }] });
    assert(forged.status === 403, `a member rewrote a run's row: ${forged.status} ${short(forged.body)}`);
});

await test('a consent taken back holds from the next step on, and a changed step asks again', async () => {
    const back = await consent(B, 'lasku', 'lue', { decision: 'withdraw' });
    assert(back.status === 200 && back.body.data.state === 'withdrawn', `withdraw ${back.status}: ${short(back.body)}`);
    const run = await post(A, `/v1/workflows/lasku/run?${q()}`, { mode: 'full', target: 'live' });
    const rid = run.body.data.runId;
    const held = await until(() => runOf(A, 'lasku', rid), r => r?.steps?.lue?.state === 'waiting-doer', 'the step ran after the consent was taken back');
    assert(held.steps.lue.waitingDoer.reason === 'withdrawn', `the reason: ${short(held.steps.lue.waitingDoer)}`);
    const again = await consent(B, 'lasku', 'lue', { decision: 'allow' });
    assert(again.status === 200 && again.body.data.state === 'allowed', `allow again ${again.status}: ${short(again.body)}`);
    await until(() => runOf(A, 'lasku', rid), r => r?.steps?.lue?.state === 'dispatched', 'the step did not start when the member allowed it again');
    await post(A, `/v1/workflows/lasku/runs/${rid}/cancel?${q()}`);
    // The manager changes what the agent is told to do: the member allowed the earlier step, not this one.
    const save = await put(A, 'lasku', invoiceDef('Read the invoice and also send it to the supplier'));
    assert(save.status === 200, `save ${save.status}: ${errorsOf(save)}`);
    const pub = await post(A, `/v1/workflows/lasku/publish?${q()}`);
    assert(pub.status === 200 && pub.body.data.version === 2, `publish ${pub.status}: ${short(pub.body)}`);
    assert(pub.body.data.consents[0].state === 'waiting', `a changed step kept its consent: ${short(pub.body.data.consents)}`);
    const declined = await consent(B, 'lasku', 'lue', { decision: 'decline' });
    assert(declined.status === 200 && declined.body.data.state === 'declined', `decline ${declined.status}: ${short(declined.body)}`);
    const doers = (await get(A, `/v1/workflows/lasku?${q()}`)).body.data.doers;
    assert(doers.find((d: any) => d.step === 'lue').consent === 'declined', `the page after a decline: ${short(doers)}`);
});

await test('a row that lands starts one run of its own, and the run rows start nothing', async () => {
    const def = {
        title: { en_US: 'Incoming invoice' }, description: { en_US: 'One run per row' },
        trigger: { kind: 'event', on: 'workspace.rows', match: { organism: orgId, workspace: ws, space: 'saapunut' } },
        vars: [], on_step_fail: 'inspect',
        steps: [{
            id: 'kasittele', by: { role: 'admin' }, description: { en_US: 'Handle the row' }, required_to_function: 'none',
            action: { kind: 'human-input', work: 'do', question: { prompt: 'Handle row {event_row_id}', options: [{ id: 'done', label: 'Done' }] }, answer_to_key: key('laskut', 'k-{event_row_id}') },
        }],
    };
    const save = await put(A, 'saapuva', def);
    assert(save.status === 200, `save ${save.status}: ${errorsOf(save)}`);
    const pub = await post(A, `/v1/workflows/saapuva/publish?${q()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    const add = await post(B, `/v1/organisms/${orgId}/workspace/rows/saapunut?ws=${ws}`, { rows: [{ rowId: 'r-1', body: { n: 1 } }, { rowId: 'r-2', body: { n: 2 } }] });
    assert(add.status === 200 && add.body.data.written === 2, `rows ${add.status}: ${short(add.body)}`);
    const list = await until(async () => (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data, d => d?.count === 2, 'two rows did not start two runs');
    const ids = list.runs.map((r: any) => r.vars.event_row_id).sort();
    assert(short(ids) === short(['r-1', 'r-2']), `each run's row: ${short(ids)}`);
    assert(list.runs.every((r: any) => r.steps.kasittele.state === 'waiting-human' && r.steps.kasittele.human.role === 'admin' && r.steps.kasittele.human.to.includes(A.name)),
        `the role's question: ${short(list.runs.map((r: any) => r.steps.kasittele.human))}`);
    await sleep(1500);
    const after = (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data;
    assert(after.count === 2, `the run rows started more runs: ${after.count}`);
    for (const r of list.runs) await post(A, `/v1/workflows/saapuva/runs/${r.runId}/cancel?${q()}`);
});

await test('an ai step waits for the member whose AI account it runs on', async () => {
    const def = {
        title: { en_US: 'Posting proposal' }, description: { en_US: 'A model proposes an account' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 0.5,
        steps: [{
            id: 'ehdota', by: { owner: B.name }, description: { en_US: 'Propose an account' }, required_to_function: 'none', timeout_min: 5,
            action: { kind: 'ai', prompt: 'Propose a ledger account for an electricity invoice. Answer with the number only.', result_to_key: key('laskut', 't-{run}') },
        }],
    };
    assert((await put(A, 'tiliointi', def)).status === 200, 'save');
    const pub = await post(A, `/v1/workflows/tiliointi/publish?${q()}`);
    assert(pub.status === 200 && pub.body.data.consents[0].state === 'waiting', `publish ${pub.status}: ${short(pub.body)}`);
    const run = await post(A, `/v1/workflows/tiliointi/run?${q()}`, { mode: 'full', target: 'live' });
    const rid = run.body.data.runId;
    await until(() => runOf(A, 'tiliointi', rid), r => r?.steps?.ehdota?.state === 'waiting-doer', 'the model was called before the member allowed it');
    const allow = await consent(B, 'tiliointi', 'ehdota', { decision: 'allow' });
    assert(allow.status === 200, `allow ${allow.status}: ${short(allow.body)}`);
    // The call now runs on the member's account. This node has no model, so the step ends without a result.
    const went = await until(() => runOf(A, 'tiliointi', rid), r => r?.steps?.ehdota?.state !== 'waiting-doer' && r?.steps?.ehdota?.state !== 'pending', 'the step did not start after the consent');
    assert(went.steps.ehdota.doer?.owner === B.name, `the payer: ${short(went.steps.ehdota.doer)}`);
});

console.log('\n=== The chat path: a member\'s agent reaches the workspace workflow over the node MCP ===\n');

await test('a member\'s agent reads the workspace workflow, lists its owner\'s consents, and is refused a publish', async () => {
    const agent = await makeAgent(BASE, B, ['workflow:read', 'workflow:write']);
    const s = await openSession(BASE, agent.token, 'e2e-workflows-team');
    const where = { organism_id: orgId, ws };
    // One workflow with organism_id and ws: the installed definition, who does each step, and the member's standing.
    const one = await callTool(s, 'aimeat_workflow_get', { id: 'lasku', ...where });
    assert(one.isError === false, `get refused: ${one.text}`);
    assert(one.data.def?.id === 'lasku' && one.data.organism === orgId && one.data.ws === ws && one.data.installed?.version === 2,
        `the workflow the agent reads: ${short({ id: one.data.def?.id, organism: one.data.organism, ws: one.data.ws, installed: one.data.installed })}`);
    assert(one.data.manager === false && one.data.may_write === true, `the member's standing: manager ${one.data.manager}, may_write ${one.data.may_write}`);
    const lue = one.data.doers.find((d: any) => d.step === 'lue');
    assert(lue?.owner === B.name && lue.kind === 'agent' && lue.consent === 'declined', `the doer of the agent step: ${short(lue)}`);
    // Without id: the workspace's workflows, one line each.
    const list = await callTool(s, 'aimeat_workflow_get', where);
    assert(list.isError === false, `list refused: ${list.text}`);
    const ids = list.data.workflows.map((w: any) => w.id).sort();
    assert(short(ids) === short(['hyvaksynta', 'lasku', 'saapuva', 'tiliointi', 'toinen']), `the workspace's workflows: ${short(ids)}`);
    // The owner's own consents: the agent step the member declined, and the ai step the member allowed.
    const mine = await callTool(s, 'aimeat_workflow_consents', {});
    assert(mine.isError === false, `consents refused: ${mine.text}`);
    const states = mine.data.consents.filter((c: any) => c.organism === orgId && c.ws === ws)
        .map((c: any) => `${c.workflow}/${c.step}:${c.kind}:${c.state}`).sort();
    assert(short(states) === short(['lasku/lue:agent:declined', 'tiliointi/ehdota:ai:allowed']), `the owner's consents: ${short(states)}`);
    assert(mine.data.count === mine.data.consents.length, `count ${mine.data.count} against ${mine.data.consents.length} entries`);
    // A member is no manager of the workspace, so the publish is refused with the service's own code.
    const pub = await callTool(s, 'aimeat_workflow_publish', { id: 'toinen', ...where });
    assert(pub.isError === true && pub.offered === true && pub.text.startsWith('MANAGER_REQUIRED: '), `the member's agent published: ${pub.text}`);
    // organism_id without ws names no workspace.
    const half = await callTool(s, 'aimeat_workflow_get', { id: 'lasku', organism_id: orgId });
    assert(half.isError === true && half.text.startsWith('INVALID_INPUT: '), `organism_id without ws: ${half.text}`);
});

await test('a member who left the organism does no step: it waits for another doer', async () => {
    const out = await json(`/v1/organisms/${orgId}/members/${B.name}`, { method: 'DELETE', headers: bearer(A.token) });
    assert(out.status === 200, `remove member ${out.status}: ${short(out.body)}`);
    const run = await post(A, `/v1/workflows/tiliointi/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    const held = await until(() => runOf(A, 'tiliointi', run.body.data.runId), r => r?.steps?.ehdota?.state === 'waiting-doer', 'a step ran for a member who left');
    assert(held.steps.ehdota.waitingDoer.reason === 'not-member', `the reason: ${short(held.steps.ehdota.waitingDoer)}`);
    const gone = await get(B, `/v1/workflows/tiliointi?${q()}`);
    assert(gone.status === 404, `the former member still reads the workflow: ${gone.status}`);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
process.exit(failed > 0 ? 1 : 0);
