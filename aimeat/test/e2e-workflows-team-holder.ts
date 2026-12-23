/**
 * @file test/e2e-workflows-team-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The member who published a workspace workflow, over REST and the node MCP, each followed to the reader
 *   who needs it (Rule 2b):
 *   - the draft that is published is the one the caller read: another one saved meanwhile answers 409 DRAFT_CHANGED on
 *     both surfaces with nothing installed, and a caller that names none publishes the one that waits;
 *   - a member who leaves the organism runs, reads and lists the workflow no more; it stays in the workspace, marked
 *     stopped, its managers are told once, and one of them publishes it again and runs it;
 *   - a question put to every member goes to those who read the workspace, the run names who was not asked, and a member
 *     who does not read it has no question and gives no answer.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows-team-holder
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-37fd79ebfb, F-c0afb3d73c, F-7bcc39bd37).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // creates the organism and the workspace: a manager
let D: Who = { name: '', token: '' };   // a contributor, named the workflow's owner, who publishes it and leaves
let E: Who = { name: '', token: '' };   // a member of the organism with no role in the workspace
let orgId = '';
let ws = '';
let mcpA: McpSession;
let mcpD: McpSession;

const q = (): string => `organism=${orgId}&ws=${ws}`;
const where = (): { organism_id: string; ws: string } => ({ organism_id: orgId, ws });
const get = (who: Who, path: string) => json(path, { headers: bearer(who.token) });
const post = (who: Who, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const save = (who: Who, id: string, def: unknown) => json(`/v1/workflows/${id}?${q()}`, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(def) });
const read = async (who: Who, id: string) => (await get(who, `/v1/workflows/${id}?${q()}`)).body.data;
const promptOf = (def: any): string | undefined => def?.steps?.[0]?.action?.question?.prompt;
const installedIdOf = async (who: Who, id: string): Promise<string | undefined> =>
    ((await get(who, '/v1/workflows?include=installed')).body.data.workflows as any[]).find(w => w.scope?.id === id)?.id;
const waitingFor = async (who: Who, id: string): Promise<any | undefined> =>
    ((await get(who, '/v1/workflows/pending-inputs')).body.data.inputs as any[]).find(i => i.workflowId === id || String(i.workflowId).endsWith(`-${id}`));
const noticesOf = async (who: Who, type: string): Promise<any[]> => {
    const r = await get(who, '/v1/notifications?limit=100');
    assert(r.status === 200, `notifications ${r.status}: ${short(r.body)}`);
    return (r.body.data.notifications as any[]).filter(n => n.type === type);
};

/** One question: to the member named, or to everyone of a role. */
const ask = (by: Record<string, string>, prompt: string, extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Approve an invoice' }, description: { en_US: 'One question' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', ...extra,
    steps: [{
        id: 'approve', description: { en_US: 'Approve' }, required_to_function: 'none', by,
        action: {
            kind: 'human-input', question: { prompt, options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Return' }] },
            answer_to_key: `organism.${orgId}.w.${ws}.laskut.vastaus-{run}`,
        },
    }],
});

/** The run's step, once it is in `state`. */
async function stepIn(who: Who, id: string, runId: string, state: string): Promise<any> {
    const end = Date.now() + 10_000;
    for (;;) {
        const r = await get(who, `/v1/workflows/${id}/runs/${runId}?${q()}`);
        const step = r.body.data?.run?.steps?.approve ?? r.body.data?.steps?.approve;
        if (step?.state === state || Date.now() > end) return step;
        await new Promise(done => setTimeout(done, 100));
    }
}

console.log('\n=== A workspace workflow and the member who published it ===\n');

await test('setup: a manager, a contributor and a member with no role in the workspace; an agent of the first two', async () => {
    const [a, d, e] = [await registerOwner(BASE, `twha${STAMP}`), await registerOwner(BASE, `twhd${STAMP}`), await registerOwner(BASE, `twhe${STAMP}`)];
    A = { name: a.name, token: a.token }; D = { name: d.name, token: d.token }; E = { name: e.name, token: e.token };
    const org = await post(A, '/v1/organisms', { name: `twh-${STAMP}`, description: 'holders', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Ostolaskut',
        manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    for (const who of [D, E]) assert((await post(A, `/v1/organisms/${orgId}/members`, { ghii: who.name })).status === 201, `add ${who.name}`);
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: D.name, role: 'contributor' })).status === 200, 'grant D');
    const denied = await get(E, `/v1/workflows?${q()}`);
    assert(denied.status === 403 && denied.body.error.code === 'ACCESS_DENIED', `E must not read the workspace: ${denied.status} ${short(denied.body)}`);
    const words = ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner', 'organism:read', 'organism:write'];
    mcpA = await openSession(BASE, (await makeAgent(BASE, A, words)).token, 'twh-a');
    mcpD = await openSession(BASE, (await makeAgent(BASE, D, words)).token, 'twh-d');
});

await test('a publish names the draft it read: another one saved meanwhile answers 409 on REST and MCP, and nothing is installed', async () => {
    assert((await save(A, 'lasku', ask({ owner: A.name }, 'First?'))).status === 200, 'the first draft');
    const seen = (await read(A, 'lasku')).draft;
    assert(seen.version >= 1 && typeof seen.at === 'string', `the read names the draft: ${short(seen)}`);
    assert((await save(D, 'lasku', ask({ owner: A.name }, 'Second?'))).status === 200, 'the second draft, by the contributor');

    const rest = await post(A, `/v1/workflows/lasku/publish?${q()}`, { draft_version: seen.version, draft_at: seen.at });
    assert(rest.status === 409 && rest.body.error.code === 'DRAFT_CHANGED', `REST published a draft the manager did not see: ${rest.status} ${short(rest.body)}`);
    const mcp = await callTool(mcpA, 'aimeat_workflow_publish', { id: 'lasku', ...where(), draft_version: seen.version });
    assert(mcp.isError && mcp.text.startsWith('DRAFT_CHANGED: '), `MCP published a draft the manager did not see: ${mcp.text.slice(0, 300)}`);
    const after = await read(A, 'lasku');
    assert(after.installed === null && after.def === null && promptOf(after.draft?.def) === 'Second?', `after the refusals: ${short(after)}`);
    const bad = await post(A, `/v1/workflows/lasku/publish?${q()}`, { draft_version: 'two' });
    assert(bad.status === 400 && bad.body.error.code === 'VALIDATION_ERROR', `a version that is no number: ${bad.status} ${short(bad.body)}`);

    const now = await callTool(mcpA, 'aimeat_workflow_get', { id: 'lasku', ...where() });
    // The connect CLI's tool answers the same record as `definition`.
    const draft = (now.data.draft ?? now.data.definition?.draft) as { version: number; at: string };
    const ok = await callTool(mcpA, 'aimeat_workflow_publish', { id: 'lasku', ...where(), draft_version: draft.version, draft_at: draft.at });
    assert(!ok.isError && ok.data.version === 1, `the draft that was read: ${ok.text.slice(0, 300)}`);
    assert(promptOf((await read(D, 'lasku')).def) === 'Second?', 'the members read that draft as the published one');
});

await test('a caller that names no draft publishes the one that waits, as before', async () => {
    assert((await save(A, 'lasku', ask({ owner: A.name }, 'Third?', { owner: D.name }))).status === 200, 'a draft that names D the owner');
    const out = await post(A, `/v1/workflows/lasku/publish?${q()}`);
    assert(out.status === 200 && out.body.data.version === 2, `the publish: ${out.status} ${short(out.body)}`);
    assert(promptOf((await read(D, 'lasku')).def) === 'Third?', 'and it is what the members read');
});

let copyOfD = '';
await test('the member who holds the installed copy runs it in the workspace and among their own workflows', async () => {
    const out = await callTool(mcpD, 'aimeat_workflow_publish', { id: 'lasku', ...where(), draft_version: 0 });
    assert(!out.isError, `the named owner publishes: ${out.text.slice(0, 300)}`);
    assert((await read(A, 'lasku')).installed?.holder === D.name, `the copy is D's: ${short((await read(A, 'lasku')).installed)}`);
    copyOfD = (await installedIdOf(D, 'lasku'))!;
    assert(!!copyOfD, 'D finds the copy among their own workflows');
    const run = await post(D, `/v1/workflows/${copyOfD}/run`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `D runs it: ${run.status} ${short(run.body)}`);
    const runId = run.body.data.runId ?? run.body.data.run_id;
    assert((await stepIn(A, 'lasku', runId, 'waiting-human'))?.state === 'waiting-human', 'the question waits');
    const answered = await post(A, `/v1/workflows/lasku/runs/${runId}/steps/approve/answer?${q()}`, { picks: ['yes'] });
    assert(answered.status === 200, `the answer: ${answered.status} ${short(answered.body)}`);
});

await test('after leaving, that member reads and lists it no more, on REST and MCP', async () => {
    const left = await post(D, `/v1/organisms/${orgId}/leave`);
    assert(left.status === 200, `leave ${left.status}: ${short(left.body)}`);
    for (const path of ['', '/runs', '/history', '/blueprint', '/versions', '/health', '/check', '/preflight']) {
        const r = await get(D, `/v1/workflows/${copyOfD}${path}`);
        assert(r.status === 403 && r.body.error.code === 'ACCESS_DENIED', `the member who left read ${path || 'the definition'}: ${r.status} ${short(r.body)}`);
    }
    assert(await installedIdOf(D, 'lasku') === undefined, 'and it is not in their list');
    for (const tool of ['aimeat_workflow_get', 'aimeat_workflow_history'] as const) {
        const r = await callTool(mcpD, tool, { id: copyOfD });
        assert(r.isError && r.text.startsWith('ACCESS_DENIED: '), `their agent's ${tool}: ${r.text.slice(0, 300)}`);
    }
});

await test('and runs it no more, on REST and MCP', async () => {
    const run = await post(D, `/v1/workflows/${copyOfD}/run`, { mode: 'full', target: 'live' });
    assert(run.status === 403 && run.body.error.code === 'ACCESS_DENIED', `the member who left started it: ${run.status} ${short(run.body)}`);
    const overMcp = await callTool(mcpD, 'aimeat_workflow_run', { id: copyOfD, mode: 'full', target: 'live' });
    assert(overMcp.isError && overMcp.text.startsWith('ACCESS_DENIED: '), `their agent started it: ${overMcp.text.slice(0, 300)}`);
    const runs = (await get(A, `/v1/workflows/lasku/runs?${q()}`)).body.data.runs as any[];
    assert(runs.length === 1, `one run, the one from before: ${short(runs.map(r => r.runId))}`);
});

await test('the workspace keeps the workflow, says that it stopped, and its manager is told once', async () => {
    const shown = await read(A, 'lasku');
    assert(shown.installed?.stopped === true && shown.installed.holder === D.name && promptOf(shown.def) === 'Third?', `the manager's page: ${short(shown.installed)}`);
    const run = await post(A, `/v1/workflows/lasku/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 409 && run.body.error.code === 'HOLDER_LEFT', `a run in the name of the member who left: ${run.status} ${short(run.body)}`);
    const overMcp = await callTool(mcpA, 'aimeat_workflow_run', { id: 'lasku', ...where(), mode: 'full', target: 'live' });
    assert(overMcp.isError && overMcp.text.startsWith('HOLDER_LEFT: '), `the same over MCP: ${overMcp.text.slice(0, 300)}`);
    const told = await noticesOf(A, 'workflow_holder_left');
    assert(told.length === 1, `the manager is told once: ${told.length} ${short(told)}`);
    assert((await noticesOf(E, 'workflow_holder_left')).length === 0, 'a member with no role is not told');
});

await test('a manager publishes it again: it runs in the manager\'s name and the mark is gone', async () => {
    // The version names D its owner, so it is not the manager's to run as it is: the refusal says what to do.
    const named = await post(A, `/v1/workflows/lasku/publish?${q()}`, { draft_version: 0 });
    assert(named.status === 400 && short(named.body).includes('Save a draft that names another member'), `the version that names D: ${named.status} ${short(named.body)}`);
    assert((await save(A, 'lasku', ask({ owner: A.name }, 'Third?'))).status === 200, 'a draft that names nobody the owner');
    const out = await post(A, `/v1/workflows/lasku/publish?${q()}`);
    assert(out.status === 200, `publish again: ${out.status} ${short(out.body)}`);
    const shown = await read(A, 'lasku');
    assert(shown.installed?.holder === A.name && !shown.installed.stopped, `the installed copy: ${short(shown.installed)}`);
    const run = await post(A, `/v1/workflows/lasku/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `it runs again: ${run.status} ${short(run.body)}`);
    const runId = run.body.data.runId ?? run.body.data.run_id;
    assert((await stepIn(A, 'lasku', runId, 'waiting-human'))?.state === 'waiting-human', 'and asks its question');
});

await test('a question to every member goes to those who read the workspace, and the run names who was not asked', async () => {
    assert((await save(A, 'kaikille', ask({ role: 'member' }, 'Who agrees?'))).status === 200, 'the draft');
    assert((await post(A, `/v1/workflows/kaikille/publish?${q()}`)).status === 200, 'the publish');
    const run = await post(A, `/v1/workflows/kaikille/run?${q()}`, { mode: 'full', target: 'live' });
    const runId = run.body.data.runId ?? run.body.data.run_id;
    const step = await stepIn(A, 'kaikille', runId, 'waiting-human');
    assert(step?.state === 'waiting-human', `the step: ${short(step)}`);
    assert(short(step.human.to) === short([A.name]) && short(step.human.notAsked) === short([E.name]), `who was asked and who was not: ${short(step.human)}`);
    assert(!(await waitingFor(E, 'kaikille')), 'E is shown no question of a workspace E does not read');
    assert(!!(await waitingFor(A, 'kaikille')), 'A is shown it');
    assert((await noticesOf(E, 'workflow_input_needed')).length === 0, 'and E got no notice');
    const answer = await post(E, `/v1/workflows/kaikille/runs/${runId}/steps/approve/answer?${q()}`, { picks: ['yes'] });
    assert(answer.status === 403, `E answered: ${answer.status} ${short(answer.body)}`);
    assert((await stepIn(A, 'kaikille', runId, 'waiting-human'))?.state === 'waiting-human', 'and the question still waits');

    // With a role in the workspace the same member is asked at the next run, and answers it.
    assert((await post(A, `/v1/workflows/kaikille/runs/${runId}/cancel?${q()}`)).status === 200, 'cancel the first run');
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: E.name, role: 'contributor' })).status === 200, 'grant E');
    const again = await post(A, `/v1/workflows/kaikille/run?${q()}`, { mode: 'full', target: 'live' });
    const next = again.body.data.runId ?? again.body.data.run_id;
    const asked = await stepIn(A, 'kaikille', next, 'waiting-human');
    assert((asked?.human?.to ?? []).includes(E.name) && !asked.human.notAsked, `E is asked now: ${short(asked?.human)}`);
    assert(!!(await waitingFor(E, 'kaikille')), 'E reads the question');
    const yes = await post(E, `/v1/workflows/kaikille/runs/${next}/steps/approve/answer?${q()}`, { picks: ['yes'] });
    assert(yes.status === 200, `E answers: ${yes.status} ${short(yes.body)}`);
    assert((await stepIn(A, 'kaikille', next, 'green'))?.human?.answer?.picks?.[0] === 'yes', 'and the run has the answer');
});

await json(`/v1/organisms/${orgId}`, { method: 'DELETE', headers: bearer(A.token) }).catch(() => undefined);
finish();
