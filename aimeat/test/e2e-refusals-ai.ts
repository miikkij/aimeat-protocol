/**
 * @file test/e2e-refusals-ai.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of each AI route that no suite refused yet: the decision model's runs,
 *   rules, providers, own key and statistics, a background job's read and cancel, the roles, the
 *   routing, the recommended models, and the embed, speak and stream calls. Each test asks the
 *   second principal the route's own check is about (an agent of the owner without the permission,
 *   any agent for the doors only the account holder passes, another owner for a record that is
 *   someone's own) and gets 403 with the route's code, beside the rightful caller's same call
 *   answering 2xx, and a read after a refused write showing the stored state as it was.
 *
 *   It runs on the runner's node, which has no AI provider: where a call would reach a model, the
 *   owner's answer shows only that the gate admitted them (not 401 and not 403), and says so.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-ai
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const STAMP = Date.now().toString(36).slice(-6);
const auth = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 400);

let A: RegisteredOwner;          // the owner whose records these are
let B: RegisteredOwner;          // another owner on the same node
let noAi: McpAgent;              // A's agent without ai:use
let withAi: McpAgent;            // A's agent holding ai:use: still not the account holder

const RULE = {
    title: 'Answer in time', use: 'agent', decides: 'whether a reply goes out without a person',
    sends: ['draft', 'question'],
    questions: { good: { type: 'noul', instructions: 'The draft answers the question fully.' } },
    thresholds: { good: 0.5 }, bands: { act: 0.85, ask: 0.5 }, gate: false,
    sample: { draft: 'Thank you, it is on its way.', question: 'Where is my parcel?' },
};
const PROVIDER = { title: 'My local model', kind: 'local', url: 'http://127.0.0.1:9/v1', model: 'tiny-1', auth: { type: 'none' } };

const runsOf = async (token: string): Promise<string[]> =>
    ((await json('/v1/ai/decide/runs', { headers: auth(token) })).body?.data?.runs ?? []).map((r: any) => r.id as string);
const providerIds = async (): Promise<string[]> =>
    ((await json('/v1/ai/decide/providers', { headers: auth(A.token) })).body?.data?.providers ?? []).map((p: any) => p.id as string);
const ruleStatus = async (id: string): Promise<number> => (await json(`/v1/ai/decide/rules/${id}`, { headers: auth(A.token) })).status;

console.log('\n=== Refusals on the AI routes ===\n');

await test('setup: an operator, two owners, and two agents of the first', async () => {
    await setupOperator(BASE, ADMIN_PW, `raiop${STAMP}`);   // the node's operator, so A and B are plain owners
    A = await registerOwner(BASE, `raia${STAMP}`);
    B = await registerOwner(BASE, `raib${STAMP}`);
    noAi = await makeAgent(BASE, A, ['memory:read'], `rainoai${STAMP}`);
    withAi = await makeAgent(BASE, A, ['ai:use', 'memory:read'], `raiwith${STAMP}`);
    assert(!A.roles.includes('operator') && !B.roles.includes('operator'), `A and B are plain owners: ${short([A.roles, B.roles])}`);
});

await test('the decision runs: an agent without ai:use is refused list, start, read, resume and stop; another owner finds none', async () => {
    const start = await json('/v1/ai/decide/runs', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ items: [{ subject: 'parcel-1', state: 'Where is my parcel?' }], questions: { q: RULE.questions.good } }),
    });
    assert(start.status === 202 && typeof start.body?.data?.id === 'string', `the owner starts a run: ${start.status} ${short(start.body?.error)}`);
    const id = start.body.data.id as string;
    const before = await runsOf(A.token);
    assert(before.includes(id), 'the owner lists the run');

    const list = await json('/v1/ai/decide/runs', { headers: auth(noAi.token) });
    assert(list.status === 403 && list.body?.error?.code === 'FORBIDDEN', `list without ai:use: ${list.status} ${short(list.body?.error)}`);
    const startNo = await json('/v1/ai/decide/runs', {
        method: 'POST', headers: auth(noAi.token),
        body: JSON.stringify({ items: [{ subject: 'parcel-2', state: 'x' }], questions: { q: RULE.questions.good } }),
    });
    assert(startNo.status === 403 && startNo.body?.error?.code === 'FORBIDDEN', `start without ai:use: ${startNo.status} ${short(startNo.body?.error)}`);
    const read = await json(`/v1/ai/decide/runs/${id}`, { headers: auth(noAi.token) });
    assert(read.status === 403 && read.body?.error?.code === 'FORBIDDEN', `read without ai:use: ${read.status} ${short(read.body?.error)}`);
    const stateBefore = (await json(`/v1/ai/decide/runs/${id}`, { headers: auth(A.token) })).body?.data?.state;
    const resume = await json(`/v1/ai/decide/runs/${id}/resume`, { method: 'POST', headers: auth(noAi.token), body: '{}' });
    assert(resume.status === 403 && resume.body?.error?.code === 'FORBIDDEN', `resume without ai:use: ${resume.status} ${short(resume.body?.error)}`);
    const stop = await json(`/v1/ai/decide/runs/${id}/stop`, { method: 'POST', headers: auth(noAi.token), body: '{}' });
    assert(stop.status === 403 && stop.body?.error?.code === 'FORBIDDEN', `stop without ai:use: ${stop.status} ${short(stop.body?.error)}`);

    expectHiddenFromOther(await json(`/v1/ai/decide/runs/${id}`, { headers: auth(B.token) }), 'another owner reads the run');
    expectHiddenFromOther(await json(`/v1/ai/decide/runs/${id}/stop`, { method: 'POST', headers: auth(B.token), body: '{}' }), 'another owner stops the run');
    expectHiddenFromOther(await json(`/v1/ai/decide/runs/${id}/resume`, { method: 'POST', headers: auth(B.token), body: '{}' }), 'another owner resumes the run');
    assert(!(await runsOf(B.token)).includes(id), 'another owner does not list the run');

    const after = await runsOf(A.token);
    assert(after.length === before.length, `the refused start made no run: ${before.length} -> ${after.length}`);
    const again = await json(`/v1/ai/decide/runs/${id}`, { headers: auth(A.token) });
    assert(again.status === 200 && again.body.data.state === stateBefore, `the refused calls left the run as it was: ${short(again.body?.data?.state)}`);

    // The positive controls: the owner reads, stops and resumes their own run.
    const ownStop = await json(`/v1/ai/decide/runs/${id}/stop`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(ownStop.status === 200, `the owner stops the run: ${ownStop.status} ${short(ownStop.body?.error)}`);
    const ownResume = await json(`/v1/ai/decide/runs/${id}/resume`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(ownResume.status === 202, `the owner resumes the run: ${ownResume.status} ${short(ownResume.body?.error)}`);
});

await test('the decision statistics: an agent without ai:use is refused, the owner reads them', async () => {
    const r = await json('/v1/ai/decisions/stats?group_by=rule', { headers: auth(noAi.token) });
    assert(r.status === 403 && r.body?.error?.code === 'FORBIDDEN', `stats without ai:use: ${r.status} ${short(r.body?.error)}`);
    const own = await json('/v1/ai/decisions/stats?group_by=rule', { headers: auth(A.token) });
    assert(own.status === 200 && Array.isArray(own.body.data.groups), `the owner's stats: ${own.status} ${short(own.body?.error)}`);
});

await test('a decision rule: any agent, ai:use or not, is refused writing and deleting it; the rule stays as it was', async () => {
    const id = `reply-${STAMP}`;
    const made = await json(`/v1/ai/decide/rules/${id}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify(RULE) });
    assert(made.status === 201, `the owner writes a rule: ${made.status} ${short(made.body?.error)}`);
    for (const agent of [noAi, withAi]) {
        const put = await json(`/v1/ai/decide/rules/${id}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ ...RULE, title: 'Taken over' }) });
        assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `${agent.name} writes the rule: ${put.status} ${short(put.body?.error)}`);
        const del = await json(`/v1/ai/decide/rules/${id}`, { method: 'DELETE', headers: auth(agent.token) });
        assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `${agent.name} deletes the rule: ${del.status} ${short(del.body?.error)}`);
    }
    const read = await json(`/v1/ai/decide/rules/${id}`, { headers: auth(A.token) });
    assert(read.status === 200 && read.body.data.rule.title === RULE.title, `the rule is unchanged: ${short(read.body?.data?.rule?.title)}`);
    const gone = await json(`/v1/ai/decide/rules/${id}`, { method: 'DELETE', headers: auth(A.token) });
    assert(gone.status === 200 && gone.body.data.deleted === true, `the owner deletes it: ${gone.status} ${short(gone.body?.error)}`);
    assert(await ruleStatus(id) === 404, 'and it is gone');
});

await test('a decision provider and the own key: any agent is refused writing, deleting and forgetting; the owner does each', async () => {
    const id = `mine-${STAMP}`;
    const made = await json(`/v1/ai/decide/providers/${id}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify(PROVIDER) });
    assert(made.status === 200 && made.body.data.provider.id === id, `the owner writes a provider: ${made.status} ${short(made.body?.error)}`);
    for (const agent of [noAi, withAi]) {
        const put = await json(`/v1/ai/decide/providers/${id}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ ...PROVIDER, title: 'Taken over' }) });
        assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `${agent.name} writes the provider: ${put.status} ${short(put.body?.error)}`);
        const del = await json(`/v1/ai/decide/providers/${id}`, { method: 'DELETE', headers: auth(agent.token) });
        assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `${agent.name} deletes the provider: ${del.status} ${short(del.body?.error)}`);
        const key = await json('/v1/ai/decide/settings/key', { method: 'DELETE', headers: auth(agent.token) });
        assert(key.status === 403 && key.body?.error?.code === 'ACCESS_DENIED', `${agent.name} forgets the key: ${key.status} ${short(key.body?.error)}`);
    }
    const list = await json('/v1/ai/decide/providers', { headers: auth(A.token) });
    const row = (list.body?.data?.providers ?? []).find((p: any) => p.id === id);
    assert(row && row.title === PROVIDER.title, `the provider is unchanged: ${short(row)}`);
    const key = await json('/v1/ai/decide/settings/key', { method: 'DELETE', headers: auth(A.token) });
    assert(key.status === 200, `the owner forgets their key: ${key.status} ${short(key.body?.error)}`);
    const del = await json(`/v1/ai/decide/providers/${id}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `the owner deletes the provider: ${del.status} ${short(del.body?.error)}`);
    assert(!(await providerIds()).includes(id), 'and it is gone');
});

await test('a background job: an agent without ai:use is refused reading and cancelling it; another owner finds none', async () => {
    const started = await json('/v1/ai/jobs', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ prompt: 'Say hello.', result_key: `refusals.job.${STAMP}` }) });
    assert(started.status === 202 && typeof started.body?.data?.job_id === 'string', `the owner starts a job: ${started.status} ${short(started.body?.error)}`);
    const id = started.body.data.job_id as string;
    // The runner's node has no AI provider, so the job ends failed at once; waiting for that end
    // makes the owner's cancel below answer one way, every run.
    let stateBefore = '';
    for (let i = 0; i < 80 && !['failed', 'done', 'cancelled'].includes(stateBefore); i++) {
        if (i) await new Promise(r => setTimeout(r, 125));
        stateBefore = (await json(`/v1/ai/jobs/${id}`, { headers: auth(A.token) })).body?.data?.state;
    }
    assert(stateBefore === 'failed', `the job ended: ${stateBefore}`);
    const read = await json(`/v1/ai/jobs/${id}`, { headers: auth(noAi.token) });
    assert(read.status === 403 && read.body?.error?.code === 'FORBIDDEN', `read without ai:use: ${read.status} ${short(read.body?.error)}`);
    const cancel = await json(`/v1/ai/jobs/${id}/cancel`, { method: 'POST', headers: auth(noAi.token) });
    assert(cancel.status === 403 && cancel.body?.error?.code === 'FORBIDDEN', `cancel without ai:use: ${cancel.status} ${short(cancel.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/ai/jobs/${id}`, { headers: auth(B.token) }), 'another owner reads the job');
    expectHiddenFromOther(await json(`/v1/ai/jobs/${id}/cancel`, { method: 'POST', headers: auth(B.token) }), 'another owner cancels the job');
    const after = await json(`/v1/ai/jobs/${id}`, { headers: auth(A.token) });
    assert(after.status === 200 && after.body.data.state === stateBefore, `the refused cancels left the job as it was: ${short(after.body?.data?.state)}`);
    // The owner's cancel reaches the job and is told it has already ended: a job held running needs a
    // provider that holds the request, which is out of proportion to a gate check.
    const own = await json(`/v1/ai/jobs/${id}/cancel`, { method: 'POST', headers: auth(A.token) });
    assert(own.status === 409 && own.body?.error?.code === 'AI_JOB_ALREADY_TERMINAL', `the owner cancels their job: ${own.status} ${short(own.body?.error)}`);
});

await test('the roles, the routing and the recommended models: an agent without the permission is refused; the owner reads and writes', async () => {
    for (const path of ['/v1/ai/roles', '/v1/ai/routing', '/v1/ai/recommended']) {
        const r = await json(path, { headers: auth(noAi.token) });
        assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `${path} without ai:use: ${r.status} ${short(r.body?.error)}`);
        const own = await json(path, { headers: auth(A.token) });
        assert(own.status === 200, `the owner reads ${path}: ${own.status} ${short(own.body?.error)}`);
    }
    const rolesBefore = (await json('/v1/ai/roles', { headers: auth(A.token) })).body.data;
    for (const agent of [noAi, withAi]) {
        const put = await json('/v1/ai/roles', { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ roles: { writer: { provider: 'nobody' } } }) });
        assert(put.status === 403 && put.body?.error?.code === 'SCOPE_DENIED', `${agent.name} changes the roles: ${put.status} ${short(put.body?.error)}`);
    }
    const rolesAfter = (await json('/v1/ai/roles', { headers: auth(A.token) })).body.data;
    assert(sameJson(rolesAfter.roles, rolesBefore.roles), `the refused change left the roles as they were: ${short(rolesAfter.roles)}`);
    const own = await json('/v1/ai/roles', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ roles: {} }) });
    assert(own.status === 200, `the owner saves the roles: ${own.status} ${short(own.body?.error)}`);
});

await test('embed, speak and stream: an agent without ai:use is refused; the owner passes the gate', async () => {
    const EMBED = { input: 'hello' };
    const SPEAK = { input: 'hello', app_id: 'refusals-e2e' };
    const STREAM = { messages: [{ role: 'user', content: 'hello' }], app_id: 'refusals-e2e' };
    const refused = [
        await json('/v1/ai/embed', { method: 'POST', headers: auth(noAi.token), body: JSON.stringify(EMBED) }),
        await json('/v1/ai/speak', { method: 'POST', headers: auth(noAi.token), body: JSON.stringify(SPEAK) }),
        await json('/v1/ai/stream', { method: 'POST', headers: auth(noAi.token), body: JSON.stringify(STREAM) }),
    ];
    for (const r of refused) {
        assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `without ai:use: ${r.status} ${short(r.body?.error)}`);
        expectRefusal(r, 403, 'SCOPE_DENIED');
    }
    // A provider for three calls is out of proportion to a gate check: the runner's node has none, so
    // the owner's call passes the gate and stops where the model is chosen, with that step's own code.
    const ownEmbed = await json('/v1/ai/embed', { method: 'POST', headers: auth(A.token), body: JSON.stringify(EMBED) });
    assert(ownEmbed.status === 400 && ownEmbed.body?.error?.code === 'NO_EMBED_MODEL', `the owner's embed: ${ownEmbed.status} ${short(ownEmbed.body?.error)}`);
    const ownSpeak = await json('/v1/ai/speak', { method: 'POST', headers: auth(A.token), body: JSON.stringify(SPEAK) });
    assert(ownSpeak.status === 400 && ownSpeak.body?.error?.code === 'NO_TTS_MODEL', `the owner's speech: ${ownSpeak.status} ${short(ownSpeak.body?.error)}`);
    const ownStream = await json('/v1/ai/stream', { method: 'POST', headers: auth(A.token), body: JSON.stringify(STREAM) });
    assert(ownStream.status === 400 && ownStream.body?.error?.code === 'NO_API_KEY', `the owner's stream: ${ownStream.status} ${short(ownStream.body?.error)}`);
});

finish();
