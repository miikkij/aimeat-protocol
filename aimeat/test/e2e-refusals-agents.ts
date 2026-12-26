/**
 * @file test/e2e-refusals-agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of a SECOND principal on the per-agent routes under /v1/agents/{name}/…
 *   that no registered suite refused yet: the crew definition (read, draft, validate, try, publish,
 *   restore, menu, model choice), the webhook (read, remove, test, delivery log), the activity log,
 *   the statistics, the integration kit, the message threads and a message's status, the tags, the
 *   task concurrency, the schedule constraints, the CORS origins, the readiness override, and a
 *   task's update, triage and event. Each test holds three things together: the principal the route's
 *   own check is about is refused with the route's exact code (a sibling agent of the owner without
 *   the scope or the role, and another owner naming the agent by its whole GAII), the owner's same
 *   call passes, and a refused write leaves the stored state as it was. Why: a route that refuses
 *   nobody in a suite can lose its check without a red test.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-agents
 * @version-history
 *   2026-12-26 — Another account's task reads as missing: 404, was 403 (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { BASE, assert, expectHiddenFromOther, finish, json, test, type JsonResponse } from './helpers/harness.js';
import { makeAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);

interface Who { name: string; token: string }

/** One request as `who`, with a JSON body when one is given. */
const call = (who: Who, method: string, path: string, body?: unknown): Promise<JsonResponse> =>
    json(path, { method, headers: { Authorization: `Bearer ${who.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
/** The status and the error, for a failure line. */
const why = (r: JsonResponse): string => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`;

/** A crew definition in the shape the runtime takes; the node stores it without judging it. */
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Reporter', goal: 'report', backstory: 'You report.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'report', description: 'Report on this: {{ctx.prompt}}', expected_output: 'a report', agent: 'Reporter' }],
};
const OTHER_DEF = { ...DEF, agents: [{ ...DEF.agents[0], role: 'Intruder' }] };

let A: Who = { name: '', token: '' };       // the owner of the agents
let B: Who = { name: '', token: '' };       // another owner on the same node
let bare: Who = { name: '', token: '' };    // a sibling agent of A holding storage:read only
let T = '';                                 // A's target agent, by its bare name
let G = '';                                 // the same agent by its whole GAII, URL-encoded

/** A's agent list entry for the target, the read every metadata check compares against. */
async function targetRow(): Promise<any> {
    const r = await call(A, 'GET', '/v1/agents');
    assert(r.status === 200, `agent list: ${why(r)}`);
    return (r.body.data.agents as any[]).find(a => a.name === T);
}

console.log('\n=== Refusals: per-agent routes under /v1/agents/{name} ===\n');

await test('setup: an operator, owner A with a target agent and a sibling without the scopes, owner B', async () => {
    await setupOperator(BASE, ADMIN_PW, `rfaop${STAMP}`);
    const a = await registerOwner(BASE, `rfaalice${STAMP}`);
    const b = await registerOwner(BASE, `rfabob${STAMP}`);
    A = { name: a.name, token: a.token };
    B = { name: b.name, token: b.token };
    const target = await makeAgent(BASE, A, ['memory:read'], `rfat${STAMP}`);
    const sibling = await makeAgent(BASE, A, ['storage:read'], `rfas${STAMP}`);
    T = target.name;
    G = encodeURIComponent(target.gaii);
    bare = { name: sibling.name, token: sibling.token };
    assert(target.gaii.startsWith(`${T}#`) && sibling.scopes.length === 1, `fixtures: ${target.gaii} ${sibling.scopes.join(',')}`);
});

await test('the crew reads refuse a sibling without memory:read and another owner, and answer the owner', async () => {
    const crew = await call(bare, 'GET', `/v1/agents/${T}/crew`);
    assert(crew.status === 403 && crew.body?.error?.code === 'SCOPE_DENIED', `sibling crew read: ${why(crew)}`);
    const crewB = await call(B, 'GET', `/v1/agents/${G}/crew`);
    assert(crewB.status === 403 && crewB.body?.error?.code === 'ACCESS_DENIED', `other owner crew read: ${why(crewB)}`);
    const crewA = await call(A, 'GET', `/v1/agents/${T}/crew`);
    assert(crewA.status === 200, `owner crew read: ${why(crewA)}`);

    const menu = await call(bare, 'GET', `/v1/agents/${T}/crew/menu`);
    assert(menu.status === 403 && menu.body?.error?.code === 'SCOPE_DENIED', `sibling menu: ${why(menu)}`);
    const menuB = await call(B, 'GET', `/v1/agents/${G}/crew/menu`);
    assert(menuB.status === 403 && menuB.body?.error?.code === 'ACCESS_DENIED', `other owner menu: ${why(menuB)}`);
    const menuA = await call(A, 'GET', `/v1/agents/${T}/crew/menu`);
    assert(menuA.status === 200, `owner menu: ${why(menuA)}`);

    const llm = await call(bare, 'GET', `/v1/agents/${T}/crew/llm`);
    assert(llm.status === 403 && llm.body?.error?.code === 'SCOPE_DENIED', `sibling model choice: ${why(llm)}`);
    const llmB = await call(B, 'GET', `/v1/agents/${G}/crew/llm`);
    assert(llmB.status === 403 && llmB.body?.error?.code === 'ACCESS_DENIED', `other owner model choice: ${why(llmB)}`);
    const llmA = await call(A, 'GET', `/v1/agents/${T}/crew/llm`);
    assert(llmA.status === 200, `owner model choice: ${why(llmA)}`);

    const poll = await call(bare, 'GET', `/v1/agents/${T}/crew/try/00000000-0000-4000-8000-000000000000`);
    assert(poll.status === 403 && poll.body?.error?.code === 'SCOPE_DENIED', `sibling trial poll: ${why(poll)}`);
    // A trial needs the agent's runtime on the tunnel; the owner's poll passes the gate and finds none.
    const pollA = await call(A, 'GET', `/v1/agents/${T}/crew/try/00000000-0000-4000-8000-000000000000`);
    assert(pollA.status === 404 && pollA.body?.error?.code === 'TRY_NOT_FOUND', `owner trial poll: ${why(pollA)}`);
});

await test('the crew draft: a refused save or discard leaves the owner\'s draft as it was', async () => {
    const save = await call(A, 'PUT', `/v1/agents/${T}/crew/draft`, { doc: DEF });
    assert(save.status === 200 && save.body?.data?.saved === true, `owner draft save: ${why(save)}`);

    const putBare = await call(bare, 'PUT', `/v1/agents/${T}/crew/draft`, { doc: OTHER_DEF });
    assert(putBare.status === 403 && putBare.body?.error?.code === 'SCOPE_DENIED', `sibling draft save: ${why(putBare)}`);
    const putB = await call(B, 'PUT', `/v1/agents/${G}/crew/draft`, { doc: OTHER_DEF });
    assert(putB.status === 403 && putB.body?.error?.code === 'ACCESS_DENIED', `other owner draft save: ${why(putB)}`);
    const delBare = await call(bare, 'DELETE', `/v1/agents/${T}/crew/draft`);
    assert(delBare.status === 403 && delBare.body?.error?.code === 'SCOPE_DENIED', `sibling draft discard: ${why(delBare)}`);
    const delB = await call(B, 'DELETE', `/v1/agents/${G}/crew/draft`);
    assert(delB.status === 403 && delB.body?.error?.code === 'ACCESS_DENIED', `other owner draft discard: ${why(delB)}`);

    const kept = await call(A, 'GET', `/v1/agents/${T}/crew`);
    const draft = JSON.stringify(kept.body?.data?.draft ?? null);
    assert(draft.includes('Reporter') && !draft.includes('Intruder'), `the draft after the refusals: ${draft.slice(0, 300)}`);

    const discard = await call(A, 'DELETE', `/v1/agents/${T}/crew/draft`);
    assert(discard.status === 200, `owner draft discard: ${why(discard)}`);
    const after = await call(A, 'GET', `/v1/agents/${T}/crew`);
    assert(after.body?.data?.draft === null, `the draft after the owner's discard: ${JSON.stringify(after.body?.data?.draft)}`);
});

await test('validate, try, publish and restore refuse a sibling without memory:write and another owner', async () => {
    const steps: Array<[string, unknown]> = [];
    const validate = await call(bare, 'POST', `/v1/agents/${T}/crew/validate`, { doc: DEF });
    assert(validate.status === 403 && validate.body?.error?.code === 'SCOPE_DENIED', `sibling validate: ${why(validate)}`);
    const validateB = await call(B, 'POST', `/v1/agents/${G}/crew/validate`, { doc: DEF });
    assert(validateB.status === 403 && validateB.body?.error?.code === 'ACCESS_DENIED', `other owner validate: ${why(validateB)}`);
    steps.push(['validate', await call(A, 'POST', `/v1/agents/${T}/crew/validate`, { doc: DEF })]);

    const tryRun = await call(bare, 'POST', `/v1/agents/${T}/crew/try`, { doc: DEF, prompt: 'hello' });
    assert(tryRun.status === 403 && tryRun.body?.error?.code === 'SCOPE_DENIED', `sibling try: ${why(tryRun)}`);
    const tryB = await call(B, 'POST', `/v1/agents/${G}/crew/try`, { doc: DEF, prompt: 'hello' });
    assert(tryB.status === 403 && tryB.body?.error?.code === 'ACCESS_DENIED', `other owner try: ${why(tryB)}`);
    steps.push(['try', await call(A, 'POST', `/v1/agents/${T}/crew/try`, { doc: DEF, prompt: 'hello' })]);

    const publish = await call(bare, 'POST', `/v1/agents/${T}/crew/publish`, { doc: OTHER_DEF });
    assert(publish.status === 403 && publish.body?.error?.code === 'SCOPE_DENIED', `sibling publish: ${why(publish)}`);
    const publishB = await call(B, 'POST', `/v1/agents/${G}/crew/publish`, { doc: OTHER_DEF });
    assert(publishB.status === 403 && publishB.body?.error?.code === 'ACCESS_DENIED', `other owner publish: ${why(publishB)}`);
    steps.push(['publish', await call(A, 'POST', `/v1/agents/${T}/crew/publish`, { doc: DEF })]);

    const restore = await call(bare, 'POST', `/v1/agents/${T}/crew/restore`, { revision: 1 });
    assert(restore.status === 403 && restore.body?.error?.code === 'SCOPE_DENIED', `sibling restore: ${why(restore)}`);
    const restoreB = await call(B, 'POST', `/v1/agents/${G}/crew/restore`, { revision: 1 });
    assert(restoreB.status === 403 && restoreB.body?.error?.code === 'ACCESS_DENIED', `other owner restore: ${why(restoreB)}`);
    steps.push(['restore', await call(A, 'POST', `/v1/agents/${T}/crew/restore`, { revision: 1 })]);

    // These four ask the agent's runtime over the tunnel, which a test node does not run: the owner's
    // calls pass both gates and get the runtime's own answer (offline, or no kept revision).
    for (const [step, raw] of steps) {
        const r = raw as JsonResponse;
        const code = r.body?.error?.code;
        assert(r.status < 500 && !['SCOPE_DENIED', 'ACCESS_DENIED'].includes(code), `owner ${step}: ${why(r)}`);
    }
    const state = await call(A, 'GET', `/v1/agents/${T}/crew`);
    assert(state.body?.data?.published === null, `nothing was published: ${JSON.stringify(state.body?.data?.published).slice(0, 200)}`);
});

await test('the webhook: a refused removal leaves it set, and reads and tests refuse a sibling and another owner', async () => {
    const set = await call(A, 'PUT', `/v1/agents/${T}/webhook`, { url: 'http://127.0.0.1:9/hook' });
    assert(set.status === 200, `owner webhook set: ${why(set)}`);

    const read = await call(bare, 'GET', `/v1/agents/${T}/webhook`);
    assert(read.status === 403 && read.body?.error?.code === 'ACCESS_DENIED', `sibling webhook read: ${why(read)}`);
    const readB = await call(B, 'GET', `/v1/agents/${G}/webhook`);
    assert(readB.status === 403 && readB.body?.error?.code === 'ACCESS_DENIED', `other owner webhook read: ${why(readB)}`);

    const del = await call(bare, 'DELETE', `/v1/agents/${T}/webhook`);
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `sibling webhook removal: ${why(del)}`);
    const delB = await call(B, 'DELETE', `/v1/agents/${G}/webhook`);
    assert(delB.status === 403 && delB.body?.error?.code === 'ACCESS_DENIED', `other owner webhook removal: ${why(delB)}`);
    const still = await call(A, 'GET', `/v1/agents/${T}/webhook`);
    assert(still.status === 200 && still.body?.data?.configured === true && still.body.data.url === 'http://127.0.0.1:9/hook',
        `the webhook after the refusals: ${why(still)}`);

    const probe = await call(bare, 'POST', `/v1/agents/${T}/webhook/test`, {});
    assert(probe.status === 403 && probe.body?.error?.code === 'ACCESS_DENIED', `sibling webhook test: ${why(probe)}`);
    const probeB = await call(B, 'POST', `/v1/agents/${G}/webhook/test`, {});
    assert(probeB.status === 403 && probeB.body?.error?.code === 'ACCESS_DENIED', `other owner webhook test: ${why(probeB)}`);
    const probeA = await call(A, 'POST', `/v1/agents/${T}/webhook/test`, {});
    assert(probeA.status === 200, `owner webhook test: ${why(probeA)}`);

    const log = await call(bare, 'GET', `/v1/agents/${T}/webhook/log`);
    assert(log.status === 403 && log.body?.error?.code === 'ACCESS_DENIED', `sibling delivery log: ${why(log)}`);
    const logB = await call(B, 'GET', `/v1/agents/${G}/webhook/log`);
    assert(logB.status === 403 && logB.body?.error?.code === 'ACCESS_DENIED', `other owner delivery log: ${why(logB)}`);
    const logA = await call(A, 'GET', `/v1/agents/${T}/webhook/log`);
    assert(logA.status === 200 && Array.isArray(logA.body?.data?.deliveries), `owner delivery log: ${why(logA)}`);

    const removed = await call(A, 'DELETE', `/v1/agents/${T}/webhook`);
    assert(removed.status === 200 && removed.body?.data?.removed === true, `owner webhook removal: ${why(removed)}`);
});

await test('the activity log, statistics, integration kit and threads refuse a sibling and another owner', async () => {
    const activity = await call(bare, 'GET', `/v1/agents/${T}/activity/log`);
    assert(activity.status === 403 && activity.body?.error?.code === 'ACCESS_DENIED', `sibling activity log: ${why(activity)}`);
    const activityB = await call(B, 'GET', `/v1/agents/${G}/activity/log`);
    assert(activityB.status === 403 && activityB.body?.error?.code === 'ACCESS_DENIED', `other owner activity log: ${why(activityB)}`);
    const activityA = await call(A, 'GET', `/v1/agents/${T}/activity/log`);
    assert(activityA.status === 200, `owner activity log: ${why(activityA)}`);

    const stats = await call(bare, 'GET', `/v1/agents/${T}/statistics`);
    assert(stats.status === 403 && stats.body?.error?.code === 'ACCESS_DENIED', `sibling statistics: ${why(stats)}`);
    const statsB = await call(B, 'GET', `/v1/agents/${G}/statistics`);
    assert(statsB.status === 403 && statsB.body?.error?.code === 'ACCESS_DENIED', `other owner statistics: ${why(statsB)}`);
    const statsA = await call(A, 'GET', `/v1/agents/${T}/statistics`);
    assert(statsA.status === 200, `owner statistics: ${why(statsA)}`);

    const kit = await call(bare, 'GET', `/v1/agents/${T}/integration-kit`);
    assert(kit.status === 403 && kit.body?.error?.code === 'ACCESS_DENIED', `sibling integration kit: ${why(kit)}`);
    const kitB = await call(B, 'GET', `/v1/agents/${G}/integration-kit`);
    assert(kitB.status === 403 && kitB.body?.error?.code === 'ACCESS_DENIED', `other owner integration kit: ${why(kitB)}`);
    const kitA = await call(A, 'GET', `/v1/agents/${T}/integration-kit`);
    assert(kitA.status === 200, `owner integration kit: ${why(kitA)}`);

    const threads = await call(bare, 'GET', `/v1/agents/${T}/messages/threads`);
    assert(threads.status === 403 && threads.body?.error?.code === 'ACCESS_DENIED', `sibling threads: ${why(threads)}`);
    const threadsB = await call(B, 'GET', `/v1/agents/${G}/messages/threads`);
    assert(threadsB.status === 403 && threadsB.body?.error?.code === 'ACCESS_DENIED', `other owner threads: ${why(threadsB)}`);
    const threadsA = await call(A, 'GET', `/v1/agents/${T}/messages/threads`);
    assert(threadsA.status === 200, `owner threads: ${why(threadsA)}`);
});

await test('a message\'s status: a sibling and another owner are refused and the status stays', async () => {
    const sent = await call(A, 'POST', `/v1/agents/${T}/messages`, { content: 'Please summarise the week.', direction: 'inbound' });
    assert(sent.status === 201, `owner message: ${why(sent)}`);
    const id = sent.body.data.message.id as string;
    const before = sent.body.data.message.status as string;

    const patch = await call(bare, 'PATCH', `/v1/agents/${T}/messages/${id}`, { status: 'error' });
    assert(patch.status === 403 && patch.body?.error?.code === 'ACCESS_DENIED', `sibling status change: ${why(patch)}`);
    const patchB = await call(B, 'PATCH', `/v1/agents/${G}/messages/${id}`, { status: 'error' });
    assert(patchB.status === 403 && patchB.body?.error?.code === 'ACCESS_DENIED', `other owner status change: ${why(patchB)}`);

    const list = await call(A, 'GET', `/v1/agents/${T}/messages`);
    const row = (list.body?.data?.messages as any[] ?? []).find(m => m.id === id);
    assert(row?.status === before, `the status after the refusals: ${row?.status} (was ${before})`);

    const done = await call(A, 'PATCH', `/v1/agents/${T}/messages/${id}`, { status: 'delivered' });
    assert(done.status === 200, `owner status change: ${why(done)}`);
});

await test('tags, task concurrency, schedule constraints and CORS: refused changes leave the owner\'s values', async () => {
    const tags = await call(A, 'PATCH', `/v1/agents/${T}/tags`, { tags: ['weekly'] });
    assert(tags.status === 200, `owner tags: ${why(tags)}`);
    const tagsBare = await call(bare, 'PATCH', `/v1/agents/${T}/tags`, { tags: ['hijacked'] });
    assert(tagsBare.status === 403 && tagsBare.body?.error?.code === 'SCOPE_DENIED', `sibling tags: ${why(tagsBare)}`);

    const conc = await call(A, 'PATCH', `/v1/agents/${T}/max-concurrent-tasks`, { max_concurrent_tasks: 3 });
    assert(conc.status === 200, `owner concurrency: ${why(conc)}`);
    const concBare = await call(bare, 'PATCH', `/v1/agents/${T}/max-concurrent-tasks`, { max_concurrent_tasks: 7 });
    assert(concBare.status === 403 && concBare.body?.error?.code === 'ACCESS_DENIED', `sibling concurrency: ${why(concBare)}`);
    const concB = await call(B, 'PATCH', `/v1/agents/${G}/max-concurrent-tasks`, { max_concurrent_tasks: 7 });
    assert(concB.status === 403 && concB.body?.error?.code === 'ACCESS_DENIED', `other owner concurrency: ${why(concB)}`);

    const limits = await call(A, 'PATCH', `/v1/agents/${T}/schedule-constraints`, { daily_spend_limit: 5 });
    assert(limits.status === 200, `owner constraints: ${why(limits)}`);
    const limitsBare = await call(bare, 'PATCH', `/v1/agents/${T}/schedule-constraints`, { daily_spend_limit: 99 });
    assert(limitsBare.status === 403 && limitsBare.body?.error?.code === 'ACCESS_DENIED', `sibling constraints: ${why(limitsBare)}`);
    const limitsB = await call(B, 'PATCH', `/v1/agents/${G}/schedule-constraints`, { daily_spend_limit: 99 });
    assert(limitsB.status === 403 && limitsB.body?.error?.code === 'ACCESS_DENIED', `other owner constraints: ${why(limitsB)}`);

    const row = await targetRow();
    assert(JSON.stringify(row?.tags) === JSON.stringify(['weekly']), `tags after the refusals: ${JSON.stringify(row?.tags)}`);
    assert(row?.max_concurrent_tasks === 3, `concurrency after the refusals: ${row?.max_concurrent_tasks}`);
    assert(row?.daily_spend_limit === 5, `spend limit after the refusals: ${row?.daily_spend_limit}`);

    const cors = await call(A, 'PUT', `/v1/agents/${T}/cors`, { allowed_origins: ['https://alice.example'] });
    assert(cors.status === 200, `owner CORS: ${why(cors)}`);
    const corsBare = await call(bare, 'PUT', `/v1/agents/${T}/cors`, { allowed_origins: ['https://mallory.example'] });
    assert(corsBare.status === 403 && corsBare.body?.error?.code === 'ACCESS_DENIED', `sibling CORS: ${why(corsBare)}`);
    // Another owner's call looks the name up among their own agents, so it finds nothing.
    expectHiddenFromOther(await call(B, 'PUT', `/v1/agents/${G}/cors`, { allowed_origins: ['https://mallory.example'] }), 'other owner CORS');
    const origins = JSON.stringify((await call(A, 'GET', `/v1/agents/${T}/cors`)).body?.data ?? null);
    assert(origins.includes('alice.example') && !origins.includes('mallory'), `CORS after the refusals: ${origins}`);
});

await test('the readiness override: a sibling and another owner neither set nor clear it', async () => {
    const start = await call(A, 'POST', `/v1/agents/${T}/onboarding/start`, {});
    assert(start.status === 200, `owner onboarding start: ${why(start)}`);

    const put = await call(bare, 'PUT', `/v1/agents/${T}/onboarding/override`, { level: 'expert' });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `sibling override: ${why(put)}`);
    const putB = await call(B, 'PUT', `/v1/agents/${G}/onboarding/override`, { level: 'expert' });
    assert(putB.status === 403 && putB.body?.error?.code === 'FORBIDDEN', `other owner override: ${why(putB)}`);
    const none = await call(A, 'GET', `/v1/agents/${T}/onboarding`);
    assert(!none.body?.data?.onboarding?.readinessOverride, `an override after the refusals: ${JSON.stringify(none.body?.data?.onboarding?.readinessOverride)}`);

    const set = await call(A, 'PUT', `/v1/agents/${T}/onboarding/override`, { level: 'full', reason: 'trusted' });
    assert(set.status === 200 && set.body?.data?.onboarding?.readinessOverride?.level === 'full', `owner override: ${why(set)}`);

    const del = await call(bare, 'DELETE', `/v1/agents/${T}/onboarding/override`);
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `sibling override clear: ${why(del)}`);
    const delB = await call(B, 'DELETE', `/v1/agents/${G}/onboarding/override`);
    assert(delB.status === 403 && delB.body?.error?.code === 'FORBIDDEN', `other owner override clear: ${why(delB)}`);
    const kept = await call(A, 'GET', `/v1/agents/${T}/onboarding`);
    assert(kept.body?.data?.onboarding?.readinessOverride?.level === 'full', `the override after the refusals: ${JSON.stringify(kept.body?.data?.onboarding)?.slice(0, 300)}`);

    const cleared = await call(A, 'DELETE', `/v1/agents/${T}/onboarding/override`);
    assert(cleared.status === 200 && !cleared.body?.data?.onboarding?.readinessOverride, `owner override clear: ${why(cleared)}`);
});

await test('a task\'s update and triage: a sibling and another owner are refused and the task stays', async () => {
    const made = await call(A, 'POST', `/v1/agents/${T}/tasks`, { title: 'Weekly summary', status: 'draft' });
    assert(made.status === 201, `owner task: ${why(made)}`);
    const id = made.body.data.task.id as string;

    const patch = await call(bare, 'PATCH', `/v1/agents/${T}/tasks/${id}`, { title: 'hijacked' });
    assert(patch.status === 403 && patch.body?.error?.code === 'ACCESS_DENIED', `sibling task update: ${why(patch)}`);
    const patchB = await call(B, 'PATCH', `/v1/agents/${G}/tasks/${id}`, { title: 'hijacked' });
    expectHiddenFromOther(patchB, 'another account');
    assert(patchB.body?.error?.code === 'NOT_FOUND', `other owner task update: ${why(patchB)}`);

    const triage = await call(bare, 'PATCH', `/v1/agents/${T}/tasks/${id}/triage`, { triage: 'archived' });
    assert(triage.status === 403 && triage.body?.error?.code === 'ACCESS_DENIED', `sibling triage: ${why(triage)}`);
    const triageB = await call(B, 'PATCH', `/v1/agents/${G}/tasks/${id}/triage`, { triage: 'archived' });
    expectHiddenFromOther(triageB, 'another account');
    assert(triageB.body?.error?.code === 'NOT_FOUND', `other owner triage: ${why(triageB)}`);

    const task = (await call(A, 'GET', `/v1/agents/${T}/tasks/${id}`)).body?.data?.task;
    assert(task?.title === 'Weekly summary' && !task?.triage, `the task after the refusals: ${JSON.stringify(task).slice(0, 300)}`);

    const renamed = await call(A, 'PATCH', `/v1/agents/${T}/tasks/${id}`, { title: 'Weekly summary, short' });
    assert(renamed.status === 200, `owner task update: ${why(renamed)}`);
    const kept = await call(A, 'PATCH', `/v1/agents/${T}/tasks/${id}/triage`, { triage: 'kept' });
    assert(kept.status === 200 && kept.body?.data?.task?.triage === 'kept', `owner triage: ${why(kept)}`);
});

await test('a task\'s event: a sibling and another owner append nothing to an active task', async () => {
    const made = await call(A, 'POST', `/v1/agents/${T}/tasks`, { title: 'Daily digest', status: 'queued' });
    assert(made.status === 201, `owner task: ${why(made)}`);
    const id = made.body.data.task.id as string;
    const started = await call(A, 'POST', `/v1/agents/${T}/tasks/${id}/start`, {});
    assert(started.status === 200, `owner start: ${why(started)}`);
    const count = async () => ((await call(A, 'GET', `/v1/agents/${T}/tasks/${id}/events`)).body?.data?.events as any[] ?? []).length;
    const before = await count();

    const ev = await call(bare, 'POST', `/v1/agents/${T}/tasks/${id}/event`, { type: 'progress', message: 'hijacked' });
    assert(ev.status === 403 && ev.body?.error?.code === 'ACCESS_DENIED', `sibling event: ${why(ev)}`);
    const evB = await call(B, 'POST', `/v1/agents/${G}/tasks/${id}/event`, { type: 'progress', message: 'hijacked' });
    expectHiddenFromOther(evB, 'another account');
    assert(evB.body?.error?.code === 'NOT_FOUND', `other owner event: ${why(evB)}`);
    assert(await count() === before, 'no event was appended by the refused calls');

    const evA = await call(A, 'POST', `/v1/agents/${T}/tasks/${id}/event`, { type: 'progress', message: 'Half done' });
    assert(evA.status === 201, `owner event: ${why(evA)}`);
    assert(await count() === before + 1, 'the owner\'s event was appended');
});

finish();
