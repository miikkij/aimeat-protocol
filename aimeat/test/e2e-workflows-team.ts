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
 * @version-history
 *   2026-12-05 — Initial: draft, publish, read, and the rules a workspace workflow is saved under.
 */
import { registerOwner } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const STAMP = Date.now().toString(36).slice(-6);

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 500);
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
        ] },
        schemas: { laskut: { type: 'object' } },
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
    const pub = await post(B, `/v1/workflows/toinen/publish?${q()}`);
    assert(pub.status === 403 && pub.body.error.code === 'MANAGER_REQUIRED', `the member published: ${pub.status} ${short(pub.body)}`);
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
    // The manager's own list holds their personal workflows; the installed copy is the workspace's.
    const own = await get(A, '/v1/workflows');
    const scoped = own.body.data.workflows.filter((w: any) => w.scope);
    assert(scoped.length === 1 && scoped[0].scope.id === 'hyvaksynta', `the installed copy under the manager: ${short(scoped.map((w: any) => w.id))}`);
});

await test('the installed copy changes and goes through its workspace only', async () => {
    const own = await get(A, '/v1/workflows');
    const installedId = own.body.data.workflows.find((w: any) => w.scope?.id === 'hyvaksynta').id;
    const personal = { ...questionDef(A.name, 'paatos-1'), steps: [{ id: 'approve', description: { en_US: 'changed' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'x', options: [{ id: 'a', label: 'a' }] } } }] };
    const save = await put(A, installedId, personal, false);
    assert(save.status === 400, `a personal save changed the installed copy: ${save.status} ${short(save.body)}`);
    const del = await json(`/v1/workflows/${installedId}`, { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 409 && del.body.error.code === 'WORKSPACE_WORKFLOW', `a personal delete took the installed copy: ${del.status} ${short(del.body)}`);
    const still = await get(B, `/v1/workflows/hyvaksynta?${q()}`);
    assert(still.body.data.def?.steps?.[0]?.description?.en_US === 'Approve', `the installed definition changed: ${short(still.body.data.def?.steps)}`);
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

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
process.exit(failed > 0 ? 1 : 0);
