/**
 * @file test/e2e-schedule-edit-checks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An edit of a schedule is read and checked as a new schedule is, for its owner and for the
 *   node's operator (security review portion 40, C1, C5 and remark 1).
 *   - The owner's edit over REST and an agent's over MCP: a new input in the names of the create call is
 *     stored as the run reads it, and one a create would refuse is refused and the stored one stays.
 *   - A paused schedule names no next run, over REST and MCP; a resumed one does.
 *   - The operator's edit of a job: a time the scheduler cannot read and an on/off that is no boolean are
 *     refused and the job stays as it was; a new time and a pause are stored.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-schedule-edit-checks
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial, with the fix.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, openSession, type McpSession } from './helpers/mcp-session.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36);
let operator!: RegisteredOwner, alice!: RegisteredOwner;
let mcp!: McpSession;

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;
const edit = (id: string, body: unknown) => json(`/v1/schedules/${id}`, { method: 'PATCH', headers: as(alice.token), body: JSON.stringify(body) });
const stored = async (id: string) => (await json(`/v1/schedules/${id}`, { headers: as(alice.token) })).body.data.schedule;
const operatorEdits = (id: string, body: unknown) => json(`/v1/admin/scheduler/jobs/${id}`, { method: 'PATCH', headers: as(operator.token), body: JSON.stringify(body) });
async function made(body: Record<string, unknown>): Promise<string> {
    const r = await json('/v1/schedules', { method: 'POST', headers: as(alice.token), body: JSON.stringify(body) });
    assert(r.status === 201, `create ${String(body.kind)}: ${show(r)}`);
    return r.body.data.schedule.id;
}

/** An agent's new schedule. The node's tool answers `schedule_id`; the CLI handler answers the route's `schedule`. */
async function madeByAgent(args: Record<string, unknown>): Promise<string> {
    const r = await callTool(mcp, 'aimeat_schedule_create', args);
    const data = r.data?.data ?? r.data;
    const id = data?.schedule_id ?? data?.schedule?.id;
    assert(!r.isError && typeof id === 'string', `aimeat_schedule_create: ${r.text}`);
    return id;
}
/** One schedule as aimeat_schedule_list shows it: `schedules` from the node's tool, `managed` from the CLI handler. */
async function listedForAgent(id: string): Promise<{ enabled: boolean; next: string | null }> {
    const r = await callTool(mcp, 'aimeat_schedule_list', {});
    const data = r.data?.data ?? r.data;
    const row = ((data?.schedules ?? data?.managed ?? []) as any[]).find(s => s.id === id);
    assert(!r.isError && !!row, `aimeat_schedule_list does not list ${id}: ${r.text.slice(0, 300)}`);
    return { enabled: row.enabled, next: row.next_run_at ?? row.nextRunAt ?? null };
}

console.log('\n=== An edit of a schedule is checked as a new one ===\n');

await test('Setup: an operator, and alice with an agent', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `seop${stamp}`);
    alice = await registerOwner(BASE, `sealice${stamp}`);
    const bot = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'editbot', scopes: ['task:write', 'task:read', 'workflow:read', 'workflow:write', 'ai:use', 'memory:write'] });
    mcp = await openSession(BASE, bot.token, 'e2e-schedule-edit');
});

await test('1. An ai schedule\'s new input is stored as the run reads it; one without a prompt is refused and the stored one stays', async () => {
    const id = await made({ kind: 'ai', cron: '0 8 * * *', display_name: 'News', prompt: 'Read the news.', input_keys: ['news.raw'], output_key: 'edit.one' });
    expectRefusal(await edit(id, { input: { input_keys: ['sales.week'] } }), 400, 'INVALID_AI_JOB');
    const kept = (await stored(id)).input;
    assert(kept.prompt === 'Read the news.' && sameJson(kept.inputKeys, ['news.raw']), `the refused input is stored: ${JSON.stringify(kept)}`);
    const good = await edit(id, { input: { prompt: 'Read the sales.', input_keys: ['sales.week'], output_key: 'edit.two' } });
    assert(good.status === 200, `edit: ${show(good)}`);
    const now = (await stored(id)).input;
    assert(now.prompt === 'Read the sales.' && sameJson(now.inputKeys, ['sales.week']) && now.outputKey === 'edit.two', `the run would not read the new input: ${JSON.stringify(now)}`);
});

await test('2. The same over MCP, on the agent\'s own schedule', async () => {
    const id = await madeByAgent({ kind: 'ai', cron: '0 8 * * *', display_name: 'Agent news', prompt: 'Read the news.', input_keys: ['news.raw'] });
    const bad = await callTool(mcp, 'aimeat_schedule_update', { schedule_id: id, input: { input_keys: ['sales.week'] } });
    assert(bad.isError && bad.text.includes('prompt is required'), `an input without a prompt: ${bad.text}`);
    const good = await callTool(mcp, 'aimeat_schedule_update', { schedule_id: id, input: { prompt: 'Read the sales.', input_keys: ['sales.week'] } });
    assert(!good.isError, `edit: ${good.text}`);
    const now = (await stored(id)).input;
    assert(now.prompt === 'Read the sales.' && sameJson(now.inputKeys, ['sales.week']), `the run would not read the new input: ${JSON.stringify(now)}`);
});

await test('3. An agent_task schedule\'s new input makes the task the run queues; one without a title is refused', async () => {
    const id = await made({ kind: 'agent_task', agent_name: 'editbot', cron: '0 9 * * *', display_name: 'Task', task_title: 'The old task' });
    expectRefusal(await edit(id, { input: { task_description: 'No title here.' } }), 400, 'INVALID_TASK_TEMPLATE');
    assert((await stored(id)).input.taskTemplate?.title === 'The old task', 'the refused task is stored');
    const good = await edit(id, { input: { task_title: 'The new task', task_description: 'Write the month.' } });
    assert(good.status === 200, `edit: ${show(good)}`);
    const fire = await json(`/v1/schedules/${id}/trigger`, { method: 'POST', headers: as(alice.token), body: '{}' });
    assert(fire.status === 200 && fire.body.data.outcome === 'created', `trigger: ${show(fire)}`);
    const tasks = (await json('/v1/agents/editbot/tasks', { headers: as(alice.token) })).body.data.tasks as Array<{ title: string; description: string }>;
    // A newly connected agent also has its onboarding task.
    const ours = tasks.filter(t => /^The (old|new) task$/.test(t.title)).map(t => [t.title, t.description]);
    assert(sameJson(ours, [['The new task', 'Write the month.']]), `the agent's queue: ${JSON.stringify(tasks.map(t => t.title))}`);
});

await test('USE KEPT: the input a read answered is sent back with one field changed, and everything else stays', async () => {
    const id = await made({ kind: 'agent_task', agent_name: 'editbot', cron: '0 9 * * *', display_name: 'Task', deliver: 'owner', task_title: 'Before', task_description: 'Write the week.' });
    const read = (await stored(id)).input;
    const r = await edit(id, { input: { ...read, taskTemplate: { ...read.taskTemplate, title: 'After' } } });
    assert(r.status === 200, `edit: ${show(r)}`);
    const now = (await stored(id)).input;
    assert(sameJson(now, { ...read, taskTemplate: { ...read.taskTemplate, title: 'After' } }) && now.taskTemplate.deliver === 'owner', `another field changed: ${JSON.stringify(now)}`);
});

await test('4. A paused schedule names no next run, over REST and MCP, and a resumed one does', async () => {
    const id = await madeByAgent({ kind: 'ai', cron: '0 8 * * *', display_name: 'Paused', prompt: 'Say hello.' });
    assert(typeof (await stored(id)).nextRunAt === 'string', 'a new schedule has a next run');
    assert((await edit(id, { enabled: false })).status === 200, 'pause');
    const paused = await stored(id);
    assert(paused.enabled === false && (paused.nextRunAt ?? null) === null, `REST names a next run: ${paused.nextRunAt}`);
    const row = await listedForAgent(id);
    assert(row.enabled === false && row.next === null, `MCP names a next run: ${JSON.stringify(row)}`);
    assert((await edit(id, { enabled: true })).status === 200 && typeof (await stored(id)).nextRunAt === 'string', 'a resumed schedule has no next run');
});

await test('5. The operator\'s edit: a time the scheduler cannot read and an on/off that is no boolean are refused, and the job stays', async () => {
    const id = await made({ kind: 'ai', cron: '0 8 * * *', display_name: 'Operated', prompt: 'Say hello.' });
    for (const cron of ['not a cron', '61 * * * *', '0 0 30 2 *', '']) expectRefusal(await operatorEdits(id, { cron }), 400, 'INVALID_CRON');
    // Another type is refused by the check of the body against openapi.yaml, before the handler; the
    // handler's own check, for a node that only observes, is in test/unit/admin-scheduler-job-edit.test.ts.
    for (const enabled of ['false', 'true', 1]) expectRefusal(await operatorEdits(id, { enabled }), 400, 'VALIDATION_ERROR');
    expectRefusal(await operatorEdits('core:usage-rollup', { cron: 'not a cron' }), 400, 'INVALID_CRON');
    const job = await stored(id);
    assert(job.cron === '0 8 * * *' && job.enabled === true, `a refused edit changed the job: ${job.cron} ${job.enabled}`);
    const core = await json('/v1/admin/scheduler/jobs/core:usage-rollup', { headers: as(operator.token) });
    assert(core.status === 200 && core.body.data.job.cron !== 'not a cron', `the core job's time: ${core.body.data.job.cron}`);
});

await test('USE KEPT: the operator gives a job a new time and pauses it, and the owner sees both', async () => {
    const id = await made({ kind: 'ai', cron: '0 8 * * *', display_name: 'Operated', prompt: 'Say hello.' });
    const timed = await operatorEdits(id, { cron: '0 4 1 1 *' });
    assert(timed.status === 200, `new time: ${show(timed)}`);
    const running = await stored(id);
    assert(running.cron === '0 4 1 1 *' && running.enabled === true && String(running.nextRunAt).includes('-01-01T'), `the new time: ${running.cron}, next ${running.nextRunAt}`);
    const off = await operatorEdits(id, { enabled: false });
    assert(off.status === 200, `pause: ${show(off)}`);
    const paused = await stored(id);
    assert(paused.enabled === false && (paused.nextRunAt ?? null) === null, `a paused job names a next run: ${paused.nextRunAt}`);
});

await test('Cleanup: alice is erased, and her schedules go', async () => {
    const r = await json(`/v1/owners/${alice.name}`, { method: 'DELETE', headers: as(alice.token) });
    assert(r.status === 200, `erase: ${show(r)}`);
    const jobs = (await json('/v1/admin/scheduler/jobs', { headers: as(operator.token) })).body.data.jobs as any[];
    assert(!jobs.some(j => String(j.ownerScope ?? '').startsWith(`${alice.name}@`)), 'a schedule of the erased account is left');
});

finish();
