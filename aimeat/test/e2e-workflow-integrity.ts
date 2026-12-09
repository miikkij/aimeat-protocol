/**
 * @file test/e2e-workflow-integrity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The integrity check, the graph and the measurement of a workflow (workflow pipelines plan 5.6 and 5.7,
 *   landing L6), through the REST routes and the MCP tools:
 *     - a clean workflow checks ok with no findings, on GET /v1/workflows/:id/check and aimeat_workflow_check, with its
 *       graph and the Mermaid text; the save answers no `integrity`;
 *     - a workflow with a record nothing writes and a step without a timeout saves, answers the warnings as `integrity`,
 *       and the check, the blueprint and the preflight report them (a later step waiting for such a record is an error);
 *     - a parent whose bound child does not write a record a step reads is refused CHILD_OUTPUT_MISSING at save, saves
 *       with accept_contract_change, and the check reports it, with the child's own graph nested;
 *     - read authority: another owner gets 404, a non-member of the organism 404, a member who does not read the
 *       workspace 403, an agent without workflow:read 403, and a member who reads the parent's workspace and not the
 *       child's sees the child as unreadable;
 *     - a saver who does not read a grandchild's workspace gets none of its findings, and a member removed from the
 *       child's workspace sees the child named only through aimeat_workflow_get (security review of L6, findings 1, 3);
 *     - the health's metrics after runs of a while loop, one of which the review sent back once: per step the runs,
 *       executions, rounds and a first-pass rate of one half, on REST and aimeat_workflow_health; aimeat_workflow_get
 *       and ?metrics=false carry the trend alone (finding 4).
 *   Every step is a question to a person, so no model and no port of its own is needed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-integrity
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workflow-integrity
 * @version-history
 *   v1.1.0 — 2026-12-09 — The security review of L6: the get tool, the save and the unreadable child (findings 1, 3), and
 *     the metrics on aimeat_workflow_health alone (finding 4).
 *   v1.0.0 — 2026-12-09 — Initial (workflow pipelines plan, landing L6).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 2000);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Who { name: string; token: string }
let A: Who = { name: '', token: '' };   // owns the personal workflows, creates the organism
let B: Who = { name: '', token: '' };   // a member who reads workspace 1 only
let C: Who = { name: '', token: '' };   // another owner, no member of the organism

const get = (who: Who, path: string) => json(BASE + path, { headers: bearer(who.token) });
const post = (who: Who, path: string, body: unknown = {}) => json(BASE + path, { method: 'POST', headers: bearer(who.token), body: JSON.stringify(body) });
const put = (who: Who, path: string, body: unknown) => json(BASE + path, { method: 'PUT', headers: bearer(who.token), body: JSON.stringify(body) });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 120): Promise<T> {
    let last: T = await read();
    for (let i = 0; i < tries && !ok(last); i++) { await sleep(250); last = await read(); }
    assert(ok(last), `${what}: ${short(last)}`);
    return last;
}

const K = (s: string) => `ig${STAMP}.${s}`;
const has = (key: string) => ({ kind: 'deterministic', key, op: 'nonempty' });
const base = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
    title: { en_US: 'Integrity' }, description: { en_US: 'integrity' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra,
});
/** A question to the owner, whose answer lands at `key`. */
const ask = (id: string, key: string, options = ['y'], extra: Record<string, unknown> = {}) => ({
    id, description: { en_US: id }, required_to_function: 'none', timeout_min: 30, ...extra,
    action: { kind: 'human-input', question: { prompt: `${id}?`, options: options.map(o => ({ id: o, label: o })) }, answer_to_key: key },
});
const sub = (id: string, workflow: string, extra: Record<string, unknown> = {}, step: Record<string, unknown> = {}) => ({
    id, description: { en_US: id }, required_to_function: 'none', timeout_min: 30, action: { kind: 'workflow', workflow, ...extra }, ...step,
});
const codes = (fs: any[]) => (fs ?? []).map((f: any) => `${f.code}:${f.severity}:${f.step ?? f.loop ?? ''}`).sort();
const ended = (r: any) => ['done', 'partial', 'red', 'stopped', 'cancelled', 'refused'].includes(r?.status);
const runOf = async (who: Who, id: string, rid: string): Promise<any> => (await get(who, `/v1/workflows/${id}/runs/${rid}`)).body.data;
async function save(who: Who, id: string, def: unknown, q = ''): Promise<any> {
    const s = await put(who, `/v1/workflows/${id}${q}`, def);
    assert(s.status === 200, `save ${id}: ${s.status} ${short(s.body)}`);
    return s.body.data;
}
async function start(who: Who, id: string): Promise<string> {
    const r = await post(who, `/v1/workflows/${id}/run`, { mode: 'full', target: 'live' });
    assert(r.status === 200 && r.body.data.runId && !r.body.data.skipped, `run ${id}: ${r.status} ${short(r.body)}`);
    return r.body.data.runId;
}

console.log('\n=== Workflow integrity: the check, the graph, the measurement ===\n');

await test('setup: three people', async () => {
    const a = await registerOwner(BASE, `iga${STAMP}`); const b = await registerOwner(BASE, `igb${STAMP}`); const c = await registerOwner(BASE, `igc${STAMP}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token }; C = { name: c.name, token: c.token };
});

const CLEAN = `ig-clean-${STAMP}`;
await test('a clean workflow checks ok with no findings, on REST and MCP, with its graph and Mermaid text; the save answers no integrity', async () => {
    const saved = await save(A, CLEAN, base([ask('a', K('a.{run}')), ask('b', K('b.{run}'), ['y'], { after: ['a'], required_to_function: has(K('a.{run}')) })]));
    assert(saved.integrity === undefined, `the save's integrity: ${short(saved.integrity)}`);
    const r = await get(A, `/v1/workflows/${CLEAN}/check`);
    assert(r.status === 200 && r.body.data.ok === true && r.body.data.findings.length === 0, `check: ${r.status} ${short(r.body)}`);
    const g = r.body.data.graph;
    assert(g.nodes.length === 2 && g.nodes[0].kind === 'human-input' && g.edges[0].from === 'a', `graph: ${short(g)}`);
    assert(g.mermaid.startsWith('flowchart TD') && g.mermaid.includes('w0_0 --> w0_1'), `mermaid: ${g.mermaid}`);
    const agent = await makeAgent(BASE, A, ['workflow:read'], `igagent${STAMP}`);
    const s = await openSession(BASE, agent.token, 'e2e-workflow-integrity');
    const mcp = await callTool(s, 'aimeat_workflow_check', { id: CLEAN });
    assert(!mcp.isError && mcp.data.ok === true && mcp.data.graph.mermaid === g.mermaid, `check over MCP: ${mcp.text}`);
    const missing = await callTool(s, 'aimeat_workflow_check', { id: `ig-none-${STAMP}` });
    assert(missing.isError && missing.text.startsWith('NOT_FOUND'), `a missing workflow over MCP: ${missing.text}`);
});

const LOOSE = `ig-loose-${STAMP}`;
await test('loose ends save with warnings; the check, the blueprint and the preflight report them; a later step waiting for a missing record is an error', async () => {
    const steps = [
        ask('a', K('a.{run}'), ['y'], { timeout_min: undefined, required_to_function: has(K('brief')) }),
        ask('b', K('b.{run}'), ['y'], { after: ['a'], required_to_function: has(K('typo.{run}')) }),
    ];
    const saved = await save(A, LOOSE, base(steps));
    assert(short(codes(saved.integrity)) === short(['DANGLING_INPUT:error:b', 'DANGLING_INPUT:warning:a', 'NO_TIMEOUT:warning:a', 'UNUSED_OUTPUT:info:a']), `the save's integrity: ${short(saved.integrity)}`);
    const r = (await get(A, `/v1/workflows/${LOOSE}/check`)).body.data;
    assert(r.ok === false && short(codes(r.findings)) === short(codes(saved.integrity)), `check: ${short(r)}`);
    const nodeA = r.graph.nodes.find((n: any) => n.stepId === 'a');
    assert(nodeA.findings.some((f: any) => f.code === 'NO_TIMEOUT') && nodeA.timeoutMin === undefined, `node a: ${short(nodeA)}`);
    assert(r.graph.mermaid.includes('class w0_1 error') && r.graph.mermaid.includes('class w0_0 warning'), `mermaid marks: ${r.graph.mermaid}`);
    const bp = (await get(A, `/v1/workflows/${LOOSE}/blueprint`)).body.data;
    assert(bp.nodes.find((n: any) => n.stepId === 'b').findings[0].code === 'DANGLING_INPUT' && bp.nodes[0].reads.includes(K('brief')), `blueprint: ${short(bp.nodes)}`);
    const pre = (await get(A, `/v1/workflows/${LOOSE}/preflight`)).body.data;
    assert(short(codes(pre.integrity)) === short(codes(r.findings)), `preflight: ${short(pre.integrity)}`);
    // A warning alone does not make the check fail.
    const warnOnly = `ig-warn-${STAMP}`;
    await save(A, warnOnly, base([steps[0]]));
    const w = (await get(A, `/v1/workflows/${warnOnly}/check`)).body.data;
    assert(w.ok === true && w.findings.length === 2, `warnings only: ${short(w)}`);
});

const CHILD = `ig-child-${STAMP}`;
const PARENT = `ig-parent-${STAMP}`;
await test('a parent reading a record its bound child does not write is refused CHILD_OUTPUT_MISSING, saves accepted, and the check reports it', async () => {
    await save(A, CHILD, base([ask('w', K('c.out'))]));
    const ok = `ig-okparent-${STAMP}`;
    const reader = ask('use', K('use.{run}'), ['y'], { after: ['run'], required_to_function: has(K('c.out')) });
    await save(A, ok, base([sub('run', CHILD), reader]));
    await save(A, CHILD, base([ask('w', K('c.other'))]));
    expectRefusal(await put(A, `/v1/workflows/${PARENT}`, base([sub('run', CHILD), reader])), 409, 'CHILD_OUTPUT_MISSING');
    const refused = await put(A, `/v1/workflows/${PARENT}`, base([sub('run', CHILD), reader]));
    assert(refused.body.error.details.integrity[0].step === 'use' && refused.body.error.message.includes(K('c.out')), `the refusal: ${short(refused.body.error)}`);
    const accepted = await save(A, PARENT, base([sub('run', CHILD), reader], { accept_contract_change: true }));
    assert(accepted.steps[0].action.version === 2 && accepted.integrity.some((f: any) => f.code === 'CHILD_OUTPUT_MISSING'), `accepted: ${short(accepted.integrity)}`);
    const r = (await get(A, `/v1/workflows/${PARENT}/check`)).body.data;
    assert(r.ok === false && r.findings.some((f: any) => f.code === 'CHILD_OUTPUT_MISSING' && f.step === 'use'), `check: ${short(r.findings)}`);
    const child = r.graph.children[0];
    assert(child.workflow === CHILD && child.version === 2 && child.graph.nodes[0].stepId === 'w', `the child's graph: ${short(child)}`);
    assert(r.graph.mermaid.includes('subgraph w0_C_0') && r.graph.mermaid.includes('w0_0 -.-> w0_C_0'), `mermaid: ${r.graph.mermaid}`);
    // The parent bound to version 1 still reads what version 1 writes.
    const still = (await get(A, `/v1/workflows/${ok}/check`)).body.data;
    assert(still.ok === true && still.graph.children[0].version === 1, `the parent on version 1: ${short(still.findings)}`);
});

let org = ''; let ws1 = ''; let ws2 = '';
const qs = (w: string) => `?organism=${org}&ws=${w}`;
const TIETO = { name: 'tieto', schemaRef: 'schema:tieto@1', namespace: 'tieto', backing: 'memory', writeRole: 'member', mode: 'records' };
await test('read authority: another owner 404, a non-member 404, a non-reader 403, and a child in an unread workspace is named only', async () => {
    expectRefusal(await get(C, `/v1/workflows/${CLEAN}/check`), 404);
    const o = await post(A, '/v1/organisms', { name: `ig-${STAMP}`, description: 'integrity', type: 'team', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}: ${short(o.body)}`);
    org = o.body.data.organism.id;
    for (const [n, set] of [['Yksi', (v: string) => { ws1 = v; }], ['Kaksi', (v: string) => { ws2 = v; }]] as const) {
        const w = await post(A, `/v1/organisms/${org}/workspaces`, { name: n, manifest: { objectTypes: [TIETO] } });
        assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
        set(w.body.data.ws);
    }
    assert((await post(A, `/v1/organisms/${org}/members`, { ghii: B.name })).status === 201, 'member B');
    assert((await post(A, `/v1/organisms/${org}/workspace-access/grant`, { ws: ws1, grantee: B.name, role: 'contributor' })).status === 200, 'grant B');
    await save(A, 'lapsi', base([ask('ask', `organism.${org}.w.${ws2}.shared.workflow-data.kid-{run}`, ['y'], { by: { owner: A.name } })]), qs(ws2));
    assert((await post(A, `/v1/workflows/lapsi/publish${qs(ws2)}`)).status === 200, 'publish the child');
    await save(A, 'emo', base([sub('run', 'lapsi', { ws: ws2 })]), qs(ws1));
    assert((await post(A, `/v1/workflows/emo/publish${qs(ws1)}`)).status === 200, 'publish the parent');
    expectRefusal(await get(C, `/v1/workflows/emo/check${qs(ws1)}`), 404);
    const notReader = await get(B, `/v1/workflows/lapsi/check${qs(ws2)}`);
    assert(notReader.status === 403 && notReader.body?.ok === false, `a member who does not read workspace 2: ${notReader.status} ${short(notReader.body)}`);
    // An agent of the owner without workflow:read is refused before anything is read.
    const noScope = await makeAgent(BASE, A, ['memory:read'], `ignoscope${STAMP}`);
    const bare = await json(`${BASE}/v1/workflows/${CLEAN}/check`, { headers: bearer(noScope.token) });
    assert(bare.status === 403, `an agent without workflow:read: ${bare.status} ${short(bare.body)}`);
    const mine = (await get(A, `/v1/workflows/emo/check${qs(ws1)}`)).body.data;
    assert(mine.graph.children[0].graph?.nodes?.[0]?.stepId === 'ask' && !mine.graph.children[0].unreadable, `A reads both: ${short(mine.graph.children)}`);
    const theirs = await get(B, `/v1/workflows/emo/check${qs(ws1)}`);
    assert(theirs.status === 200, `B reads workspace 1: ${theirs.status} ${short(theirs.body)}`);
    const kid = theirs.body.data.graph.children[0];
    assert(kid.unreadable === true && kid.graph === undefined && kid.workflow === 'lapsi', `B sees the child named only: ${short(kid)}`);
    // Not even whether it exists, or its versions (security review of L6, finding 3).
    assert(kid.latest_version === undefined && kid.organism === undefined && kid.problem === undefined, `the unreadable child tells nothing more: ${short(kid)}`);
    assert(!JSON.stringify(theirs.body.data).includes('kid-{run}'), 'nothing of the child\'s keys reaches B');
});

await test('a saver gets no findings of a workspace they do not read, and a member removed from the child\'s workspace sees it named only in aimeat_workflow_get', async () => {
    const w3 = await post(A, `/v1/organisms/${org}/workspaces`, { name: 'Kolme', manifest: { objectTypes: [TIETO] } });
    assert(w3.status === 201, `workspace 3 ${w3.status}: ${short(w3.body)}`);
    const ws3 = w3.body.data.ws as string;
    const key3 = (s: string) => `organism.${org}.w.${ws3}.shared.workflow-data.${s}`;
    // A grandchild in workspace 3 with an error: a later step waits for a record nothing writes.
    await save(A, 'lapsenlapsi', base([ask('a', key3('a-{run}'), ['y'], { by: { owner: A.name } }),
        ask('b', key3('b-{run}'), ['y'], { by: { owner: A.name }, after: ['a'], required_to_function: has(key3('typo-{run}')) })]), qs(ws3));
    assert((await post(A, `/v1/workflows/lapsenlapsi/publish${qs(ws3)}`)).status === 200, 'publish the grandchild');
    await save(A, 'valiko', base([sub('run', 'lapsenlapsi', { ws: ws3 })]), qs(ws2));
    assert((await post(A, `/v1/workflows/valiko/publish${qs(ws2)}`)).status === 200, 'publish the middle workflow');
    const path3 = (f: any) => String(f.subflow ?? '').includes('lapsenlapsi');
    // A reads workspace 3: A's save answers the grandchild's error, named by its path.
    const mine = await save(A, 'emo3a', base([sub('run', 'valiko', { ws: ws2 })]), qs(ws1));
    assert((mine.integrity ?? []).some((f: any) => f.code === 'DANGLING_INPUT' && path3(f)), `A's save: ${short(mine.integrity)}`);
    // B may run workspace 2 and does not read workspace 3: B's save says nothing of the grandchild.
    assert((await post(A, `/v1/organisms/${org}/workspace-access/grant`, { ws: ws2, grantee: B.name, role: 'contributor' })).status === 200, 'grant B workspace 2');
    const theirs = await save(B, 'emo3b', base([sub('run', 'valiko', { ws: ws2 })]), qs(ws1));
    assert(!(theirs.integrity ?? []).some(path3) && !JSON.stringify(theirs).includes('typo-'), `B's save tells workspace 3: ${short(theirs.integrity)}`);

    // B holds an installed parent whose child is in workspace 2: A publishes it naming B its owner, and B publishes it.
    await save(A, 'emo4', base([sub('run', 'lapsi', { ws: ws2 })], { owner: B.name }), qs(ws1));
    assert((await post(A, `/v1/workflows/emo4/publish${qs(ws1)}`)).status === 200, 'A publishes emo4');
    const moved = await post(B, `/v1/workflows/emo4/publish${qs(ws1)}`);
    assert(moved.status === 200 && moved.body.data.holder === B.name, `B publishes emo4: ${moved.status} ${short(moved.body)}`);
    const installed = ((await get(B, '/v1/workflows?include=installed')).body.data.workflows as any[]).find(w => w.scope?.id === 'emo4' && w.scope?.ws === ws1);
    assert(installed?.id, `B's installed copy: ${short(installed)}`);
    const agent = await makeAgent(BASE, B, ['workflow:read'], `igb${STAMP}`);
    const s = await openSession(BASE, agent.token, 'e2e-workflow-integrity');
    const reading = await callTool(s, 'aimeat_workflow_get', { id: installed.id });
    assert(!reading.isError && reading.data.blueprint?.children?.[0]?.graph?.nodes?.[0]?.stepId === 'ask', `while B reads workspace 2: ${reading.text.slice(0, 1500)}`);
    assert((await post(A, `/v1/organisms/${org}/workspace-access/revoke`, { ws: ws2, grantee: B.name })).status === 200, 'revoke B from workspace 2');
    const after = await callTool(s, 'aimeat_workflow_get', { id: installed.id });
    const kid = after.data.blueprint?.children?.[0];
    assert(!after.isError && kid?.unreadable === true && kid.graph === undefined && kid.latest_version === undefined, `after the revoke: ${short(kid)}`);
    assert(!after.text.includes('kid-{run}'), 'nothing of the child\'s keys reaches B through the get');
});

const LOOPY = `ig-loopy-${STAMP}`;
await test('the health measures a while loop the review sent back: rounds, executions and a first-pass rate of one half, on REST and MCP', async () => {
    const pick = (key: string, option: string) => ({ kind: 'deterministic', key, op: 'json_field', path: 'pick', equals: option });
    await save(A, LOOPY, base([ask('draft', K('d.{run}')), ask('review', K('r.{run}'), ['ok', 'redo'], { after: ['draft'] })],
        { loops: [{ id: 'rev', kind: 'while', first: 'draft', last: 'review', while: pick(K('r.{run}'), 'redo'), max: 3 }] }));
    const answer = async (rid: string, step: string, p: string, round: number) => {
        await until(() => runOf(A, LOOPY, rid), r => r?.steps?.[step]?.state === 'waiting-human' && (r.loops?.rev?.round ?? 1) === round, `${step} did not ask in round ${round}`);
        const a = await post(A, `/v1/workflows/${LOOPY}/runs/${rid}/steps/${step}/answer`, { picks: [p] });
        assert(a.status === 200, `answer ${step}: ${a.status} ${short(a.body)}`);
    };
    const back = await start(A, LOOPY);
    await answer(back, 'draft', 'y', 1); await answer(back, 'review', 'redo', 1);
    await answer(back, 'draft', 'y', 2); await answer(back, 'review', 'ok', 2);
    const one = await until(() => runOf(A, LOOPY, back), ended, 'the run that went back did not end');
    assert(one.status === 'done', `the first run: ${short(one)}`);
    const straight = await start(A, LOOPY);
    await answer(straight, 'draft', 'y', 1); await answer(straight, 'review', 'ok', 1);
    await until(() => runOf(A, LOOPY, straight), ended, 'the second run did not end');
    const h = (await get(A, `/v1/workflows/${LOOPY}/health`)).body.data;
    assert(h.sample === 2 && h.metrics.sample.runs === 2 && h.metrics.sample.max_runs === 50 && h.metrics.sample.cut === false, `the sample: ${short(h)}`);
    for (const id of ['draft', 'review']) {
        const s = h.metrics.steps.find((x: any) => x.stepId === id);
        assert(s.runs === 2 && s.executions === 3 && s.rounds_mean === 1.5 && s.first_pass === 1 && s.first_pass_rate === 0.5, `${id}: ${short(s)}`);
        assert(typeof s.mean_ms === 'number' && typeof s.p90_ms === 'number' && s.p90_ms >= s.mean_ms - 1, `${id} durations: ${short(s)}`);
    }
    assert(h.metrics.doers.some((d: any) => d.steps.includes('review') && d.runs === 2), `the doers: ${short(h.metrics.doers)}`);
    const agent = await makeAgent(BASE, A, ['workflow:read'], `igmetrics${STAMP}`);
    const s = await openSession(BASE, agent.token, 'e2e-workflow-integrity');
    const health = await callTool(s, 'aimeat_workflow_health', { id: LOOPY });
    assert(!health.isError && health.data.metrics.steps.find((x: any) => x.stepId === 'review').first_pass_rate === 0.5, `aimeat_workflow_health: ${health.text.slice(0, 2000)}`);
    // A read of the workflow carries the trend alone and names where the metrics are; it reads no run log.
    const got = await callTool(s, 'aimeat_workflow_get', { id: LOOPY });
    assert(!got.isError && got.data.health.sample === 2 && got.data.health.metrics === undefined && got.data.health.metrics_in === 'aimeat_workflow_health', `aimeat_workflow_get's health: ${short(got.data.health)}`);
    assert(got.data.blueprint.loops[0].block.join(',') === 'draft,review' && Array.isArray(got.data.blueprint.nodes[0].findings ?? []), `the blueprint over MCP: ${short(got.data.blueprint)}`);
    const trend = (await get(A, `/v1/workflows/${LOOPY}/health?metrics=false`)).body.data;
    assert(trend.sample === 2 && trend.metrics === undefined, `?metrics=false: ${short(trend)}`);
});

finish();
