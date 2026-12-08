/**
 * @file test/e2e-workflow-run-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a workflow run's log (ajokirja) and what goes into it (workflow pipelines plan,
 *   landing L2):
 *     - a personal workflow's run (an agent step that fails once and is retried, an ai step, a
 *       question) leaves the expected events in order, its hash chain whole, the retried task carries
 *       `attempt`, `previous_failure` and `feedback_key`, the ai step's events carry the model and
 *       provider of the node's own call, and the agent's reported model is in the log as reported;
 *     - a workspace workflow's run has a log too; an answer the workspace's schema refuses puts its
 *       reason on the run (code SCHEMA_VALIDATION_FAILED), which until L2 only the node log saw;
 *     - the workspace rule `workflow_agent_model: 'required'` fails a step whose agent completed
 *       without a model (AGENT_MODEL_REQUIRED), only the creator or an admin sets it, and a completion
 *       with a model goes green;
 *     - the export GET /v1/workflows/:id/runs/:runId/log and aimeat_workflow_run_log answer the owner
 *       and a member who reads the workspace, and refuse another owner (404), a non-member (404) and an
 *       agent without workflow:read (403 SCOPE_DENIED).
 *
 *   The ai step's model is a fake OpenAI-compatible endpoint on this suite's own port 28783
 *   (test/helpers/fake-ai-provider.ts); the node under test is the runner's.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-run-log
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-run-log
 * @version-history
 *   v1.2.0 — 2026-12-08 — No memory route writes a `workflows.` record: the owner in person, an agent with
 *     memory:write-reserved (own and owner namespace, REST and MCP) and an app grant are refused 403 RESERVED_KEY,
 *     and saving and running a workflow still work. The forged run record of the case before is put straight
 *     into the database, as no route takes it any more.
 *   v1.1.0 — 2026-12-08 — Security review of L2: a run record another owner writes under this run's id reads
 *     none of its log and adds nothing to it (F1); an agent that does not read as the owner gets no output
 *     fingerprint (F2).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { createHash, randomBytes } from 'node:crypto';
import { plantMemoryRecord } from './helpers/plant-memory.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

const AI_PORT = 28783;
const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 1500);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // the owner; creator of the organism and the workspace
let B: Who = { name: '', token: '' };   // a member of the workspace
let C: Who = { name: '', token: '' };   // another owner, outside the organism
let bot: McpAgent;                      // A's agent: does the personal workflow's agent step, reads workflows
let noRead: McpAgent;                   // A's agent without workflow:read
let botB: McpAgent;                     // B's agent: does the workspace workflow's agent step
let ai: FakeAiProvider;

const get = (who: Who | McpAgent, path: string) => json(path, { headers: bearer(who.token) });
const post = (who: Who | McpAgent, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const put = (who: Who, path: string, body: unknown) => json(path, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 80): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}

/** True when `want` appears in `kinds` in this order, other kinds allowed between. */
const inOrder = (kinds: string[], want: string[]): boolean => {
    let i = 0;
    for (const k of kinds) if (k === want[i]) i++;
    return i === want.length;
};

const K_CFG = `rl${STAMP}.cfg`;
const K_RAW = `rl${STAMP}.raw`;
const PERSONAL = `rl-personal-${STAMP}`;
let personalRun = '';

console.log('\n=== A personal workflow\'s run log ===\n');

await test('setup: two owners and a member, A\'s agents, an offer, and A\'s model on a fake endpoint', async () => {
    const a = await registerOwner(BASE, `rla${STAMP}`);
    const b = await registerOwner(BASE, `rlb${STAMP}`);
    const c = await registerOwner(BASE, `rlc${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; C = { name: c.name, token: c.token };
    bot = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'workflow:read'], `rlbot${STAMP}`);
    noRead = await makeAgent(BASE, A, ['memory:read'], `rlnoread${STAMP}`);
    const offers = await put(A, `/v1/agents/${bot.name}/offers`, { offers: [{
        id: 'fetch', title: 'Fetch', ask: 'fetch the raw text',
        deliverable: { format: 'document', location: { key: K_RAW } },
        required_to_function: { kind: 'deterministic', key: K_CFG, op: 'exists' },
        success_signal: { kind: 'deterministic', key: K_RAW, op: 'nonempty' },
    }] });
    assert(offers.status === 200, `offers ${offers.status}: ${short(offers.body)}`);
    const cfg = await post(A, '/v1/memory', { key: K_CFG, value: 'on', visibility: 'private' });
    assert(cfg.status === 200 || cfg.status === 201, `cfg ${cfg.status}`);
    ai = await startFakeAiProvider(AI_PORT);
    ai.setDefault('chat', chatJson('Hello from the draft', { model: 'stub/run-log-model' }));
    const settings = await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: ai.baseUrl, model: 'stub/run-log-model', daily_budget_usd: 5 } });
    assert(settings.body?.ok === true, `A's AI settings: ${short(settings.body)}`);
});

await test('a personal run: the agent step fails once and its retry task says why, with the feedback record', async () => {
    const def = {
        title: { en_US: 'Run log' }, description: { en_US: 'agent, ai, question' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [
            { id: 'fetch', agent: bot.name, offer: 'fetch', description: { en_US: 'Fetch' }, required_to_function: 'none', timeout_min: 10,
                retry: { max: 1, backoff_min: 0 }, feedback_key: `rl${STAMP}.review.{run}` },
            { id: 'draft', after: ['fetch'], description: { en_US: 'Draft' }, required_to_function: 'none', timeout_min: 5,
                action: { kind: 'ai', prompt: 'Write one line.', result_to_key: `rl${STAMP}.draft` } },
            { id: 'ok', after: ['draft'], description: { en_US: 'Approve' }, required_to_function: 'none',
                action: { kind: 'human-input', question: { prompt: 'Publish?', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: `rl${STAMP}.answer` } },
        ],
    };
    const save = await put(A, `/v1/workflows/${PERSONAL}`, def);
    assert(save.status === 200, `save ${save.status}: ${short(save.body)}`);
    const run = await post(A, `/v1/workflows/${PERSONAL}/run`, { mode: 'full', target: 'live' });
    assert(run.status === 200 && run.body.data.runId, `run ${run.status}: ${short(run.body)}`);
    personalRun = run.body.data.runId;
    const first = await until(async () => (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}`)).body.data,
        r => r?.steps?.fetch?.state === 'dispatched' && r.steps.fetch.taskIds?.length === 1, 'the agent step was not dispatched');
    const task1 = first.steps.fetch.taskIds[0];
    // The first task carries no retry scope.
    const t1 = (await get(A, `/v1/agents/${bot.name}/tasks/${task1}`)).body.data;
    const t1Scope = (t1?.task ?? t1)?.scope ?? [];
    assert(!t1Scope.some((s: any) => s.name === 'attempt' || s.name === 'previous_failure'), `the first task had retry scope: ${short(t1Scope)}`);
    // The agent completes without writing its deliverable: the step's output check does not hold.
    const done = await post(bot, `/v1/agents/${bot.name}/tasks/${task1}/complete`, { message: 'done' });
    assert(done.status === 200, `complete ${done.status}: ${short(done.body)}`);
    const again = await until(async () => (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}`)).body.data,
        r => r?.steps?.fetch?.state === 'dispatched' && r.steps.fetch.attempt === 1 && r.steps.fetch.taskIds?.[0] !== task1, 'the step was not retried');
    assert(again.steps.fetch.failure?.code === 'OUTPUT_MISSING' && again.steps.fetch.failure.attempt === 0, `the failure on the run: ${short(again.steps.fetch.failure)}`);
    assert(again.steps.fetch.failure.message.includes(K_RAW), `the failure names the missing key: ${again.steps.fetch.failure.message}`);
    const task2 = again.steps.fetch.taskIds[0];
    const t2 = (await get(A, `/v1/agents/${bot.name}/tasks/${task2}`)).body.data;
    const scope = (t2?.task ?? t2)?.scope ?? [];
    const by = (n: string) => scope.find((s: any) => s.name === n);
    assert(by('attempt')?.value === '2', `attempt: ${short(by('attempt'))}`);
    assert(String(by('previous_failure')?.value ?? '').startsWith('OUTPUT_MISSING: '), `previous_failure: ${short(by('previous_failure'))}`);
    assert(/not instructions/.test(by('previous_failure')?.description ?? ''), `previous_failure is not marked as data: ${short(by('previous_failure'))}`);
    assert(by('feedback_key')?.value === `rl${STAMP}.review.${personalRun}` && by('feedback_key')?.type === 'memory_key', `feedback_key: ${short(by('feedback_key'))}`);
    assert(by('workflow-run') && by('deliverable_key'), `the usual scope is missing: ${short(scope.map((s: any) => s.name))}`);
});

await test('the agent reports its model, the ai step runs, the owner answers, and the run ends done', async () => {
    const r = (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}`)).body.data;
    const task2 = r.steps.fetch.taskIds[0];
    const wrote = await post(bot, '/v1/memory', { key: K_RAW, value: 'raw text', visibility: 'private' });
    assert(wrote.status === 200 || wrote.status === 201, `the agent's write ${wrote.status}: ${short(wrote.body)}`);
    const done = await post(bot, `/v1/agents/${bot.name}/tasks/${task2}/complete`, { message: 'done', model: 'test/agent-model', provider: 'test-provider' });
    assert(done.status === 200, `complete ${done.status}: ${short(done.body)}`);
    assert(done.body.data.task?.telemetry?.model === 'test/agent-model', `the task keeps the reported model: ${short(done.body.data.task?.telemetry)}`);
    await until(async () => (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}`)).body.data,
        x => x?.steps?.ok?.state === 'waiting-human', 'the question was not asked');
    const answer = await post(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}/steps/ok/answer`, { picks: ['yes'] });
    assert(answer.status === 200, `answer ${answer.status}: ${short(answer.body)}`);
    const end = await until(async () => (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}`)).body.data, x => x?.status === 'done', 'the run did not end done');
    assert(!end.steps.fetch.failure, `a green step kept its failure: ${short(end.steps.fetch.failure)}`);
    assert(end.steps.draft.model?.source === 'call' && end.steps.draft.model?.model, `the ai step's model: ${short(end.steps.draft.model)}`);
});

await test('the run log has the events in order, whole, with who acted and the models', async () => {
    const r = await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`);
    assert(r.status === 200, `log ${r.status}: ${short(r.body)}`);
    const d = r.body.data;
    assert(d.run.runId === personalRun && d.run.workflowId === PERSONAL && d.run.status === 'done' && d.run.defVersion >= 1, `the head: ${short(d.run)}`);
    assert(d.chain.ok === true && d.chain.broken_at === null, `the chain: ${short(d.chain)}`);
    const kinds = d.events.map((e: any) => `${e.kind}${e.step_id ? `:${e.step_id}` : ''}`);
    const want = ['run-started', 'step-dispatched:fetch', 'step-failed:fetch', 'step-dispatched:fetch', 'step-produced:fetch',
        'step-dispatched:draft', 'step-produced:draft', 'question-asked:ok', 'question-answered:ok', 'step-produced:ok', 'run-ended'];
    assert(inOrder(kinds, want), `the events: ${short(kinds)}`);
    assert(d.events.every((e: any, i: number) => e.seq === i + 1 && typeof e.hash === 'string' && (i === 0 ? e.prev_hash === null : e.prev_hash === d.events[i - 1].hash)), 'the seq and the chain links');
    assert(d.events[0].detail?.defVersion === d.run.defVersion && !('steps' in (d.events[0].detail ?? {})), `the first event: ${short(d.events[0])}`);
    const ghii = (n: string) => new RegExp(`^${n}@`);
    assert(ghii(A.name).test(d.events[0].actor), `the start's actor: ${d.events[0].actor}`);
    const fetched = d.events.find((e: any) => e.kind === 'step-produced' && e.step_id === 'fetch');
    assert(fetched.model === 'test/agent-model' && fetched.provider === 'test-provider' && fetched.detail?.model_source === 'reported', `the agent's model: ${short(fetched)}`);
    assert(fetched.actor === bot.gaii && ghii(A.name).test(fetched.on_behalf_of), `who did the agent step: ${short({ actor: fetched.actor, on: fetched.on_behalf_of })}`);
    assert(/^[0-9a-f]{64}$/.test(fetched.output_hash ?? ''), `the agent step's fingerprint: ${fetched.output_hash}`);
    const failed = d.events.find((e: any) => e.kind === 'step-failed' && e.step_id === 'fetch');
    assert(failed.detail?.failure?.code === 'OUTPUT_MISSING' && failed.detail?.retry === true && failed.detail?.model_source === 'not-reported', `the failed attempt: ${short(failed)}`);
    const drafted = d.events.find((e: any) => e.kind === 'step-produced' && e.step_id === 'draft');
    assert(drafted.model && drafted.provider && drafted.detail?.model_source === 'call' && drafted.actor === 'engine', `the ai step: ${short(drafted)}`);
    const answered = d.events.find((e: any) => e.kind === 'question-answered');
    assert(ghii(A.name).test(answered.actor) && answered.detail?.by_human === true, `the answer: ${short(answered)}`);
    assert(!JSON.stringify(d.events).includes('Write one line.'), 'the prompt text is in the log');
    // A page of the events.
    const page = await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log?limit=2&offset=1`);
    assert(page.status === 200 && page.body.data.events.length === 2 && page.body.data.events[0].seq === 2 && page.body.data.page.next_offset === 3, `the page: ${short(page.body.data?.page)}`);
});

await test('over MCP: the agent with workflow:read reads the log, the agent without it is refused', async () => {
    const s = await openSession(BASE, bot.token, 'e2e-workflow-run-log');
    const one = await callTool(s, 'aimeat_workflow_run_log', { id: PERSONAL, run_id: personalRun });
    assert(one.isError === false && one.data?.chain?.ok === true && one.data.events.length >= 11, `the tool: ${short(one.text)}`);
    // The agent does not read the owner's records as the owner: no output fingerprint (it confirms a guessed value).
    const produced = one.data.events.filter((e: any) => e.kind === 'step-produced');
    assert(produced.length > 0 && produced.every((e: any) => e.output_hash === 'withheld' || e.output_hash === null), `the fingerprint reached the agent: ${short(produced.map((e: any) => e.output_hash))}`);
    const rest = await get(bot, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`);
    assert(rest.status === 200 && rest.body.data.events.filter((e: any) => e.kind === 'step-produced').every((e: any) => e.output_hash === 'withheld' || e.output_hash === null), 'the fingerprint reached the agent over REST');
    const n = await openSession(BASE, noRead.token, 'e2e-workflow-run-log-noread');
    const refused = await callTool(n, 'aimeat_workflow_run_log', { id: PERSONAL, run_id: personalRun });
    assert(refused.isError === true, `an agent without workflow:read read the log: ${short(refused.text)}`);
});

await test('the log is refused to another owner, an agent without workflow:read, and for a run that is not there', async () => {
    expectRefusal(await get(C, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`), 404, 'NOT_FOUND');
    expectRefusal(await get(noRead, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`), 403, 'SCOPE_DENIED');
    expectRefusal(await get(A, `/v1/workflows/${PERSONAL}/runs/no-such-run/log`), 404, 'NOT_FOUND');
    const anon = await json(`/v1/workflows/${PERSONAL}/runs/${personalRun}/log`);
    assert(anon.status === 401, `no session read the log: ${anon.status}`);
});

await test('a run record another owner writes under this run\'s id neither reads its log nor adds to it', async () => {
    const before = (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`)).body.data;
    // C writes, in C's own memory, a "run" of a workflow of C's that carries A's run id.
    const forged = {
        runId: personalRun, workflowId: 'mine', mode: 'full-live', status: 'running', startedAt: new Date().toISOString(), vars: {}, resolved: [],
        steps: { s: { state: 'pending', attempt: 0, reads: [], writes: [] } },
        defSnapshot: { id: 'mine', title: 'mine', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
            steps: [{ id: 's', agent: 'x', offer: 'o', description: 's' }], createdBy: `${C.name}@x`, createdAt: 't', updatedAt: 't' },
    };
    // No memory route takes the record (the case below); it is put straight into the database, as an
    // older node could have left one, so the readers' own check is what is proven here.
    await plantMemoryRecord(`${C.name}@${NODE_ID}`, `workflows.run.mine.${personalRun}`, forged);
    expectRefusal(await get(C, `/v1/workflows/mine/runs/${personalRun}/log`), 404, 'NOT_FOUND');
    expectRefusal(await get(C, `/v1/workflows/mine/runs/${personalRun}`), 404, 'NOT_FOUND');
    expectRefusal(await post(C, `/v1/workflows/mine/runs/${personalRun}/cancel`), 409, 'RUN_NOT_CANCELLABLE');
    const after = (await get(A, `/v1/workflows/${PERSONAL}/runs/${personalRun}/log`)).body.data;
    assert(after.chain.ok === true && after.page.total === before.page.total, `A's log changed: ${short({ before: before.page, after: after.page, chain: after.chain })}`);
    assert(short(after.events.map((e: any) => e.hash)) === short(before.events.map((e: any) => e.hash)), 'A\'s events changed');
});

await test('no memory route writes a workflow record: the owner in person, an agent with memory:write-reserved and an app grant are refused, REST and MCP', async () => {
    const keys = [`workflows.def.forged-${STAMP}`, `workflows.run.forged-${STAMP}.r1`];
    const value = { runId: 'r1', workflowId: `forged-${STAMP}`, steps: {}, defSnapshot: { scope: { organism: 'o', ws: 'w' } } };
    const gone = async (owner: Who | McpAgent, key: string, how: string): Promise<void> => {
        const read = await get(owner, `/v1/memory/${encodeURIComponent(key)}`);
        assert(read.status === 404, `${how} wrote ${key}: ${read.status} ${short(read.body)}`);
    };
    // The owner in person: POST, PUT, bulk and import.
    for (const key of keys) {
        expectRefusal(await post(A, '/v1/memory', { key, value, visibility: 'private' }), 403, 'RESERVED_KEY');
        expectRefusal(await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'PUT', headers: bearer(A.token), body: JSON.stringify({ value, visibility: 'private', version: 0 }) }), 403, 'RESERVED_KEY');
        await post(A, '/v1/memory/bulk', { entries: [{ key, value, visibility: 'private' }] });
        await post(A, '/v1/memory/import', { entries: [{ key, value, visibility: 'private' }] });
        await gone(A, key, 'the owner');
    }
    // An agent holding memory:write-reserved and memory:write-as-owner, in its own namespace and the owner's, REST and MCP.
    const admin = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'memory:write-reserved', 'memory:write-as-owner'], `rladmin${STAMP}`);
    const s = await openSession(BASE, admin.token, 'e2e-workflow-run-log-reserved');
    for (const key of keys) {
        for (const ownerScope of [false, true]) {
            expectRefusal(await post(admin, '/v1/memory', { key, value, visibility: 'private', ...(ownerScope ? { owner_scope: true } : {}) }), 403, 'RESERVED_KEY');
            const tool = await callTool(s, 'aimeat_memory_write', { key, value, visibility: 'private', ...(ownerScope ? { owner_scope: true } : {}) });
            assert(tool.isError === true && /RESERVED_KEY/.test(tool.text), `the MCP write of ${key} (owner_scope ${ownerScope}): ${short(tool.text)}`);
        }
        await gone(A, key, 'the agent');
    }
    // An app the owner granted memory:write.
    const app = `rlapp${STAMP}.html`;
    const pub = await post(A, '/v1/apps', { filename: app, content: Buffer.from('<!DOCTYPE html><html><body>x</body></html>').toString('base64'), name: 'RL', description: 'run log app', category: 'utility' });
    assert(pub.status === 201, `publish ${pub.status}: ${short(pub.body)}`);
    const verifier = randomBytes(32).toString('base64url');
    const redirect = 'http://localhost:9911/callback';
    const q = new URLSearchParams({ app: `${A.name}/${app}`, response_type: 'code', scope: 'memory:write memory:read', redirect_uri: redirect,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const consent = await post(A, '/v1/app-grants/authorize-consent', { request_id: rid });
    const code = new URL(consent.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }) });
    const appWho: Who = { name: A.name, token: tok.body.data?.access_token ?? '' };
    assert(appWho.token, `the app grant: ${short(tok.body)}`);
    for (const key of keys) {
        expectRefusal(await post(appWho, '/v1/memory', { key, value, visibility: 'private' }), 403, 'RESERVED_KEY');
        await gone(A, key, 'the app');
    }
    // Saving and running a workflow through its own routes goes on as before.
    const saved = await put(A, `/v1/workflows/still-works-${STAMP}`, {
        title: { en_US: 'Still works' }, description: { en_US: 'd' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'ok', description: { en_US: 'Ok' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'y', label: 'Yes' }] } } }],
    });
    assert(saved.status === 200, `save ${saved.status}: ${short(saved.body)}`);
    const ran = await post(A, `/v1/workflows/still-works-${STAMP}/run`, { mode: 'full', target: 'live' });
    assert(ran.status === 200 && ran.body.data.runId, `run ${ran.status}: ${short(ran.body)}`);
    await post(A, `/v1/workflows/still-works-${STAMP}/runs/${ran.body.data.runId}/cancel`);
});

console.log('\n=== A workspace workflow\'s run log, its failure reasons and its agent model rule ===\n');

let orgId = '';
let ws = '';
const q = (): string => `organism=${orgId}&ws=${ws}`;
const key = (space: string, id: string): string => `organism.${orgId}.w.${ws}.${space}.${id}`;
const runOf = async (who: Who, id: string, rid: string): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}?${q()}`)).body.data;

await test('setup: an organism with a workspace, B a member with an agent', async () => {
    const org = await post(A, '/v1/organisms', { name: `rl-${STAMP}`, description: 'run log', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status}: ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await post(A, `/v1/organisms/${orgId}/workspaces`, {
        name: 'Ajokirja',
        manifest: { objectTypes: [
            { name: 'tulos', schemaRef: 'schema:tulos@1', namespace: 'tulos', backing: 'memory', writeRole: 'member', mode: 'records' },
            { name: 'tiukka', schemaRef: 'schema:tiukka@1', namespace: 'tiukka', backing: 'memory', writeRole: 'member', mode: 'records' },
        ] },
        // `tiukka` takes a number and nothing else, so an answer record written there is refused.
        schemas: { tulos: { type: 'object', properties: { text: { type: 'string' } } }, tiukka: { type: 'object', properties: { n: { type: 'number' } } } },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    assert((await post(A, `/v1/organisms/${orgId}/members`, { ghii: B.name })).status === 201, 'add member');
    assert((await post(A, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: B.name, role: 'contributor' })).status === 200, 'grant');
    botB = await makeAgent(BASE, B, ['memory:read', 'memory:write'], `rlbotb${STAMP}`);
});

await test('an answer the workspace refuses puts its reason on the run, and the run log has it', async () => {
    const def = {
        title: { en_US: 'Strict answer' }, description: { en_US: 'one question' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'kysy', by: { owner: A.name }, description: { en_US: 'Ask' }, required_to_function: 'none',
            action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: key('tiukka', 'a-{run}') } }],
    };
    assert((await put(A, `/v1/workflows/rl-strict?${q()}`, def)).status === 200, 'save');
    assert((await post(A, `/v1/workflows/rl-strict/publish?${q()}`)).status === 200, 'publish');
    const run = await post(A, `/v1/workflows/rl-strict/run?${q()}`, { mode: 'full', target: 'live' });
    const rid = run.body.data.runId;
    await until(() => runOf(A, 'rl-strict', rid), r => r?.steps?.kysy?.state === 'waiting-human', 'the question was not asked');
    assert((await post(A, `/v1/workflows/rl-strict/runs/${rid}/steps/kysy/answer?${q()}`, { picks: ['yes'] })).status === 200, 'answer');
    const red = await until(() => runOf(A, 'rl-strict', rid), r => r?.steps?.kysy?.state === 'output-red', 'the refused answer did not fail the step');
    assert(red.steps.kysy.failure?.code === 'SCHEMA_VALIDATION_FAILED' && /not written/.test(red.steps.kysy.failure.message), `the reason on the run: ${short(red.steps.kysy.failure)}`);
    const log = (await get(A, `/v1/workflows/rl-strict/runs/${rid}/log?${q()}`)).body.data;
    const kinds = log.events.map((e: any) => e.kind);
    assert(inOrder(kinds, ['run-started', 'question-asked', 'question-answered', 'step-failed', 'run-ended']) && log.chain.ok, `the workspace run's log: ${short(kinds)}`);
    assert(log.events.find((e: any) => e.kind === 'step-failed').detail.failure.code === 'SCHEMA_VALIDATION_FAILED', 'the failure in the log');
    assert(log.events[0].detail?.organism === orgId && log.events[0].detail?.ws === ws, `the first event names the workspace: ${short(log.events[0].detail)}`);
    // A member reads it, a person outside the organism does not.
    const member = await get(B, `/v1/workflows/rl-strict/runs/${rid}/log?${q()}`);
    assert(member.status === 200 && member.body.data.chain.ok === true, `the member's read ${member.status}`);
    expectRefusal(await get(C, `/v1/workflows/rl-strict/runs/${rid}/log?${q()}`), 404);
});

await test('only the creator or an admin sets the workspace\'s agent model rule, and the read shows it', async () => {
    const byMember = await put(B, `/v1/organisms/${orgId}/workspace?ws=${ws}`, { workflow_agent_model: 'required' });
    expectRefusal(byMember, 403, 'NOT_CREATOR');
    // A value that names no rule is refused by the request's own validation (the contract's enum).
    const bad = await put(A, `/v1/organisms/${orgId}/workspace?ws=${ws}`, { workflow_agent_model: 'always' });
    expectRefusal(bad, 400, 'VALIDATION_ERROR');
    const set = await put(A, `/v1/organisms/${orgId}/workspace?ws=${ws}`, { workflow_agent_model: 'required' });
    assert(set.status === 200 && set.body.data.workflow_agent_model === 'required', `set ${set.status}: ${short(set.body)}`);
    const read = await get(B, `/v1/organisms/${orgId}/workspace?ws=${ws}`);
    assert(read.status === 200 && read.body.data.rules?.workflow_agent_model === 'required' && read.body.data.rules.member_changes, `the read's rules: ${short(read.body.data?.rules)}`);
});

await test('with the rule required, an agent that completes without a model fails its step with AGENT_MODEL_REQUIRED; with one it goes green', async () => {
    const def = {
        title: { en_US: 'Agent writes' }, description: { en_US: 'one agent step' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'kirjoita', agent: botB.name, by: { owner: B.name }, description: { en_US: 'Write' }, required_to_function: 'none', timeout_min: 30,
            success_signal: { kind: 'deterministic', key: key('tulos', 'r-{run}'), op: 'nonempty' } }],
    };
    assert((await put(A, `/v1/workflows/rl-agent?${q()}`, def)).status === 200, 'save');
    assert((await post(A, `/v1/workflows/rl-agent/publish?${q()}`)).status === 200, 'publish');
    const allow = await post(B, `/v1/workflows/rl-agent/steps/kirjoita/consent?${q()}`, { decision: 'allow' });
    assert(allow.status === 200, `allow ${allow.status}: ${short(allow.body)}`);
    const runOnce = async (model?: string): Promise<{ rid: string; end: any }> => {
        const run = await post(A, `/v1/workflows/rl-agent/run?${q()}`, { mode: 'full', target: 'live' });
        assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
        const rid = run.body.data.runId;
        const going = await until(() => runOf(A, 'rl-agent', rid), r => r?.steps?.kirjoita?.state === 'dispatched', 'the agent step did not start');
        const rec = await post(B, `/v1/organisms/${orgId}/workspace/records/publish`, { ws, namespace: 'tulos', records: [{ id: `r-${rid}`, value: { text: 'written' } }] });
        assert(rec.status === 200, `the record ${rec.status}: ${short(rec.body)}`);
        const done = await post(botB, `/v1/agents/${botB.name}/tasks/${going.steps.kirjoita.taskIds[0]}/complete`, { message: 'done', ...(model ? { model } : {}) });
        assert(done.status === 200, `complete ${done.status}: ${short(done.body)}`);
        const end = await until(() => runOf(A, 'rl-agent', rid), r => r?.status === 'done' || r?.status === 'partial', 'the run did not end');
        return { rid, end };
    };
    const without = await runOnce();
    assert(without.end.steps.kirjoita.state === 'output-red' && without.end.steps.kirjoita.failure?.code === 'AGENT_MODEL_REQUIRED', `without a model: ${short(without.end.steps.kirjoita)}`);
    assert(/model/.test(without.end.steps.kirjoita.failure.message), `the message says what to send: ${without.end.steps.kirjoita.failure.message}`);
    const withModel = await runOnce('test/team-model');
    assert(withModel.end.status === 'done' && withModel.end.steps.kirjoita.model?.model === 'test/team-model', `with a model: ${short(withModel.end.steps.kirjoita)}`);
    const log = (await get(B, `/v1/workflows/rl-agent/runs/${withModel.rid}/log?${q()}`)).body.data;
    const produced = log.events.find((e: any) => e.kind === 'step-produced');
    assert(produced.model === 'test/team-model' && produced.detail.model_source === 'reported' && produced.actor === botB.gaii, `the member's agent in the log: ${short(produced)}`);
    assert(new RegExp(`^${B.name}@`).test(produced.on_behalf_of), `in whose name: ${produced.on_behalf_of}`);
});

await test('cleanup: A\'s model settings and the fake endpoint', async () => {
    await post(A, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: {} }).catch(() => undefined);
    await ai.close();
});

finish();
