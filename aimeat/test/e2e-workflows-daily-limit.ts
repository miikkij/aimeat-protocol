/**
 * @file test/e2e-workflows-daily-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily limit a member may put on their consent to a step of a workspace workflow, over REST and the
 *   MCP tools, to the step that delivers (Rule 2b): the member's agent gets the step while the day has room, the next
 *   run's step waits with the reason daily-limit and the workflow's publisher is told, the member raises the limit over
 *   MCP and the waiting step reaches the agent, and without a limit every run goes on as before. The manager, a member's
 *   agent without the permission and a value that is no limit change nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows-daily-limit
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1200);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // the manager, who publishes the workflow
let B: Who = { name: '', token: '' };   // the member whose agent does the step
let orgId = '';
let ws = '';
let worker = '';                        // B's agent that does the step
let mcpB: McpSession;                   // B's assistant, which holds the permission the step spends
let mcpWeak: McpSession;                // B's other agent, which does not

const q = (): string => `organism=${orgId}&ws=${ws}`;
const key = (id: string): string => `organism.${orgId}.w.${ws}.laskut.${id}`;
const get = (who: Who, path: string) => json(path, { headers: bearer(who.token) });
const post = (who: Who, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const consent = (who: Who, body: unknown) => post(who, `/v1/workflows/lasku/steps/lue/consent?${q()}`, body);
const target = () => ({ id: 'lasku', step_id: 'lue', organism_id: orgId, ws });
const mine = async (who: Who): Promise<any> => ((await get(who, '/v1/workflows/consents')).body.data.consents as any[]).find(c => c.workflow === 'lasku' && c.step === 'lue');

async function start(): Promise<string> {
    const run = await post(A, `/v1/workflows/lasku/run?${q()}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    return run.body.data.runId;
}
async function stepOf(runId: string, ok: (s: any) => boolean, what: string): Promise<any> {
    let step: any;
    for (let i = 0; i < 60; i++) {
        step = (await get(B, `/v1/workflows/lasku/runs/${runId}?${q()}`)).body.data?.steps?.lue;
        if (ok(step)) return step;
        await new Promise(done => setTimeout(done, 200));
    }
    assert(false, `${what}: ${short(step)}`);
}
/** The step reaches B's agent, the agent does it, and the run ends done. */
async function deliver(runId: string): Promise<void> {
    const given = await stepOf(runId, s => s?.state === 'dispatched', 'the step did not start');
    const tasks = await get(B, `/v1/agents/${worker}/tasks`);
    assert(JSON.stringify(tasks.body).includes(given.taskIds[0]), `the agent has no such task: ${short(tasks.body)}`);
    const rec = await post(B, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'laskut', records: [{ id: `l-${runId}`, value: { toimittaja: 'Example Oy' } }] });
    assert(rec.status === 200, `the record ${rec.status}: ${short(rec.body)}`);
    const done = await post(B, `/v1/agents/${worker}/tasks/${given.taskIds[0]}/complete`, { message: 'done' });
    assert(done.status === 200, `complete ${done.status}: ${short(done.body)}`);
    await stepOf(runId, s => s?.state === 'green', 'the step did not end green');
}
const limitNotices = async (who: Who): Promise<number> => {
    const r = await get(who, '/v1/notifications?limit=100');
    assert(r.status === 200, `notifications ${r.status}`);
    return (r.body.data.notifications as any[]).filter(n => n.i18n?.key === 'workflow_waiting_doer_daily_limit').length;
};

console.log('\n=== The daily limit of a member\'s consent to a workspace workflow\'s step ===\n');

await test('setup: a manager publishes a workflow whose step a member\'s agent does', async () => {
    const [a, b] = [await registerOwner(BASE, `wdla${STAMP}`), await registerOwner(BASE, `wdlb${STAMP}`)];
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token };
    const org = await post(A, '/v1/organisms', { name: `wdl-${STAMP}`, description: 'daily limit', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Ostolaskut',
        manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    assert((await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name })).status === 201, 'add B');
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' })).status === 200, 'grant B');
    const words = ['workflow:read', 'workflow:write', 'organism:read'];
    worker = (await makeAgent(BASE, B, words)).name;
    mcpB = await openSession(BASE, (await makeAgent(BASE, B, [...words, 'work:request'])).token, 'wdl-b');
    mcpWeak = await openSession(BASE, (await makeAgent(BASE, B, words)).token, 'wdl-weak');
    const save = await json(`/v1/workflows/lasku?${q()}`, { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({
        title: { en_US: 'Read an invoice' }, description: { en_US: 'An agent reads' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{
            id: 'lue', agent: worker, by: { owner: B.name }, description: { en_US: 'Read' }, required_to_function: 'none', timeout_min: 30,
            success_signal: { kind: 'deterministic', key: key('l-{run}'), op: 'nonempty' },
        }],
    }) });
    assert(save.status === 200, `save ${save.status}: ${short(save.body)}`);
    const pub = await post(A, `/v1/workflows/lasku/publish?${q()}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
});

await test('USE KEPT: a member who sets no limit gets every run, and the list names none', async () => {
    const allow = await consent(B, { decision: 'allow' });
    assert(allow.status === 200 && allow.body.data.state === 'allowed' && allow.body.data.per_day === undefined, `allow ${allow.status}: ${short(allow.body)}`);
    for (let i = 0; i < 2; i++) await deliver(await start());
    const own = await mine(B);
    assert(own.state === 'allowed' && own.per_day === undefined && own.used_today === undefined, `the member's list: ${short(own)}`);
});

let waiting = '';
await test('a limit of one: the first run reaches the agent, the second waits, and the publisher is told', async () => {
    const set = await consent(B, { decision: 'allow', per_day: 1 });
    assert(set.status === 200 && set.body.data.per_day === 1 && set.body.data.used_today === 0, `the limit: ${set.status} ${short(set.body)}`);
    await deliver(await start());
    waiting = await start();
    const held = await stepOf(waiting, s => s?.state === 'waiting-doer', 'the step did not wait');
    assert(held.waitingDoer.reason === 'daily-limit' && held.waitingDoer.owner === B.name && !held.taskIds?.length, `the waiting step: ${short(held)}`);
    const own = await mine(B);
    assert(own.per_day === 1 && own.used_today === 1, `the member's list: ${short(own)}`);
    let told = 0;
    for (let i = 0; i < 20 && !told; i++) { told = await limitNotices(A); if (!told) await new Promise(done => setTimeout(done, 200)); }
    assert(told === 1, `the publisher was told ${told} times`);
});

await test('nobody but the member changes the limit, and a value that is no limit changes nothing', async () => {
    const manager = await consent(A, { decision: 'allow', per_day: 50 });
    assert(manager.status === 403 && manager.body.error.code === 'NOT_YOURS', `the manager set the limit: ${manager.status} ${short(manager.body)}`);
    const weak = await callTool(mcpWeak, 'aimeat_workflow_consent_set', { ...target(), decision: 'allow', per_day: 50 });
    assert(weak.isError && weak.text.includes('SCOPE_DENIED'), `an agent without work:request set the limit: ${weak.text.slice(0, 300)}`);
    for (const body of [{ decision: 'allow', per_day: -1 }, { decision: 'allow', per_day: 1.5 }, { decision: 'withdraw', per_day: 5 }]) {
        const r = await consent(B, body);
        assert(r.status === 400, `${short(body)} was taken: ${r.status} ${short(r.body)}`);
    }
    const own = await mine(B);
    assert(own.state === 'allowed' && own.per_day === 1 && own.used_today === 1, `after the refusals: ${short(own)}`);
});

await test('the member\'s AI raises the limit over MCP, and the waiting step reaches the agent', async () => {
    const raised = await callTool(mcpB, 'aimeat_workflow_consent_set', { ...target(), decision: 'allow', per_day: 3 });
    assert(!raised.isError && raised.data.per_day === 3 && raised.data.used_today === 1, `the raise: ${raised.text.slice(0, 300)}`);
    await deliver(waiting);
    const listed = await callTool(mcpB, 'aimeat_workflow_consents', {});
    const own = (listed.data.consents as any[]).find(c => c.workflow === 'lasku');
    assert(own.per_day === 3 && own.used_today === 2, `the list over MCP: ${short(own)}`);
});

await test('0 takes the limit off, and the runs go on as before', async () => {
    const off = await consent(B, { decision: 'allow', per_day: 0 });
    assert(off.status === 200 && off.body.data.state === 'allowed' && off.body.data.per_day === undefined, `off: ${off.status} ${short(off.body)}`);
    for (let i = 0; i < 2; i++) await deliver(await start());
    assert((await mine(B)).per_day === undefined, 'the list names no limit');
});

finish();
