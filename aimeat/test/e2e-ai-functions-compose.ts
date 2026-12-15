/**
 * @file test/e2e-ai-functions-compose.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions, phase 2, end to end: the callers and the composition (design spec
 *   doc-mxjp18xajruw section 28, row 2). Done when a workflow calls a function that calls another
 *   function, and an update of the inner one moves the outer one's lock only after the outer one's
 *   tests pass.
 *
 *   NOTHING INSIDE THE NODE IS MOCKED. A local OpenAI-compatible stub stands in for the provider
 *   (test/helpers/fake-ai-provider.ts); each prompt carries a marker, and the stub answers by it,
 *   so which version of which function reached a model is read off the wire.
 *
 *   WHAT IS PROVEN, by area:
 *     1  a function step in a workflow, bound to the function's version at save
 *     2  a function whose body is that workflow, locking the inner function: create-time checks
 *        (an unknown workflow version, an unknown call, a cycle)
 *     3  a workflow calling the outer function calling the inner one: the answer, and the trace of
 *        a dry run
 *     4  the update plan: a passing new version moves the lock, a failing one does not and says why
 *     5  compare_version, check_output and the prompt export
 *     6  an extension: ctx.ai.fn, an extension body, and a call its function does not declare
 *     7  a schedule of kind function
 *     8  who: another account cannot reach a private function, an agent without ai:use cannot run
 *        one, and a function step's input_key is read with the run principal's classification
 *        reader (security review of phase 2, finding 1)
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-functions-compose.ts
 * @version-history
 *   2026-12-15 — Rule 2b: a workflow refused at save reads back as not stored.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { startAiStubNode, stopAiStubNode } from './helpers/ai-provider-stub-node.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider, type RecordedRequest } from './helpers/fake-ai-provider.js';
import { ownerSignIn, setupOperator } from './helpers/owner-login.js';
import { test, assert, json as harnessJson, finish } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

// 28470/28471 are this suite's own pair (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_AI_FUNCTIONS_COMPOSE_PORT ?? '28470';
const BASE = `http://localhost:${PORT}`;
const STUB_PORT = parseInt(process.env.E2E_AI_FUNCTIONS_COMPOSE_UPSTREAM_PORT ?? '28471', 10);
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const json = (path: string, opts: RequestInit = {}) => harnessJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 500);
const q = (s: string) => encodeURIComponent(s);

interface Owner { name: string; ghii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
    const name = `aifc${label}${Date.now()}`.toLowerCase();
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'AI fn compose', password: 'AiFnTest1234' }) });
    assert(reg.status === 201, `ghii ${err(reg)}`);
    const tok = await ownerSignIn(BASE, name, 'AiFnTest1234');
    assert(tok.status === 200 && tok.body?.data?.token, `token ${tok.status}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

async function pointAtStub(owner: Owner, provider: FakeAiProvider): Promise<void> {
    const r = await json('/v1/memory', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: `stub/${owner.name}`, daily_budget_usd: 50 } }),
    });
    assert(r.status === 201, `settings ${err(r)}`);
}

const IO = {
    input: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 } } },
    output: { type: 'object', required: ['upper'], properties: { upper: { type: 'string' } } },
};
const inner = (name: string, version: string, marker: string) => ({ name, version, title: 'Huuda', summary: 'Capital letters.', prompt: `${marker} Write the text in capital letters.`, ...IO });
const create = (token: string, fn: Record<string, unknown>) => json('/v1/capabilities', { method: 'POST', headers: auth(token), body: JSON.stringify({ name: String(fn.title ?? fn.name), summary: String(fn.summary ?? 'x'), visibility: 'private', function: fn }) });
const publish = (token: string, id: string, fn: Record<string, unknown>) => json(`/v1/capabilities/${q(id)}`, { method: 'PUT', headers: auth(token), body: JSON.stringify({ function: fn }) });
const invoke = (token: string, id: string, body: Record<string, unknown>) => json(`/v1/capabilities/${q(id)}/invoke`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const detail = async (token: string, id: string) => (await json(`/v1/capabilities/${q(id)}`, { headers: auth(token) })).body?.data?.function;
const wf = (steps: unknown[], vars: unknown[] = []) => ({ title: { en_US: 'compose' }, description: { en_US: 'compose' }, trigger: { kind: 'manual' }, vars, on_step_fail: 'inspect', steps });
const fnStep = (id: string, fn: string, input: Record<string, unknown>, out: string, version?: string) => ({
    id, description: { en_US: id }, required_to_function: 'none', timeout_min: 5,
    action: { kind: 'function', function: fn, input, result_to_key: out, ...(version ? { version } : {}) },
});
const carries = (m: string) => (r: RecordedRequest) => r.body.includes(m);
const sentWith = (p: FakeAiProvider, m: string) => p.requestsFor('chat').filter(carries(m)).length;

async function runToEnd(token: string, id: string): Promise<any> {
    const r = await json(`/v1/workflows/${id}/run`, { method: 'POST', headers: auth(token), body: JSON.stringify({ mode: 'full', target: 'live' }) });
    assert(r.status === 200, `run ${err(r)}`);
    const runId = r.body.data.runId ?? r.body.data.run_id;
    for (let i = 0; i < 120; i++) {
        const g = await json(`/v1/workflows/${id}/runs/${runId}`, { headers: auth(token) });
        const run = g.body?.data;
        if (run && run.status !== 'running' && run.status !== 'waiting-step') return run;
        await sleep(250);
    }
    throw new Error(`run ${runId} of ${id} did not end`);
}

async function planFor(token: string, outerId: string, to: string): Promise<any> {
    for (let i = 0; i < 80; i++) {
        const fn = await detail(token, outerId);
        const plan = (fn?.update_plans ?? []).find((p: any) => p.to === to);
        if (plan && plan.status !== 'running') return { plan, fn };
        await sleep(250);
    }
    throw new Error(`the update plan to ${to} did not end`);
}

(async () => {
    console.log('\n── AI functions, phase 2: callers and composition ──');
    const provider = await startFakeAiProvider(STUB_PORT);
    // Each prompt names its version; a good one answers in capitals, the bad one backwards.
    provider.setDefault('chat', r => r.body.includes('MARK-BAD') ? chatJson('{"upper":"dlrow olleh"}')
        : r.body.includes('MARK-') ? chatJson('{"upper":"HELLO WORLD"}') : chatJson('{"note":"the stub default"}'));
    const server = await startAiStubNode(PORT, BASE);
    try {
        const alice = await setupOwner('a');
        const bob = await setupOwner('b');
        await pointAtStub(alice, provider);
        await pointAtStub(bob, provider);
        const noAi = (await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: `aifcn${Date.now()}`, scopes: ['work:request'] })).token;
        const S = String(Date.now()).slice(-6);
        const INNER = `shout-${S}`; const OUTER = `outer-${S}`; const BODY = `body-${S}`; const TOP = `top-${S}`;
        const iref = `aifn:${alice.name}/${INNER}`; const oref = `aifn:${alice.name}/${OUTER}`;
        let bodyVersion = 0;
        const outerDef = (extra: Record<string, unknown> = {}) => ({
            name: OUTER, version: '1.0.0', title: 'Huuda työnkulussa', summary: 'Runs the shout workflow.', ...IO,
            body: { kind: 'workflow', workflow: BODY, version: bodyVersion, output_key: `fc.${BODY}.{run}.out` },
            calls: [{ function: iref, version: '1.0.0' }], ...extra,
        });

        // ── 1. the workflow step ─────────────────────────────────────────────────
        await test('1a. A function step saved without a version is bound to the function\'s version then', async () => {
            assert((await create(alice.token, inner(INNER, '1.0.0', 'MARK-I1'))).status === 201, 'inner');
            const r = await json(`/v1/workflows/${BODY}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify(wf([fnStep('call', iref, { text: '{text}' }, `fc.${BODY}.{run}.out`)], [{ name: 'text', type: 'string', description: { en_US: 't' }, default: 'x' }])) });
            assert(r.status === 200, `save ${err(r)}`);
            bodyVersion = r.body.data.version;
            const step = r.body.data.steps.find((s: any) => s.id === 'call');
            assert(step.action.version === '1.0.0' && typeof bodyVersion === 'number', `bound ${JSON.stringify(step.action)} v${bodyVersion}`);
        });

        await test('1b. A function step that names a function nobody may reach is refused at save', async () => {
            const r = await json(`/v1/workflows/bad-${S}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify(wf([fnStep('call', `aifn:${bob.name}/nothing`, {}, 'fc.bad.{run}')])) });
            assert(r.status === 400 && JSON.stringify(r.body).includes('No AI function'), `save ${err(r)}`);
            const read = await json(`/v1/workflows/bad-${S}`, { headers: auth(alice.token) });
            assert(read.status === 404, `the refused workflow is not stored: ${read.status}`);
        });

        // ── 2. the outer function and its create-time checks ─────────────────────
        await test('2a. A function whose body is a workflow version that is not kept is refused, so is an unknown call', async () => {
            const gone = await create(alice.token, { ...outerDef(), name: `gone-${S}`, body: { kind: 'workflow', workflow: BODY, version: 99, output_key: 'fc.{run}' } });
            assert(gone.status === 400 && gone.body?.error?.code === 'WORKFLOW_VERSION_NOT_FOUND', `version ${err(gone)}`);
            const unknown = await create(alice.token, { ...outerDef(), name: `unk-${S}`, calls: [{ function: `aifn:${alice.name}/nobody-${S}`, version: '1.0.0' }] });
            assert(unknown.status === 400 && unknown.body?.error?.code === 'CALL_NOT_FOUND', `call ${err(unknown)}`);
            const kept = await create(alice.token, { ...outerDef(), name: `old-${S}`, calls: [{ function: iref, version: '7.0.0' }] });
            assert(kept.status === 400 && kept.body?.error?.code === 'CALL_VERSION_NOT_FOUND', `kept ${err(kept)}`);
        });

        await test('2b. The outer function is made with the lock; a function that names itself is a cycle', async () => {
            const r = await create(alice.token, outerDef());
            assert(r.status === 201, `outer ${err(r)}`);
            const self = await publish(alice.token, oref, { ...outerDef(), version: '1.0.1', calls: [{ function: iref, version: '1.0.0' }, { function: oref, version: '1.0.0' }] });
            assert(self.status === 409 && self.body?.error?.code === 'FUNCTION_CYCLE', `cycle ${err(self)}`);
            const fn = await detail(alice.token, oref);
            assert(fn.current === '1.0.0' && fn.dependencies?.calls?.[0]?.version === '1.0.0', `outer ${JSON.stringify(fn?.dependencies)}`);
            const innerFn = await detail(alice.token, iref);
            assert(innerFn.dependencies?.called_by?.some((c: any) => c.id === oref), `called_by ${JSON.stringify(innerFn?.dependencies)}`);
        });

        // ── 3. a workflow → the outer function → the inner function ──────────────
        await test('3a. A workflow calls the outer function, whose workflow calls the inner one: the answer lands at the step\'s key', async () => {
            const save = await json(`/v1/workflows/${TOP}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify(wf([fnStep('outer', oref, { text: 'hello world' }, `fc.${TOP}.{run}.out`)])) });
            assert(save.status === 200, `save top ${err(save)}`);
            const before = sentWith(provider, 'MARK-I1');
            const run = await runToEnd(alice.token, TOP);
            assert(run.status === 'done' && run.steps.outer.state === 'green', `top ${run.status} ${JSON.stringify(run.steps.outer).slice(0, 300)}`);
            const out = await json(`/v1/memory/${q(`fc.${TOP}.${run.runId}.out`)}`, { headers: auth(alice.token) });
            assert(out.body?.data?.value?.upper === 'HELLO WORLD', `output ${err(out)}`);
            assert(sentWith(provider, 'MARK-I1') === before + 1, 'the inner function asked the model once, at its locked 1.0.0');
            assert(sentWith(provider, 'hello world') >= 1, 'the input reached the inner function\'s model as data');
        });

        await test('3b. A dry run answers the trace: both functions, the inner one\'s messages, and no cache', async () => {
            const r = await invoke(alice.token, oref, { input: { text: 'dry' }, dry_run: true });
            assert(r.status === 200 && r.body.data.result?.upper === 'HELLO WORLD', `dry ${err(r)}`);
            const trace = r.body.data.function?.trace ?? [];
            assert(trace.length === 2 && trace[0].function === oref && trace[0].body === 'workflow' && trace[1].function === iref && trace[1].depth === 1, `trace ${JSON.stringify(trace).slice(0, 400)}`);
            assert(trace[1].sent?.system?.includes('MARK-I1') && trace[1].sent?.user?.includes('dry') && trace[1].fieldsSent?.[0] === 'text', 'what went to the model');
            assert(r.body.data.function.dry_run === true && typeof r.body.data.function.run_id === 'string', 'a workflow body names its run');
        });

        // ── 4. the update plan ──────────────────────────────────────────────────
        await test('4a. Without tests, a new inner version moves nothing and says so', async () => {
            assert((await publish(alice.token, iref, inner(INNER, '1.0.1', 'MARK-I2'))).status === 200, 'publish 1.0.1');
            const { plan, fn } = await planFor(alice.token, oref, '1.0.1');
            assert(plan.status === 'no-tests' && fn.current === '1.0.0' && fn.dependencies.calls[0].version === '1.0.0', `plan ${JSON.stringify(plan)}`);
        });

        await test('4b. With tests that pass, the next inner version moves the outer one\'s lock as a patch version', async () => {
            const set = await json(`/v1/evals/function/${OUTER}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ cases: [{ id: 'hello', prompt: JSON.stringify({ text: 'hello world' }), expect: [{ kind: 'contains', value: 'HELLO WORLD' }] }], repeats: 1 }) });
            assert(set.status === 200, `set ${err(set)}`);
            assert((await publish(alice.token, iref, inner(INNER, '1.0.2', 'MARK-I3'))).status === 200, 'publish 1.0.2');
            const { plan, fn } = await planFor(alice.token, oref, '1.0.2');
            assert(plan.status === 'moved' && plan.published === '1.0.1' && plan.passed === 1, `plan ${JSON.stringify(plan)}`);
            assert(fn.current === '1.0.1' && fn.dependencies.calls[0].version === '1.0.2', `outer ${fn.current} ${JSON.stringify(fn.dependencies.calls)}`);
            assert(sentWith(provider, 'MARK-I3') >= 1, 'the test ran the new inner version');
        });

        await test('4c. A new inner version that fails the outer one\'s tests leaves the lock, and the plan says which case', async () => {
            assert((await publish(alice.token, iref, inner(INNER, '1.0.3', 'MARK-BAD'))).status === 200, 'publish 1.0.3');
            const { plan, fn } = await planFor(alice.token, oref, '1.0.3');
            assert(plan.status === 'failed' && plan.passed === 0 && plan.failures?.[0]?.includes('hello'), `plan ${JSON.stringify(plan)}`);
            assert(fn.current === '1.0.1' && fn.dependencies.calls[0].version === '1.0.2', 'the lock stayed');
            const r = await invoke(alice.token, oref, { input: { text: 'hello world' } });
            assert(r.status === 200 && r.body.data.result.upper === 'HELLO WORLD', `the outer still runs the locked inner version: ${err(r)}`);
        });

        // ── 5. compare, check, export ───────────────────────────────────────────
        await test('5a. compare_version runs two versions on the same input and answers both', async () => {
            const r = await invoke(alice.token, iref, { input: { text: 'hello world' }, compare_version: '1.0.2' });
            assert(r.status === 200 && r.body.data.result.upper === 'dlrow olleh' && r.body.data.function.compare?.output?.upper === 'HELLO WORLD' && r.body.data.function.compare.version === '1.0.2', `compare ${err(r)}`);
        });

        await test('5b. check_output checks a pasted answer with no model call; the detail carries the exported prompt', async () => {
            const calls = provider.requestsFor('chat').length;
            const ok = await invoke(alice.token, iref, { check_output: 'Here: {"upper":"HI"}' });
            const bad = await invoke(alice.token, iref, { check_output: { lower: 'hi' } });
            assert(ok.status === 200 && ok.body.data.result.valid === true && bad.body.data.result.valid === false && bad.body.data.result.errors.length > 0, `check ${err(ok)} ${err(bad)}`);
            assert(provider.requestsFor('chat').length === calls, 'no model call');
            const both = await invoke(alice.token, iref, { check_output: {}, dry_run: true });
            assert(both.status === 400 && both.body?.error?.code === 'INVALID_INPUT', `both ${err(both)}`);
            const fn = await detail(alice.token, iref);
            assert(fn.prompt_export?.text?.includes('MARK-BAD') && fn.prompt_export.text.includes('JSON Schema'), 'the exported prompt');
        });

        // ── 6. an extension: ctx.ai.fn and an extension body ────────────────────
        const EXT = `aifcx${S}`;
        await test('6a. ctx.ai.fn runs a function from an extension, as its owner', async () => {
            const script = `export default async function(ctx, input){ var r = await ctx.ai.fn(${JSON.stringify(iref)}, { text: input.text }, { version: '1.0.2' }); return r.ok ? r.output : { upper: 'REFUSED:' + r.code }; }`;
            const manifest = JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'ctx.ai.fn e2e', author: 'e2e' }, capabilities: ['ai'], actions: [{ id: 'shout', method: 'POST', path: '/shout', script: 'shout' }] });
            const inst = await json('/v1/extensions', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ manifest, scripts: { shout: script } }) });
            assert(inst.status === 201, `install ${err(inst)}`);
            assert((await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(alice.token) })).status === 200, 'activate');
            const r = await json(`/v1/ext/${EXT}/shout`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ text: 'hello world' }) });
            assert(r.status === 200 && r.body.data.upper === 'HELLO WORLD', `ctx.ai.fn ${err(r)}`);
        });

        await test('6b. A function whose body is that action runs it, and a call the function does not declare is refused inside', async () => {
            const withLock = await create(alice.token, { name: `xbody-${S}`, version: '1.0.0', title: 'x', summary: 'x', ...IO, body: { kind: 'extension', extension: EXT, action: 'shout' }, calls: [{ function: iref, version: '1.0.0' }] });
            assert(withLock.status === 201, `create ${err(withLock)}`);
            const r = await invoke(alice.token, `aifn:${alice.name}/xbody-${S}`, { input: { text: 'hello world' } });
            // The lock says 1.0.0, so the action's own `version: '1.0.2'` is overruled: the answer is MARK-I1's.
            assert(r.status === 200 && r.body.data.result.upper === 'HELLO WORLD' && sentWith(provider, 'MARK-I1') >= 2, `locked ${err(r)}`);
            const undeclared = await create(alice.token, { name: `xbare-${S}`, version: '1.0.0', title: 'x', summary: 'x', ...IO, body: { kind: 'extension', extension: EXT, action: 'shout' } });
            assert(undeclared.status === 201, `create ${err(undeclared)}`);
            const u = await invoke(alice.token, `aifn:${alice.name}/xbare-${S}`, { input: { text: 'x' } });
            assert(u.status === 200 && u.body.data.result.upper === 'REFUSED:CALL_NOT_DECLARED', `undeclared ${err(u)}`);
        });

        // ── 7. a schedule ───────────────────────────────────────────────────────
        await test('7a. A schedule of kind function stores the function\'s output at its key when it fires', async () => {
            const key = `fc.sched.${S}.out`;
            const c = await json('/v1/schedules', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ kind: 'function', cron: '0 7 * * *', display_name: 'shout daily', function: iref, function_version: '1.0.2', input: { text: 'hello world' }, output_key: key }) });
            assert(c.status === 201, `schedule ${err(c)}`);
            const id = c.body.data.id ?? c.body.data.schedule?.id;
            const bad = await json('/v1/schedules', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ kind: 'function', cron: '0 7 * * *', display_name: 'bad', function: iref, input: { nope: 1 } }) });
            assert(bad.status === 400 && bad.body?.error?.code === 'INPUT_SHAPE', `input checked at create: ${err(bad)}`);
            const t = await json(`/v1/schedules/${id}/trigger`, { method: 'POST', headers: auth(alice.token), body: '{}' });
            assert(t.status === 200, `trigger ${err(t)}`);
            let value: any;
            for (let i = 0; i < 40 && !value; i++) { value = (await json(`/v1/memory/${q(key)}`, { headers: auth(alice.token) })).body?.data?.value; if (!value) await sleep(250); }
            assert(value?.upper === 'HELLO WORLD', `output ${JSON.stringify(value)}`);
        });

        // ── 8. who ──────────────────────────────────────────────────────────────
        await test('8a. Another account cannot reach a private function, and an agent without ai:use cannot run one', async () => {
            const b = await invoke(bob.token, oref, { input: { text: 'x' } });
            assert(b.status === 404, `bob ${err(b)}`);
            const n = await invoke(noAi, iref, { input: { text: 'x' } });
            assert(n.status === 403 && n.body?.error?.code === 'SCOPE_DENIED', `no ai:use ${err(n)}`);
            const wfStep = await json(`/v1/workflows/bobs-${S}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify(wf([fnStep('call', oref, { text: 'x' }, 'fc.bob.{run}')])) });
            assert(wfStep.status === 400, `bob's workflow cannot bind alice's private function: ${err(wfStep)}`);
            const read = await json(`/v1/workflows/bobs-${S}`, { headers: auth(bob.token) });
            assert(read.status === 404, `the refused workflow is not stored: ${read.status}`);
        });

        await test('8b. A function step\'s input_key hidden from the agent the run acts for ends the step red, and reaches no model', async () => {
            // Security review of phase 2, finding 1: the step read the record with no classification reader.
            const operator = await setupOperator(BASE, ADMIN_PW, `aifcop${Date.now()}`.toLowerCase());
            const on = await json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'classification.mode', value: 'all' }] }) });
            assert(on.status === 200, `classification on ${err(on)}`);
            const key = `fc.secret.${S}`;
            const w = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, visibility: 'private', value: { text: `SECRET-${S}` } }) });
            assert(w.status === 201, `write ${err(w)}`);
            const l = await json('/v1/classification/label', { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ kind: 'memory', key, owner: alice.ghii, label: 'luottamuksellinen' }) });
            assert(l.status === 200 && l.body.data.applied === true, `label ${err(l)}`);
            const agentName = `aifcc${Date.now() % 100000}`;
            const agent = (await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: agentName, scopes: ['workflow:write', 'workflow:read', 'work:request', 'ai:use', 'memory:read', 'memory:read-as-owner', 'memory:write'] })).token;
            const c = await json(`/v1/agents/${agentName}/clearance`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ clearance: 'sisainen' }) });
            assert(c.status === 200, `clearance ${err(c)}`);
            const id = `hidden-${S}`;
            const save = await json(`/v1/workflows/${id}`, { method: 'PUT', headers: auth(agent), body: JSON.stringify(wf([{ ...fnStep('call', iref, {}, `fc.hidden.${S}.{run}`, '1.0.2'), action: { kind: 'function', function: iref, version: '1.0.2', input_key: key, result_to_key: `fc.hidden.${S}.{run}` } }])) });
            assert(save.status === 200, `save ${err(save)}`);
            const run = await runToEnd(agent, id);
            assert(run.status !== 'done' && run.steps.call.state !== 'green', `the step did not run: ${run.status} ${JSON.stringify(run.steps.call).slice(0, 300)}`);
            assert(/hidden|clearance|CLASSIF/i.test(JSON.stringify(run.steps.call.failure ?? {})), `the failure names the hidden record: ${JSON.stringify(run.steps.call.failure)}`);
            assert(sentWith(provider, `SECRET-${S}`) === 0, 'the hidden record reached no model');
        });
    } finally {
        await stopAiStubNode(server);
        await provider.close();
    }
    finish();
})().catch(e => { console.error(e); process.exit(1); });
