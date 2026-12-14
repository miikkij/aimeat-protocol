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
 *   2026-12-14 — Rule 2b (stub scan round 2 B3, B18, B26): a manager's agent publishes over MCP and the doer reads
 *     the waiting step on GET /v1/workflows/consents; the doer's agent declines over aimeat_workflow_consent_set
 *     and the doer, the manager's page and the agent read it declined; a group saved over MCP is read back by a
 *     member, and a refused or deleted group is absent from the list.
 *   2026-12-07 — "A row that lands starts one run" waits until both runs' steps wait for the role, not only
 *     until both runs are listed: on the nightly's slower machine the run was listed before its step had put
 *     its question, and the case read [null,null] (red on postgres-kysely two nights running; test timing).
 *   2026-12-05 — An ai step is paid by the member it names: with a fake model endpoint per account, the call lands on the
 *     member's and none on the publisher's (test/helpers/fake-ai-provider.ts).
 *   2026-12-05 — A deleted workspace, and a deleted organism, take their installed workflows, index entries and
 *     consents with them (the last two tests; the workspaces are gone after them).
 *   2026-12-05 — Groups of an organism (save, read, the refusals, a non-member refused, delete, and over MCP), a
 *     question put to a group, a group with nobody, a group refused on an agent or ai step and when unknown, and a
 *     workflow's named owner: the default, the notice, a publish by an owner who is no manager, an outsider refused.
 *   2026-12-05 — The chat path: a member's agent reads the workspace workflow and its owner's consents over the
 *     node MCP with organism_id and ws, is refused a publish (MANAGER_REQUIRED), and organism_id without ws is
 *     INVALID_INPUT.
 *   2026-12-05 — Doers and consents, the question's addressee, the run's row, and a run per row.
 *   2026-12-05 — Initial: draft, publish, read, and the rules a workspace workflow is saved under.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson } from './helpers/fake-ai-provider.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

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
    // A run is listed before its first step has put its question; wait for both questions, not only
    // for both runs, or a slow machine reads a step that has not yet reached waiting-human.
    const list = await until(async () => (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data,
        d => d?.count === 2 && d.runs.every((r: any) => r.steps?.kasittele?.state === 'waiting-human'), 'two rows did not start two runs that wait for the role');
    const ids = list.runs.map((r: any) => r.vars.event_row_id).sort();
    assert(short(ids) === short(['r-1', 'r-2']), `each run's row: ${short(ids)}`);
    assert(list.runs.every((r: any) => r.steps.kasittele.state === 'waiting-human' && r.steps.kasittele.human.role === 'admin' && r.steps.kasittele.human.to.includes(A.name)),
        `the role's question: ${short(list.runs.map((r: any) => r.steps.kasittele.human))}`);
    await sleep(1500);
    const after = (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data;
    assert(after.count === 2, `the run rows started more runs: ${after.count}`);
    for (const r of list.runs) await post(A, `/v1/workflows/saapuva/runs/${r.runId}/cancel?${q()}`);
});

await test('a row sent again with the same row id starts no second run, and a new row beside it starts one', async () => {
    // The sender repeats r-1 (a retry, or the same invoice sent twice) and adds r-3 in the same write.
    const again = await post(B, `/v1/organisms/${orgId}/workspace/rows/saapunut?ws=${ws}`, { rows: [{ rowId: 'r-1', body: { n: 1, sent: 'twice' } }, { rowId: 'r-3', body: { n: 3 } }] });
    assert(again.status === 200 && again.body.data.written === 2, `rows ${again.status}: ${short(again.body)}`);
    const list = await until(async () => (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data, d => d?.count >= 3, 'the new row started no run');
    await sleep(1500);
    const after = (await get(B, `/v1/workflows/saapuva/runs?${q()}`)).body.data;
    const perRow = (id: string) => after.runs.filter((r: any) => r.vars.event_row_id === id).length;
    assert(after.count === 3 && perRow('r-1') === 1 && perRow('r-3') === 1, `runs per row after the repeat: ${short({ count: after.count, r1: perRow('r-1'), r3: perRow('r-3') })}`);
    // The row itself took the second write: only the run was not started twice.
    const rows = await get(B, `/v1/organisms/${orgId}/workspace/rows/saapunut?ws=${ws}`);
    assert((rows.body.data.rows ?? []).find((r: any) => r.rowId === 'r-1')?.body?.sent === 'twice', `the repeated row kept its old content: ${short(rows.body.data.rows)}`);
    for (const r of list.runs.filter((x: any) => x.status === 'waiting-step')) await post(A, `/v1/workflows/saapuva/runs/${r.runId}/cancel?${q()}`);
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

await test('an ai step is paid by the member it names: the model call goes out on that member\'s AI settings, never the publisher\'s', async () => {
    // Two model endpoints, one per account: the request lands on the one whose settings the node used.
    const forMember = await startFakeAiProvider(0);
    const forPublisher = await startFakeAiProvider(0);
    try {
        forMember.setDefault('chat', chatJson('4000', { usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8, cost: 0.002 } }));
        forPublisher.setDefault('chat', chatJson('9999'));
        const settings = (p: { baseUrl: string }) => ({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: p.baseUrl, model: 'stub/payer-model', daily_budget_usd: 5 } });
        assert((await post(B, '/v1/memory', settings(forMember))).body?.ok === true, 'the member\'s AI settings');
        assert((await post(A, '/v1/memory', settings(forPublisher))).body?.ok === true, 'the publisher\'s AI settings');
        const def = {
            title: { en_US: 'Posting proposal, paid' }, description: { en_US: 'A model proposes an account on the member\'s account' },
            trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 0.5,
            steps: [{
                id: 'ehdota', by: { owner: B.name }, description: { en_US: 'Propose an account' }, required_to_function: 'none', timeout_min: 5,
                action: { kind: 'ai', prompt: 'Propose a ledger account for an electricity invoice. Answer with the number only.', result_to_key: key('laskut', 'tp-{run}') },
            }],
        };
        assert((await put(A, 'tiliointi-maksaja', def)).status === 200, 'save');
        assert((await post(A, `/v1/workflows/tiliointi-maksaja/publish?${q()}`)).status === 200, 'publish');
        assert((await consent(B, 'tiliointi-maksaja', 'ehdota', { decision: 'allow' })).status === 200, 'the member allows the step');
        const run = await post(A, `/v1/workflows/tiliointi-maksaja/run?${q()}`, { mode: 'full', target: 'live' });
        assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
        const done = await until(() => runOf(A, 'tiliointi-maksaja', run.body.data.runId), r => r?.steps?.ehdota?.state === 'green', 'the ai step did not produce');
        assert(forMember.requestsFor('chat').length >= 1, `the member's endpoint got ${forMember.requestsFor('chat').length} calls`);
        assert(forPublisher.requestsFor('chat').length === 0, `the publisher's endpoint got ${forPublisher.requestsFor('chat').length} calls: the publisher paid`);
        assert(done.steps.ehdota.doer?.owner === B.name, `the run's doer: ${short(done.steps.ehdota.doer)}`);
        // Deleting the workflow takes the member's consent to its step with it.
        const before = ((await get(B, '/v1/workflows/consents')).body.data.consents as any[]).filter(c => c.workflow === 'tiliointi-maksaja');
        assert(before.length === 1, `the member's consent before the delete: ${short(before)}`);
        const del = await json(`/v1/workflows/tiliointi-maksaja?${q()}&with_runs=true`, { method: 'DELETE', headers: bearer(A.token) });
        assert(del.status === 200, `delete ${del.status}: ${short(del.body)}`);
        const after = ((await get(B, '/v1/workflows/consents')).body.data.consents as any[]).filter(c => c.workflow === 'tiliointi-maksaja');
        assert(after.length === 0, `the deleted workflow's consent is still listed: ${short(after)}`);
    } finally {
        // The workflow goes, so the tests after this one read the workspace as they did before it.
        await json(`/v1/workflows/tiliointi-maksaja?${q()}&with_runs=true`, { method: 'DELETE', headers: bearer(A.token) }).catch(() => undefined);
        await post(B, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
        await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
        await forMember.close();
        await forPublisher.close();
    }
});

console.log('\n=== The chat path: a member\'s agent reaches the workspace workflow over the node MCP ===\n');

await test('a member\'s agent reads the workspace workflow, lists its owner\'s consents, and is refused a publish', async () => {
    const agent = await makeAgent(BASE, B, ['workflow:read', 'workflow:write', 'ai:use']);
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
    // The agent allows the ai step it holds ai:use for, and is refused the agent step, which spends work:request.
    const ai = await callTool(s, 'aimeat_workflow_consent_set', { id: 'tiliointi', step_id: 'ehdota', decision: 'allow', ...where });
    assert(ai.isError === false && ai.data.state === 'allowed', `the agent's allow of the ai step: ${ai.text}`);
    const work = await callTool(s, 'aimeat_workflow_consent_set', { id: 'lasku', step_id: 'lue', decision: 'allow', ...where });
    assert(work.isError === true && work.text.startsWith('SCOPE_DENIED: '), `the agent allowed an agent step without work:request: ${work.text}`);
    // A member is no manager of the workspace, so the publish is refused with the service's own code.
    const pub = await callTool(s, 'aimeat_workflow_publish', { id: 'toinen', ...where });
    assert(pub.isError === true && pub.offered === true && pub.text.startsWith('MANAGER_REQUIRED: '), `the member's agent published: ${pub.text}`);
    // organism_id without ws names no workspace.
    const half = await callTool(s, 'aimeat_workflow_get', { id: 'lasku', organism_id: orgId });
    assert(half.isError === true && half.text.startsWith('INVALID_INPUT: '), `organism_id without ws: ${half.text}`);
});

await test('a manager\'s agent publishes over MCP and the doer reads the waiting step; the doer\'s agent declines it over MCP and the doer reads it declined', async () => {
    // Rule 2b (stub scan round 2 B3, B18): the publish above was only seen refused, and the consent
    // only seen allowed. Here the publish succeeds, and the reader is the member the step names.
    const def = {
        title: { en_US: 'Posting check' }, description: { en_US: 'A model checks a posting' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 0.5,
        steps: [{
            id: 'tarkista', by: { owner: B.name }, description: { en_US: 'Check the posting' }, required_to_function: 'none', timeout_min: 5,
            action: { kind: 'ai', prompt: 'Is account 4000 right for an electricity invoice? Answer yes or no.', result_to_key: key('laskut', 'mc-{run}') },
        }],
    };
    const where = { organism_id: orgId, ws };
    try {
        assert((await put(A, 'mcp-julkaisu', def)).status === 200, 'save the draft');
        // Publishing installs steps that run with the publisher's permissions too, so the agent holds what the step spends.
        const managerAgent = await makeAgent(BASE, A, ['workflow:read', 'workflow:write', 'ai:use', 'memory:read', 'memory:read-as-owner']);
        const ms = await openSession(BASE, managerAgent.token, 'e2e-workflows-team');
        const pub = await callTool(ms, 'aimeat_workflow_publish', { id: 'mcp-julkaisu', ...where });
        assert(pub.isError === false && pub.data.version === 1 && pub.data.organism === orgId && pub.data.ws === ws, `the manager's agent's publish: ${pub.text}`);
        assert(pub.data.consents?.[0]?.step === 'tarkista' && pub.data.consents[0].owner === B.name && pub.data.consents[0].state === 'waiting',
            `the publish asks the doer: ${short(pub.data.consents)}`);
        const installed = await get(A, `/v1/workflows/mcp-julkaisu?${q()}`);
        assert(installed.status === 200 && installed.body.data.installed?.version === 1, `the installed copy: ${short(installed.body.data?.installed)}`);

        const mine = await get(B, '/v1/workflows/consents');
        const row = (mine.body.data.consents as any[]).find(c => c.workflow === 'mcp-julkaisu' && c.step === 'tarkista');
        assert(mine.status === 200 && row?.state === 'waiting' && row.kind === 'ai', `the doer's own list after the MCP publish: ${short(row)}`);

        const memberAgent = await makeAgent(BASE, B, ['workflow:read', 'workflow:write', 'ai:use']);
        const bs = await openSession(BASE, memberAgent.token, 'e2e-workflows-team');
        const no = await callTool(bs, 'aimeat_workflow_consent_set', { id: 'mcp-julkaisu', step_id: 'tarkista', decision: 'decline', ...where });
        assert(no.isError === false && no.data.state === 'declined', `the doer's agent's decline: ${no.text}`);
        const after = ((await get(B, '/v1/workflows/consents')).body.data.consents as any[]).find(c => c.workflow === 'mcp-julkaisu' && c.step === 'tarkista');
        assert(after?.state === 'declined', `the doer reads the step declined: ${short(after)}`);
        const doers = (await get(A, `/v1/workflows/mcp-julkaisu?${q()}`)).body.data.doers;
        assert(doers.find((d: any) => d.step === 'tarkista')?.consent === 'declined', `the manager's page reads it declined: ${short(doers)}`);
        const overMcp = await callTool(bs, 'aimeat_workflow_consents', {});
        assert(overMcp.data.consents.some((c: any) => c.workflow === 'mcp-julkaisu' && c.state === 'declined'), `the doer's agent reads it declined: ${short(overMcp.data)}`);
    } finally {
        // The workflow goes, so the tests after this one read the workspace as they did before it.
        await json(`/v1/workflows/mcp-julkaisu?${q()}&with_runs=true`, { method: 'DELETE', headers: bearer(A.token) }).catch(() => undefined);
    }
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

console.log('\n=== The groups of an organism, a question put to a group, and a workflow\'s named owner ===\n');

// A second organism, so the groups and the owner do not change what the tests above read.
let D: Who = { name: '', token: '' };   // a member, in the group
let E: Who = { name: '', token: '' };   // a member, in the group
let F: Who = { name: '', token: '' };   // a member, outside the group
let org2 = '';
let ws2 = '';
const q2 = (): string => `organism=${org2}&ws=${ws2}`;
const key2 = (id: string): string => `organism.${org2}.w.${ws2}.laskut.${id}`;
const groupPath = (id = ''): string => `/v1/organisms/${org2}/groups${id ? `/${id}` : ''}`;
const put2 = (who: Who, id: string, def: unknown) =>
    json(`/v1/workflows/${id}?${q2()}`, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(def) });
const runOf2 = async (who: Who, id: string, rid: string): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}?${q2()}`)).body.data;

/** A workflow of one question, put to the doer named. */
const groupQuestionDef = (by: Record<string, string>, answerId: string, extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Check a payment' }, description: { en_US: 'One question to a group' },
    trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', ...extra,
    steps: [{
        id: 'tarkista', description: { en_US: 'Check' }, required_to_function: 'none', by,
        action: {
            kind: 'human-input', work: 'approve',
            question: { prompt: 'Is the payment right?', options: [{ id: 'yes', label: 'Right' }, { id: 'no', label: 'Wrong' }] },
            answer_to_key: key2(`${answerId}-{run}`),
        },
    }],
});

await test('setup: a second organism with a workspace and three members who read it', async () => {
    const d = await registerOwner(BASE, `twd${STAMP}`);
    const e = await registerOwner(BASE, `twe${STAMP}`);
    const f = await registerOwner(BASE, `twf${STAMP}`);
    D = { name: d.name, token: d.token }; E = { name: e.name, token: e.token }; F = { name: f.name, token: f.token };
    const org = await post(A, '/v1/organisms', { name: `twg-${STAMP}`, description: 'groups', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    org2 = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${org2}/workspaces`, {
        name: 'Maksut',
        manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
        schemas: { laskut: { type: 'object', properties: {
            id: { type: 'string' }, picks: { type: 'array', items: { type: 'string' } }, pick: { type: 'string' }, other: { type: 'string' },
            by: { type: 'string' }, byIsHuman: { type: 'boolean' }, owner: { type: 'string' }, answeredAt: { type: 'string' },
        } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws2 = w.body.data.ws;
    for (const who of [D, E, F]) {
        const add = await post(A, `/v1/organisms/${org2}/members`, { ghii: who.name });
        assert(add.status === 201, `add member ${add.status}: ${short(add.body)}`);
        const grant = await post(A, `/v1/organisms/${org2}/workspace-access/grant`, { ws: ws2, grantee: who.name, role: 'contributor' });
        assert(grant.status === 200, `grant ${grant.status}: ${short(grant.body)}`);
    }
});

await test('an admin saves a group, a member reads it, a member and an outsider are refused', async () => {
    const save = await json(groupPath('tarkastajat'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'Payment checkers', description: 'Check payments', members: [D.name, E.name] }) });
    assert(save.status === 201 && save.body.data.created === true && save.body.data.group.id === 'tarkastajat', `save ${save.status}: ${short(save.body)}`);
    const again = await json(groupPath('tarkastajat'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'Payment checkers', members: [D.name, E.name] }) });
    assert(again.status === 200 && again.body.data.created === false, `replace ${again.status}: ${short(again.body)}`);
    const read = await get(D, groupPath());
    assert(read.status === 200, `the member's read ${read.status}: ${short(read.body)}`);
    const g = read.body.data.groups.find((x: any) => x.id === 'tarkastajat');
    assert(g?.name === 'Payment checkers' && short([...g.members].sort()) === short([D.name, E.name].sort()) && g.updatedBy === A.name, `the group: ${short(g)}`);
    // The paths are written out, so the route refusal check (scripts/lib/route-refusals.ts) reads them.
    const byMember = await json(`/v1/organisms/${org2}/groups/oma`, { method: 'PUT', headers: bearer(D.token), body: JSON.stringify({ name: 'Mine', members: [D.name] }) });
    assert(byMember.status === 403 && byMember.body.error.code === 'ACCESS_DENIED', `a member saved a group: ${byMember.status} ${short(byMember.body)}`);
    const byMemberDelete = await json(`/v1/organisms/${org2}/groups/tarkastajat`, { method: 'DELETE', headers: bearer(D.token) });
    assert(byMemberDelete.status === 403, `a member deleted a group: ${byMemberDelete.status} ${short(byMemberDelete.body)}`);
    const outsiderRead = await json(`/v1/organisms/${org2}/groups`, { headers: bearer(C.token) });
    assert(outsiderRead.status === 403 && outsiderRead.body.error.code === 'ACCESS_DENIED', `the outsider read the groups: ${outsiderRead.status} ${short(outsiderRead.body)}`);
    const outsiderSave = await json(`/v1/organisms/${org2}/groups/x`, { method: 'PUT', headers: bearer(C.token), body: JSON.stringify({ name: 'x', members: [] }) });
    assert(outsiderSave.status === 403, `the outsider saved a group: ${outsiderSave.status} ${short(outsiderSave.body)}`);
    const anon = await json(groupPath());
    assert(anon.status === 401, `a caller with no session read the groups: ${anon.status}`);
});

await test('only an active member is put in a group, and a deleted group is gone', async () => {
    const outsider = await json(groupPath('sekalaiset'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'Mixed', members: [D.name, C.name] }) });
    assert(outsider.status === 400 && outsider.body.error.code === 'NOT_MEMBER' && short(outsider.body.error.details?.not_members) === short([C.name]),
        `a non-member was put in a group: ${outsider.status} ${short(outsider.body)}`);
    const badId = await json(groupPath('Iso_Kirjain'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'x', members: [] }) });
    assert(badId.status === 400, `a group id that is no slug: ${badId.status}`);
    const temp = await json(groupPath('valiaikainen'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'Temporary', members: [F.name] }) });
    assert(temp.status === 201, `temporary ${temp.status}: ${short(temp.body)}`);
    const del = await json(groupPath('valiaikainen'), { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 200 && del.body.data.deleted === 'valiaikainen', `delete ${del.status}: ${short(del.body)}`);
    const list = await get(A, groupPath());
    assert(!list.body.data.groups.some((x: any) => x.id === 'valiaikainen'), `the deleted group is still listed: ${short(list.body.data.groups.map((x: any) => x.id))}`);
    const twice = await json(groupPath('valiaikainen'), { method: 'DELETE', headers: bearer(A.token) });
    assert(twice.status === 404, `a second delete: ${twice.status}`);
});

await test('a question put to a group reaches each member of it, the first answer decides, and the owner defaults to the publisher', async () => {
    assert((await put2(A, 'maksu', groupQuestionDef({ group: 'tarkastajat' }, 'm'))).status === 200, 'save');
    const pub = await post(A, `/v1/workflows/maksu/publish?${q2()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    const read = await get(D, `/v1/workflows/maksu?${q2()}`);
    assert(read.body.data.owner === A.name, `the owner: ${short(read.body.data.owner)}`);
    const doer = read.body.data.doers.find((x: any) => x.step === 'tarkista');
    assert(doer?.group === 'tarkastajat' && doer.group_name === 'Payment checkers' && short([...doer.group_members].sort()) === short([D.name, E.name].sort()) && doer.member === true,
        `the group doer: ${short(doer)}`);
    const list = await get(D, `/v1/workflows?${q2()}`);
    assert(list.body.data.workflows.find((w: any) => w.id === 'maksu')?.owner === A.name, `the list's owner: ${short(list.body.data.workflows)}`);
    const run = await post(A, `/v1/workflows/maksu/run?${q2()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    const rid = run.body.data.runId;
    const asked = await until(() => runOf2(A, 'maksu', rid), r => r?.steps?.tarkista?.state === 'waiting-human', 'the question was not asked');
    assert(short([...asked.steps.tarkista.human.to].sort()) === short([D.name, E.name].sort()) && asked.steps.tarkista.human.group === 'tarkastajat',
        `who was asked: ${short(asked.steps.tarkista.human)}`);
    for (const who of [D, E]) {
        const mine = (await get(who, '/v1/workflows/pending-inputs')).body.data.inputs.filter((i: any) => i.runId === rid);
        assert(mine.length === 1 && mine[0].ws === ws2, `${who.name}'s waiting questions: ${short(mine)}`);
    }
    const theirs = (await get(F, '/v1/workflows/pending-inputs')).body.data.inputs.filter((i: any) => i.runId === rid);
    assert(theirs.length === 0, `a member outside the group is listed the question: ${short(theirs)}`);
    const outside = await post(F, `/v1/workflows/maksu/runs/${rid}/steps/tarkista/answer?${q2()}`, { picks: ['yes'] });
    assert(outside.status === 403 && outside.body.error.code === 'NOT_ASKED', `a member outside the group answered: ${outside.status} ${short(outside.body)}`);
    const first = await post(E, `/v1/workflows/maksu/runs/${rid}/steps/tarkista/answer?${q2()}`, { picks: ['yes'] });
    assert(first.status === 200, `the first answer ${first.status}: ${short(first.body)}`);
    const second = await post(D, `/v1/workflows/maksu/runs/${rid}/steps/tarkista/answer?${q2()}`, { picks: ['no'] });
    expectRefusal(second, 409, 'WORKFLOW_STEP_NOT_WAITING');
    const ended = await until(async () => { const r = await runOf2(A, 'maksu', rid); return r && { status: r.status, steps: r.steps, events: r.events }; },
        r => r?.status === 'done', 'the run did not end done');
    assert(ended.steps.tarkista.human.answer.pick === 'yes', `the deciding answer: ${short(ended.steps.tarkista.human.answer)}`);
    const rows = await get(D, `/v1/organisms/${org2}/workspace/rows/workflow-run?ws=${ws2}`);
    const row = (rows.body.data.rows ?? []).find((r: any) => r.rowId === rid);
    assert(row?.body?.steps?.[0]?.group === 'tarkastajat', `the run row's step: ${short(row?.body?.steps)}`);
});

await test('a group with nobody makes the step wait, and the named owner is told', async () => {
    const empty = await json(groupPath('tyhja'), { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ name: 'Nobody yet', members: [] }) });
    assert(empty.status === 201, `empty group ${empty.status}: ${short(empty.body)}`);
    // E is a member and no manager: named the owner, E is the one told.
    assert((await put2(A, 'tyhja', groupQuestionDef({ group: 'tyhja' }, 't', { owner: E.name }))).status === 200, 'save');
    const pub = await post(A, `/v1/workflows/tyhja/publish?${q2()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    assert((await get(A, `/v1/workflows/tyhja?${q2()}`)).body.data.owner === E.name, 'the named owner is not on the read');
    const run = await post(A, `/v1/workflows/tyhja/run?${q2()}`, { mode: 'full', target: 'live' });
    const rid = run.body.data.runId;
    const held = await until(() => runOf2(A, 'tyhja', rid), r => r?.steps?.tarkista?.state === 'waiting-doer', 'the step did not wait for a doer');
    assert(held.steps.tarkista.waitingDoer.reason === 'group-empty' && held.steps.tarkista.waitingDoer.group === 'tyhja', `the reason: ${short(held.steps.tarkista.waitingDoer)}`);
    const notices = async (who: Who) => ((await get(who, '/v1/notifications')).body?.data?.notifications ?? []) as any[];
    const told = await until(() => notices(E), list => list.some(n => n.i18n?.key === 'workflow_waiting_doer_group_empty'), 'the owner was not told');
    assert(told.find(n => n.i18n?.key === 'workflow_waiting_doer_group_empty').i18n.vars.group === 'Nobody yet', `the notice: ${short(told.filter(n => n.i18n?.key?.startsWith('workflow_waiting')))}`);
    assert(!(await notices(A)).some(n => n.i18n?.key === 'workflow_waiting_doer_group_empty'), 'the publisher was told instead of the owner');
    await post(A, `/v1/workflows/tyhja/runs/${rid}/cancel?${q2()}`);
});

await test('a group does an agent step or an ai step of nobody, and a group the organism lacks is refused', async () => {
    const agentStep = {
        title: { en_US: 'x' }, description: { en_US: 'x' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'tee', agent: 'botx', by: { group: 'tarkastajat' }, description: { en_US: 'Do' }, required_to_function: 'none', success_signal: { kind: 'deterministic', key: key2('a-{run}'), op: 'nonempty' } }],
    };
    const agent = await put2(A, 'ryhma-agentti', agentStep);
    assert(agent.status === 400 && errorsOf(agent).includes('never a group'), `an agent step by a group: ${agent.status} ${errorsOf(agent)}`);
    const aiStep = { ...agentStep, steps: [{ id: 'tee', by: { group: 'tarkastajat' }, description: { en_US: 'Do' }, required_to_function: 'none', action: { kind: 'ai', prompt: 'x', result_to_key: key2('a-{run}') } }] };
    const ai = await put2(A, 'ryhma-ai', aiStep);
    assert(ai.status === 400 && errorsOf(ai).includes('never a group'), `an ai step by a group: ${ai.status} ${errorsOf(ai)}`);
    const unknown = await put2(A, 'ei-ryhmaa', groupQuestionDef({ group: 'ei-ole' }, 'u'));
    assert(unknown.status === 400 && errorsOf(unknown).includes('has no group') && errorsOf(unknown).includes('ei-ole') && errorsOf(unknown).includes('tarkista'), `an unknown group: ${unknown.status} ${errorsOf(unknown)}`);
    const both = await put2(A, 'kaksi', groupQuestionDef({ group: 'tarkastajat', role: 'admin' }, 'k'));
    assert(both.status === 400, `a doer with a group and a role: ${both.status} ${errorsOf(both)}`);
});

await test('a named owner who is no manager publishes the next version, and one installed copy remains', async () => {
    assert((await put2(A, 'omistettu', groupQuestionDef({ owner: D.name }, 'o', { owner: D.name }))).status === 200, 'save');
    const first = await post(A, `/v1/workflows/omistettu/publish?${q2()}`);
    assert(first.status === 200 && first.body.data.holder === A.name, `the manager's publish ${first.status}: ${short(first.body)}`);
    // E is a member, neither a manager nor the owner.
    assert((await put2(E, 'omistettu', groupQuestionDef({ owner: D.name }, 'o2', { owner: D.name }))).status === 200, 'the member\'s draft');
    const byOther = await post(E, `/v1/workflows/omistettu/publish?${q2()}`);
    assert(byOther.status === 403 && byOther.body.error.code === 'MANAGER_REQUIRED', `a member who is not the owner published: ${byOther.status} ${short(byOther.body)}`);
    const byOwner = await post(D, `/v1/workflows/omistettu/publish?${q2()}`);
    assert(byOwner.status === 200 && byOwner.body.data.version === 2 && byOwner.body.data.holder === D.name && byOwner.body.data.moved_from === A.name,
        `the owner's publish ${byOwner.status}: ${short(byOwner.body)}`);
    const read = await get(A, `/v1/workflows/omistettu?${q2()}`);
    assert(read.body.data.installed?.version === 2 && read.body.data.installed.holder === D.name && read.body.data.owner === D.name, `after the owner's publish: ${short({ installed: read.body.data.installed, owner: read.body.data.owner })}`);
    const copies = async (who: Who) => ((await get(who, '/v1/workflows?include=installed')).body.data.workflows as any[]).filter(w => w.scope?.id === 'omistettu' && w.scope?.ws === ws2);
    assert((await copies(A)).length === 0, `the manager still holds a copy: ${short((await copies(A)).map(w => w.id))}`);
    assert((await copies(D)).length === 1, `the owner holds ${(await copies(D)).length} copies`);
    const list = (await get(A, `/v1/workflows?${q2()}`)).body.data.workflows.filter((w: any) => w.id === 'omistettu');
    assert(list.length === 1 && list[0].installed?.holder === D.name, `the workspace lists: ${short(list)}`);
    const run = await post(D, `/v1/workflows/omistettu/run?${q2()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `the moved copy runs: ${run.status} ${short(run.body)}`);
    await until(() => runOf2(D, 'omistettu', run.body.data.runId), r => r?.steps?.tarkista?.state === 'waiting-human', 'the moved copy did not ask its question');
    // The run is held by the owner, who is no manager and could not write a row there in person:
    // the node still writes the run's row, and the owner still cannot write one by hand.
    const ownRows = await get(A, `/v1/organisms/${org2}/workspace/rows/workflow-run?ws=${ws2}`);
    const ownRow = (ownRows.body.data.rows ?? []).find((r: any) => r.rowId === run.body.data.runId);
    assert(ownRow?.body?.status === 'waiting-step', `the owner-held run has no row: ${short((ownRows.body.data.rows ?? []).map((r: any) => r.rowId))}`);
    const byHand = await json(`/v1/organisms/${org2}/workspace/rows/workflow-run?ws=${ws2}`, { method: 'POST', headers: bearer(D.token), body: JSON.stringify({ rows: [{ rowId: run.body.data.runId, body: { status: 'forged' } }] }) });
    assert(byHand.status === 403, `the owner rewrote the run's row by hand: ${byHand.status} ${short(byHand.body)}`);
    await post(D, `/v1/workflows/omistettu/runs/${run.body.data.runId}/cancel?${q2()}`);
});

await test('a person outside the organism cannot be named the owner', async () => {
    const r = await put2(A, 'vieras', groupQuestionDef({ owner: A.name }, 'v', { owner: C.name }));
    assert(r.status === 400 && errorsOf(r).includes('not an active member'), `an outsider was named the owner: ${r.status} ${errorsOf(r)}`);
    const personal = await json(`/v1/workflows/oma-omistaja-${STAMP}`, { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ ...groupQuestionDef({ owner: A.name }, 'p', { owner: A.name }), steps: [{ id: 's', description: { en_US: 'x' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'x', options: [{ id: 'a', label: 'a' }] } } }] }) });
    assert(personal.status === 400 && errorsOf(personal).includes('personal workflow'), `a personal workflow named an owner: ${personal.status} ${errorsOf(personal)}`);
});

await test('the chat path: an admin\'s agent lists the groups and saves one; a member\'s agent is refused a save', async () => {
    const agent = await makeAgent(BASE, A, ['organism:read', 'organism:write']);
    const s = await openSession(BASE, agent.token, 'e2e-workflows-team-groups');
    const list = await callTool(s, 'aimeat_organism_groups', { organism_id: org2 });
    assert(list.isError === false && list.data.groups.some((g: any) => g.id === 'tarkastajat') && list.data.count === list.data.groups.length, `the agent's list: ${list.text}`);
    const save = await callTool(s, 'aimeat_organism_group_save', { organism_id: org2, group_id: 'hyvaksyjat', name: 'Approvers', members: [E.name, F.name] });
    assert(save.isError === false && save.data.created === true && short(save.data.group.members) === short([E.name, F.name]), `the agent's save: ${save.text}`);
    // Read back as a member of the organism (Rule 2b, stub scan round 2 B26): the echo above is not the stored group.
    const groupsAs = async (who: Who) => (await get(who, groupPath())).body.data.groups as any[];
    const stored = (await groupsAs(E)).find(g => g.id === 'hyvaksyjat');
    assert(stored?.name === 'Approvers' && short([...stored.members].sort()) === short([E.name, F.name].sort()) && stored.updatedBy === A.name,
        `the member reads the group the agent saved: ${short(stored)}`);
    const bad = await callTool(s, 'aimeat_organism_group_save', { organism_id: org2, group_id: 'huono', name: 'Bad', members: [C.name] });
    assert(bad.isError === true && bad.text.startsWith('NOT_MEMBER: '), `a non-member through the agent: ${bad.text}`);
    assert(!(await groupsAs(A)).some(g => g.id === 'huono'), 'the refused save stored no group');
    const del = await callTool(s, 'aimeat_organism_group_delete', { organism_id: org2, group_id: 'hyvaksyjat' });
    assert(del.isError === false && del.data.deleted === 'hyvaksyjat', `the agent's delete: ${del.text}`);
    assert(!(await groupsAs(E)).some(g => g.id === 'hyvaksyjat'), 'the deleted group is gone for the member');
    // The directory settings: manual is kept with no directory bound; suggest needs one.
    const manual = await callTool(s, 'aimeat_organism_groups_settings', { organism_id: org2, directory_mode: 'manual' });
    assert(manual.isError === false, `the agent's manual mode: ${manual.text}`);
    const suggest = await callTool(s, 'aimeat_organism_groups_settings', { organism_id: org2, directory_mode: 'suggest' });
    assert(suggest.isError === true && suggest.text.startsWith('NO_DIRECTORY: '), `suggest with no directory: ${suggest.text}`);
    const memberAgent = await makeAgent(BASE, D, ['organism:read', 'organism:write']);
    const ms = await openSession(BASE, memberAgent.token, 'e2e-workflows-team-groups-m');
    const refused = await callTool(ms, 'aimeat_organism_group_save', { organism_id: org2, group_id: 'oma', name: 'Mine', members: [D.name] });
    assert(refused.isError === true && refused.text.startsWith('ACCESS_DENIED: '), `a member's agent saved a group: ${refused.text}`);
    assert(!(await groupsAs(A)).some(g => g.id === 'oma'), 'the member\'s refused save stored no group');
    const settings = await callTool(ms, 'aimeat_organism_groups_settings', { organism_id: org2, directory_mode: 'manual' });
    assert(settings.isError === true && settings.text.startsWith('ACCESS_DENIED: '), `a member's agent changed the directory settings: ${settings.text}`);
});

console.log('\n=== A deleted workspace or organism takes its workflows with it (the workspaces are gone after this) ===\n');

await test('a manager deletes the workspace: its installed workflows, index entries and consents go with it', async () => {
    const installed = async (who: Who, organism: string) => ((await get(who, '/v1/workflows?include=installed')).body.data.workflows as any[]).filter(w => w.scope?.organism === organism);
    assert((await installed(A, orgId)).length > 0, 'the manager holds no installed copy before the delete');
    // A person outside the organism does not delete it, and its workflows stay.
    const byOutsider = await json(`/v1/organisms/${orgId}/workspace?ws=${ws}`, { method: 'DELETE', headers: bearer(C.token) });
    assert(byOutsider.status === 403 && byOutsider.body.error.code === 'ACCESS_DENIED', `the outsider deleted the workspace: ${byOutsider.status} ${short(byOutsider.body)}`);
    assert((await installed(A, orgId)).length > 0, 'a refused delete removed the workflows');
    const del =await json(`/v1/organisms/${orgId}/workspace?ws=${ws}`, { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 200, `delete ${del.status}: ${short(del.body)}`);
    const left = await installed(A, orgId);
    assert(left.length === 0, `installed copies outlived their workspace: ${short(left.map(w => w.id))}`);
    const listed = (await get(A, '/v1/workflows/workspaces')).body.data.workspaces.filter((w: any) => w.organism === orgId);
    assert(listed.length === 0, `the index still names the workspace: ${short(listed)}`);
    const read = await get(A, `/v1/workflows/lasku?${q()}`);
    // A workspace with no manifest is read by nobody (access-guard.ts decideWorkspaceRead): 403, never the workflow.
    assert(read.status === 403, `the deleted workspace's workflow still reads: ${read.status} ${short(read.body)}`);
    // The member's consents to the workspace's steps went too (B left the organism earlier and keeps the session).
    const consents = (await get(B, '/v1/workflows/consents')).body.data.consents.filter((c: any) => c.organism === orgId);
    assert(consents.length === 0, `consents outlived their workspace: ${short(consents)}`);
});

await test('the creator deletes the organism: the workflows of its workspaces go with it', async () => {
    const installed = async (who: Who) => ((await get(who, '/v1/workflows?include=installed')).body.data.workflows as any[]).filter(w => w.scope?.organism === org2);
    assert((await installed(D)).length === 1 && (await installed(A)).length > 0, 'the copies to remove are not there before the delete');
    const del = await json(`/v1/organisms/${org2}`, { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 200, `delete ${del.status}: ${short(del.body)}`);
    assert((await installed(A)).length === 0 && (await installed(D)).length === 0, 'installed copies outlived their organism');
    const listed = (await get(D, '/v1/workflows/workspaces')).body.data.workspaces.filter((w: any) => w.organism === org2);
    assert(listed.length === 0, `the index still names the organism's workspace: ${short(listed)}`);
});

finish();
