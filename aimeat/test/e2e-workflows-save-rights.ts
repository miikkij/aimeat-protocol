/**
 * @file test/e2e-workflows-save-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workflow shows and does beside its definition, over REST and the node MCP, each followed to the
 *   reader who needs it (Rule 2b):
 *   - the record a waiting question is about: the person and an agent that may read it get its value, an agent without
 *     that permission gets the key alone, on both surfaces;
 *   - a timer paused on the Schedules page stays paused after a save that keeps its time, and the save says so;
 *   - what an agent saves, runs and deletes over MCP is in its owner's activity list, as over REST;
 *   - a draft whose sub-workflow runs a workflow of a workspace the saver does not read names the step only, and the
 *     answer is the same after that workflow is deleted.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workflows-save-rights
 * @version-history
 *   v1.1.0 -- 2026-12-24 -- The time of a workflow's timer is changed in the workflow; the schedule pauses, resumes and runs it.
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-2c7b8f8bad, F-bebf4c3985, coherence C2 and C6).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };
let B: Who = { name: '', token: '' };
let bare: McpAgent;          // an agent of A that runs workflows and does not read as the owner
let reader: McpAgent;        // an agent of A that reads the owner's records
let bareMcp: McpSession;
let readerMcp: McpSession;

const call = (who: { token: string }, path: string, method = 'GET', body?: unknown) =>
    json(path, { method, headers: { Authorization: `Bearer ${who.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const question = (id: string, extra: Record<string, unknown> = {}) => ({
    id, description: id, required_to_function: 'none',
    action: { kind: 'human-input', question: { prompt: 'Is it right?', options: [{ id: 'yes', label: 'Yes' }] }, ...extra },
});
const def = (steps: unknown[], extra: Record<string, unknown> = {}) => ({ title: 'Check', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra });

async function eventually<T>(look: () => Promise<T | undefined | false>, ms = 10_000): Promise<T | undefined> {
    const end = Date.now() + ms;
    for (;;) {
        const got = await look();
        if (got) return got;
        if (Date.now() > end) return undefined;
        await new Promise(done => setTimeout(done, 100));
    }
}

console.log('\n=== What a workflow shows and does beside its definition ===\n');

await test('setup: two people, and two agents of the first: one reads the owner\'s records, the other does not', async () => {
    const [a, b] = [await registerOwner(BASE, `wsra${STAMP}`), await registerOwner(BASE, `wsrb${STAMP}`)];
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token };
    const words = ['workflow:read', 'workflow:write', 'memory:read', 'memory:write'];
    bare = await makeAgent(BASE, A, words);
    reader = await makeAgent(BASE, A, [...words, 'memory:read-as-owner']);
    bareMcp = await openSession(BASE, bare.token, 'wsr-bare');
    readerMcp = await openSession(BASE, reader.token, 'wsr-reader');
});

await test('another person and an agent without the permission change no workflow of this one', async () => {
    const wf = `wsr-fence-${STAMP}`;
    const saved = await call(A, `/v1/workflows/${wf}`, 'PUT', def([question('ask')], { title: 'Mine' }));
    assert(saved.status === 200, `save ${saved.status}: ${short(saved.body)}`);
    const looks = await makeAgent(BASE, A, ['workflow:read']);
    const byReader = await call(looks, `/v1/workflows/${wf}`, 'PUT', def([question('ask')], { title: 'Not mine' }));
    assert(byReader.status === 403, `an agent that may only read saves nothing: ${byReader.status} ${short(byReader.body)}`);
    const theirs = await call(B, `/v1/workflows/${wf}`);
    assert(theirs.status === 404, `the other person finds none: ${theirs.status} ${short(theirs.body)}`);
    const now = await call(looks, `/v1/workflows/${wf}`);
    assert(now.status === 200 && short(now.body).includes('"Mine"'), `and it is as it was saved: ${now.status} ${short(now.body)}`);
});

await test('the record a question is about: its value for who may read it, the key alone for an agent that may not', async () => {
    const key = `muistio.${STAMP}`;
    const wrote = await call(A, '/v1/memory', 'POST', { key, value: { palkka: 'salainen-4321' }, visibility: 'private' });
    assert(wrote.status === 201, `the record: ${wrote.status} ${short(wrote.body)}`);
    const wf = `wsr-ask-${STAMP}`;
    const saved = await call(A, `/v1/workflows/${wf}`, 'PUT', def([question('ask', { about_key: key })]));
    assert(saved.status === 200, `save ${saved.status}: ${short(saved.body)}`);
    const run = await call(A, `/v1/workflows/${wf}/run`, 'POST', { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    const waitingOn = async (who: { token: string }) => ((await call(who, '/v1/workflows/pending-inputs')).body.data?.inputs as any[] | undefined)?.find(i => i.workflowId === wf);

    const own = await eventually(() => waitingOn(A));
    assert(own?.about?.value?.palkka === 'salainen-4321', `the person sees what the question is about: ${short(own)}`);
    const withRight = await waitingOn(reader);
    assert(withRight?.about?.value?.palkka === 'salainen-4321', `an agent that reads the owner's records sees it: ${short(withRight)}`);
    const without = await waitingOn(bare);
    assert(without?.aboutKey === key && without.about === undefined, `an agent that does not gets the key alone: ${short(without)}`);
    const direct = await call(bare, `/v1/memory/${key}?owner_scope=true`);
    assert(!short(direct.body).includes('salainen-4321'), `and a read of the record gives it nothing either: ${direct.status}`);

    const overMcp = await callTool(bareMcp, 'aimeat_workflow_pending_inputs');
    assert(!overMcp.isError && overMcp.text.includes(wf) && overMcp.text.includes(key), `the tool lists the question: ${overMcp.text.slice(0, 300)}`);
    assert(!overMcp.text.includes('salainen-4321'), 'and the tool gives no value');
});

await test('a timer paused on the Schedules page stays paused after a save that keeps its time, on REST and MCP', async () => {
    const wf = `wsr-timer-${STAMP}`;
    const timed = (cron: string, title: string) => def([question('ask')], { title, trigger: { kind: 'schedule', cron, timezone: 'Europe/Helsinki' } });
    const job = async (): Promise<any> => ((await call(A, '/v1/schedules')).body.data.managed as any[]).find(s => s.name === `workflow:${wf}` || s.input?.workflowId === wf);
    const first = await call(A, `/v1/workflows/${wf}`, 'PUT', timed('0 7 1 1 *', 'One'));
    assert(first.status === 200 && !first.body.data.warnings, `save ${first.status}: ${short(first.body)}`);
    const id = (await job())?.id;
    assert(id && (await job()).enabled === true, `the timer: ${short(await job())}`);
    const pause = await call(A, `/v1/schedules/${id}`, 'PATCH', { enabled: false });
    assert(pause.status === 200, `pause ${pause.status}: ${short(pause.body)}`);

    const again = await call(A, `/v1/workflows/${wf}`, 'PUT', timed('0 7 1 1 *', 'Two'));
    assert(again.status === 200 && (again.body.data.warnings ?? []).some((w: string) => w.includes('stays paused')), `the save says it: ${short(again.body.data)}`);
    assert((await job()).enabled === false, 'the timer is still paused after the REST save');
    const overMcp = await callTool(readerMcp, 'aimeat_workflow_save', { id: wf, definition: timed('0 7 1 1 *', 'Three') });
    assert(!overMcp.isError && overMcp.text.includes('stays paused'), `the MCP save: ${overMcp.text.slice(0, 400)}`);
    assert((await job()).enabled === false, 'the timer is still paused after the MCP save');

    const moved = await call(A, `/v1/workflows/${wf}`, 'PUT', timed('0 8 1 1 *', 'Four'));
    assert(moved.status === 200 && !moved.body.data.warnings, `a new time: ${short(moved.body.data)}`);
    assert((await job()).enabled === true && (await job()).cron === '0 8 1 1 *', `the timer runs at its new time: ${short(await job())}`);
    const never = await call(A, `/v1/workflows/${wf}`, 'PUT', timed('0 0 30 2 *', 'Five'));
    assert(never.status === 400, `a time with no run was saved: ${never.status} ${short(never.body)}`);
    assert((await job()).cron === '0 8 1 1 *', 'and the timer is as it was');
});

await test('a workflow\'s timer gets its time and its removal from the workflow; an agent does it alone, and pause, resume and run work on the schedule', async () => {
    const wf = `wsr-clock-${STAMP}`;
    const timed = (cron: string) => def([question('ask')], { trigger: { kind: 'schedule', cron, timezone: 'Europe/Helsinki' } });
    const saved = await callTool(readerMcp, 'aimeat_workflow_save', { id: wf, definition: timed('0 7 1 1 *') });
    assert(!saved.isError, `the agent's save: ${saved.text.slice(0, 300)}`);
    const listed = ((await call(A, '/v1/schedules')).body.data.managed as any[]).find(s => s.input?.workflowId === wf);
    const read = async (): Promise<any> => (await call(A, `/v1/schedules/${listed.id}`)).body.data;
    assert(listed && (await read()).workflow_timer === true, `the timer says whose it is: ${short(await read())}`);

    for (const [who, body] of [[A, { cron: '0 9 1 1 *' }], [A, { timezone: 'UTC' }], [reader, { cron: '0 9 1 1 *' }]] as const) {
        const r = await call(who, `/v1/schedules/${listed.id}`, 'PATCH', body);
        assert(r.status === 409 && r.body.error?.code === 'WORKFLOW_TIMER' && r.body.error.message.includes(wf), `a new time on the schedule: ${r.status} ${short(r.body)}`);
    }
    const gone = await call(A, `/v1/schedules/${listed.id}`, 'DELETE');
    assert(gone.status === 409 && gone.body.error?.code === 'WORKFLOW_TIMER', `the removal: ${gone.status} ${short(gone.body)}`);
    const overMcp = await callTool(readerMcp, 'aimeat_schedule_delete', { schedule_id: listed.id });
    assert(overMcp.isError && overMcp.text.includes('and a new trigger') && overMcp.text.includes(wf), `the tool says where: ${overMcp.text.slice(0, 300)}`);
    const as = (await call(A, `/v1/schedules/${listed.id}`)).body.data;
    assert(as.schedule.cron === '0 7 1 1 *' && as.schedule.timezone === 'Europe/Helsinki' && as.schedule.enabled === true, `nothing changed: ${short(as.schedule)}`);

    // What the Schedules page and an agent do there as before, an edit form that sends the same time included.
    for (const enabled of [false, true]) {
        const r = await call(reader, `/v1/schedules/${listed.id}`, 'PATCH', { enabled, cron: '0 7 1 1 *', timezone: 'Europe/Helsinki' });
        assert(r.status === 200 && r.body.data.schedule.enabled === enabled, `enabled ${enabled}: ${r.status} ${short(r.body)}`);
    }
    // Over MCP too: the list names the timer, and the agent pauses it and turns it on again by its id.
    const mine = await callTool(readerMcp, 'aimeat_schedule_list', {});
    assert(!mine.isError && mine.text.includes(listed.id), `the agent's list has the timer: ${mine.text.slice(0, 300)}`);
    for (const enabled of [false, true]) {
        const r = await callTool(readerMcp, 'aimeat_schedule_update', { schedule_id: listed.id, enabled });
        assert(!r.isError && (await read()).schedule.enabled === enabled, `the agent's enabled ${enabled}: ${r.text.slice(0, 300)}`);
    }
    const noWriter = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'workflow:read']);
    const noWord = await call(noWriter, `/v1/schedules/${listed.id}`, 'PATCH', { enabled: false });
    assert(noWord.status === 403 && (await read()).schedule.enabled === true, `an agent without workflow:write: ${noWord.status} ${short(noWord.body)}`);
    // What else is on the timer stays out of the agent's reach, and so does running it with its maker's rights.
    const renamed = await call(reader, `/v1/schedules/${listed.id}`, 'PATCH', { enabled: false, input: { workflowId: 'other' } });
    assert(renamed.status === 409 && (await read()).schedule.enabled === true, `another input: ${renamed.status} ${short(renamed.body)}`);
    const runner = await makeAgent(BASE, A, ['workflow:read', 'workflow:write', 'task:write']);
    const asMaker = await call(runner, `/v1/schedules/${listed.id}/trigger`, 'POST');
    assert(asMaker.status === 403, `the agent runs the workflow, not its timer: ${asMaker.status} ${short(asMaker.body)}`);
    const ran = await call(A, `/v1/schedules/${listed.id}/trigger`, 'POST');
    assert(ran.status === 200, `run now: ${ran.status} ${short(ran.body)}`);

    // The agent changes the time, and takes the timer off, by saving the workflow. Nobody is asked.
    const moved = await callTool(readerMcp, 'aimeat_workflow_save', { id: wf, definition: timed('0 9 1 1 *') });
    assert(!moved.isError && (await read()).schedule.cron === '0 9 1 1 *', `the agent's new time: ${moved.text.slice(0, 300)}`);
    const off = await callTool(readerMcp, 'aimeat_workflow_save', { id: wf, definition: def([question('ask')]) });
    assert(!off.isError, `the agent's save with no clock: ${off.text.slice(0, 300)}`);
    const left = await call(A, `/v1/schedules/${listed.id}`);
    assert(left.status === 404, `the timer is gone with it: ${left.status} ${short(left.body)}`);
});

await test('what an agent saves, runs and deletes over MCP is in its owner\'s activity list, as over REST', async () => {
    const wf = `wsr-row-${STAMP}`;
    const rows = async (kind: string, subject: string) => ((await call(A, '/v1/account/events?limit=200')).body.data.events as any[]).find(e => e.kind === kind && e.subject === subject);
    const has = async (kind: string, subject: string, actor: string) => {
        const row = await eventually(() => rows(kind, subject));
        assert(row?.actorGaii === actor, `${kind} of ${subject} by ${actor}: ${short(row)}`);
    };
    const saved = await callTool(readerMcp, 'aimeat_workflow_save', { id: wf, definition: def([question('ask')]) });
    assert(!saved.isError, `the save: ${saved.text.slice(0, 300)}`);
    const stored = await call(A, `/v1/workflows/${wf}`, 'GET');
    assert(stored.status === 200 && short(stored.body.data).includes('"id":"ask"'), `the owner reads what was saved: ${stored.status} ${short(stored.body)}`);
    await has('workflow_created', wf, reader.gaii);
    const run = await callTool(readerMcp, 'aimeat_workflow_run', { id: wf, mode: 'full', target: 'live' });
    assert(!run.isError, `the run: ${run.text.slice(0, 300)}`);
    await has('workflow_run_started', run.data.runId ?? run.data.run_id, reader.gaii);
    const del = await callTool(readerMcp, 'aimeat_workflow_delete', { id: wf });
    assert(!del.isError, `the delete: ${del.text.slice(0, 300)}`);
    await has('workflow_deleted', wf, reader.gaii);
    assert((await call(A, `/v1/workflows/${wf}`)).status === 404, 'the workflow is gone');

    assert((await call(A, `/v1/workflows/${wf}-rest`, 'PUT', def([question('ask')]))).status === 200, 'the same over REST');
    await has('workflow_created', `${wf}-rest`, `${A.name}@${reader.gaii.split('@')[1]}`);
});

await test('a sub-workflow deeper in the tree, in a workspace the saver does not read, is named by its step, the same whether it exists or not', async () => {
    const org = (await call(A, '/v1/organisms', 'POST', { name: `wsr-${STAMP}`, description: 'x', type: 'team', visibility: 'private' })).body.data.organism.id as string;
    const space = async (name: string) => (await call(A, `/v1/organisms/${org}/workspaces`, 'POST', {
        name, manifest: { objectTypes: [{ name: 'lasku', schemaRef: 'schema:laskut@1', namespace: 'laskut', backing: 'memory', writeRole: 'member', mode: 'records' }] },
    })).body.data.ws as string;
    const [open, closed] = [await space('Open'), await space('Closed')];
    assert((await call(A, `/v1/organisms/${org}/members`, 'POST', { ghii: B.name })).status === 201, 'add B');
    assert((await call(A, `/v1/organisms/${org}/workspace-access/grant`, 'POST', { ws: open, grantee: B.name, role: 'contributor' })).status === 200, 'grant B the open one');
    const at = (ws: string) => `organism=${org}&ws=${ws}`;
    const publish = async (id: string, ws: string, steps: unknown[]) => {
        const saved = await call(A, `/v1/workflows/${id}?${at(ws)}`, 'PUT', def(steps));
        assert(saved.status === 200, `draft ${id}: ${saved.status} ${short(saved.body)}`);
        const out = await call(A, `/v1/workflows/${id}/publish?${at(ws)}`, 'POST', {});
        assert(out.status === 200, `publish ${id}: ${out.status} ${short(out.body)}`);
    };
    const child = (id: string, workflow: string, ws?: string) => ({ id, description: id, required_to_function: 'none', action: { kind: 'workflow', workflow, ...(ws ? { ws } : {}) } });
    await publish('palkat', closed, [{ ...question('kysy', { answer_to_key: `organism.${org}.w.${closed}.laskut.x-{run}` }), by: { owner: A.name } }]);
    await publish('vali', open, [child('syva', 'palkat', closed)]);

    const draft = () => call(B, `/v1/workflows/paa?${at(open)}`, 'PUT', def([child('aja', 'vali')]));
    const there = await draft();
    assert(there.status === 200, `B's draft: ${there.status} ${short(there.body)}`);
    assert(there.body.data.tree?.unread?.length === 1 && there.body.data.tree.unread[0].includes('step "syva" of "vali"'), `the step is named: ${short(there.body.data.tree)}`);
    assert(!short(there.body.data).includes('palkat'), `and the workflow of the closed workspace is not: ${short(there.body.data)}`);

    assert((await call(A, `/v1/workflows/palkat?${at(closed)}`, 'DELETE')).status === 200, 'the closed workflow is deleted');
    const gone = await draft();
    assert(gone.status === 200 && short(gone.body.data.tree) === short(there.body.data.tree), `the answer tells that it is gone: ${gone.status} ${short(gone.body)}`);
    // A reads both workspaces, so the same draft tells A what is missing.
    const whole = await call(A, `/v1/workflows/paa?${at(open)}`, 'PUT', def([child('aja', 'vali')]));
    assert(whole.status === 400 && short(whole.body).includes('palkat'), `a reader of both is told: ${whole.status} ${short(whole.body)}`);
    const kept = await call(B, `/v1/workflows/paa?${at(open)}`);
    assert(kept.status === 200 && short(kept.body.data).includes(`"by":"${B.name}"`), `the draft is still B's after the refusal: ${kept.status} ${short(kept.body)}`);
    await call(A, `/v1/organisms/${org}`, 'DELETE').catch(() => undefined);
});

finish();
