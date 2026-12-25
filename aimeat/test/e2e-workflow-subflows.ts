/**
 * @file test/e2e-workflow-subflows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sub-workflow steps (workflow pipelines plan 5.4, landing L5), through the REST routes and the MCP tools:
 *     - a personal parent runs a personal child at the version its save bound: the parent step waits, the child
 *       ending done turns it green, a child that fails turns it output-red with CHILD_<STATUS>; the logs link them;
 *     - a new version of the child changes nothing until the parent is saved with it, and that save answers the
 *       contract diff and is refused CONTRACT_BROKEN unless accept_contract_change; compare and fork, on REST and MCP;
 *     - a cycle A → B → A and a sixth level are refused at save;
 *     - a workspace parent runs a child of another workspace of the same organism, held and done there: the question
 *       goes to the child's own doer; a member who may not read that workspace sees only the child's id and status,
 *       cannot save such a parent and cannot start the child through it; another organism is refused at save;
 *     - cancelling the parent cancels the child;
 *     - the parent's cost cap covers the tree: a child's paid call that does not fit does not start, and both stop;
 *     - on a node of its own: a parent waiting for its child goes on after a restart, and a child that ended while
 *       the node was down is settled when it starts.
 *   The ai steps' model is a fake OpenAI-compatible endpoint on 28931 (a cent a call); the own node is on 28932.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-subflows
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-subflows
 * @version-history
 *   v1.2.0 — 2026-12-25 — With rest continue a branch's child run goes on when the parent is done, and a cancel ends it.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.1.0 — 2026-12-14 — aimeat_workflow_fork read back on A's REST read of the copy (the forked version's steps);
 *     B's agent naming A's workflow is refused and no copy appears under A or B.
 *   v1.0.0 — 2026-12-09 — Initial (workflow pipelines plan, landing L5).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { createStorage } from '../src/storage/storage-factory.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';

const AI_PORT = 28931;
const OWN_PORT = 28932;
const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2000);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // creates the organisms and the workspaces; owns the personal workflows
let B: Who = { name: '', token: '' };   // a member who reads workspace 1 only
let D: Who = { name: '', token: '' };   // a member who reads workspace 2 only: the child's doer
let ai: FakeAiProvider;

const get = (who: Who, path: string, base = BASE) => json(base + path, { headers: bearer(who.token) });
const post = (who: Who, path: string, body: unknown = {}, base = BASE) => json(base + path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const put = (who: Who, path: string, body: unknown, base = BASE) => json(base + path, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 120): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}

const K = (s: string) => `sf${STAMP}.${s}`;
const base = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Sub-workflows' }, description: { en_US: 'sub-workflows' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra,
});
/** A question to the owner, whose answer lands at `key`. */
const ask = (id: string, key: string, prompt = 'Done?', extra: Record<string, unknown> = {}) => ({
    id, description: { en_US: id }, required_to_function: 'none', ...extra,
    action: { kind: 'human-input', question: { prompt, options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: key },
});
const sub = (id: string, workflow: string, extra: Record<string, unknown> = {}, step: Record<string, unknown> = {}) => ({
    id, description: { en_US: id }, required_to_function: 'none', action: { kind: 'workflow', workflow, ...extra }, ...step,
});
const ended = (r: any) => ['done', 'partial', 'red', 'stopped', 'cancelled', 'refused'].includes(r?.status);
const runOf = async (who: Who, id: string, rid: string, q = '', b = BASE): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}${q}`, b)).body.data;
async function save(who: Who, id: string, def: unknown, q = '', b = BASE): Promise<any> {
    const s = await put(who, `/v1/workflows/${id}${q}`, def, b);
    assert(s.status === 200, `save ${id}: ${s.status} ${short(s.body)}`);
    return s.body.data;
}
async function start(who: Who, id: string, q = '', b = BASE): Promise<string> {
    const r = await post(who, `/v1/workflows/${id}/run${q}`, { mode: 'full', target: 'live' }, b);
    assert(r.status === 200 && r.body.data.runId && !r.body.data.skipped, `run ${id}: ${r.status} ${short(r.body)}`);
    return r.body.data.runId;
}

console.log('\n=== Sub-workflow steps: the bound version, the contract, the tree, the workspaces, the cost ===\n');

await test('setup: three people, the fake model, and the owner\'s model on it', async () => {
    const a = await registerOwner(BASE, `sfa${STAMP}`); const b = await registerOwner(BASE, `sfb${STAMP}`); const d = await registerOwner(BASE, `sfd${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; D = { name: d.name, token: d.token };
    ai = await startFakeAiProvider(AI_PORT);
    ai.setDefault('chat', () => chatJson('A line', { model: 'stub/sub-model', usage: { prompt_tokens: 7, completion_tokens: 11, total_tokens: 18, cost: 0.01 } }));
    const settings = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: ai.baseUrl, model: 'stub/sub-model', daily_budget_usd: 5 } });
    assert(settings.body?.ok === true, `A's AI settings: ${short(settings.body)}`);
});

// ── personal parent and child ────────────────────────────────────────────────
const CHILD = `sf-child-${STAMP}`;
const PARENT = `sf-parent-${STAMP}`;
let parentRun = '';
let childRun = '';

await test('a personal parent is bound to the child\'s version at save, waits for the child run, and goes green when it ends done', async () => {
    const c = await save(A, CHILD, base([ask('ask', K('c.{run}'), 'Child v1?')]));
    assert(c.version === 1, `child v1: ${short(c)}`);
    const p = await save(A, PARENT, base([sub('run', CHILD)]));
    assert(p.steps[0].action.version === 1 && p.subflows?.[0]?.bound_now === true && p.subflows[0].version === 1, `bound at save: ${short(p.subflows)}`);
    assert(p.tree && p.tree.paid === false, `the tree: ${short(p.tree)}`);
    parentRun = await start(A, PARENT);
    const waiting = await until(() => runOf(A, PARENT, parentRun), r => !!r?.steps?.run?.child?.runId, 'the parent did not start its child');
    assert(waiting.status === 'waiting-step' && waiting.steps.run.state === 'dispatched', `the parent waits: ${short(waiting)}`);
    childRun = waiting.steps.run.child.runId;
    const child = await until(() => runOf(A, CHILD, childRun), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert(child.parent?.runId === parentRun && child.parent.stepId === 'run' && child.defVersion === 1, `the child names its parent: ${short(child.parent)}`);
    assert((await post(A, `/v1/workflows/${CHILD}/runs/${childRun}/steps/ask/answer`, { picks: ['y'] })).status === 200, 'answer the child');
    const done = await until(() => runOf(A, PARENT, parentRun), ended, 'the parent did not end');
    assert(done.status === 'done' && done.steps.run.state === 'green' && done.steps.run.child.status === 'done', `the parent: ${short(done)}`);
    assert(done.steps.run.writes.includes(K(`c.${childRun}`)), `the child's writes are the step's: ${short(done.steps.run.writes)}`);
});

await test('the parent\'s log names the child run, its version and its end; the child\'s log names its parent', async () => {
    const log = (await get(A, `/v1/workflows/${PARENT}/runs/${parentRun}/log`)).body.data;
    const started = log.events.find((e: any) => e.kind === 'child-started');
    const endedEv = log.events.find((e: any) => e.kind === 'child-ended');
    assert(started?.detail?.child_run === childRun && started.detail.version === 1 && started.detail.workflow === CHILD, `child-started: ${short(started)}`);
    assert(endedEv?.detail?.status === 'done', `child-ended: ${short(endedEv)}`);
    assert(log.events[0].detail.subflows?.[0]?.version === 1 && log.chain.ok === true, `the first event: ${short(log.events[0])}`);
    const childLog = (await get(A, `/v1/workflows/${CHILD}/runs/${childRun}/log`)).body.data;
    assert(childLog.events[0].detail.parent_run === parentRun, `the child's first event: ${short(childLog.events[0])}`);
});

await test('a child that fails turns the parent step output-red with CHILD_<STATUS> naming the child run', async () => {
    const red = `sf-redkid-${STAMP}`;
    await save(A, red, base([ask('ask', K('r.{run}'), 'never', { required_to_function: { kind: 'deterministic', key: K('missing'), op: 'nonempty' } })]));
    const p = `sf-redparent-${STAMP}`;
    await save(A, p, base([sub('run', red), ask('after', K('after.{run}'), 'after', { after: ['run'] })]));
    const rid = await start(A, p);
    const end = await until(() => runOf(A, p, rid), ended, 'the parent did not end');
    const f = end.steps.run.failure;
    assert(end.status === 'partial' && end.steps.run.state === 'output-red' && /^CHILD_(PARTIAL|RED)$/.test(f?.code ?? ''), `the parent: ${short(end.steps.run)}`);
    assert(f.childRun === end.steps.run.child.runId && f.message.includes('ended partial'), `the failure names the child run: ${short(f)}`);
    assert(end.steps.after.state === 'skipped', 'the step after it did not run');
});

await test('a new version of the child changes no run of the parent until the parent is saved with it', async () => {
    const v2 = await save(A, CHILD, base([ask('ask', K('c.{run}'), 'Child v2?')]));
    assert(v2.version === 2, 'child v2');
    const again = await save(A, PARENT, base([sub('run', CHILD)]));
    assert(again.steps[0].action.version === 1 && again.subflows[0].latest_version === 2, `still bound to v1: ${short(again.subflows)}`);
    const rid = await start(A, PARENT);
    const kid = (await until(() => runOf(A, PARENT, rid), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
    const c = await until(() => runOf(A, CHILD, kid.runId), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert(kid.version === 1 && c.defVersion === 1 && c.steps.ask.human.question.prompt === 'Child v1?', `the child ran v1: ${short({ kid, prompt: c.steps.ask.human.question.prompt })}`);
    assert((await post(A, `/v1/workflows/${CHILD}/runs/${kid.runId}/steps/ask/answer`, { picks: ['y'] })).status === 200, 'answer');
    await until(() => runOf(A, PARENT, rid), ended, 'the parent did not end');
    const moved = await save(A, PARENT, base([sub('run', CHILD, { version: 2 })]));
    assert(moved.subflows[0].version === 2 && moved.subflows[0].contract_diff?.from_version === 1, `moved: ${short(moved.subflows[0])}`);
    const rid2 = await start(A, PARENT);
    const kid2 = (await until(() => runOf(A, PARENT, rid2), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
    const c2 = await until(() => runOf(A, CHILD, kid2.runId), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert(c2.steps.ask.human.question.prompt === 'Child v2?', `the child runs v2: ${c2.steps.ask.human.question.prompt}`);
    assert((await post(A, `/v1/workflows/${PARENT}/runs/${rid2}/cancel`)).status === 200, 'cancel');
});

const WRITER = `sf-writer-${STAMP}`;
const READER = `sf-reader-${STAMP}`;
await test('a contract break is refused CONTRACT_BROKEN until accepted; compare shows it first, on REST and over MCP', async () => {
    await save(A, WRITER, base([ask('ask', K('w.out'))]));
    const readerDef = (extra: Record<string, unknown> = {}) => base([sub('run', WRITER, extra),
        ask('use', K('w.used'), 'use', { after: ['run'], required_to_function: { kind: 'deterministic', key: K('w.out'), op: 'nonempty' } })]);
    await save(A, READER, readerDef());
    await save(A, WRITER, base([ask('ask', K('w.other'))]));
    const cmp = await get(A, `/v1/workflows/${READER}/steps/run/compare`);
    assert(cmp.status === 200 && cmp.body.data.bound_version === 1 && cmp.body.data.version === 2, `compare: ${short(cmp.body)}`);
    const breaks = cmp.body.data.contract_diff.breaks;
    assert(breaks.length === 1 && breaks[0].step === 'use' && breaks[0].key === K('w.out') && cmp.body.data.contract_diff.writes_removed[0] === K('w.out'), `breaks: ${short(cmp.body.data.contract_diff)}`);
    expectRefusal(await get(A, `/v1/workflows/${READER}/steps/use/compare`), 400, 'NOT_A_SUBFLOW_STEP');
    const refused = await put(A, `/v1/workflows/${READER}`, readerDef({ version: 2 }));
    expectRefusal(refused, 409, 'CONTRACT_BROKEN');
    assert(refused.body.error.details.subflows[0].contract_diff.breaks[0].step === 'use', `the refusal's diff: ${short(refused.body.error.details)}`);
    assert((await get(A, `/v1/workflows/${READER}`)).body.data.steps[0].action.version === 1, 'nothing was saved');
    const ok = await save(A, READER, { ...readerDef({ version: 2 }), accept_contract_change: true });
    assert(ok.steps[0].action.version === 2 && ok.subflows[0].contract_diff.breaks.length === 1 && ok.accept_contract_change === undefined, `accepted: ${short(ok.subflows[0])}`);
    const agent = await makeAgent(BASE, A, ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'], `sfagent${STAMP}`);
    const s = await openSession(BASE, agent.token, 'e2e-workflow-subflows');
    const mcp = await callTool(s, 'aimeat_workflow_compare', { id: READER, step_id: 'run', version: 1 });
    assert(!mcp.isError && JSON.parse(mcp.text).contract_diff.from_version === 2, `compare over MCP: ${mcp.text}`);
});

await test('fork copies a version into a new workflow of the caller, a parent binds to the copy, and a taken id is refused (REST and MCP)', async () => {
    const copy = `sf-copy-${STAMP}`;
    const f = await post(A, `/v1/workflows/${WRITER}/fork`, { new_id: copy, version: 1 });
    assert(f.status === 200 && f.body.data.forked_from.version === 1 && f.body.data.version === 1, `fork: ${short(f.body)}`);
    const read = (await get(A, `/v1/workflows/${copy}`)).body.data;
    assert(read.steps[0].action.answer_to_key === K('w.out'), `the copy holds v1: ${short(read.steps[0])}`);
    const bound = await save(A, READER, base([sub('run', copy), ask('use', K('w.used'), 'use', { after: ['run'], required_to_function: { kind: 'deterministic', key: K('w.out'), op: 'nonempty' } })]));
    assert(bound.subflows[0].workflow === copy && bound.subflows[0].version === 1, `bound to the copy: ${short(bound.subflows)}`);
    expectRefusal(await post(A, `/v1/workflows/${WRITER}/fork`, { new_id: copy }), 409, 'ID_TAKEN');
    expectRefusal(await post(A, `/v1/workflows/${WRITER}/fork`, { new_id: 'X' }), 400, 'INVALID_INPUT');
    const agent = await makeAgent(BASE, A, ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'], `sffork${STAMP}`);
    const s = await openSession(BASE, agent.token, 'e2e-workflow-subflows');
    const mcp = await callTool(s, 'aimeat_workflow_fork', { id: WRITER, new_id: `${copy}-2` });
    assert(!mcp.isError && JSON.parse(mcp.text).forked_from.version === 2, `fork over MCP: ${mcp.text}`);
    const taken = await callTool(s, 'aimeat_workflow_fork', { id: WRITER, new_id: copy });
    assert(taken.isError === true && taken.text.startsWith('ID_TAKEN:'), `a taken id over MCP: ${taken.text}`);
    // Read-back (Rule 2b, 2026-12-14): A reads the MCP copy on REST, holding the version 2 it was forked from.
    const mcpCopy = await get(A, `/v1/workflows/${copy}-2`);
    const writerV2 = (await get(A, `/v1/workflows/${WRITER}`)).body.data;
    assert(mcpCopy.status === 200 && mcpCopy.body.data.version === 1 && sameJson(mcpCopy.body.data.steps, writerV2.steps),
        `A's REST read of the MCP copy: ${mcpCopy.status} ${short(mcpCopy.body.data?.steps ?? mcpCopy.body.error)}`);
    // Refusal: B's agent names A's workflow; A's workflows are not in B's keyspace, and no copy appears under A.
    const bAgent = await makeAgent(BASE, B, ['workflow:read', 'workflow:write'], `sfforkb${STAMP}`);
    const theirs = await callTool(await openSession(BASE, bAgent.token, 'e2e-workflow-subflows-b'), 'aimeat_workflow_fork', { id: WRITER, new_id: `${copy}-3` });
    assert(theirs.isError === true, `B's agent forked A's workflow: ${theirs.text.slice(0, 200)}`);
    assert((await get(A, `/v1/workflows/${copy}-3`)).status === 404, 'a copy appeared under A after B\'s refused fork');
    assert((await get(B, `/v1/workflows/${copy}-3`)).status === 404, 'B holds a copy of A\'s workflow');
});

await test('a cycle A → B → A and a sixth level of sub-workflows are refused at save', async () => {
    const a = `sf-cyca-${STAMP}`; const b = `sf-cycb-${STAMP}`;
    await save(A, a, base([ask('ask', K('cyc.{run}'))]));
    await save(A, b, base([sub('run', a)]));
    const cycle = await put(A, `/v1/workflows/${a}`, base([ask('ask', K('cyc.{run}')), sub('run', b, {}, { after: ['ask'] })]));
    expectRefusal(cycle, 400, 'SUBFLOW_TREE');
    assert(cycle.body.error.message.includes(`${a} → ${b} → ${a}`), `the cycle is named: ${cycle.body.error.message}`);
    await save(A, `sf-d0-${STAMP}`, base([ask('ask', K('d.{run}'))]));
    for (let i = 1; i <= 5; i++) await save(A, `sf-d${i}-${STAMP}`, base([sub('run', `sf-d${i - 1}-${STAMP}`)]));
    const deep = await put(A, `/v1/workflows/sf-d6-${STAMP}`, base([sub('run', `sf-d5-${STAMP}`)]));
    expectRefusal(deep, 400, 'SUBFLOW_TREE');
    assert(/more than 5 levels/.test(deep.body.error.message), `depth: ${deep.body.error.message}`);
    expectRefusal(await put(A, `/v1/workflows/sf-ws-${STAMP}`, base([sub('run', a, { ws: 'ws-elsewhere' })])), 400, 'SUBFLOW_INVALID');
});

await test('cancelling the parent cancels its child', async () => {
    const rid = await start(A, PARENT);
    const kid = (await until(() => runOf(A, PARENT, rid), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
    await until(() => runOf(A, CHILD, kid.runId), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert((await post(A, `/v1/workflows/${PARENT}/runs/${rid}/cancel`)).status === 200, 'cancel the parent');
    const c = await until(() => runOf(A, CHILD, kid.runId), r => r?.status === 'cancelled', 'the child was not cancelled');
    assert(c.steps.ask.state === 'skipped', `the child: ${short(c.steps)}`);
});

await test('the parent\'s cap covers the tree: the child\'s paid call that does not fit does not start, and both stop', async () => {
    const kid = `sf-paidkid-${STAMP}`; const p = `sf-paidparent-${STAMP}`;
    await save(A, kid, base([{ id: 'write', description: { en_US: 'w' }, required_to_function: 'none', timeout_min: 5, action: { kind: 'ai', prompt: 'Write.', result_to_key: K('pk.{run}') } }]));
    await save(A, p, base([
        { id: 'draft', description: { en_US: 'd' }, required_to_function: 'none', timeout_min: 5, action: { kind: 'ai', prompt: 'Draft.', result_to_key: K('pd.{run}') } },
        sub('run', kid, {}, { after: ['draft'] }),
    ], { maxCostUsd: 0.01 }));
    const calls = ai.requestsFor('chat').length;
    const rid = await start(A, p);
    const end = await until(() => runOf(A, p, rid), ended, 'the parent did not end');
    assert(end.status === 'stopped' && /^cost-cap-reached/.test(end.reason ?? ''), `the parent stopped at its cap: ${short({ status: end.status, reason: end.reason })}`);
    const child = await runOf(A, kid, end.steps.run.child.runId);
    assert(child.status === 'stopped' && child.treeCost?.capUsd === 0.01 && child.steps.write.state !== 'green', `the child stopped: ${short({ status: child.status, treeCost: child.treeCost, write: child.steps.write })}`);
    assert(end.steps.run.failure?.code === 'CHILD_STOPPED', `the step: ${short(end.steps.run.failure)}`);
    assert(ai.requestsFor('chat').length - calls === 1, `only the parent's call went out: ${ai.requestsFor('chat').length - calls}`);
});

await test('a tree of fan-outs never spends past the top\'s cap, however many runs ask at once', async () => {
    const leaf = `sf-tleaf-${STAMP}`; const mid = `sf-tmid-${STAMP}`; const top = `sf-ttop-${STAMP}`;
    const vars = [{ name: 'list', type: 'string', description: { en_US: 'l' }, default: '["a","b","c"]' }, { name: 'item', type: 'string', description: { en_US: 'i' }, default: 'a' }];
    const fan = (child: string) => sub('each', child, { vars: { item: '{x}' } }, { for_each: { from_var: 'list', as: 'x', max: 3 } });
    await save(A, leaf, base([{ id: 'write', description: { en_US: 'w' }, required_to_function: 'none', timeout_min: 5, action: { kind: 'ai', prompt: 'Write {item}.', result_to_key: K('tl.{run}') } }], { vars }));
    await save(A, mid, base([fan(leaf)], { vars, maxCostUsd: 5 }));
    await save(A, top, base([fan(mid)], { vars, maxCostUsd: 0.05 }));
    const calls = ai.requestsFor('chat').length;
    const rid = await start(A, top);
    const end = await until(() => runOf(A, top, rid), ended, 'the top run did not end', 240);
    const made = ai.requestsFor('chat').length - calls;
    // Nine leaves at a cent each; the top's cap pays for five, and no call starts that does not fit.
    assert(made <= 5 && made >= 1, `paid calls: ${made}`);
    assert(end.status === 'stopped', `the top stopped at its cap: ${short({ status: end.status, reason: end.reason })}`);
    const row = await runOf(A, top, rid);
    assert((row.treeLedger?.spentUsd ?? 0) <= 0.05 + 1e-9, `the tree spent: ${short(row.treeLedger)}`);
});

await test('a child\'s judge calls are held against the top\'s cap too: the one that would pass it does not go', async () => {
    const kid = `sf-judgekid-${STAMP}`; const p = `sf-judgetop-${STAMP}`;
    const judge = (ask: string) => ({ kind: 'llm', key: K('jk.{run}'), ask });
    await save(A, kid, base([{ id: 'write', description: { en_US: 'w' }, required_to_function: 'none', timeout_min: 5,
        action: { kind: 'ai', prompt: 'Write.', result_to_key: K('jk.{run}') }, success_signal: { all: [judge('Is it good?'), judge('Is it short?')] } }], { llm: { approved: true } }));
    await save(A, p, base([sub('run', kid)], { maxCostUsd: 0.025 }));
    const calls = ai.requestsFor('chat').length;
    const rid = await start(A, p);
    const end = await until(() => runOf(A, p, rid), ended, 'the top run did not end');
    const made = ai.requestsFor('chat').length - calls;
    // The step's call and the first judge call fit (2 cents of 2.5); the second judge call would pass the cap.
    assert(made === 2, `paid calls: ${made}`);
    assert(end.status === 'stopped', `the top stopped at its cap: ${short({ status: end.status, reason: end.reason })}`);
    assert((end.treeLedger?.spentUsd ?? 1) <= 0.025 + 1e-9, `the tree spent: ${short(end.treeLedger)}`);
});

await test('cancelling the parent\'s step through a join cancels its child at once, while the parent runs on', async () => {
    const p = `sf-join-${STAMP}`;
    await save(A, p, base([
        sub('slow', CHILD), ask('fast', K('j.fast.{run}'), 'Fast?'),
        ask('next', K('j.next.{run}'), 'Next?', { after: ['slow', 'fast'], join: { mode: 'any', rest: 'cancel' } }),
    ]));
    const rid = await start(A, p);
    const kid = (await until(() => runOf(A, p, rid), r => !!r?.steps?.slow?.child?.runId && r.steps.fast?.state === 'waiting-human', 'no child')).steps.slow.child;
    await until(() => runOf(A, CHILD, kid.runId), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert((await post(A, `/v1/workflows/${p}/runs/${rid}/steps/fast/answer`, { picks: ['y'] })).status === 200, 'answer fast');
    const mid = await until(() => runOf(A, p, rid), r => r?.steps?.next?.state === 'waiting-human', 'the join did not hold');
    assert(mid.status === 'waiting-step' && mid.steps.slow.state === 'skipped', `the parent runs on: ${short(mid.steps.slow)}`);
    await until(() => runOf(A, CHILD, kid.runId), r => r?.status === 'cancelled', 'the child was not cancelled at once');
    assert((await post(A, `/v1/workflows/${p}/runs/${rid}/cancel`)).status === 200, 'cleanup');
});

await test('deleting a workflow with its runs cancels a run in flight first, and with it the child run it started', async () => {
    const p = `sf-del-${STAMP}`;
    await save(A, p, base([sub('run', CHILD)]));
    const rid = await start(A, p);
    const kid = (await until(() => runOf(A, p, rid), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
    await until(() => runOf(A, CHILD, kid.runId), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    const del = await json(`${BASE}/v1/workflows/${p}?with_runs=true`, { method: 'DELETE', headers: bearer(A.token) });
    assert(del.status === 200, `delete: ${del.status} ${short(del.body)}`);
    await until(() => runOf(A, CHILD, kid.runId), r => r?.status === 'cancelled', 'the child of a deleted run still runs');
});

const FANKID = `sf-fankid-${STAMP}`;
/** A parent over two child runs that is done with the first: the second child still asks. */
async function doneWithOne(p: string): Promise<{ rid: string; kid: string }> {
    await save(A, FANKID, base([ask('ask', K('goon.{run}'), 'Ok for {item}?')], { vars: [{ name: 'item', type: 'string', description: { en_US: 'i' }, default: 'a' }] }));
    await save(A, p, base([sub('fan', FANKID, { vars: { item: '{x}' } }, { for_each: { from_var: 'list', as: 'x', max: 5, join: { mode: 'any', rest: 'continue' } } })],
        { vars: [{ name: 'list', type: 'string', description: { en_US: 'a JSON list' }, default: '["a","b"]' }] }));
    const rid = await start(A, p);
    const r = await until(() => runOf(A, p, rid), x => x?.steps?.fan?.branches?.length === 2 && x.steps.fan.branches.every((b: any) => b.child?.runId), 'two children did not start');
    const [first, kid] = r.steps.fan.branches.map((b: any) => b.child.runId as string);
    for (const k of [first, kid]) await until(() => runOf(A, FANKID, k), x => x?.steps?.ask?.state === 'waiting-human', 'a child did not ask');
    assert((await post(A, `/v1/workflows/${FANKID}/runs/${first}/steps/ask/answer`, { picks: ['y'] })).status === 200, 'answer the first child');
    const end = await until(() => runOf(A, p, rid), ended, 'the parent did not end with its first child');
    assert(end.status === 'done' && end.steps.fan.branches.map((b: any) => b.state).join(',') === 'green,dispatched', `the parent: ${short(end)}`);
    return { rid, kid };
}

await test('with rest continue the other child goes on when the parent is done, and its end reaches the parent', async () => {
    const p = `sf-goon-${STAMP}`;
    const { rid, kid } = await doneWithOne(p);
    const still = await runOf(A, FANKID, kid);
    assert(still.status === 'waiting-step' && still.steps.ask.state === 'waiting-human', `the other child goes on: ${short(still)}`);
    assert((await post(A, `/v1/workflows/${FANKID}/runs/${kid}/steps/ask/answer`, { picks: ['y'] })).status === 200, 'answer the other child');
    const after = await until(() => runOf(A, p, rid), r => r.steps.fan.branches[1].state !== 'dispatched', 'the parent did not see the other child end');
    assert(after.status === 'done' && after.steps.fan.state === 'green' && after.steps.fan.branches[1].state === 'green' && after.steps.fan.branches[1].child.status === 'done', `the parent: ${short(after)}`);
    assert((await runOf(A, FANKID, kid)).status === 'done', 'the other child is done');
});

await test('a cancel of a parent that is done ends the child that goes on; a delete with its runs does too', async () => {
    const p = `sf-goon-c-${STAMP}`;
    const { rid, kid } = await doneWithOne(p);
    assert((await post(A, `/v1/workflows/${p}/runs/${rid}/cancel`)).status === 200, 'cancel what goes on');
    await until(() => runOf(A, FANKID, kid), r => r?.status === 'cancelled', 'the child was not cancelled');
    const after = await runOf(A, p, rid);
    assert(after.status === 'done' && after.steps.fan.branches[1].state === 'skipped', `the parent stays done: ${short(after)}`);
    expectRefusal(await post(A, `/v1/workflows/${p}/runs/${rid}/cancel`), 409, 'RUN_NOT_CANCELLABLE');
    const d = `sf-goon-d-${STAMP}`;
    const second = await doneWithOne(d);
    assert((await json(`${BASE}/v1/workflows/${d}?with_runs=true`, { method: 'DELETE', headers: bearer(A.token) })).status === 200, 'delete with its runs');
    await until(() => runOf(A, FANKID, second.kid), r => r?.status === 'cancelled', 'the child of a deleted run still runs');
});

// ── a workspace parent, a child in another workspace ─────────────────────────
let org = ''; let ws1 = ''; let ws2 = '';
const qs = (w: string) => `?organism=${org}&ws=${w}`;
const KID = 'lapsi'; const MAIN = 'emo';
/** A workspace holds at least one space; the workflows' own spaces are added by the first workflow save. */
const TIETO = { name: 'tieto', schemaRef: 'schema:tieto@1', namespace: 'tieto', backing: 'memory', writeRole: 'member', mode: 'records' };

await test('setup: an organism with two workspaces, B reads the first only, D the second only; a child published in the second', async () => {
    const o = await post(A, '/v1/organisms', { name: `sf-${STAMP}`, description: 'sub-workflows', type: 'team', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}: ${short(o.body)}`);
    org = o.body.data.organism.id;
    for (const [n, set] of [['Yksi', (v: string) => { ws1 = v; }], ['Kaksi', (v: string) => { ws2 = v; }]] as const) {
        const w = await post(A, `/v1/organisms/${org}/workspaces`, { name: n, manifest: { objectTypes: [TIETO] } });
        assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
        set(w.body.data.ws);
    }
    for (const who of [B, D]) assert((await post(A, `/v1/organisms/${org}/members`, { ghii: who.name })).status === 201, 'member');
    assert((await post(A, `/v1/organisms/${org}/workspace-access/grant`, { ws: ws1, grantee: B.name, role: 'contributor' })).status === 200, 'grant B');
    assert((await post(A, `/v1/organisms/${org}/workspace-access/grant`, { ws: ws2, grantee: D.name, role: 'contributor' })).status === 200, 'grant D');
    const kid = base([{ id: 'ask', description: { en_US: 'ask' }, required_to_function: 'none', by: { owner: D.name },
        action: { kind: 'human-input', question: { prompt: 'Approve?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: `organism.${org}.w.${ws2}.shared.workflow-data.kid-{run}` } }]);
    await save(A, KID, kid, qs(ws2));
    assert((await post(A, `/v1/workflows/${KID}/publish${qs(ws2)}`)).status === 200, 'publish the child');
});

let teamRun = '';
let teamChild = '';
await test('a member who may not run the child\'s workspace cannot save such a parent; another organism is refused', async () => {
    expectRefusal(await put(B, `/v1/workflows/${MAIN}${qs(ws1)}`, base([sub('run', KID, { ws: ws2 })])), 403);
    expectRefusal(await put(A, `/v1/workflows/emo-x${qs(ws1)}`, base([sub('run', KID, { ws: ws2, organism: 'org-elsewhere' })])), 400, 'SUBFLOW_OTHER_ORGANISM');
    const o2 = await post(A, '/v1/organisms', { name: `sf2-${STAMP}`, description: 'another', type: 'team', visibility: 'private' });
    const w9 = await post(A, `/v1/organisms/${o2.body.data.organism.id}/workspaces`, { name: 'Muu', manifest: { objectTypes: [TIETO] } });
    const ws9 = w9.body.data.ws;
    await save(A, 'kauko', base([ask('ask', `organism.${o2.body.data.organism.id}.w.${ws9}.shared.workflow-data.k-{run}`, 'x', { by: { owner: A.name } })]), `?organism=${o2.body.data.organism.id}&ws=${ws9}`);
    assert((await post(A, `/v1/workflows/kauko/publish?organism=${o2.body.data.organism.id}&ws=${ws9}`)).status === 200, 'publish in the other organism');
    // A workspace of another organism named without its organism is no workspace of this one: refused as one the saver may not run.
    expectRefusal(await put(A, `/v1/workflows/emo-y${qs(ws1)}`, base([sub('run', 'kauko', { ws: ws9 })])), 403, 'ACCESS_DENIED');
});

await test('a workspace parent runs the child in its own workspace, put to that workspace\'s doer, and goes green', async () => {
    const draft = await save(A, MAIN, base([sub('run', KID, { ws: ws2 })]), qs(ws1));
    assert(draft.subflows?.[0]?.ws === ws2 && draft.subflows[0].version === 1, `the draft's binding: ${short(draft.subflows)}`);
    assert((await post(A, `/v1/workflows/${MAIN}/publish${qs(ws1)}`)).status === 200, 'publish the parent');
    teamRun = await start(A, MAIN, qs(ws1));
    const w = await until(() => runOf(A, MAIN, teamRun, qs(ws1)), r => !!r?.steps?.run?.child?.runId, 'no child');
    assert(w.steps.run.child.ws === ws2, `the child is in workspace 2: ${short(w.steps.run.child)}`);
    teamChild = w.steps.run.child.runId;
    const c = await until(() => runOf(D, KID, teamChild, qs(ws2)), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
    assert(short(c.steps.ask.human.to) === short([D.name]), `put to the child's doer: ${short(c.steps.ask.human)}`);
    assert((await post(D, `/v1/workflows/${KID}/runs/${teamChild}/steps/ask/answer${qs(ws2)}`, { picks: ['y'] })).status === 200, 'D answers');
    const end = await until(() => runOf(A, MAIN, teamRun, qs(ws1)), ended, 'the parent did not end');
    assert(end.status === 'done' && end.steps.run.state === 'green', `the parent: ${short(end.steps)}`);
});

await test('a member of the parent\'s workspace sees the child\'s id and status, never the child\'s run or log', async () => {
    const log = await get(B, `/v1/workflows/${MAIN}/runs/${teamRun}/log${qs(ws1)}`);
    assert(log.status === 200, `B reads the parent's log: ${log.status}`);
    const ev = log.body.data.events.filter((e: any) => e.kind.startsWith('child-'));
    assert(ev.length === 2 && ev[0].detail.child_run === teamChild && ev[1].detail.status === 'done', `the child events: ${short(ev)}`);
    for (const r of [await get(B, `/v1/workflows/${KID}/runs/${teamChild}${qs(ws2)}`), await get(B, `/v1/workflows/${KID}/runs/${teamChild}/log${qs(ws2)}`)]) {
        assert(r.status === 403, `B read the child's run: ${r.status} ${short(r.body)}`);
    }
});

await test('compare and fork are refused to a caller who does not read the workflow, to an agent without workflow:write, and with no session', async () => {
    // D reads workspace 2 and not workspace 1, which holds the parent.
    expectRefusal(await get(D, `/v1/workflows/${MAIN}/steps/run/compare${qs(ws1)}`), 403, 'ACCESS_DENIED');
    expectRefusal(await post(D, `/v1/workflows/${MAIN}/fork${qs(ws1)}`, { new_id: 'emo-kopio' }), 403, 'ACCESS_DENIED');
    // B reads the parent, and not the child's workspace: the comparison reads the child's definition, so it is refused.
    expectRefusal(await get(B, `/v1/workflows/${MAIN}/steps/run/compare${qs(ws1)}`), 403, 'ACCESS_DENIED');
    // Another person's own workflow is not found from their account.
    expectRefusal(await get(B, `/v1/workflows/${PARENT}/steps/run/compare`), 404, 'NOT_FOUND');
    const reader = await makeAgent(BASE, A, ['workflow:read'], `sfread${STAMP}`);
    expectRefusal(await post(reader as unknown as Who, `/v1/workflows/${WRITER}/fork`, { new_id: `sf-nope-${STAMP}` }), 403);
    // With no session: 401, or with anonymous mode on, the shared anonymous identity, which holds neither word.
    for (const r of [
        await json(`${BASE}/v1/workflows/${WRITER}/fork`, { method: 'POST', body: JSON.stringify({ new_id: `sf-anon-${STAMP}` }) }),
        await json(`${BASE}/v1/workflows/${READER}/steps/run/compare`),
    ]) assert(r.status === 401 || r.status === 403 || r.status === 404, `no session: ${r.status} ${short(r.body)}`);
    assert((await get(A, `/v1/workflows/sf-nope-${STAMP}`)).status === 404, 'the refused fork wrote nothing');
});

await test('a member who starts the parent cannot run the child through it: the step fails CHILD_DENIED', async () => {
    const rid = await start(B, MAIN, qs(ws1));
    const end = await until(() => runOf(B, MAIN, rid, qs(ws1)), ended, 'the parent did not end');
    assert(end.steps.run.state === 'output-red' && end.steps.run.failure?.code === 'CHILD_DENIED' && !end.steps.run.child.runId, `the step: ${short(end.steps.run)}`);
});

await test('a member who may not run workflows of another workspace is refused alike, whether or not it holds the workflow named', async () => {
    const exists = await put(B, `/v1/workflows/emo-b1${qs(ws1)}`, base([sub('run', KID, { ws: ws2 })]));
    const missing = await put(B, `/v1/workflows/emo-b2${qs(ws1)}`, base([sub('run', 'olematon', { ws: ws2 })]));
    expectRefusal(exists, 403);
    expectRefusal(missing, 403);
    assert(exists.body.error.code === missing.body.error.code, `the two refusals differ: ${exists.body.error.code} / ${missing.body.error.code}`);
    assert(!/olematon|lapsi/.test(missing.body.error.message.replace(/"(olematon|lapsi)"/g, '')), `the refusal says what the workspace holds: ${missing.body.error.message}`);
});

await test('an app starts a child as the app of the person who started it: in that person\'s workspace, not in one they may not run', async () => {
    // B's app. B reads and writes workspace 1, and nothing of workspace 2.
    const kid1 = base([{ id: 'ask', description: { en_US: 'ask' }, required_to_function: 'none', by: { owner: B.name },
        action: { kind: 'human-input', question: { prompt: 'Ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: `organism.${org}.w.${ws1}.shared.workflow-data.k1-{run}` } }]);
    await save(A, 'lapsi1', kid1, qs(ws1));
    assert((await post(A, `/v1/workflows/lapsi1/publish${qs(ws1)}`)).status === 200, 'publish lapsi1');
    await save(A, 'emo1', base([sub('run', 'lapsi1')]), qs(ws1));
    assert((await post(A, `/v1/workflows/emo1/publish${qs(ws1)}`)).status === 200, 'publish emo1');
    const appToken = await appGrantToken(B, `sfapp${STAMP}.html`, 'workflow:read workflow:write memory:read', '<!doctype html><html><body>sub-workflows</body></html>');
    const app: Who = { name: B.name, token: appToken };
    const ok = await start(app, 'emo1', qs(ws1));
    const here = await until(() => runOf(A, 'emo1', ok, qs(ws1)), r => !!r?.steps?.run?.child, 'no child');
    assert(!!here.steps.run.child.runId && !here.steps.run.child.failure, `the app's child in workspace 1 started: ${short(here.steps.run)}`);
    const there = await start(app, MAIN, qs(ws1));
    const end = await until(() => runOf(A, MAIN, there, qs(ws1)), ended, 'the parent did not end');
    assert(end.steps.run.failure?.code === 'CHILD_DENIED' && !end.steps.run.child.runId, `the app ran a child in workspace 2: ${short(end.steps.run)}`);
    assert((await post(A, `/v1/workflows/emo1/runs/${ok}/cancel${qs(ws1)}`)).status === 200, 'cleanup');
});

await test('a child in another workspace gives its parent no record of that workspace', async () => {
    const run = await runOf(A, MAIN, teamRun, qs(ws1));
    assert(run.steps.run.writes.every((k: string) => !k.includes(`.w.${ws2}.`)), `the parent keeps workspace 2's keys: ${short(run.steps.run.writes)}`);
});

await test('cleanup: the model settings and the fake endpoint', async () => {
    await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
    await ai.close();
});

// ── a restart on a node of its own ───────────────────────────────────────────
console.log(`\n=== A parent waiting for its child across a restart (own node on ${OWN_PORT}) ===\n`);

const OWN = `http://127.0.0.1:${OWN_PORT}`;
const NODE_ID = `aimeat-test-001-sf${STAMP}`;
const db = await ownNodeDb(`sf-${OWN_PORT}`);
let node: ChildProcess | null = null;
let nodeLog = '';

function nodeEnv(): NodeJS.ProcessEnv {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete env[k];
    Object.assign(env, db.env, {
        AIMEAT_PORT: String(OWN_PORT), AIMEAT_NODE_ID: NODE_ID, AIMEAT_ADMIN_PASSWORD: `Sf-Admin-${STAMP}-Pw!`,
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
    await waitForServer(node, OWN, { label: 'the sub-workflows node' });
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
async function withStorage<T>(fn: (s: Awaited<ReturnType<typeof createStorage>>) => Promise<T>): Promise<T> {
    const storage = db.provider === 'postgres-kysely'
        ? await createStorage({ provider: 'postgres-kysely', dbUrl: db.dbUrl })
        : await createStorage({ provider: 'sqlite', sqlitePath: db.sqlitePath });
    try { return await fn(storage); } finally { await (storage as unknown as { close?: () => unknown }).close?.(); }
}

try {
    await startNode();
    const alice = await registerOwner(OWN, `sfown${STAMP}`);
    const who: Who = { name: alice.name, token: alice.token };
    await save(who, 'kid', base([ask('ask', 'own.{run}', 'Ok?')]), '', OWN);
    await save(who, 'mom', base([sub('run', 'kid')]), '', OWN);

    await test('a parent waiting for its child goes on after a restart', async () => {
        const rid = await start(who, 'mom', '', OWN);
        const kid = (await until(() => runOf(who, 'mom', rid, '', OWN), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
        await until(() => runOf(who, 'kid', kid.runId, '', OWN), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
        await stopNode();
        await startNode();
        const after = await until(() => runOf(who, 'mom', rid, '', OWN), r => !!r, 'the parent after the restart');
        assert(after.status === 'waiting-step' && after.steps.run.state === 'dispatched', `still waiting: ${short(after.steps)}`);
        assert((await post(who, `/v1/workflows/kid/runs/${kid.runId}/steps/ask/answer`, { picks: ['y'] }, OWN)).status === 200, 'answer the child');
        const end = await until(() => runOf(who, 'mom', rid, '', OWN), ended, 'the parent did not end');
        assert(end.status === 'done' && end.steps.run.state === 'green', `the parent: ${short(end.steps)}`);
    });

    await test('a child that ended while the node was down is settled when it starts', async () => {
        const rid = await start(who, 'mom', '', OWN);
        const kid = (await until(() => runOf(who, 'mom', rid, '', OWN), r => !!r?.steps?.run?.child?.runId, 'no child')).steps.run.child;
        await until(() => runOf(who, 'kid', kid.runId, '', OWN), r => r?.steps?.ask?.state === 'waiting-human', 'the child did not ask');
        await stopNode();
        const holder = `${who.name}@${NODE_ID}`;
        await withStorage(async (s) => {
            const row = await s.getWorkflowRun(holder, kid.runId);
            assert(row !== null && row.runId === kid.runId, 'the child row');
            const at = new Date().toISOString();
            const value = row.value as any;
            value.status = 'done'; value.endedAt = at; value.steps.ask.state = 'green'; value.steps.ask.endedAt = at;
            assert(await s.putWorkflowRun({ ...row, status: 'done', endedAt: at, value, version: row.version + 1, updatedAt: at }, row.version), 'the child ended');
        });
        await startNode();
        const end = await until(() => runOf(who, 'mom', rid, '', OWN), ended, 'the parent did not settle its child at the start');
        assert(end.status === 'done' && end.steps.run.child.status === 'done', `the parent: ${short(end.steps)}`);
    });
} catch (err) {
    await test('setup: the sub-workflows node starts', () => { assert(false, `${(err as Error).message}\n${nodeLog.slice(-3000)}`); });
} finally {
    await stopNode();
}

finish();
