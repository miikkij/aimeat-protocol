/**
 * @file test/e2e-workflow-fanout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for join conditions and fan-out over a list (workflow pipelines plan 5.3, landing L4):
 *     - the save refuses a join on one predecessor and a fan-out over 100 branches; the blueprint shows the
 *       join and the fan-out, and preflight the most branches;
 *     - an any-join starts after the first predecessor produced and, with rest cancel, cancels the agent step
 *       still running (skipped, join-cancelled, and its task's later completion changes nothing);
 *     - a count-join starts when two of three produced; one that can no longer hold fails JOIN_UNREACHABLE;
 *     - an agent step fans out over a 3-item list: 3 tasks, each with its item and its own deliverable key,
 *       green when all three produced, and the run log has an event per branch;
 *     - an empty list skips the step and the step after it runs; 101 items with max 100 fail LIST_TOO_LONG
 *       and dispatch nothing;
 *     - an ai step fans out with the fake model, with a count join over its branches and rest cancel;
 *     - with rest continue, a branch that answers after the run is done ends with its own state, for an agent's task
 *       that succeeds, one that fails and a model call, and the run stays done;
 *     - a fan-out inside a for loop runs its branches in every round;
 *     - a workspace workflow's fan-out goes to the member's agent under one consent.
 *
 *   The ai steps' model is a fake OpenAI-compatible endpoint on 28813 (test/helpers/fake-ai-provider.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-fanout
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-fanout
 * @version-history
 *   v1.2.0 — 2026-12-25 — A branch that answers after the run is done.
 *   v1.1.0 — 2026-12-08 — The definitions carry maxCostUsd and, past 20 runs of an ai step, the confirmed price the
 *     node states, which the cost guards require of a fan-out of ai steps (landing L4b), and the fake model's answer
 *     differs per call, so a loop's round is never taken for no progress. No assertion changed.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L4).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, providerStatus, type FakeAiProvider, type RecordedRequest } from './helpers/fake-ai-provider.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const AI_PORT = 28813;
const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // the owner
let B: Who = { name: '', token: '' };   // a member of the workspace
let bot: McpAgent;                      // A's agent: does the agent steps
let botB: McpAgent;                     // B's agent: does the workspace workflow's step
let ai: FakeAiProvider;

const get = (who: Who | McpAgent, path: string) => json(BASE + path, { headers: bearer(who.token) });
const post = (who: Who | McpAgent, path: string, body: unknown = {}) => json(BASE + path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const put = (who: Who, path: string, body: unknown) => json(BASE + path, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 120): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}

const K = (s: string) => `fo${STAMP}.${s}`;
const promptOf = (r: RecordedRequest): string => JSON.stringify(r.json?.messages ?? '');
const aiStep = (id: string, key: string, after?: string[], extra: Record<string, unknown> = {}, prompt = `Write the ${id}.`) => ({
    id, ...(after ? { after } : {}), description: { en_US: id }, required_to_function: 'none', timeout_min: 5,
    action: { kind: 'ai', prompt, result_to_key: key }, ...extra,
});
const agentStep = (id: string, extra: Record<string, unknown> = {}) => ({
    id, agent: bot.name, offer: 'work', description: { en_US: id }, required_to_function: 'none', timeout_min: 30, ...extra,
});
const base = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Fan-out' }, description: { en_US: 'fan-out' }, trigger: { kind: 'manual' },
    // A fan-out of ai steps spends AI, so it carries a spending limit (cost guards, landing L4b: COST_CAP_REQUIRED).
    vars: [{ name: 'cast', type: 'string', description: { en_US: 'a JSON list' } }], on_step_fail: 'inspect', steps, maxCostUsd: 50, ...extra,
});
/** A run as the routes serve it, with a short toJSON so a failed wait prints its status and step states. */
const runOf = async (id: string, rid: string, who: Who = A, q = ''): Promise<any> => {
    const r = (await get(who, `/v1/workflows/${id}/runs/${rid}${q ? `?${q}` : ''}`)).body.data;
    if (r && typeof r === 'object') Object.defineProperty(r, 'toJSON', { enumerable: false, value: () => ({ status: r.status, reason: r.reason,
        steps: Object.fromEntries(Object.entries(r.steps ?? {}).map(([k, s]: [string, any]) => [k, { state: s.state, failure: s.failure, skipReason: s.skipReason, branches: (s.branches ?? []).map((b: any) => b.state).join(',') }])) }) });
    return r;
};
const logOf = async (id: string, rid: string, who: Who = A, q = ''): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}/log${q ? `?${q}` : ''}`)).body.data;
const memoryHas = async (key: string): Promise<boolean> => (await get(A, `/v1/memory/${encodeURIComponent(key)}`)).status === 200;
const ended = (r: any): boolean => !!r && r.status !== 'running' && r.status !== 'waiting-step';

async function startRun(id: string, vars?: Record<string, string>, q = '', who: Who = A): Promise<string> {
    const run = await post(who, `/v1/workflows/${id}/run${q ? `?${q}` : ''}`, { mode: 'full', target: 'live', ...(vars ? { vars } : {}) });
    assert(run.status === 200 && run.body.data.runId && !run.body.data.skipped, `run ${id}: ${run.status} ${short(run.body)}`);
    return run.body.data.runId;
}
async function save(id: string, def: unknown, q = ''): Promise<void> {
    let s = await put(A, `/v1/workflows/${id}${q ? `?${q}` : ''}`, def);
    // A paid step that may run more than 20 times needs the price the node states confirmed (landing L4b).
    if (s.status === 400 && s.body?.error?.code === 'COST_CONFIRMATION_REQUIRED') {
        s = await put(A, `/v1/workflows/${id}${q ? `?${q}` : ''}`, { ...(def as object), cost_confirmation: s.body.error.details.cost.confirmation });
    }
    assert(s.status === 200, `save ${id}: ${s.status} ${short(s.body)}`);
}
async function taskScope(agent: McpAgent, taskId: string): Promise<any[]> {
    const t = (await get(agent, `/v1/agents/${agent.name}/tasks/${taskId}`)).body.data;
    return (t?.task ?? t)?.scope ?? [];
}
const scopeValue = (scope: any[], name: string): string | undefined => scope.find((s: any) => s.name === name)?.value;

console.log('\n=== Workflow joins and fan-out over a list ===\n');

await test('setup: two owners, A\'s agent with an offer, and A\'s model on a fake endpoint', async () => {
    const a = await registerOwner(BASE, `foa${STAMP}`);
    const b = await registerOwner(BASE, `fob${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token };
    bot = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'workflow:read'], `fobot${STAMP}`);
    const offers = await put(A, `/v1/agents/${bot.name}/offers`, { offers: [{
        id: 'work', title: 'Work', ask: 'write the work',
        deliverable: { format: 'document', location: { key: K('work.{run}') } },
        required_to_function: { kind: 'deterministic', key: K('cfg'), op: 'exists' },
        success_signal: { kind: 'deterministic', key: K('work.{run}'), op: 'nonempty' },
    }] });
    assert(offers.status === 200, `offers ${offers.status}: ${short(offers.body)}`);
    ai = await startFakeAiProvider(AI_PORT);
    // A prompt that says FAIL-ME is refused by the provider; one that says HOLD-ME is held open until released.
    // Every other answer is new, so a loop's rounds make progress (the no-progress question, L4b).
    let line = 0;
    ai.setDefault('chat', req => promptOf(req).includes('FAIL-ME') ? providerStatus(400, '{"error":{"message":"refused by the stub"}}')
        : promptOf(req).includes('HOLD-ME') ? { kind: 'hold' } : chatJson(`A line of work ${++line}`, { model: 'stub/fanout-model' }));
    const settings = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: ai.baseUrl, model: 'stub/fanout-model', daily_budget_usd: 5 } });
    assert(settings.body?.ok === true, `A's AI settings: ${short(settings.body)}`);
});

await test('save: a join on one predecessor and a fan-out over 101 branches are refused; blueprint and preflight show them', async () => {
    const refused = async (def: unknown, says: RegExp): Promise<void> => {
        const r = await put(A, `/v1/workflows/fo-bad-${STAMP}`, def);
        expectRefusal(r, 400, 'WORKFLOW_INVALID');
        assert(says.test(JSON.stringify(r.body.error?.details?.errors ?? [])), `the reason: ${short(r.body.error?.details)}`);
    };
    await refused(base([aiStep('a', K('a.{run}')), aiStep('j', K('j.{run}'), ['a'], { join: { mode: 'any' } })]), /two or more steps it comes after/);
    await refused(base([aiStep('f', K('f.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 101 } })]), /from 1 to 100, not 101/);
    await refused(base([aiStep('f', K('f.{run}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 3 } })]), /each branch needs its own output/);
    const id = `fo-shape-${STAMP}`;
    await save(id, base([
        aiStep('a', K('a.{run}')), aiStep('f', K('f.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 7 } }),
        aiStep('j', K('j.{run}'), ['a', 'f'], { join: { mode: 'any', rest: 'cancel' } }),
    ]));
    const bp = (await get(A, `/v1/workflows/${id}/blueprint`)).body.data;
    assert(bp.nodes.find((n: any) => n.stepId === 'f')?.forEach?.max === 7 && bp.nodes.find((n: any) => n.stepId === 'j')?.join?.mode === 'any', `blueprint: ${short(bp.nodes)}`);
    const pre = (await get(A, `/v1/workflows/${id}/preflight`)).body.data;
    assert(pre.maxBranches === 7 && pre.steps.find((s: any) => s.id === 'f')?.maxBranches === 7, `preflight: ${short(pre)}`);
});

await test('an any-join starts after the first predecessor produced and, with rest cancel, cancels the agent step still running', async () => {
    const id = `fo-any-${STAMP}`;
    await save(id, base([
        aiStep('fast', K('fast.{run}')),
        agentStep('slow'),
        aiStep('j', K('j.{run}'), ['fast', 'slow'], { join: { mode: 'any', rest: 'cancel' } }),
    ]));
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done', `the run: ${short(end)}`);
    assert(end.steps.j.state === 'green' && end.steps.slow.state === 'skipped' && end.steps.slow.skipReason === 'join-cancelled', `the steps: ${short(end)}`);
    const taskId = end.steps.slow.taskIds?.[0];
    assert(typeof taskId === 'string', 'the slow step had dispatched its task');
    // The agent finishes later: its step was cancelled, so the run stays as it ended.
    await post(bot, '/v1/memory', { key: K(`work.${rid}`), value: 'late', visibility: 'private' });
    assert((await post(bot, `/v1/agents/${bot.name}/tasks/${taskId}/complete`, { message: 'done' })).status === 200, 'the late task completes');
    await sleep(500);
    const after = await runOf(id, rid);
    assert(after.status === 'done' && after.steps.slow.state === 'skipped', `after the late task: ${short(after)}`);
    const log = await logOf(id, rid);
    assert(log.chain.ok === true && log.events.some((e: any) => e.kind === 'step-skipped' && e.step_id === 'slow' && e.detail?.reason === 'join-cancelled'), `the log: ${short(log.events.map((e: any) => `${e.kind}:${e.step_id}`))}`);
});

await test('a count-join starts when two of three produced; one that can no longer hold fails JOIN_UNREACHABLE', async () => {
    const id = `fo-count-${STAMP}`;
    await save(id, base([
        aiStep('a', K('ca.{run}')), aiStep('b', K('cb.{run}')), aiStep('c', K('cc.{run}'), undefined, {}, 'FAIL-ME please'),
        aiStep('j', K('cj.{run}'), ['a', 'b', 'c'], { join: { mode: 'count', count: 2 } }),
    ]));
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.steps.j.state === 'green' && end.steps.c.state === 'output-red' && end.status === 'partial', `two of three: ${short(end)}`);
    assert(await memoryHas(K(`cj.${rid}`)), 'the join step wrote its result');
    const id2 = `fo-count2-${STAMP}`;
    await save(id2, base([
        aiStep('a', K('da.{run}')), aiStep('b', K('db.{run}'), undefined, {}, 'FAIL-ME please'), aiStep('c', K('dc.{run}'), undefined, {}, 'FAIL-ME too'),
        aiStep('j', K('dj.{run}'), ['a', 'b', 'c'], { join: { mode: 'count', count: 2 } }), aiStep('after', K('dafter.{run}'), ['j']),
    ]));
    const rid2 = await startRun(id2);
    const end2 = await until(() => runOf(id2, rid2), ended, 'the second run did not end');
    assert(end2.steps.j.state === 'input-red' && end2.steps.j.failure?.code === 'JOIN_UNREACHABLE' && end2.steps.after.state === 'skipped', `unreachable: ${short(end2)}`);
});

await test('an agent step fans out over a 3-item list: 3 tasks with their own item and key, green when all three produced', async () => {
    assert((await post(A, '/v1/memory', { key: K('cast'), value: { items: ['Ann', 'Bo', 'Cy'] }, visibility: 'private' })).body?.ok === true, 'the list record');
    const id = `fo-agent-${STAMP}`;
    await save(id, base([
        agentStep('chars', { for_each: { from_key: K('cast'), path: 'items', as: 'char', max: 10 },
            success_signal: { kind: 'deterministic', key: K('char.{run}.{char_index}'), op: 'nonempty' } }),
        aiStep('after', K('fa.{run}'), ['chars']),
    ]));
    const rid = await startRun(id);
    const r = await until(() => runOf(id, rid), x => x?.steps?.chars?.branches?.length === 3 && x.steps.chars.branches.every((b: any) => b.state === 'dispatched'), 'three branches were not dispatched');
    assert(r.steps.chars.taskIds?.length === 3, `three tasks: ${short(r.steps.chars.taskIds)}`);
    const seen: string[] = [];
    for (const b of r.steps.chars.branches) {
        const scope = await taskScope(bot, b.taskIds[0]);
        const key = scopeValue(scope, 'deliverable_key');
        assert(key === K(`char.${rid}.${b.index}`) && scopeValue(scope, 'var.char') === b.value && scopeValue(scope, 'var.char_index') === String(b.index)
            && scopeValue(scope, 'workflow-branch') === String(b.index), `branch ${b.index}'s task: ${short(scope)}`);
        seen.push(b.value);
        assert((await post(bot, '/v1/memory', { key: key!, value: `about ${b.value}`, visibility: 'private' })).status < 300, 'the agent writes its branch');
        assert((await post(bot, `/v1/agents/${bot.name}/tasks/${b.taskIds[0]}/complete`, { message: 'done' })).status === 200, `complete branch ${b.index}`);
        // The step waits until the last branch produced.
        const mid = await until(() => runOf(id, rid), x => x?.steps?.chars?.branches?.[b.index]?.state === 'green', `branch ${b.index} did not turn green`);
        assert(mid.steps.chars.state === (b.index < 2 ? 'dispatched' : 'green'), `after branch ${b.index}: ${short(mid)}`);
    }
    assert(seen.join(',') === 'Ann,Bo,Cy', `the items: ${seen.join(',')}`);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done' && end.steps.chars.state === 'green' && end.steps.after.state === 'green', `the run: ${short(end)}`);
    const log = await logOf(id, rid);
    const ev = (kind: string) => log.events.filter((e: any) => e.kind === kind && e.step_id === 'chars');
    assert(ev('step-dispatched').filter((e: any) => typeof e.detail?.branch === 'number').length === 3, `branch dispatches: ${short(ev('step-dispatched'))}`);
    const produced = ev('step-produced');
    assert(produced.filter((e: any) => typeof e.detail?.branch === 'number').length === 3 && produced.every((e: any) => typeof e.detail?.branch === 'number' ? !!e.output_hash : true), `branch produced: ${short(produced)}`);
    assert(typeof produced[produced.length - 1]?.detail?.branch !== 'number' && produced[produced.length - 1]?.detail?.produced === 3, `the step's own produced comes last: ${short(produced)}`);
    assert(log.chain.ok === true, 'the chain');
});

await test('refusals: A\'s agent without workflow:write cannot start a fan-out, and another owner reads none of A\'s branches', async () => {
    const id = `fo-agent-${STAMP}`;
    const noWrite = await post(bot, `/v1/workflows/${id}/run`, { mode: 'full', target: 'live', vars: { cast: '["x"]' } });
    expectRefusal(noWrite, 403, 'SCOPE_DENIED');
    const runs = (await get(A, `/v1/workflows/${id}/runs`)).body.data;
    const rid = (runs.runs ?? runs)[0]?.runId;
    assert(typeof rid === 'string', `A's run: ${short(runs)}`);
    expectRefusal(await get(B, `/v1/workflows/${id}/runs/${rid}`), 404, 'NOT_FOUND');
    expectRefusal(await get(B, `/v1/workflows/${id}/runs/${rid}/log`), 404, 'NOT_FOUND');
});

await test('an empty list skips the step and the step after it runs; 101 items with max 100 fail LIST_TOO_LONG and dispatch nothing', async () => {
    const id = `fo-list-${STAMP}`;
    await save(id, base([
        aiStep('f', K('l.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 100 } }, 'About {x}.'),
        aiStep('after', K('lafter.{run}'), ['f']),
    ]));
    const empty = await startRun(id, { cast: '[]' });
    const e = await until(() => runOf(id, empty), ended, 'the empty run did not end');
    assert(e.status === 'done' && e.steps.f.state === 'skipped' && e.steps.f.skipReason === 'empty-list' && e.steps.after.state === 'green', `empty: ${short(e)}`);
    const before = ai.requestsFor('chat').filter(r => promptOf(r).includes('About ')).length;
    const long = await startRun(id, { cast: JSON.stringify(Array.from({ length: 101 }, (_, i) => `i${i}`)) });
    const l = await until(() => runOf(id, long), ended, 'the long run did not end');
    assert(l.status === 'partial' && l.steps.f.state === 'input-red' && l.steps.f.failure?.code === 'LIST_TOO_LONG' && !l.steps.f.branches?.length && l.steps.after.state === 'skipped', `too long: ${short(l)}`);
    assert(ai.requestsFor('chat').filter(r => promptOf(r).includes('About ')).length === before, 'no model call was made');
    const full = await startRun(id, { cast: JSON.stringify(Array.from({ length: 100 }, (_, i) => `i${i}`)) });
    const f = await until(() => runOf(id, full), ended, 'the 100-item run did not end', 240);
    assert(f.status === 'done' && f.steps.f.branches.length === 100 && f.steps.f.branches.every((b: any) => b.state === 'green'), `100 items: ${short(f)}`);
    assert(await memoryHas(K(`l.${full}.0`)) && await memoryHas(K(`l.${full}.99`)), 'the first and last branch wrote their keys');
});

await test('an ai step fans out with the fake model: each branch\'s prompt has its item, and count 2 with rest cancel goes on without the held one', async () => {
    const id = `fo-ai-${STAMP}`;
    await save(id, base([
        aiStep('f', K('ai.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 5, join: { mode: 'count', count: 2, rest: 'cancel' } } }, 'Describe {x} in one line.'),
        aiStep('after', K('aiafter.{run}'), ['f']),
    ]));
    const rid = await startRun(id, { cast: JSON.stringify(['Ann', 'HOLD-ME', { name: 'Cy' }]) });
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done' && end.steps.f.state === 'green' && end.steps.after.state === 'green', `the run: ${short(end)}`);
    assert(end.steps.f.branches.map((b: any) => b.state).join(',') === 'green,skipped,green' && end.steps.f.branches[1].skipReason === 'join-cancelled', `branches: ${short(end.steps.f.branches)}`);
    const prompts = ai.requestsFor('chat').map(promptOf);
    assert(prompts.some(p => p.includes('Describe Ann')) && prompts.some(p => p.includes('Describe') && p.includes('Cy')) && prompts.some(p => p.includes('Describe HOLD-ME')), `the prompts: ${short(prompts.slice(-3))}`);
    assert(await memoryHas(K(`ai.${rid}.0`)) && await memoryHas(K(`ai.${rid}.2`)) && !(await memoryHas(K(`ai.${rid}.1`))), 'the keys of the produced branches');
    ai.releaseHeld();
    await sleep(500);
    const after = await runOf(id, rid);
    assert(after.status === 'done' && after.steps.f.branches[1].state === 'skipped' && !(await memoryHas(K(`ai.${rid}.1`))), `the held answer writes nothing: ${short(after)}`);
});

await test('with rest continue, an agent\'s branches that answer after the run is done end green or failed, and the run stays done', async () => {
    const id = `fo-late-${STAMP}`;
    await save(id, base([agentStep('f', { for_each: { from_var: 'cast', as: 'x', max: 5, join: { mode: 'any', rest: 'continue' } },
        success_signal: { kind: 'deterministic', key: K('late.{run}.{x_index}'), op: 'nonempty' } })]));
    const rid = await startRun(id, { cast: '["a","b","c"]' });
    const r = await until(() => runOf(id, rid), x => x?.steps?.f?.branches?.length === 3 && x.steps.f.branches.every((b: any) => b.taskIds?.length === 1), 'three branches were not dispatched');
    const taskOf = (i: number): string => `/v1/agents/${bot.name}/tasks/${r.steps.f.branches[i].taskIds[0]}`;
    const write = async (i: number): Promise<void> => assert((await post(bot, '/v1/memory', { key: K(`late.${rid}.${i}`), value: `text ${i}`, visibility: 'private' })).status < 300, `the agent writes branch ${i}`);
    await write(0);
    assert((await post(bot, `${taskOf(0)}/complete`, { message: 'done' })).status === 200, 'complete branch 0');
    const done = await until(() => runOf(id, rid), ended, 'the run did not end with its first branch');
    assert(done.status === 'done' && done.steps.f.branches.map((b: any) => b.state).join(',') === 'green,dispatched,dispatched', `at the end of the run: ${short(done)}`);
    await write(1);
    assert((await post(bot, `${taskOf(1)}/complete`, { message: 'done' })).status === 200, 'complete branch 1');
    const failed = await post(bot, `${taskOf(2)}/fail`, { message: 'could not' });
    assert(failed.status === 200, `fail branch 2: ${failed.status} ${short(failed.body)}`);
    const after = await until(() => runOf(id, rid), x => x.steps.f.branches.every((b: any) => b.state !== 'dispatched'), 'the late branches kept the state dispatched');
    assert(after.steps.f.branches.map((b: any) => b.state).join(',') === 'green,green,failed' && after.steps.f.branches[2].failure?.code === 'TASK_FAILED', `the late branches: ${short(after.steps.f.branches)}`);
    assert(after.status === 'done' && after.steps.f.state === 'green' && after.endedAt === done.endedAt, `the run stays as it ended: ${short(after)}`);
    const log = await logOf(id, rid);
    assert(log.chain.ok === true && log.events.some((e: any) => e.kind === 'step-produced' && e.detail?.branch === 1) && log.events.some((e: any) => e.kind === 'step-failed' && e.detail?.branch === 2),
        `the log: ${short(log.events.map((e: any) => `${e.kind}:${e.detail?.branch ?? ''}`))}`);
});

await test('with rest continue, a model call\'s branch that answers after the run is done writes its text and ends green', async () => {
    const id = `fo-late-ai-${STAMP}`;
    await save(id, base([aiStep('f', K('lateai.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 5, join: { mode: 'count', count: 2, rest: 'continue' } } }, 'Late {x}.')]));
    const rid = await startRun(id, { cast: '["a","HOLD-ME","c"]' });
    const done = await until(() => runOf(id, rid), ended, 'the run did not end with two of its branches');
    assert(done.status === 'done' && done.steps.f.branches[1].state === 'dispatched', `at the end of the run: ${short(done)}`);
    ai.releaseHeld();
    const after = await until(() => runOf(id, rid), x => x.steps.f.branches[1].state !== 'dispatched', 'the late branch kept the state dispatched');
    const wrote = await memoryHas(K(`lateai.${rid}.1`));
    assert(after.status === 'done' && after.steps.f.state === 'green' && after.steps.f.branches[1].state === 'green' && wrote, `the late answer (written: ${wrote}): ${short(after)}`);
});

await test('under a cost cap an ai fan-out starts its branches in stages and finishes them all', async () => {
    const id = `fo-cap-${STAMP}`;
    await save(id, base([
        aiStep('f', K('cap.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 10 } }, 'Capped {x}.'),
    ], { maxCostUsd: 1 }));
    const rid = await startRun(id, { cast: JSON.stringify(['a', 'b', 'c', 'd', 'e', 'f']) });
    const end = await until(() => runOf(id, rid), ended, 'the capped run did not end');
    assert(end.status === 'done' && end.steps.f.branches.every((b: any) => b.state === 'green'), `the capped run: ${short(end)}`);
    // With no history the first branch holds the step's whole share of the cap, so it starts alone.
    const log = await logOf(id, rid);
    const starts = log.events.filter((e: any) => e.kind === 'step-dispatched' && e.step_id === 'f' && typeof e.detail?.branch === 'number');
    const firstProduced = log.events.findIndex((e: any) => e.kind === 'step-produced' && e.step_id === 'f');
    assert(starts.length === 6 && log.events.indexOf(starts[1]) > firstProduced, `staged: ${short(log.events.map((e: any) => `${e.kind}:${e.detail?.branch ?? ''}`))}`);
});

await test('a fan-out inside a for loop runs its branches in every round', async () => {
    const id = `fo-loop-${STAMP}`;
    await save(id, base([
        aiStep('f', K('lp.{run}.{round_l}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 3 } }, 'Round {round_l}: {x}.'),
        aiStep('check', K('lpc.{run}.{round_l}'), ['f']),
    ], { loops: [{ id: 'l', kind: 'for', first: 'f', last: 'check', count: 2, max: 2 }] }));
    const rid = await startRun(id, { cast: '["a","b","c"]' });
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done', `the run: ${short(end)}`);
    for (const round of [1, 2]) for (const i of [0, 1, 2]) assert(await memoryHas(K(`lp.${rid}.${round}.${i}`)), `round ${round} branch ${i}`);
    const log = await logOf(id, rid);
    const branchDispatches = log.events.filter((e: any) => e.kind === 'step-dispatched' && e.step_id === 'f' && typeof e.detail?.branch === 'number');
    assert(branchDispatches.map((e: any) => `${e.round}:${e.detail.branch}`).join(',') === '1:0,1:1,1:2,2:0,2:1,2:2', `per round and branch: ${short(branchDispatches.map((e: any) => [e.round, e.detail.branch]))}`);
});

console.log('\n=== A workspace workflow\'s fan-out ===\n');

let orgId = '';
let ws = '';
const q = (): string => `organism=${orgId}&ws=${ws}`;
const key = (space: string, id: string): string => `organism.${orgId}.w.${ws}.${space}.${id}`;

await test('setup: an organism with a workspace, B a member with an agent', async () => {
    const org = await post(A, '/v1/organisms', { name: `fo-${STAMP}`, description: 'fan-out', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Haarat',
        manifest: { objectTypes: [{ name: 'tulos', schemaRef: 'schema:tulos@1', namespace: 'tulos', backing: 'memory', writeRole: 'member', mode: 'records' }] },
        schemas: { tulos: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    assert((await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name })).status === 201, 'add member');
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' })).status === 200, 'grant');
    botB = await makeAgent(BASE, B, ['memory:read', 'memory:write'], `fobotb${STAMP}`);
});

await test('a fan-out of a workspace workflow goes to the member\'s agent, one task per item, under one consent', async () => {
    const id = 'fo-team';
    await save(id, base([{ id: 'kirjoita', agent: botB.name, by: { owner: B.name }, description: { en_US: 'Write' }, required_to_function: 'none', timeout_min: 30,
        for_each: { from_var: 'cast', as: 'char', max: 5 },
        success_signal: { kind: 'deterministic', key: key('tulos', 'c-{run}-{char_index}'), op: 'nonempty' } }]), q());
    assert((await post(A, `/v1/workflows/${id}/publish?${q()}`)).status === 200, 'publish');
    assert((await post(B, `/v1/workflows/${id}/steps/kirjoita/consent?${q()}`, { decision: 'allow' })).status === 200, 'B allows the step once');
    const rid = await startRun(id, { cast: '["Ann","Bo"]' }, q());
    const r = await until(() => runOf(id, rid, A, q()), x => x?.steps?.kirjoita?.branches?.length === 2 && x.steps.kirjoita.branches.every((b: any) => b.state === 'dispatched'), 'the branches were not dispatched');
    for (const b of r.steps.kirjoita.branches) {
        const scope = await taskScope(botB, b.taskIds[0]);
        assert(scopeValue(scope, 'var.char') === b.value && scopeValue(scope, 'workflow-branch') === String(b.index) && scopeValue(scope, 'workspace') === ws, `B's agent's task: ${short(scope)}`);
        const rec = await post(B, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'tulos', records: [{ id: `c-${rid}-${b.index}`, value: { text: b.value } }] });
        assert(rec.status === 200, `the record ${rec.status}: ${short(rec.body)}`);
        assert((await post(botB, `/v1/agents/${botB.name}/tasks/${b.taskIds[0]}/complete`, { message: 'done' })).status === 200, `complete branch ${b.index}`);
    }
    const end = await until(() => runOf(id, rid, A, q()), ended, 'the run did not end');
    assert(end.status === 'done' && end.steps.kirjoita.state === 'green', `the run: ${short(end)}`);
    const log = await logOf(id, rid, B, q());
    assert(log.chain.ok && log.events.filter((e: any) => e.kind === 'step-produced' && typeof e.detail?.branch === 'number').length === 2, `B reads the branches in the log: ${short(log.events.map((e: any) => e.kind))}`);
});

await test('cleanup: A\'s model settings and the fake endpoint', async () => {
    const cleared = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} });
    assert(cleared.status < 300, `the settings were not cleared: ${cleared.status}`);
    ai.releaseHeld();
    await ai.close();
});

finish();
