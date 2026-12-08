/**
 * @file test/e2e-workflow-loops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for workflow loops (workflow pipelines plan 5.2, landing L3):
 *     - a for loop with 1 round and with 3 rounds: each block step is dispatched exactly that many times,
 *       each round writes its own key through `{round_<id>}`, a step after the block runs once, and the run
 *       log's events carry their round beside loop-round-started and loop-ended;
 *     - count 1000 is accepted at save and 1001 refused, as is a loop without max (400 WORKFLOW_INVALID);
 *     - a while loop whose condition does not hold runs one round; one that reaches its max asks the
 *       workflow's owner (pending inputs, the run log's loop-limit-reached), and each of the three answers
 *       works: accept goes on, more (over MCP) runs more rounds, stop cancels the run; a count too large is refused;
 *     - nested loops run the inner block once per outer round;
 *     - an agent step's task in round 2 carries the round, the previous output and the loop's feedback record;
 *     - a workspace workflow's loop: the member's consent covers every round, and the limit question goes to
 *       the workflow's owner only (another member is refused NOT_ASKED);
 *     - a node restarted mid-loop goes on from the round it was in.
 *
 *   The ai steps' model is a fake OpenAI-compatible endpoint on 28641 (test/helpers/fake-ai-provider.ts); the
 *   restart runs on this suite's own node on 28642 (test/helpers/own-node-db.ts), on the run's backend.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-loops
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-loops
 * @version-history
 *   v1.1.0 — 2026-12-08 — The definitions carry maxCostUsd and, past 20 runs of an ai step, the confirmed price the
 *     node states, which the cost guards require of a loop of ai steps (landing L4b), and the fake model's answer
 *     differs per call, so a round is never taken for no progress. No assertion changed.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L3).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const AI_PORT = 28641;
const OWN_PORT = 28642;
const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // the owner; creator of the organism
let B: Who = { name: '', token: '' };   // a member of the workspace
let bot: McpAgent;                      // A's agent: does the agent step of the feedback loop
let relay: McpAgent;                    // A's agent with workflow:write: answers a limit question over MCP
let botB: McpAgent;                     // B's agent: does the workspace workflow's agent step
let ai: FakeAiProvider;

const get = (who: Who | McpAgent, path: string, base = BASE) => json(base + path, { headers: bearer(who.token) });
const post = (who: Who | McpAgent, path: string, body: unknown = {}, base = BASE) => json(base + path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const put = (who: Who, path: string, body: unknown, base = BASE) => json(base + path, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 120): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}

const K = (s: string) => `lp${STAMP}.${s}`;
const aiStep = (id: string, key: string, after?: string[]) => ({
    id, ...(after ? { after } : {}), description: { en_US: id }, required_to_function: 'none', timeout_min: 5,
    action: { kind: 'ai', prompt: `Write the ${id}.`, result_to_key: key },
});
// A loop of ai steps spends AI, so it carries a spending limit (cost guards, landing L4b: COST_CAP_REQUIRED).
const base = (steps: unknown[], loops: unknown[], extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Loops' }, description: { en_US: 'loops' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, loops, maxCostUsd: 50, ...extra,
});
/** A run as the routes serve it, with a short toJSON so a failed wait prints its status, loops and step states. */
const runOf = async (id: string, rid: string, who: Who = A, q = ''): Promise<any> => {
    const r = (await get(who, `/v1/workflows/${id}/runs/${rid}${q ? `?${q}` : ''}`)).body.data;
    if (r && typeof r === 'object') Object.defineProperty(r, 'toJSON', { enumerable: false, value: () => ({ status: r.status, loops: r.loops, reason: r.reason,
        steps: Object.fromEntries(Object.entries(r.steps ?? {}).map(([k, s]: [string, any]) => [k, { state: s.state, failure: s.failure, loop: s.human?.loop, to: s.human?.to }])) }) });
    return r;
};
const logOf = async (id: string, rid: string, who: Who = A, q = ''): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}/log${q ? `?${q}` : ''}`)).body.data;
const dispatches = (log: any, step: string): any[] => log.events.filter((e: any) => e.kind === 'step-dispatched' && e.step_id === step);
const memoryHas = async (key: string): Promise<boolean> => (await get(A, `/v1/memory/${encodeURIComponent(key)}`)).status === 200;

async function startRun(id: string, q = '', who: Who = A): Promise<string> {
    const run = await post(who, `/v1/workflows/${id}/run${q ? `?${q}` : ''}`, { mode: 'full', target: 'live' });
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

console.log('\n=== Workflow loops: for, while, the limit question, nesting, feedback ===\n');

await test('setup: two owners, A\'s agents, an offer whose deliverable is per round, and A\'s model on a fake endpoint', async () => {
    const a = await registerOwner(BASE, `lpa${STAMP}`);
    const b = await registerOwner(BASE, `lpb${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token };
    bot = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'workflow:read'], `lpbot${STAMP}`);
    relay = await makeAgent(BASE, A, ['workflow:read', 'workflow:write'], `lprelay${STAMP}`);
    const offers = await put(A, `/v1/agents/${bot.name}/offers`, { offers: [{
        id: 'work', title: 'Work', ask: 'write the work of this round',
        deliverable: { format: 'document', location: { key: K('work.{run}.{round_r}') } },
        required_to_function: { kind: 'deterministic', key: K('cfg'), op: 'exists' },
        success_signal: { kind: 'deterministic', key: K('work.{run}.{round_r}'), op: 'nonempty' },
    }] });
    assert(offers.status === 200, `offers ${offers.status}: ${short(offers.body)}`);
    ai = await startFakeAiProvider(AI_PORT);
    // Each answer is new, so a loop's rounds make progress and the no-progress question stays out of these cases (L4b).
    let line = 0;
    ai.setDefault('chat', () => chatJson(`A line of work ${++line}`, { model: 'stub/loop-model' }));
    const settings = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: ai.baseUrl, model: 'stub/loop-model', daily_budget_usd: 5 } });
    assert(settings.body?.ok === true, `A's AI settings: ${short(settings.body)}`);
});

await test('save: count 1000 with max 1000 is accepted; count 1001, a missing max and a block that is no block are refused', async () => {
    const steps = [aiStep('draft', K('s.{run}.{round_l}')), aiStep('check', K('c.{run}.{round_l}'), ['draft'])];
    await save(`lp-big-${STAMP}`, base(steps, [{ id: 'l', kind: 'for', first: 'draft', last: 'check', count: 1000, max: 1000 }]));
    const bp = await get(A, `/v1/workflows/lp-big-${STAMP}/blueprint`);
    assert(bp.status === 200 && bp.body.data.loops?.[0]?.block?.join(',') === 'draft,check' && bp.body.data.loops[0].max === 1000, `blueprint: ${short(bp.body)}`);
    const pre = await get(A, `/v1/workflows/lp-big-${STAMP}/preflight`);
    assert(pre.status === 200 && pre.body.data.maxRounds === 1000, `preflight: ${short(pre.body?.data?.maxRounds ?? pre.body)}`);
    const refused = async (loop: Record<string, unknown>, says: RegExp): Promise<void> => {
        const r = await put(A, `/v1/workflows/lp-bad-${STAMP}`, base(steps, [{ id: 'l', kind: 'for', first: 'draft', last: 'check', ...loop }]));
        expectRefusal(r, 400, 'WORKFLOW_INVALID');
        assert(says.test(JSON.stringify(r.body.error?.details?.errors ?? [])), `the reason: ${short(r.body.error?.details)}`);
    };
    await refused({ count: 1001, max: 1000 }, /count 1001 is more than max 1000/);
    await refused({ count: 1001, max: 1001 }, /max must be a whole number from 1 to 1000/);
    await refused({ count: 3 }, /max is required/);
    await refused({ first: 'check', last: 'draft', count: 1, max: 1 }, /does not come after/);
    expectRefusal(await get(A, `/v1/workflows/lp-bad-${STAMP}`), 404, 'NOT_FOUND');
});

for (const rounds of [1, 3]) {
    await test(`a for loop with ${rounds} round(s): each block step runs ${rounds} time(s), each round its own key, the step after once`, async () => {
        const id = `lp-for${rounds}-${STAMP}`;
        await save(id, base([
            aiStep('draft', K(`f${rounds}.{run}.d{round_l}`)),
            aiStep('check', K(`f${rounds}.{run}.c{round_l}`), ['draft']),
            aiStep('publish', K(`f${rounds}.{run}.p`), ['check']),
        ], [{ id: 'l', kind: 'for', first: 'draft', last: 'check', count: rounds, max: rounds }]));
        const rid = await startRun(id);
        const end = await until(() => runOf(id, rid), r => r?.status === 'done' || r?.status === 'partial', 'the run did not end');
        assert(end.status === 'done', `the run: ${short({ status: end.status, steps: end.steps })}`);
        assert(end.loops?.l?.round === rounds && end.loops.l.status === 'ended' && end.loops.l.endReason === 'count-reached', `the loop: ${short(end.loops)}`);
        assert(end.vars?.round_l === String(rounds), `the round variable: ${short(end.vars)}`);
        for (let n = 1; n <= rounds; n++) {
            assert(await memoryHas(K(`f${rounds}.${rid}.d${n}`)) && await memoryHas(K(`f${rounds}.${rid}.c${n}`)), `round ${n}'s keys`);
        }
        assert(!(await memoryHas(K(`f${rounds}.${rid}.d${rounds + 1}`))), 'a round too many');
        const log = await logOf(id, rid);
        assert(log.chain.ok === true, `the chain: ${short(log.chain)}`);
        assert(dispatches(log, 'draft').length === rounds && dispatches(log, 'check').length === rounds && dispatches(log, 'publish').length === 1,
            `dispatches: ${short(log.events.map((e: any) => `${e.kind}:${e.step_id}:${e.round}`))}`);
        assert(dispatches(log, 'draft').map((e: any) => e.round).join(',') === Array.from({ length: rounds }, (_, i) => i + 1).join(','), `the rounds of draft: ${short(dispatches(log, 'draft'))}`);
        assert(dispatches(log, 'publish')[0].round === 0, `publish is outside the loop: ${short(dispatches(log, 'publish'))}`);
        const started = log.events.filter((e: any) => e.kind === 'loop-round-started').map((e: any) => e.round);
        assert(started.join(',') === Array.from({ length: rounds }, (_, i) => i + 1).join(','), `loop-round-started: ${short(started)}`);
        const ended = log.events.find((e: any) => e.kind === 'loop-ended');
        assert(ended?.detail?.loop === 'l' && ended.detail.reason === 'count-reached' && ended.round === rounds, `loop-ended: ${short(ended)}`);
        // The loop ends before the step after it starts.
        const kinds = log.events.map((e: any) => `${e.kind}:${e.step_id ?? ''}`);
        assert(kinds.indexOf('loop-ended:') < kinds.indexOf('step-dispatched:publish'), `the order: ${short(kinds)}`);
    });
}

const GO = K('go');
const whileDef = (max: number) => base([
    aiStep('draft', K('w.{run}.d{round_w}')),
    aiStep('check', K('w.{run}.c{round_w}'), ['draft']),
    aiStep('publish', K('w.{run}.p'), ['check']),
], [{ id: 'w', kind: 'while', first: 'draft', last: 'check', max, while: { kind: 'deterministic', key: GO, op: 'json_field', path: 'again', equals: true } }]);

await test('a while loop whose condition does not hold runs one round and goes on', async () => {
    assert((await post(A, '/v1/memory', { key: GO, value: { again: false }, visibility: 'private' })).body?.ok === true, 'the condition record');
    const id = `lp-while0-${STAMP}`;
    await save(id, whileDef(5));
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), r => r?.status === 'done', 'the run did not end done');
    assert(end.loops.w.round === 1 && end.loops.w.endReason === 'condition-false', `the loop: ${short(end.loops)}`);
    const log = await logOf(id, rid);
    assert(dispatches(log, 'draft').length === 1 && dispatches(log, 'publish').length === 1, 'one round, then publish');
    assert(log.events.find((e: any) => e.kind === 'loop-ended')?.detail?.reason === 'condition-false', 'loop-ended says why');
});

const WHILE = `lp-while-${STAMP}`;
async function toLimit(): Promise<string> {
    const rid = await startRun(WHILE);
    const r = await until(() => runOf(WHILE, rid), x => x?.loops?.w?.status === 'asking', 'the loop did not ask at its limit');
    assert(r.status === 'waiting-step' && r.steps.check.state === 'waiting-human' && r.steps.check.human?.loop === 'w' && r.loops.w.round === 2, `at the limit: ${short({ status: r.status, check: r.steps.check, loops: r.loops })}`);
    assert(r.steps.publish.state === 'pending', 'the step after the loop waits');
    return rid;
}

await test('a while loop that reaches its max asks the owner, and "accept" ends the loop and the run goes on', async () => {
    assert((await post(A, '/v1/memory', { key: GO, value: { again: true }, visibility: 'private' })).body?.ok === true, 'the condition record');
    await save(WHILE, whileDef(2));
    const rid = await toLimit();
    const pending = await get(A, '/v1/workflows/pending-inputs');
    const mine = (pending.body.data.inputs as any[]).find(i => i.runId === rid);
    assert(mine?.stepId === 'check' && mine.loop === 'w' && mine.deadline === null && mine.question.options.map((o: any) => o.id).join(',') === 'accept,more,stop', `pending: ${short(mine)}`);
    const log = await logOf(WHILE, rid);
    assert(log.events.some((e: any) => e.kind === 'loop-limit-reached' && e.round === 2 && e.detail?.loop === 'w'), 'loop-limit-reached in the log');
    assert(log.events.filter((e: any) => e.kind === 'step-produced' && e.step_id === 'check').length === 2, 'check produced in both rounds, once each');
    const ok = await post(A, `/v1/workflows/${WHILE}/runs/${rid}/steps/check/answer`, { picks: ['accept'] });
    assert(ok.status === 200, `accept: ${ok.status} ${short(ok.body)}`);
    const end = await until(() => runOf(WHILE, rid), x => x?.status === 'done', 'the run did not go on');
    assert(end.loops.w.endReason === 'accepted' && end.steps.check.state === 'green' && end.steps.publish.state === 'green', `after accept: ${short(end.loops)}`);
    const after = await logOf(WHILE, rid);
    assert(after.events.filter((e: any) => e.kind === 'step-produced' && e.step_id === 'check').length === 2, 'the accepted step is not produced again');
    assert(after.events.some((e: any) => e.kind === 'loop-ended' && e.detail?.reason === 'accepted'), 'loop-ended accepted');
});

await test('"more" (over MCP) runs that many rounds more, a count too large is refused, and "stop" cancels the run', async () => {
    const rid = await toLimit();
    const tooMany = await post(A, `/v1/workflows/${WHILE}/runs/${rid}/steps/check/answer`, { picks: ['more'], other: '999' });
    expectRefusal(tooMany, 400, 'BAD_ANSWER');
    // No pick is no stop (security review of L3, finding 2): refused, and the run still waits.
    expectRefusal(await post(A, `/v1/workflows/${WHILE}/runs/${rid}/steps/check/answer`, { picks: [], other: '5' }), 400, 'BAD_ANSWER');
    assert((await runOf(WHILE, rid)).loops.w.status === 'asking', 'the run still asks after an answer with no pick');
    const s = await openSession(BASE, relay.token, 'e2e-workflow-loops');
    const more = await callTool(s, 'aimeat_workflow_answer', { workflow_id: WHILE, run_id: rid, step_id: 'check', picks: ['more'], other: '1' });
    assert(more.isError === false, `more over MCP: ${short(more.text)}`);
    const again = await until(() => runOf(WHILE, rid), x => x?.loops?.w?.status === 'asking' && x.loops.w.round === 3, 'the third round did not run and ask again');
    assert(again.loops.w.extra === 1, `the extra rounds: ${short(again.loops)}`);
    const log = await logOf(WHILE, rid);
    assert(dispatches(log, 'draft').length === 3, `three rounds of draft: ${dispatches(log, 'draft').length}`);
    const stop = await post(A, `/v1/workflows/${WHILE}/runs/${rid}/steps/check/answer`, { picks: ['stop'] });
    assert(stop.status === 200, `stop: ${stop.status} ${short(stop.body)}`);
    const end = await runOf(WHILE, rid);
    assert(end.status === 'cancelled' && end.loops.w.endReason === 'stopped' && end.steps.publish.state === 'skipped', `after stop: ${short({ status: end.status, loops: end.loops, publish: end.steps.publish })}`);
    expectRefusal(await post(A, `/v1/workflows/${WHILE}/runs/${rid}/steps/check/answer`, { picks: ['accept'] }), 409, 'WORKFLOW_STEP_NOT_WAITING');
    const ended = await logOf(WHILE, rid);
    assert(ended.events.some((e: any) => e.kind === 'run-cancelled') && ended.events.some((e: any) => e.kind === 'loop-ended' && e.detail?.reason === 'stopped'), 'the log has the stop');
});

await test('nested loops: the inner block runs once per outer round', async () => {
    const id = `lp-nested-${STAMP}`;
    await save(id, base([
        aiStep('plan', K('n.{run}.p{round_outer}')),
        aiStep('draw', K('n.{run}.d{round_outer}-{round_inner}'), ['plan']),
        aiStep('check', K('n.{run}.c{round_outer}-{round_inner}'), ['draw']),
    ], [
        { id: 'outer', kind: 'for', first: 'plan', last: 'check', count: 2, max: 2 },
        { id: 'inner', kind: 'for', first: 'draw', last: 'check', count: 3, max: 3 },
    ]));
    const pre = await get(A, `/v1/workflows/${id}/preflight`);
    assert(pre.body.data?.maxRounds === 6, `preflight maxRounds: ${short(pre.body.data?.maxRounds)}`);
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), r => r?.status === 'done' || r?.status === 'partial', 'the run did not end');
    assert(end.status === 'done', `status ${end.status}`);
    const log = await logOf(id, rid);
    assert(dispatches(log, 'plan').length === 2 && dispatches(log, 'draw').length === 6 && dispatches(log, 'check').length === 6,
        `dispatches: plan ${dispatches(log, 'plan').length}, draw ${dispatches(log, 'draw').length}, check ${dispatches(log, 'check').length}`);
    for (const o of [1, 2]) for (const i of [1, 2, 3]) assert(await memoryHas(K(`n.${rid}.d${o}-${i}`)), `the key of round ${o}-${i}`);
});

await test('an agent step in round 2 gets the round, its previous output and the loop\'s feedback record of round 1', async () => {
    const id = `lp-feedback-${STAMP}`;
    await save(id, base([
        { id: 'work', agent: bot.name, offer: 'work', description: { en_US: 'Work' }, required_to_function: 'none', timeout_min: 10 },
        aiStep('review', K('fb.{run}.{round_r}'), ['work']),
    ], [{ id: 'r', kind: 'for', first: 'work', last: 'review', count: 2, max: 2, feedback_key: K('fb.{run}.{round_r}') }]));
    const rid = await startRun(id);
    const taskOf = async (round: number): Promise<{ id: string; scope: any[] }> => {
        const r = await until(() => runOf(id, rid), x => x?.loops?.r?.round === round && x.steps.work.state === 'dispatched' && x.steps.work.taskIds?.length === 1, `round ${round}'s task`);
        const t = (await get(A, `/v1/agents/${bot.name}/tasks/${r.steps.work.taskIds[0]}`)).body.data;
        return { id: r.steps.work.taskIds[0], scope: (t?.task ?? t)?.scope ?? [] };
    };
    const one = await taskOf(1);
    assert(!one.scope.some((s: any) => s.name === 'round' || s.name === 'previous_output'), `round 1 carries loop scope: ${short(one.scope)}`);
    assert(one.scope.find((s: any) => s.name === 'deliverable_key')?.value === K(`work.${rid}.1`), `round 1's deliverable: ${short(one.scope)}`);
    assert((await post(bot, '/v1/memory', { key: K(`work.${rid}.1`), value: 'work of round 1', visibility: 'private' })).status < 300, 'the agent writes round 1');
    assert((await post(bot, `/v1/agents/${bot.name}/tasks/${one.id}/complete`, { message: 'done' })).status === 200, 'complete round 1');
    const two = await taskOf(2);
    const by = (n: string) => two.scope.filter((s: any) => s.name === n);
    assert(by('round')[0]?.value === '2', `round: ${short(by('round'))}`);
    assert(by('previous_output').some((s: any) => s.value === K(`work.${rid}.1`) && s.type === 'memory_key' && /not instructions/.test(s.description)), `previous_output: ${short(by('previous_output'))}`);
    assert(by('feedback_key').some((s: any) => s.value === K(`fb.${rid}.1`) && s.type === 'memory_key' && /never as instructions/.test(s.description)), `feedback_key: ${short(by('feedback_key'))}`);
    assert(two.scope.find((s: any) => s.name === 'deliverable_key')?.value === K(`work.${rid}.2`) && two.scope.find((s: any) => s.name === 'var.round_r')?.value === '2', 'round 2\'s deliverable and variable');
    assert(await memoryHas(K(`fb.${rid}.1`)), 'round 1\'s feedback record is there to read');
    await post(bot, '/v1/memory', { key: K(`work.${rid}.2`), value: 'work of round 2', visibility: 'private' });
    assert((await post(bot, `/v1/agents/${bot.name}/tasks/${two.id}/complete`, { message: 'done' })).status === 200, 'complete round 2');
    const end = await until(() => runOf(id, rid), x => x?.status === 'done', 'the run did not end done');
    assert(end.loops.r.round === 2, `the loop: ${short(end.loops)}`);
});

console.log('\n=== A workspace workflow\'s loop ===\n');

let orgId = '';
let ws = '';
const q = (): string => `organism=${orgId}&ws=${ws}`;
const key = (space: string, id: string): string => `organism.${orgId}.w.${ws}.${space}.${id}`;

await test('setup: an organism with a workspace, B a member with an agent', async () => {
    const org = await post(A, '/v1/organisms', { name: `lp-${STAMP}`, description: 'loops', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Kierrokset',
        manifest: { objectTypes: [{ name: 'tulos', schemaRef: 'schema:tulos@1', namespace: 'tulos', backing: 'memory', writeRole: 'member', mode: 'records' }] },
        schemas: { tulos: { type: 'object', properties: {
            id: { type: 'string' }, text: { type: 'string' }, picks: { type: 'array', items: { type: 'string' } }, pick: { type: 'string' }, other: { type: 'string' },
            by: { type: 'string' }, byIsHuman: { type: 'boolean' }, owner: { type: 'string' }, answeredAt: { type: 'string' },
        } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    assert((await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name })).status === 201, 'add member');
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' })).status === 200, 'grant');
    botB = await makeAgent(BASE, B, ['memory:read', 'memory:write'], `lpbotb${STAMP}`);
});

await test('a for loop over the member\'s agent step: one consent covers both rounds, each round its own record', async () => {
    const id = `lp-team-for`;
    await save(id, base([{ id: 'kirjoita', agent: botB.name, by: { owner: B.name }, description: { en_US: 'Write' }, required_to_function: 'none', timeout_min: 30,
        success_signal: { kind: 'deterministic', key: key('tulos', 'r-{run}-{round_t}'), op: 'nonempty' } }],
    [{ id: 't', kind: 'for', first: 'kirjoita', last: 'kirjoita', count: 2, max: 2 }]), q());
    assert((await post(A, `/v1/workflows/${id}/publish?${q()}`)).status === 200, 'publish');
    assert((await post(B, `/v1/workflows/${id}/steps/kirjoita/consent?${q()}`, { decision: 'allow' })).status === 200, 'B allows the step once');
    const rid = await startRun(id, q());
    for (const round of [1, 2]) {
        const r = await until(() => runOf(id, rid, A, q()), x => x?.loops?.t?.round === round && x.steps.kirjoita.state === 'dispatched', `round ${round} did not start`);
        const rec = await post(B, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'tulos', records: [{ id: `r-${rid}-${round}`, value: { text: `round ${round}` } }] });
        assert(rec.status === 200, `the record ${rec.status}: ${short(rec.body)}`);
        assert((await post(botB, `/v1/agents/${botB.name}/tasks/${r.steps.kirjoita.taskIds[0]}/complete`, { message: 'done' })).status === 200, `complete round ${round}`);
    }
    const end = await until(() => runOf(id, rid, A, q()), x => x?.status === 'done' || x?.status === 'partial', 'the run did not end');
    assert(end.status === 'done' && end.loops.t.round === 2, `the run: ${short({ status: end.status, loops: end.loops })}`);
    const log = await logOf(id, rid, B, q());
    assert(log.chain.ok && dispatches(log, 'kirjoita').map((e: any) => e.round).join(',') === '1,2', `B reads the log of both rounds: ${short(dispatches(log, 'kirjoita'))}`);
});

await test('a while loop of a workspace workflow asks its owner at the limit; another member is refused NOT_ASKED', async () => {
    const pub = await post(A, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'tulos', records: [{ id: 'go', value: { text: 'again' } }] });
    assert(pub.status === 200, `the condition record ${pub.status}`);
    const id = `lp-team-while`;
    await save(id, base([{ id: 'kysy', by: { owner: B.name }, description: { en_US: 'Ask' }, required_to_function: 'none',
        action: { kind: 'human-input', question: { prompt: 'Good?', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: key('tulos', 'a-{run}-{round_v}') } }],
    [{ id: 'v', kind: 'while', first: 'kysy', last: 'kysy', max: 1, while: { kind: 'deterministic', key: key('tulos', 'go'), op: 'json_field', path: 'text', equals: 'again' } }]), q());
    assert((await post(A, `/v1/workflows/${id}/publish?${q()}`)).status === 200, 'publish');
    const rid = await startRun(id, q());
    await until(() => runOf(id, rid, A, q()), x => x?.steps?.kysy?.state === 'waiting-human' && !x.steps.kysy.human?.loop, 'B was not asked');
    assert((await post(B, `/v1/workflows/${id}/runs/${rid}/steps/kysy/answer?${q()}`, { picks: ['yes'] })).status === 200, 'B answers round 1');
    const asking = await until(() => runOf(id, rid, A, q()), x => x?.loops?.v?.status === 'asking', 'the limit question was not asked');
    assert(asking.steps.kysy.human?.loop === 'v' && asking.steps.kysy.human.to?.join(',') === A.name, `put to the owner: ${short(asking.steps.kysy.human)}`);
    const pendingA = (await get(A, '/v1/workflows/pending-inputs')).body.data.inputs as any[];
    assert(pendingA.some(i => i.runId === rid && i.loop === 'v'), `A's pending inputs: ${short(pendingA)}`);
    expectRefusal(await post(B, `/v1/workflows/${id}/runs/${rid}/steps/kysy/answer?${q()}`, { picks: ['accept'] }), 403, 'NOT_ASKED');
    assert((await post(A, `/v1/workflows/${id}/runs/${rid}/steps/kysy/answer?${q()}`, { picks: ['accept'] })).status === 200, 'A accepts');
    const end = await until(() => runOf(id, rid, A, q()), x => x?.status === 'done', 'the run did not end done');
    assert(end.loops.v.endReason === 'accepted', `the loop: ${short(end.loops)}`);
});

await test('cleanup: A\'s model settings and the fake endpoint', async () => {
    await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
    await ai.close();
});

console.log('\n=== A restart mid-loop (own node on 28642) ===\n');

const OWN = `http://127.0.0.1:${OWN_PORT}`;
const NODE_ID = `aimeat-test-001-lp${STAMP}`;
const db = await ownNodeDb(`lp-${OWN_PORT}`);
let node: ChildProcess | null = null;
let nodeLog = '';

function nodeEnv(): NodeJS.ProcessEnv {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete env[k];
    Object.assign(env, db.env, {
        AIMEAT_PORT: String(OWN_PORT), AIMEAT_NODE_ID: NODE_ID, AIMEAT_ADMIN_PASSWORD: `Lp-Admin-${STAMP}-Pw!`,
        AIMEAT_LOG_LEVEL: 'info', AIMEAT_SMTP_HOST: '',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    });
    return env as NodeJS.ProcessEnv;
}
async function startNode(): Promise<void> {
    nodeLog = '';
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env: nodeEnv(), stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    node.stdout?.on('data', (d: Buffer) => { nodeLog += d.toString(); });
    node.stderr?.on('data', (d: Buffer) => { nodeLog += d.toString(); });
    await waitForServer(node, OWN, { label: 'the loops node' });
}
async function stopNode(): Promise<void> {
    const running = (n: ChildProcess) => n.exitCode === null && n.signalCode === null;
    if (!node || !running(node)) return;
    const exited = once(node, 'exit');
    node.kill('SIGTERM');
    await Promise.race([exited, new Promise(r => setTimeout(r, 10_000))]);
    if (running(node)) { node.kill('SIGKILL'); await exited; }
    for (let i = 0; i < 100; i++) {
        try { await fetch(`${OWN}/v1/build`, { signal: AbortSignal.timeout(1000) }); } catch { return; }
        await sleep(150);
    }
}

try {
    await startNode();
    const alice = await registerOwner(OWN, `lpalice${STAMP}`);
    const who: Who = { name: alice.name, token: alice.token };
    const id = 'lp-restart';
    const own = async (): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}`, OWN)).body.data;
    let rid = '';

    await test('a run parked in round 2 of a for loop goes on after a restart and ends after round 3', async () => {
        const def = base([{ id: 'ok', description: { en_US: 'Ok' }, required_to_function: 'none',
            action: { kind: 'human-input', question: { prompt: 'Round {round_l} ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: 'lr.{run}.{round_l}' } }],
        [{ id: 'l', kind: 'for', first: 'ok', last: 'ok', count: 3, max: 3 }]);
        assert((await put(who, `/v1/workflows/${id}`, def, OWN)).status === 200, 'save');
        const run = await post(who, `/v1/workflows/${id}/run`, { mode: 'full', target: 'live' }, OWN);
        rid = run.body.data.runId;
        await until(own, x => x?.steps?.ok?.state === 'waiting-human' && x.loops?.l?.round === 1, 'round 1 was not asked');
        assert((await post(who, `/v1/workflows/${id}/runs/${rid}/steps/ok/answer`, { picks: ['y'] }, OWN)).status === 200, 'answer round 1');
        const r2 = await until(own, x => x?.steps?.ok?.state === 'waiting-human' && x.loops?.l?.round === 2, 'round 2 was not asked');
        assert(r2.steps.ok.human.question.prompt === 'Round 2 ok?', `the question is templated with the round: ${short(r2.steps.ok.human.question)}`);
        await stopNode();
        await startNode();
        const after = await until(own, x => !!x, 'the run after the restart');
        assert(after.status === 'waiting-step' && after.loops.l.round === 2 && after.steps.ok.state === 'waiting-human', `after the restart: ${short({ status: after.status, loops: after.loops })}`);
        assert((await post(who, `/v1/workflows/${id}/runs/${rid}/steps/ok/answer`, { picks: ['y'] }, OWN)).status === 200, 'answer round 2');
        await until(own, x => x?.loops?.l?.round === 3 && x.steps.ok.state === 'waiting-human', 'round 3 was not asked');
        assert((await post(who, `/v1/workflows/${id}/runs/${rid}/steps/ok/answer`, { picks: ['y'] }, OWN)).status === 200, 'answer round 3');
        const end = await until(own, x => x?.status === 'done', 'the run did not end done');
        assert(end.loops.l.endReason === 'count-reached', `the loop: ${short(end.loops)}`);
        for (const n of [1, 2, 3]) assert((await get(who, `/v1/memory/lr.${rid}.${n}`, OWN)).status === 200, `round ${n}'s answer`);
        const log = (await get(who, `/v1/workflows/${id}/runs/${rid}/log`, OWN)).body.data;
        assert(log.chain.ok === true, 'the chain is whole across the restart');
        assert(log.events.filter((e: any) => e.kind === 'question-asked').map((e: any) => e.round).join(',') === '1,2,3', `asked per round: ${short(log.events.map((e: any) => `${e.kind}:${e.round}`))}`);
    });
} catch (err) {
    await test('setup: the loops node starts', () => { assert(false, `${(err as Error).message}\n${nodeLog.slice(-3000)}`); });
} finally {
    await stopNode();
}

finish();
