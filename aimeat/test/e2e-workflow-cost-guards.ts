/**
 * @file test/e2e-workflow-cost-guards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the cost guards on a workflow's paid loops and fan-outs (workflow pipelines plan,
 *   landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja haarojen kulusuojat"):
 *     - a paid while loop and a paid fan-out without maxCostUsd are refused COST_CAP_REQUIRED (REST and
 *       MCP), naming the paid steps and saying when there is no estimate;
 *     - with a cap and a max of 30 rounds the save is refused COST_CONFIRMATION_REQUIRED until the
 *       definition carries the confirmation the refusal states; with a priced model the confirmation is the
 *       worst case in dollars (basis model-price); the save answer and the preflight carry `cost`;
 *     - a confirmation holds while the structure stays (a re-save after runs moved the price needs nothing); a
 *       structural change (more rounds, another model) asks again;
 *     - by default a run stops at its cap within the cap, told once at 80 % and once at the stop, logged; by
 *       default a loop with no progress ends and the run goes on after it, the holder told once;
 *     - with on_cost_limit ask: at the cap the run pauses with a question, a bad raise is refused BAD_ANSWER, a
 *       raise lets the run go on, and at the cap again a stop cancels it; an agent with workflow:write raises
 *       over MCP; the run log says cost-warning, cost-cap-reached and cost-cap-raised;
 *     - with on_no_progress ask: a while loop whose ai step produces the same output twice pauses; continue runs
 *       another round, stop cancels the run; the log says no-progress; a for loop pauses the same way;
 *     - a paid loop with no cap stored before the guards does not start: by hand COST_CAP_REQUIRED (REST
 *       and MCP), from its trigger one refused run with the reason and one notice, and no model call;
 *     - an agent loop's save answer and preflight show the most tasks a run may give, and a reported
 *       cost_usd (REST and MCP; a bad one refused) is kept on the run and in the log as reported;
 *     - a workflow without a loop or fan-out saves without a cap, shows no cost and runs as before.
 *
 *   The ai steps' model is a fake OpenAI-compatible endpoint on this suite's own port 28915
 *   (test/helpers/fake-ai-provider.ts); each call reports a cost of one cent.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-cost-guards
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-cost-guards
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L4b).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider, type RecordedRequest } from './helpers/fake-ai-provider.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { plantMemoryRecord } from './helpers/plant-memory.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const AI_PORT = 28915;
const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };
let bot: McpAgent;      // A's agent: does the agent loop's step
let relay: McpAgent;    // A's agent with workflow:write: saves over MCP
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

const K = (s: string) => `cg${STAMP}.${s}`;
const GO = K('go');
const CENT = { prompt_tokens: 7, completion_tokens: 11, total_tokens: 18, cost: 0.01 };
const aiStep = (id: string, key: string, after?: string[], extra: Record<string, unknown> = {}, prompt = `Write the ${id}.`) => ({
    id, ...(after ? { after } : {}), description: { en_US: id }, required_to_function: 'none', timeout_min: 5,
    action: { kind: 'ai', prompt, result_to_key: key }, ...extra,
});
const base = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Cost guards' }, description: { en_US: 'cost guards' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra,
});
const whileLoop = (max: number, first = 'draft', last = 'draft') => ({ id: 'w', kind: 'while', first, last, max, while: { kind: 'deterministic', key: GO, op: 'json_field', path: 'again', equals: true } });
const runOf = async (id: string, rid: string): Promise<any> => (await get(A, `/v1/workflows/${id}/runs/${rid}`)).body.data;
const logOf = async (id: string, rid: string): Promise<any> => (await get(A, `/v1/workflows/${id}/runs/${rid}/log`)).body.data;
const kinds = (log: any): string[] => log.events.map((e: any) => e.kind);
const ended = (r: any) => ['done', 'partial', 'red', 'stopped', 'cancelled'].includes(r?.status);

async function startRun(id: string): Promise<string> {
    const run = await post(A, `/v1/workflows/${id}/run`, { mode: 'full', target: 'live' });
    assert(run.status === 200 && run.body.data.runId && !run.body.data.skipped, `run ${id}: ${run.status} ${short(run.body)}`);
    return run.body.data.runId;
}
async function save(id: string, def: unknown): Promise<any> {
    const s = await put(A, `/v1/workflows/${id}`, def);
    assert(s.status === 200, `save ${id}: ${s.status} ${short(s.body)}`);
    return s.body.data;
}

console.log('\n=== Workflow cost guards: the cap, the price, 80 %, the pause at the cap, no progress, reported cost ===\n');

let counter = 0;
await test('setup: an owner, two agents, an offer, and the owner\'s model on a fake endpoint that charges a cent a call', async () => {
    const a = await registerOwner(BASE, `cga${STAMP}`);
    A = { name: a.name, token: a.token };
    bot = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'workflow:read'], `cgbot${STAMP}`);
    relay = await makeAgent(BASE, A, ['workflow:read', 'workflow:write', 'ai:use', 'memory:read', 'memory:read-as-owner'], `cgrelay${STAMP}`);
    const offers = await put(A, `/v1/agents/${bot.name}/offers`, { offers: [{
        id: 'work', title: 'Work', ask: 'write the work of this round',
        deliverable: { format: 'document', location: { key: K('work.{run}.{round_r}') } },
        required_to_function: 'none',
        success_signal: { kind: 'deterministic', key: K('work.{run}.{round_r}'), op: 'nonempty' },
    }] });
    assert(offers.status === 200, `offers ${offers.status}: ${short(offers.body)}`);
    ai = await startFakeAiProvider(AI_PORT);
    // A prompt with SAME gets the same answer every time; any other gets a new one, so a loop makes progress.
    ai.setDefault('chat', (req: RecordedRequest) => chatJson(JSON.stringify(req.json?.messages ?? '').includes('SAME') ? 'The same line' : `Line ${++counter}`, { model: 'stub/cost-model', usage: CENT }));
    const settings = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: ai.baseUrl, model: 'stub/cost-model', daily_budget_usd: 5 } });
    assert(settings.body?.ok === true, `A's AI settings: ${short(settings.body)}`);
    assert((await post(A, '/v1/memory', { key: GO, value: { again: true }, visibility: 'private' })).body?.ok === true, 'the condition record');
});

await test('a paid while loop and a paid fan-out without maxCostUsd are refused COST_CAP_REQUIRED, on REST and over MCP', async () => {
    const loopDef = base([aiStep('draft', K('d.{run}.{round_w}'))], { loops: [whileLoop(5)] });
    const r = await put(A, `/v1/workflows/cg-nocap-${STAMP}`, loopDef);
    expectRefusal(r, 400, 'COST_CAP_REQUIRED');
    assert(/"draft"/.test(r.body.error.message) && /up to 5 paid AI calls/.test(r.body.error.message), `the refusal names the step and the calls: ${r.body.error.message}`);
    assert(r.body.error.details.cost.basis === 'none' && r.body.error.details.cost.worst_case_usd === null, `no estimate, no number: ${short(r.body.error.details.cost)}`);
    assert((await get(A, `/v1/workflows/cg-nocap-${STAMP}`)).status === 404, 'nothing was saved');
    const fan = base([aiStep('f', K('f.{run}.{x_index}'), undefined, { for_each: { from_var: 'cast', as: 'x', max: 3 } })], { vars: [{ name: 'cast', type: 'string', description: { en_US: 'a list' } }] });
    expectRefusal(await put(A, `/v1/workflows/cg-nocapfan-${STAMP}`, fan), 400, 'COST_CAP_REQUIRED');
    const s = await openSession(BASE, relay.token, 'e2e-workflow-cost-guards');
    const mcp = await callTool(s, 'aimeat_workflow_save', { id: `cg-nocapmcp-${STAMP}`, definition: loopDef });
    assert(mcp.isError === true && mcp.text.startsWith('COST_CAP_REQUIRED:'), `over MCP: ${short(mcp.text)}`);
});

await test('with a cap and max 30 the save needs the stated confirmation, and the answer and the preflight show the price', async () => {
    const id = `cg-confirm-${STAMP}`;
    const def = base([aiStep('draft', K('c.{run}.{round_w}'))], { loops: [whileLoop(30)], maxCostUsd: 1 });
    const first = await put(A, `/v1/workflows/${id}`, def);
    expectRefusal(first, 400, 'COST_CONFIRMATION_REQUIRED');
    const confirmation = first.body.error.details.cost.confirmation;
    assert(confirmation?.worst_case_usd === null && confirmation.max_paid_calls === 30, `the confirmation to send: ${short(confirmation)}`);
    assert(first.body.error.message.includes('"cost_confirmation"') && first.body.error.message.includes('"max_paid_calls":30'), `the refusal says what to send: ${first.body.error.message}`);
    expectRefusal(await put(A, `/v1/workflows/${id}`, { ...def, cost_confirmation: { worst_case_usd: null, max_paid_calls: 29 } }), 400, 'COST_CONFIRMATION_REQUIRED');
    const saved = await save(id, { ...def, cost_confirmation: confirmation });
    assert(saved.cost?.basis === 'none' && saved.cost.max_paid_calls === 30 && saved.cost.per_round_usd === null && /No estimate/.test(saved.cost.note), `the save answer: ${short(saved.cost)}`);
    const pre = await get(A, `/v1/workflows/${id}/preflight`);
    assert(pre.status === 200 && pre.body.data.cost?.max_paid_calls === 30 && pre.body.data.cost.rounds_covered_by_cap === null, `preflight: ${short(pre.body.data?.cost)}`);
    // A priced model: the worst case is in dollars, and that is the confirmation.
    const pid = `cg-priced-${STAMP}`;
    const priced = base([aiStep('draft', K('p.{run}.{round_w}'), undefined, { action: { kind: 'ai', prompt: 'Write it.', result_to_key: K('p.{run}.{round_w}'), model: 'gpt-4o-mini' } })], { loops: [whileLoop(30)], maxCostUsd: 1 });
    const ask = await put(A, `/v1/workflows/${pid}`, priced);
    expectRefusal(ask, 400, 'COST_CONFIRMATION_REQUIRED');
    const worst = ask.body.error.details.cost.worst_case_usd;
    assert(ask.body.error.details.cost.basis === 'model-price' && typeof worst === 'number' && worst > 0, `the price: ${short(ask.body.error.details.cost)}`);
    const ok = await save(pid, { ...priced, cost_confirmation: { worst_case_usd: worst } });
    assert(ok.cost.worst_case_usd === worst && ok.cost.per_round_usd > 0 && ok.cost.rounds_covered_by_cap >= 1, `saved with the price: ${short(ok.cost)}`);
    // More rounds raise the worst case: the old confirmation no longer matches.
    expectRefusal(await put(A, `/v1/workflows/${pid}`, { ...priced, loops: [whileLoop(60)], cost_confirmation: { worst_case_usd: worst } }), 400, 'COST_CONFIRMATION_REQUIRED');
});

await test('a confirmation holds while the structure stays: a re-save after runs moved the price needs nothing, a structural change asks again', async () => {
    const id = `cg-struct-${STAMP}`;
    const def = base([aiStep('draft', K('st.{run}.{round_w}'))], { loops: [whileLoop(30)], maxCostUsd: 0.015 });
    const first = await put(A, `/v1/workflows/${id}`, def);
    expectRefusal(first, 400, 'COST_CONFIRMATION_REQUIRED');
    const confirmation = first.body.error.details.cost.confirmation;
    assert(typeof confirmation?.structure === 'string' && first.body.error.message.includes(confirmation.structure), `the structure to confirm: ${short(confirmation)}`);
    const saved = await save(id, { ...def, cost_confirmation: confirmation });
    assert(saved.cost_confirmation?.structure === confirmation.structure, `the definition keeps the confirmed structure: ${short(saved.cost_confirmation)}`);
    // A run gives the step a price from past runs: the estimate moves from none to a dollar amount.
    const rid = await startRun(id);
    await until(() => runOf(id, rid), ended, 'the run did not end');
    const pre = (await get(A, `/v1/workflows/${id}/preflight`)).body.data;
    assert(pre.cost?.basis === 'past-runs' && pre.cost.worst_case_usd > 0, `the price moved: ${short(pre.cost)}`);
    // The same structure saves again, as read, and with no confirmation at all.
    const read = (await get(A, `/v1/workflows/${id}`)).body.data;
    await save(id, { ...def, cost_confirmation: read.cost_confirmation });
    await save(id, def);
    // More rounds change the structure: asked again, with the new structure to send.
    const more = await put(A, `/v1/workflows/${id}`, { ...def, loops: [whileLoop(40)] });
    expectRefusal(more, 400, 'COST_CONFIRMATION_REQUIRED');
    assert(more.body.error.details.cost.confirmation.structure !== confirmation.structure, 'a new structure to confirm');
    // So does another model for the paid step.
    const otherModel = base([aiStep('draft', K('st.{run}.{round_w}'), undefined, { action: { kind: 'ai', prompt: 'Write the draft.', result_to_key: K('st.{run}.{round_w}'), model: 'stub/other' } })], { loops: [whileLoop(30)], maxCostUsd: 0.015 });
    expectRefusal(await put(A, `/v1/workflows/${id}`, { ...otherModel, cost_confirmation: read.cost_confirmation }), 400, 'COST_CONFIRMATION_REQUIRED');
});

await test('by default a run stops at its cap: told once at 80 %, stopped within the cap, told once, logged', async () => {
    const id = `cg-stop-${STAMP}`;
    await save(id, base([aiStep('draft', K('stp.{run}.{round_w}'))], { loops: [whileLoop(10)], maxCostUsd: 0.025, title: { en_US: 'CG stop' } }));
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end at its cap');
    const spent = Object.values(end.steps).reduce((n: number, s: any) => n + (s.costUsd ?? 0), 0) + (end.signalCostUsd ?? 0);
    assert(end.status === 'stopped' && end.costCap?.capUsd === 0.025 && /^cost-cap-reached/.test(end.reason ?? ''), `stopped at the cap: ${short({ status: end.status, costCap: end.costCap, reason: end.reason })}`);
    assert(spent <= 0.025 + 1e-9, `the cap is not exceeded: spent ${spent}`);
    assert(end.costGuard?.warnedAt && !Object.values(end.steps).some((s: any) => s.state === 'waiting-human'), `no question, the 80 % notice: ${short(end.costGuard)}`);
    const k = kinds(await logOf(id, rid));
    assert(k.includes('cost-warning') && k.filter(x => x === 'cost-cap-reached').length === 1 && k.includes('run-ended'), `the log: ${short(k)}`);
    const notes = ((await get(A, '/v1/notifications?limit=100')).body?.data?.notifications ?? []) as any[];
    const mine = notes.filter(n => n.i18n?.vars?.name === 'CG stop');
    assert(mine.filter(n => n.i18n?.key === 'workflow_cost_cap_reached').length === 1 && mine.filter(n => n.i18n?.key === 'workflow_cost_warning').length === 1,
        `told once at 80 % and once of the stop: ${short(mine.map(n => n.i18n?.key))}`);
});

await test('by default a loop that makes no progress ends, and the run goes on after it; the holder is told once', async () => {
    const id = `cg-exit-${STAMP}`;
    await save(id, base([aiStep('draft', K('ex.{run}.{round_w}'), undefined, {}, 'SAME line please.'), aiStep('publish', K('ex.{run}.p'), ['draft'])],
        { loops: [whileLoop(10)], maxCostUsd: 5 }));
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done' && end.loops.w.endReason === 'no-progress' && end.loops.w.round === 2 && end.steps.publish.state === 'green', `the loop ended, the run went on: ${short({ status: end.status, loops: end.loops, publish: end.steps.publish?.state })}`);
    const k = kinds(await logOf(id, rid));
    assert(k.includes('no-progress') && k.includes('loop-ended'), `the log: ${short(k)}`);
    const notes = ((await get(A, '/v1/notifications?limit=100')).body?.data?.notifications ?? []) as any[];
    assert(notes.filter(n => n.i18n?.key === 'workflow_no_progress').length === 1, `told once: ${short(notes.map(n => n.i18n?.key))}`);
});

const CAPPED = `cg-cap-${STAMP}`;
await test('with on_cost_limit ask: told once at 80 %, pauses at the cap, a raise lets it go on, and at the cap again a stop cancels it', async () => {
    await save(CAPPED, base([aiStep('draft', K('cap.{run}.{round_w}'))], { loops: [whileLoop(10)], maxCostUsd: 0.025, on_cost_limit: 'ask', title: { en_US: 'CG ask' } }));
    const rid = await startRun(CAPPED);
    const paused = await until(() => runOf(CAPPED, rid), r => r?.steps?.draft?.state === 'waiting-human' || ended(r), 'the run did not pause at its cap');
    assert(paused.status === 'waiting-step' && paused.steps.draft.human?.cost?.capUsd === 0.025, `paused at the cap: ${short({ status: paused.status, draft: paused.steps.draft, reason: paused.reason })}`);
    assert(paused.costGuard?.warnedAt, `the 80 % notice is on the run: ${short(paused.costGuard)}`);
    const pending = (await get(A, '/v1/workflows/pending-inputs')).body.data.inputs.find((i: any) => i.runId === rid);
    assert(pending?.cost?.capUsd === 0.025 && pending.deadline === null && pending.question.options.map((o: any) => o.id).join(',') === 'raise,stop', `pending: ${short(pending)}`);
    for (const other of ['-1', 'lots', '20000']) {
        expectRefusal(await post(A, `/v1/workflows/${CAPPED}/runs/${rid}/steps/draft/answer`, { picks: ['raise'], other }), 400, 'BAD_ANSWER');
    }
    assert((await runOf(CAPPED, rid)).steps.draft.state === 'waiting-human', 'a bad answer changed nothing');
    const raise = await post(A, `/v1/workflows/${CAPPED}/runs/${rid}/steps/draft/answer`, { picks: ['raise'], other: '0.02' });
    assert(raise.status === 200, `raise: ${raise.status} ${short(raise.body)}`);
    const again = await until(() => runOf(CAPPED, rid), r => (r?.steps?.draft?.state === 'waiting-human' && r.costGuard?.raises?.length === 1 && r.steps.draft.human?.cost?.capUsd > 0.03) || ended(r), 'the run did not go on and pause again');
    assert(again.steps.draft.human.cost.capUsd === 0.045 && again.costGuard.raisedUsd === 0.02, `the cap after the raise: ${short(again.costGuard)}`);
    const stop = await post(A, `/v1/workflows/${CAPPED}/runs/${rid}/steps/draft/answer`, { picks: ['stop'] });
    assert(stop.status === 200, `stop: ${stop.status} ${short(stop.body)}`);
    const end = await runOf(CAPPED, rid);
    assert(end.status === 'cancelled' && /cost limit/.test(end.reason ?? ''), `after stop: ${short({ status: end.status, reason: end.reason })}`);
    const log = await logOf(CAPPED, rid);
    const k = kinds(log);
    assert(k.filter(x => x === 'cost-warning').length === 1 && k.filter(x => x === 'cost-cap-reached').length === 2 && k.filter(x => x === 'cost-cap-raised').length === 1, `the cost events: ${short(k)}`);
    assert(log.events.find((e: any) => e.kind === 'cost-cap-raised')?.detail?.added_usd === 0.02, 'the raise in the log');
    const notes = (((await get(A, '/v1/notifications?limit=100')).body?.data?.notifications ?? []) as any[]).filter(n => n.i18n?.vars?.name === 'CG ask');
    // The 80 % notice of a workflow that asks says so (security review of L4b, F5).
    assert(notes.filter(n => n.i18n?.key === 'workflow_cost_warning_ask').length === 1, `one 80 % notice: ${short(notes.map(n => n.i18n?.key))}`);
    assert(notes.some(n => n.i18n?.key === 'workflow_cost_cap_ask'), 'the holder is asked about the cap');
});

await test('an agent with workflow:write answers raise over MCP', async () => {
    const id = `cg-agentraise-${STAMP}`;
    await save(id, base([aiStep('draft', K('ar.{run}.{round_w}'))], { loops: [whileLoop(10)], maxCostUsd: 0.015, on_cost_limit: 'ask' }));
    const rid = await startRun(id);
    await until(() => runOf(id, rid), r => r?.steps?.draft?.state === 'waiting-human' || ended(r), 'the run did not pause');
    const s = await openSession(BASE, relay.token, 'e2e-workflow-cost-guards');
    const raised = await callTool(s, 'aimeat_workflow_answer', { workflow_id: id, run_id: rid, step_id: 'draft', picks: ['raise'], other: '0.01' });
    assert(raised.isError === false, `raise over MCP: ${short(raised.text)}`);
    const r = await until(() => runOf(id, rid), x => x?.costGuard?.raises?.length === 1, 'the raise was not kept');
    assert(r.costGuard.raises[0].by.includes(relay.name), `the raise names the agent: ${short(r.costGuard.raises)}`);
    await post(A, `/v1/workflows/${id}/runs/${rid}/cancel`);
});

await test('with on_no_progress ask: a while loop whose ai step repeats its output pauses; continue runs a round, stop cancels', async () => {
    const id = `cg-same-${STAMP}`;
    await save(id, base([aiStep('draft', K('s.{run}.{round_w}'), undefined, {}, 'SAME line please.')], { loops: [whileLoop(10)], maxCostUsd: 5, on_no_progress: 'ask' }));
    const rid = await startRun(id);
    const asked = await until(() => runOf(id, rid), r => r?.loops?.w?.status === 'asking' || ended(r), 'the loop did not ask');
    assert(asked.loops.w.asking === 'no-progress' && asked.loops.w.round === 2 && asked.steps.draft.human?.noProgress === true, `no progress after round 2: ${short(asked.loops)}`);
    expectRefusal(await post(A, `/v1/workflows/${id}/runs/${rid}/steps/draft/answer`, { picks: ['accept'] }), 400, 'BAD_ANSWER');
    assert((await post(A, `/v1/workflows/${id}/runs/${rid}/steps/draft/answer`, { picks: ['continue'] })).status === 200, 'continue');
    const third = await until(() => runOf(id, rid), r => (r?.loops?.w?.status === 'asking' && r.loops.w.round === 3) || ended(r), 'the third round did not run and ask');
    assert(third.loops.w.asking === 'no-progress', `asked again: ${short(third.loops)}`);
    assert((await post(A, `/v1/workflows/${id}/runs/${rid}/steps/draft/answer`, { picks: ['stop'] })).status === 200, 'stop');
    const end = await runOf(id, rid);
    assert(end.status === 'cancelled' && /no progress/.test(end.reason ?? ''), `stopped: ${short({ status: end.status, reason: end.reason })}`);
    const log = await logOf(id, rid);
    assert(kinds(log).filter(x => x === 'no-progress').length === 2 && !kinds(log).includes('loop-limit-reached'), `no-progress in the log: ${short(kinds(log))}`);
});

await test('with on_no_progress ask: a for loop whose ai step repeats its output pauses too', async () => {
    const id = `cg-samefor-${STAMP}`;
    await save(id, base([aiStep('draft', K('sf.{run}.{round_f}'), undefined, {}, 'SAME line please.')],
        { loops: [{ id: 'f', kind: 'for', first: 'draft', last: 'draft', count: 5, max: 5 }], maxCostUsd: 5, on_no_progress: 'ask' }));
    const rid = await startRun(id);
    const asked = await until(() => runOf(id, rid), r => r?.loops?.f?.status === 'asking' || ended(r), 'the for loop did not ask');
    assert(asked.loops.f.asking === 'no-progress' && asked.loops.f.round === 2 && asked.steps.draft.human?.noProgress === true, `no progress after round 2: ${short({ status: asked.status, loops: asked.loops })}`);
    assert((await post(A, `/v1/workflows/${id}/runs/${rid}/steps/draft/answer`, { picks: ['stop'] })).status === 200, 'stop');
    assert((await runOf(id, rid)).status === 'cancelled', 'the run was cancelled');
});

await test('a paid loop with no cap saved before the guards does not start: COST_CAP_REQUIRED by hand, a refused run for its trigger', async () => {
    const id = `cg-old-${STAMP}`;
    const trigKey = K('poke');
    const def = base([aiStep('draft', K('o.{run}.{round_w}'))], { loops: [whileLoop(5)], maxCostUsd: 1,
        trigger: { kind: 'event', on: 'memory.write', match: { key: `${trigKey}*` } } });
    await save(id, def);
    // As it was stored before the guards existed: the same definition without a cap.
    const stored = (await get(A, `/v1/workflows/${id}`)).body.data;
    const old = { ...stored, maxCostUsd: null };
    delete old.version;
    await plantMemoryRecord(`${A.name}@${NODE_ID}`, `workflows.def.${id}`, old);
    const byHand = await post(A, `/v1/workflows/${id}/run`, { mode: 'full', target: 'live' });
    expectRefusal(byHand, 400, 'COST_CAP_REQUIRED');
    assert(/"draft"/.test(byHand.body.error.message), `the refusal names the step: ${byHand.body.error.message}`);
    const s = await openSession(BASE, relay.token, 'e2e-workflow-cost-guards');
    const mcp = await callTool(s, 'aimeat_workflow_run', { id, mode: 'full', target: 'live' });
    assert(mcp.isError === true && mcp.text.startsWith('COST_CAP_REQUIRED:'), `over MCP: ${short(mcp.text)}`);
    // A check spends nothing in a loop, so it still runs.
    assert((await post(A, `/v1/workflows/${id}/run`, { mode: 'signals-only' })).status === 200, 'a check still runs');
    const before = ai.requestsFor('chat').length;
    for (const n of [1, 2]) assert((await post(A, '/v1/memory', { key: `${trigKey}${n}`, value: 'go', visibility: 'private' })).body?.ok === true, 'the trigger write');
    await sleep(1500); // the second write's trigger has had its turn
    const runs = await until(async () => ((await get(A, `/v1/workflows/${id}/runs`)).body.data?.runs ?? []) as any[],
        list => list.some((r: any) => r.status === 'refused'), 'the trigger did not record a refused run');
    const refused = runs.filter((r: any) => r.status === 'refused');
    assert(refused.length === 1 && /COST_CAP_REQUIRED/.test(refused[0].reason ?? ''), `one refused run with the reason: ${short(refused.map((r: any) => ({ status: r.status, reason: r.reason })))}`);
    assert(runs.every((r: any) => r.status === 'refused' || r.mode === 'signals-only'), `nothing else ran: ${short(runs.map((r: any) => r.status))}`);
    assert(ai.requestsFor('chat').length === before, 'no model call was made');
    const notes = ((await get(A, '/v1/notifications?limit=100')).body?.data?.notifications ?? []) as any[];
    assert(notes.filter(n => n.i18n?.key === 'workflow_cost_cap_required' && n.i18n?.vars?.name).length === 1, `the owner is told once: ${short(notes.map(n => n.i18n?.key))}`);
});

await test('an agent loop shows its most tasks, and a reported cost is kept on the run and in the log, never against the cap', async () => {
    const id = `cg-agent-${STAMP}`;
    const saved = await save(id, base([{ id: 'work', agent: bot.name, offer: 'work', description: { en_US: 'Work' }, required_to_function: 'none', timeout_min: 30 }],
        { loops: [{ id: 'r', kind: 'for', first: 'work', last: 'work', count: 2, max: 2 }] }));
    assert(saved.tasks?.max_per_run === 2 && !saved.cost, `the save answer: ${short({ tasks: saved.tasks, cost: saved.cost })}`);
    const pre = await get(A, `/v1/workflows/${id}/preflight`);
    assert(pre.body.data.tasks?.max_per_run === 2, `preflight tasks: ${short(pre.body.data?.tasks)}`);
    const rid = await startRun(id);
    const r1 = await until(() => runOf(id, rid), r => r?.steps?.work?.state === 'dispatched' && r.steps.work.taskIds?.length === 1, 'round 1 was not dispatched');
    const t1 = r1.steps.work.taskIds[0];
    assert((await post(bot, '/v1/memory', { key: K(`work.${rid}.1`), value: 'one', visibility: 'private' })).status < 300, 'the agent writes round 1');
    // The contract's schema refuses it before the route runs (openapi.yaml cost_usd minimum 0).
    expectRefusal(await post(bot, `/v1/agents/${bot.name}/tasks/${t1}/complete`, { message: 'done', cost_usd: -1 }), 400, 'VALIDATION_ERROR');
    expectRefusal(await post(bot, `/v1/agents/${bot.name}/tasks/${t1}/complete`, { message: 'done', cost_usd: 'cheap' }), 400, 'VALIDATION_ERROR');
    assert((await get(A, `/v1/agents/${bot.name}/tasks/${t1}`)).body.data?.status !== 'done', 'a refused completion changed nothing');
    const done = await post(bot, `/v1/agents/${bot.name}/tasks/${t1}/complete`, { message: 'done', cost_usd: 0.12 });
    assert(done.status === 200 && done.body.data.task?.telemetry?.costUsd === 0.12, `complete with cost: ${short(done.body)}`);
    const r2 = await until(() => runOf(id, rid), r => r?.loops?.r?.round === 2 && r.steps.work.state === 'dispatched' && r.steps.work.taskIds?.[0] !== t1, 'round 2 was not dispatched');
    assert((await post(bot, '/v1/memory', { key: K(`work.${rid}.2`), value: 'two', visibility: 'private' })).status < 300, 'the agent writes round 2');
    const s = await openSession(BASE, bot.token, 'e2e-workflow-cost-guards');
    const mcp = await callTool(s, 'aimeat_task_complete', { task_id: r2.steps.work.taskIds[0], message: 'done', cost_usd: 0.05 });
    assert(mcp.isError === false, `complete over MCP: ${short(mcp.text)}`);
    const end = await until(() => runOf(id, rid), r => ended(r), 'the run did not end');
    assert(end.status === 'done' && Math.abs(end.reportedCostUsd - 0.17) < 1e-9, `the reported spend on the run: ${short({ status: end.status, reported: end.reportedCostUsd })}`);
    const log = await logOf(id, rid);
    const produced = log.events.filter((e: any) => e.kind === 'step-produced' && e.step_id === 'work').map((e: any) => e.detail.reported_cost_usd);
    assert(produced.join(',') === '0.12,0.05', `the reported cost in the log, per round: ${short(produced)}`);
});

await test('a workflow without a loop or fan-out saves without a cap, shows no price, and runs as before', async () => {
    const id = `cg-plain-${STAMP}`;
    const saved = await save(id, base([aiStep('one', K('plain.{run}')), aiStep('two', K('plain2.{run}'), ['one'])]));
    assert(saved.maxCostUsd === null && !saved.cost && !saved.tasks, `the save answer: ${short(saved)}`);
    const pre = await get(A, `/v1/workflows/${id}/preflight`);
    assert(pre.status === 200 && !pre.body.data.cost && !pre.body.data.tasks, `preflight: ${short(pre.body.data)}`);
    const rid = await startRun(id);
    const end = await until(() => runOf(id, rid), ended, 'the run did not end');
    assert(end.status === 'done' && !end.costGuard, `the run: ${short({ status: end.status, costGuard: end.costGuard })}`);
});

await test('cleanup: A\'s model settings and the fake endpoint', async () => {
    await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
    await ai.close();
});

finish();
