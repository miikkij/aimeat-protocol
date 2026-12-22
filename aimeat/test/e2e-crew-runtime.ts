/**
 * @file test/e2e-crew-runtime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a crew runtime runs an agent, as the agent list, the Crew tab's read and the
 *   crew calls answer it (services/crews/runtime-presence.ts).
 *
 *   WHAT THIS PROVES. Agents of one owner: one on a computer whose connector says `crew_def` (the
 *   computer runs crewaimeat), one on a computer whose connector says nothing (a plain connector
 *   holding an agent for another program), one on no computer at all (an agent in a chat client), and
 *   a new one crewaimeat's computer holds but has not started because it has no definition yet.
 *   GET /v1/agents and GET /v1/agents/:name/crew carry `crew_runtime` for each, with the reason and
 *   the computer. The agent crewaimeat runs validates, tries and publishes a definition through its
 *   own runtime, and the published revision reads back.
 *
 *   THE REFUSALS. The chat-client agent and the plain-connector agent are refused 409
 *   CREW_RUNTIME_ABSENT on validate, try and publish, and a read afterwards shows nothing was
 *   published. The plain connector is asked nothing: the refusal comes first. The new agent with no
 *   definition reads CREW_RUNTIME_MISSING saying why, not "update". Another owner reads none of it.
 *
 *   EVERY SURFACE. REST, the node's own MCP server as the agent, and the CLI handler run as itself
 *   with the CLI's own client against this node.
 *
 *   THIS SUITE OPENS REAL TUNNELS, like e2e-agent-connectors: the test is the daemon, on a WebSocket
 *   to /v1/connect/tunnel, answering the node's invoke frames.
 *
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=crew-runtime
 * @version-history
 *   v1.6.0 -- 2026-12-22 -- The tool limits: a published `tool_limits` reads back as written over REST,
 *     MCP and the CLI handler; a run whose limit refused a call carries the mark and the others do not;
 *     the owner gets one notice per published revision for a run the runtime left to the node, none for
 *     a run it did not, and another owner gets none (wish-ty-kalun-k-ytt-raja-tool-limits-solmun-puoli).
 *   v1.5.0 -- 2026-12-20 -- What the last runs used: the Crew read and aimeat_crew_get carry the
 *     runtime's tokens and calls, their median, the ledger's price as exact, a floor or unknown, and a
 *     published run_budget as written; a runtime that never declared run_budget is not offered it; a
 *     sibling without wallet:read gets no price (wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 *   v1.4.0 -- 2026-12-20 -- The computer list says runs_crews; a crew agent proposed for a computer
 *     that runs no crews (or with none that does) is warned; a computer whose agent lacks agent:write
 *     is named as the reason on approval (COMPUTER_SCOPE_MISSING), not "update your connector".
 *   v1.3.0 -- 2026-12-20 -- An ecosystem app of the owner reads whether a crew runtime runs an agent,
 *     never which computer: the connector list refuses it, and crew_runtime.computer is null for it
 *     (change-prover run, proven on the sandbox).
 *   v1.2.0 -- 2026-12-20 -- On the shared harness (helpers/harness.ts, registerOwner, makeAgent,
 *     openSession and callTool), and every refusal held by expectRefusal (check:suite-hygiene).
 *   v1.1.0 -- 2026-12-20 -- A new agent crewaimeat runs but has not started (no definition yet) is
 *     told that, not to update its runtime. Run on the source before the change: 8 of 10 red, the
 *     first at the agent list's crew_runtime.
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia).
 */
import { WebSocket } from 'ws';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

type Answer = { ok: boolean; result: unknown };

/** A connector's socket for one agent. `answer` replies to the node's invoke frames; null answers NO_HANDLER. */
function openDaemon(token: string, installId: string, installName: string, features: string | null,
    answer: ((capability: string, input: any) => Answer | Promise<Answer>) | null): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'X-AIMEAT-Install': installId, 'X-AIMEAT-Install-Name': encodeURIComponent(installName) };
        if (features) headers['X-AIMEAT-Features'] = features;
        const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/v1/connect/tunnel', { headers });
        const timer = setTimeout(() => reject(new Error('tunnel did not welcome in time')), 10_000);
        ws.on('message', async (data) => {
            let frame: any;
            try { frame = JSON.parse(data.toString()); } catch { return; }
            if (frame.type === 'welcome') { clearTimeout(timer); resolve(ws); return; }
            if (frame.type !== 'invoke') return;
            const r = answer ? await answer(frame.capability, frame.input) : { ok: false, result: { code: 'NO_HANDLER', message: 'nothing listening' } };
            ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result }));
        });
        ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
}

/** crewaimeat's side of the invoke frames: every definition is valid, a trial answers at once. */
const crewaimeat = (capability: string): Answer => {
    if (capability === 'crew.validate') return { ok: true, result: { errors: [] } };
    if (capability === 'crew.try') return { ok: true, result: { output: 'tried' } };
    return { ok: false, result: { code: 'NO_HANDLER', message: 'not this one' } };
};

const defFor = (agent: string) => ({
    agent_name: agent,
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
});

console.log('\n=== Crew runtime: only an agent a crew runtime runs is offered a crew definition ===\n');

const stamp = Date.now().toString(36);
const a = await registerOwner(BASE, `crta${stamp}`);
const b = await registerOwner(BASE, `crtb${stamp}`);
const authA = { Authorization: `Bearer ${a.token}` };
const authB = { Authorization: `Bearer ${b.token}` };
const crew = await makeAgent(BASE, a, ['*'], 'crew-seat');
const plain = await makeAgent(BASE, a, ['*'], 'plain-seat');
const chat = await makeAgent(BASE, a, ['*'], 'chat-only');
const fresh = await makeAgent(BASE, a, ['*'], 'fresh-crew');
// A crewaimeat computer whose agent was approved at the Standard level: no agent:write.
const STANDARD = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'catalogue:read', 'social:read', 'messages:send', 'work:request', 'work:read', 'organism:read', 'organism:write', 'agent:read'];
const narrow = await makeAgent(BASE, a, STANDARD, 'narrow-seat');
// A crewaimeat computer whose program says it stops a run at the definition's run_budget.
const budgetSeat = await makeAgent(BASE, a, ['*'], 'budget-seat');
// A crewaimeat computer whose program counts the calls of the definition's tool_limits. The agent has
// no notifications:send: the owner's notice must not depend on it.
const limitSeat = await makeAgent(BASE, a, ['memory:read', 'memory:write'], 'limit-seat');
// A sibling that may read definitions and not the wallet: it gets the usage without prices.
const reader = await makeAgent(BASE, a, ['memory:read'], 'usage-reader');

/** The connector's side of an enrolment offer: submit as the agent it holds, and pass a refusal on as it does. */
const enrolAs = (token: string) => async (capability: string, input: any): Promise<Answer> => {
    if (capability !== 'aimeat.agents.enrol') return crewaimeat(capability);
    const r = await json('/v1/agents/v2/enrol', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ grant_id: input?.grant_id, cards: [] }) });
    return r.status >= 400 ? { ok: false, result: { code: r.body?.error?.code ?? 'ENROL_REFUSED', message: r.body?.error?.message ?? `HTTP ${r.status}` } } : { ok: true, result: r.body?.data };
};

const daemons = [
    await openDaemon(crew.token, 'inst-crew-server', 'Crew server', 'crew_def,record_spaces', crewaimeat),
    await openDaemon(plain.token, 'inst-plain-laptop', 'Plain laptop', null, null),
    // crewaimeat's computer holding a new agent that has no definition: crewaimeat does not start it,
    // so the socket is held and nothing answers.
    await openDaemon(fresh.token, 'inst-fresh-crew', 'Fresh crew computer', 'crew_def', null),
    await openDaemon(narrow.token, 'inst-narrow', 'Narrow computer', 'crew_def', enrolAs(narrow.token)),
    await openDaemon(budgetSeat.token, 'inst-budget', 'Budget computer', 'crew_def,run_budget', crewaimeat),
    await openDaemon(limitSeat.token, 'inst-limit', 'Limit computer', 'crew_def,tool_limits', crewaimeat),
];

const rowOf = async (name: string) => ((await json(`/v1/agents?owner=${a.name}`, { headers: authA })).body?.data?.agents as any[] ?? [])
    .find(x => x.name === name);
const crewRead = (name: string, auth = authA) => json(`/v1/agents/${name}/crew`, { headers: auth });
const post = (name: string, step: string, body: unknown, auth = authA) => json(`/v1/agents/${name}/crew/${step}`, {
    method: 'POST', headers: auth, body: JSON.stringify(body),
});

// ── 1. What each agent reads ─────────────────────────────────────────────────
await test('the agent list says which agent a crew runtime runs, why, and on which computer', async () => {
    const c = await rowOf('crew-seat');
    const p = await rowOf('plain-seat');
    const h = await rowOf('chat-only');
    assert(c?.crew_runtime?.present === true && c.crew_runtime.reason === 'computer_runs_crews', `crew-seat: ${JSON.stringify(c?.crew_runtime)}`);
    assert(c.crew_runtime.computer?.id === 'inst-crew-server' && c.crew_runtime.computer?.name === 'Crew server', `crew-seat computer: ${JSON.stringify(c.crew_runtime.computer)}`);
    assert(p?.crew_runtime?.present === false && p.crew_runtime.reason === 'computer_did_not_say', `plain-seat: ${JSON.stringify(p?.crew_runtime)}`);
    assert(p.crew_runtime.computer?.name === 'Plain laptop', `plain-seat computer: ${JSON.stringify(p.crew_runtime.computer)}`);
    assert(h?.crew_runtime?.present === false && h.crew_runtime.reason === 'no_computer' && h.crew_runtime.computer === null, `chat-only: ${JSON.stringify(h?.crew_runtime)}`);
});

await test('the Crew tab\'s read carries the same answer', async () => {
    const c = await crewRead('crew-seat');
    const h = await crewRead('chat-only');
    assert(c.status === 200 && c.body.data.crew_runtime?.present === true && c.body.data.online === true, `crew-seat: ${c.status} ${JSON.stringify(c.body?.data?.crew_runtime)}`);
    assert(h.status === 200 && h.body.data.crew_runtime?.present === false && h.body.data.crew_runtime.reason === 'no_computer', `chat-only: ${h.status} ${JSON.stringify(h.body?.data?.crew_runtime)}`);
});

// ── 2. The agent crewaimeat runs: validate, try, publish, read back ───────────
await test('the agent a crew runtime runs validates, tries and publishes, and the revision reads back', async () => {
    const v = await post('crew-seat', 'validate', { doc: defFor('crew-seat') });
    assert(v.status === 200 && v.body.data.valid === true, `validate: ${v.status} ${JSON.stringify(v.body?.error ?? v.body?.data)}`);
    const t = await post('crew-seat', 'try', { doc: defFor('crew-seat'), prompt: 'hello' });
    assert(t.status === 202 && typeof t.body.data.try_id === 'string', `try: ${t.status} ${JSON.stringify(t.body?.error ?? t.body?.data)}`);
    const pub = await post('crew-seat', 'publish', { doc: defFor('crew-seat') });
    assert(pub.status === 200, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const after = await crewRead('crew-seat');
    assert(after.body.data.published?.revision === 1 && after.body.data.published?.doc?.agent_name === 'crew-seat',
        `read back: ${JSON.stringify(after.body.data.published)}`);
});

// ── 3. The agents no crew runtime runs: refused, and nothing written ──────────
for (const name of ['chat-only', 'plain-seat']) {
    await test(`${name}: validate, try and publish answer 409 CREW_RUNTIME_ABSENT, and nothing is published`, async () => {
        const v = await post(name, 'validate', { doc: defFor(name) });
        expectRefusal(v, 409, 'CREW_RUNTIME_ABSENT');
        assert(/crewaimeat/.test(v.body.error.message), `the refusal names what would help: ${v.body.error.message}`);
        expectRefusal(await post(name, 'try', { doc: defFor(name), prompt: 'hello' }), 409, 'CREW_RUNTIME_ABSENT');
        expectRefusal(await post(name, 'publish', { doc: defFor(name) }), 409, 'CREW_RUNTIME_ABSENT');
        const after = await crewRead(name);
        assert(after.status === 200 && after.body.data.published === null, `nothing published: ${JSON.stringify(after.body?.data?.published)}`);
    });
}

await test('the plain connector\'s refusal names its computer', async () => {
    const v = await post('plain-seat', 'validate', { doc: defFor('plain-seat') });
    expectRefusal(v, 409, 'CREW_RUNTIME_ABSENT');
    assert(String(v.body.error.message).includes('Plain laptop'), `message: ${v.body.error.message}`);
});

await test('a new agent crewaimeat runs but has not started (no definition) is told why, not to update', async () => {
    const v = await post('fresh-crew', 'validate', { doc: defFor('fresh-crew') });
    expectRefusal(v, 409, 'CREW_RUNTIME_MISSING');
    assert(/no crew definition yet/.test(v.body.error.message) && !/update and restart/.test(v.body.error.message), `message: ${v.body.error.message}`);
    const after = await crewRead('fresh-crew');
    assert(after.body.data.published === null && after.body.data.crew_runtime?.present === true, `nothing published, runtime present: ${JSON.stringify(after.body?.data?.crew_runtime)}`);
});

// ── 4. The chat path and the CLI handler say the same ─────────────────────────
await test('over the node\'s MCP server the agent reads crew_runtime and is refused CREW_RUNTIME_ABSENT', async () => {
    const session = await openSession(BASE, chat.token, 'e2e-crew-runtime');
    const listed = await callTool(session, 'aimeat_agents_list', {});
    const mine = ((listed.data?.agents ?? listed.data) as any[] ?? []).find((x: any) => x.name === 'chat-only');
    assert(mine?.crew_runtime?.present === false, `aimeat_agents_list: ${listed.text.slice(0, 300)}`);
    const got = await callTool(session, 'aimeat_crew_get', { target_agent_name: 'chat-only' });
    assert(got.data?.crew_runtime?.reason === 'no_computer', `aimeat_crew_get: ${got.text.slice(0, 300)}`);
    const v = await callTool(session, 'aimeat_crew_validate', { target_agent_name: 'chat-only', doc: defFor('chat-only') });
    assert(v.isError && v.text.includes('CREW_RUNTIME_ABSENT'), `aimeat_crew_validate: ${v.text.slice(0, 300)}`);
    const after = await crewRead('chat-only');
    assert(after.body.data.published === null, 'nothing published over MCP');
});

await test('the CLI handler, run as itself, is refused the same way', async () => {
    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_crew_validate');
    assert(!!cli, 'aimeat_crew_validate is in the CLI dispatch table');
    const out = await cli!.handler({ client: new AimeatClient(BASE, chat.token), config: {} as never, agentPath: 'e2e' },
        { target_agent_name: 'chat-only', doc: defFor('chat-only') }) as any;
    assert(out?.error?.code === 'CREW_RUNTIME_ABSENT', `CLI handler: ${JSON.stringify(out).slice(0, 300)}`);
    const cliCrew = await cli!.handler({ client: new AimeatClient(BASE, crew.token), config: {} as never, agentPath: 'e2e' },
        { target_agent_name: 'crew-seat', doc: defFor('crew-seat') }) as any;
    assert(cliCrew?.data?.valid === true, `CLI handler for crew-seat: ${JSON.stringify(cliCrew).slice(0, 300)}`);
});

// ── 5. An ecosystem app of the same owner: whether, never where ───────────────
/** A GEAI token for owner a: hello, the owner's approval, the token. */
async function ecoToken(app: string, scopes: string[]): Promise<string> {
    const hello = await json('/v1/ecosystem-apps/hello', {
        method: 'POST', body: JSON.stringify({ owner: a.name, app, public_key: Buffer.from(`key-${app}`).toString('base64') }),
    });
    assert(hello.status === 200, `hello ${hello.status}: ${JSON.stringify(hello.body?.error)}`);
    const approve = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
        method: 'POST', headers: authA, body: JSON.stringify({ action: 'approve', scopes }),
    });
    assert(approve.status === 200, `approve ${approve.status}: ${JSON.stringify(approve.body?.error)}`);
    const tok = await json('/v1/ecosystem-apps/token', {
        method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(!!tok.body?.access_token, `eco token ${tok.status}: ${JSON.stringify(tok.body)}`);
    return tok.body.access_token as string;
}

await test('an ecosystem app reads whether a crew runtime runs an agent, never which computer', async () => {
    const eco = { Authorization: `Bearer ${await ecoToken(`crt-eco-${stamp}`, ['agent:read', 'memory:read', 'memory:write'])}` };
    // The connector list is not its to read, so neither is the computer behind crew_runtime.
    expectRefusal(await json('/v1/agents/v2/connectors', { headers: eco }), 403, 'ACCESS_DENIED');
    const row = ((await json(`/v1/agents?owner=${a.name}`, { headers: eco })).body?.data?.agents as any[] ?? []).find(x => x.name === 'crew-seat');
    assert(row?.crew_runtime?.present === true && row.crew_runtime.computer === null, `list row: ${JSON.stringify(row?.crew_runtime)}`);
    const read = await crewRead('crew-seat', eco);
    assert(read.status === 200 && read.body.data.crew_runtime?.present === true && read.body.data.crew_runtime.computer === null,
        `crew read: ${read.status} ${JSON.stringify(read.body?.data?.crew_runtime ?? read.body?.error)}`);
    // What the computer's program declared is part of how the computer is set up: not its to read either.
    assert(sameJson(row.crew_runtime.features, []) && sameJson(read.body.data.crew_runtime.features, []), `features hidden: ${JSON.stringify(read.body.data.crew_runtime)}`);
    const v = await post('plain-seat', 'validate', { doc: defFor('plain-seat') }, eco);
    expectRefusal(v, 409, 'CREW_RUNTIME_ABSENT');
    assert(!JSON.stringify(v.body).includes('Plain laptop') && !JSON.stringify(v.body).includes('inst-plain-laptop'), `the refusal names no computer: ${JSON.stringify(v.body?.error)}`);
    // The owner still reads the computer: nothing changed for the connector list's audience.
    assert((await rowOf('crew-seat'))?.crew_runtime?.computer?.name === 'Crew server', 'the owner reads the computer');
    assert(sameJson((await rowOf('crew-seat'))?.crew_runtime?.features, ['crew_def', 'record_spaces']), 'the owner reads the features');
});

// ── 6. Making an agent for a computer ─────────────────────────────────────────
const propose = (name: string, connector: string | undefined, auth = authA) => json('/v1/agents/v2/agent-proposals', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name, purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: defFor(name), ...(connector ? { connector } : {}) }),
});
const codesOf = (r: any) => ((r.body?.data?.proposal?.warnings ?? []) as any[]).map(w => w.code);

await test('the computer list says which computer runs crew definitions', async () => {
    const r = await json('/v1/agents/v2/connectors', { headers: authA });
    const by = Object.fromEntries(((r.body?.data?.connectors ?? []) as any[]).map(c => [c.id, c.runs_crews]));
    assert(by['inst-crew-server'] === true && by['inst-narrow'] === true && by['inst-plain-laptop'] === false, `runs_crews: ${JSON.stringify(by)}`);
});

await test('a crew agent proposed for a computer that runs no crews is warned, and one for crewaimeat is not', async () => {
    const onPlain = await propose(`wp${stamp}`, 'Plain laptop');
    assert(onPlain.status === 201 || onPlain.status === 200, `propose on plain: ${onPlain.status} ${JSON.stringify(onPlain.body?.error)}`);
    assert(codesOf(onPlain).includes('COMPUTER_RUNS_NO_CREWS'), `warnings: ${JSON.stringify(codesOf(onPlain))}`);
    const onCrew = await propose(`wc${stamp}`, 'Crew server');
    assert(!codesOf(onCrew).includes('COMPUTER_RUNS_NO_CREWS') && !codesOf(onCrew).includes('NO_CREW_COMPUTER'), `warnings on crew: ${JSON.stringify(codesOf(onCrew))}`);
    // An owner none of whose computers runs crews is told so even without a computer named.
    const none = await propose(`wn${stamp}`, undefined, authB);
    assert(codesOf(none).includes('NO_CREW_COMPUTER'), `warnings with no crew computer: ${JSON.stringify(codesOf(none))}`);
    // Read back: the proposal is stored with its warning.
    const list = await json('/v1/agents/v2/agent-proposals', { headers: authA });
    const stored = ((list.body?.data?.proposals ?? []) as any[]).find(p => p.name === `wp${stamp}`);
    assert(((stored?.warnings ?? []) as any[]).some(w => w.code === 'COMPUTER_RUNS_NO_CREWS'), `stored: ${JSON.stringify(stored?.warnings)}`);
});

await test('a computer whose agent lacks agent:write is named as the reason, not "update your connector"', async () => {
    const p = await propose(`nw${stamp}`, 'Narrow computer');
    assert(p.status === 201 || p.status === 200, `propose: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const id = p.body.data.proposal.id;
    const ok = await json(`/v1/agents/v2/agent-proposals/${id}/approve`, { method: 'POST', headers: authA, body: JSON.stringify({}) });
    assert(ok.status === 200 && ok.body.data.attached === false, `approve: ${ok.status} ${JSON.stringify(ok.body?.data ?? ok.body?.error)}`);
    assert(ok.body.data.attach_problem?.code === 'COMPUTER_SCOPE_MISSING', `attach_problem: ${JSON.stringify(ok.body.data.attach_problem)}`);
    const step = String(ok.body.data.next_step);
    assert(step.includes('agent:write') && step.includes('narrow-seat') && !/Update your connector/.test(step), `next_step: ${step}`);
    // Read back: the agent exists and the narrow computer does not hold it.
    const computers = await json('/v1/agents/v2/connectors', { headers: authA });
    const narrowRow = ((computers.body?.data?.connectors ?? []) as any[]).find(c => c.id === 'inst-narrow');
    assert(!((narrowRow?.agents ?? []) as string[]).includes(`nw${stamp}`), `not attached: ${JSON.stringify(narrowRow?.agents)}`);
    assert(!!(await rowOf(`nw${stamp}`)), 'the agent exists');
});

// ── 7. Another owner ──────────────────────────────────────────────────────────
await test('another owner reads none of it', async () => {
    // The name is read in the caller's own account, where there is no such agent.
    const r = await crewRead('crew-seat', authB);
    expectRefusal(r, 404, 'AGENT_NOT_FOUND');
    assert(!JSON.stringify(r.body).includes('Crew server'), 'the computer name does not reach another owner');
    const list = await json(`/v1/agents?owner=${b.name}`, { headers: authB });
    assert(!((list.body?.data?.agents ?? []) as any[]).some(x => x.name === 'crew-seat'), 'not in the other owner\'s list');
    expectRefusal(await post('crew-seat', 'validate', { doc: defFor('crew-seat') }, authB), 404, 'AGENT_NOT_FOUND');
    // And by its full identity, the other owner is refused outright.
    expectRefusal(await crewRead(encodeURIComponent(crew.gaii), authB), 403, 'ACCESS_DENIED');
});

// ── 8. What the last runs used, and the run limit ───────────────────────────
// The runtime writes its own rollup (crewaimeat run_stats.rollup) to its key, and reports some of its
// calls to the ledger by task id: here run t-new with all 3 calls priced, run t-mid with 2 of its 5,
// and run t-old with none.
const authBudget = { Authorization: `Bearer ${budgetSeat.token}` };
const rollup = {
    window_days: 30, updated: '2026-12-20T05:07:00+00:00', runs: 3,
    recent: [
        { at: '2026-12-18T05:00:00+00:00', task: `t-old-${stamp}`, path: 'model', duration_s: 50, llm_requests: 9, tokens_total: 90000, outcome: 'ok' },
        { at: '2026-12-19T05:00:00+00:00', task: `t-mid-${stamp}`, path: 'model', duration_s: 60, llm_requests: 5, tokens_total: 500000, outcome: 'error' },
        { at: '2026-12-20T05:00:00+00:00', task: `t-new-${stamp}`, path: 'model', duration_s: 40, llm_requests: 3, tokens_total: 30000, outcome: 'budget' },
    ],
};
const report = (task: string, cost: number) => json('/v1/agents/budget-seat/telemetry', {
    method: 'POST', headers: authBudget,
    body: JSON.stringify({ type: 'llm_call', task_id: task, data: { model: 'test/model-a', provider: 'openrouter', prompt_tokens: 9000, completion_tokens: 1000, cost_usd: cost, run_id: task } }),
});

await test('the Crew read gives the last runs: the runtime\'s tokens and calls, the median, and the ledger\'s price as exact, a floor or unknown', async () => {
    const w = await json('/v1/memory', { method: 'POST', headers: authBudget, body: JSON.stringify({ key: 'agents.budget-seat.statistics.custom.runs', value: rollup, visibility: 'owner' }) });
    assert(w.status === 201 || w.status === 200, `rollup write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    for (let i = 0; i < 3; i++) assert((await report(`t-new-${stamp}`, 0.01)).status < 300, 'telemetry t-new');
    for (let i = 0; i < 2; i++) assert((await report(`t-mid-${stamp}`, 0.02)).status < 300, 'telemetry t-mid');
    const r = await crewRead('budget-seat');
    assert(r.status === 200, `read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.consumption;
    assert(c && c.price_visible === true && c.runs.length === 3, `consumption: ${JSON.stringify(c)}`);
    const [n, m, o] = c.runs;
    assert(n.task === `t-new-${stamp}` && n.tokens === 30000 && n.model_calls === 3 && n.outcome === 'budget', `newest first: ${JSON.stringify(n)}`);
    assert(n.cost?.complete === true && Math.abs(n.cost.usd - 0.03) < 1e-9 && n.cost.priced_calls === 3, `exact price: ${JSON.stringify(n.cost)}`);
    assert(m.cost?.complete === false && Math.abs(m.cost.usd - 0.04) < 1e-9 && m.cost.priced_calls === 2, `floor: ${JSON.stringify(m.cost)}`);
    assert(o.cost === null, `unknown, never zero: ${JSON.stringify(o.cost)}`);
    assert(c.median.tokens === 90000 && c.median.model_calls === 5 && Math.abs(c.median.usd - 0.03) < 1e-9, `median: ${JSON.stringify(c.median)}`);
    assert(c.largest.tokens === 500000 && c.largest.model_calls === 9, `largest: ${JSON.stringify(c.largest)}`);
    assert(c.budget === null, `no limit yet: ${JSON.stringify(c.budget)}`);
    assert(r.body.data.crew_runtime.features.includes('run_budget'), `features: ${JSON.stringify(r.body.data.crew_runtime)}`);
});

await test('a published run_budget is stored as written and read back beside the usage', async () => {
    const doc = { ...defFor('budget-seat'), run_budget: { tokens: 300000, model_calls: 30 } };
    const pub = await post('budget-seat', 'publish', { doc });
    assert(pub.status === 200, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const r = await crewRead('budget-seat');
    assert(sameJson(r.body.data.published.doc.run_budget, { tokens: 300000, model_calls: 30 }), `stored: ${JSON.stringify(r.body.data.published.doc.run_budget)}`);
    assert(sameJson(r.body.data.consumption.budget, { tokens: 300000, model_calls: 30 }), `beside the usage: ${JSON.stringify(r.body.data.consumption.budget)}`);
    // Over MCP, as the agent itself: the same numbers.
    const session = await openSession(BASE, budgetSeat.token);
    const got = await callTool(session, 'aimeat_crew_get', { target_agent_name: 'budget-seat' });
    assert(got.data?.consumption?.runs?.[0]?.task === `t-new-${stamp}` && got.data.consumption.budget?.tokens === 300000, `aimeat_crew_get: ${got.text.slice(0, 300)}`);
    // The CLI handler, run as itself against this node.
    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_crew_get');
    assert(!!cli, 'aimeat_crew_get is in the CLI dispatch table');
    const out = await cli!.handler({ client: new AimeatClient(BASE, budgetSeat.token), config: {} as never, agentPath: 'e2e' },
        { target_agent_name: 'budget-seat' }) as any;
    assert(out?.data?.consumption?.median?.tokens === 90000 && out.data.consumption.budget?.model_calls === 30, `CLI handler: ${JSON.stringify(out).slice(0, 300)}`);
});

await test('a runtime that never said run_budget is not offered it, and an agent without a rollup reads no usage', async () => {
    const r = await crewRead('crew-seat');
    assert(r.status === 200 && !r.body.data.crew_runtime.features.includes('run_budget'), `features: ${JSON.stringify(r.body.data.crew_runtime)}`);
    assert(r.body.data.consumption === null, `nothing known is not zero: ${JSON.stringify(r.body.data.consumption)}`);
});

await test('a caller without wallet:read gets the tokens and calls and no price', async () => {
    const r = await crewRead('budget-seat', { Authorization: `Bearer ${reader.token}` });
    assert(r.status === 200, `read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const c = r.body.data.consumption;
    assert(c.price_visible === false && c.runs[0].tokens === 30000, `usage without price: ${JSON.stringify(c).slice(0, 300)}`);
    assert(c.runs.every((x: any) => !('cost' in x)) && !('usd' in c.median), `no price anywhere: ${JSON.stringify(c)}`);
    // The ledger route refuses the same caller, so the Crew read gives nothing the ledger would not.
    expectRefusal(await json('/v1/ledger/usage/runs', { headers: { Authorization: `Bearer ${reader.token}` } }), 403);
});

// ── 9. The tool limits, the mark on a run, and the owner's notice ───────────
const LIMITS = { web: 5, 'mcp:orders': 3 };
const authLimit = { Authorization: `Bearer ${limitSeat.token}` };
const limitDef = (goal: string) => ({
    ...defFor('limit-seat'),
    agents: [{ role: 'Watcher', goal, backstory: 'You watch.', allow_delegation: false, tools: ['web', 'mcp:orders'] }],
    tool_limits: LIMITS,
});
/** One run as crewaimeat's rollup holds it; `limited` says what its limits refused, `left` leaves the notice to the node. */
const runOf = (n: number, limited?: Record<string, unknown>, left?: number) => ({
    at: `2026-12-22T0${n}:00:00+00:00`, task: `t-limit-${n}-${stamp}`, path: 'model', duration_s: 40, llm_requests: 3, tokens_total: 30000, outcome: 'ok',
    ...(limited ? { tool_limits: limited } : {}), ...(left ? { tool_limits_notice: { by: 'node', revision: left } } : {}),
});
const WEB_FULL = { web: { limit: 5, used: 5, refused: 3 } };
const writeRuns = async (recent: unknown[]) => {
    const w = await json('/v1/memory', { method: 'POST', headers: authLimit, body: JSON.stringify({ key: 'agents.limit-seat.statistics.custom.runs', value: { window_days: 30, updated: '2026-12-22T09:00:00+00:00', recent }, visibility: 'owner' }) });
    assert(w.status === 201 || w.status === 200, `rollup write: ${w.status} ${JSON.stringify(w.body?.error)}`);
};
const limitNotices = async (auth = authA) => ((await json('/v1/notifications', { headers: auth })).body?.data?.notifications as any[] ?? [])
    .filter(n => n.type === 'agent_tool_limit');
/** The notices once there are at least `n`. The node sends one after the write has answered. */
const noticesAt = async (n: number) => {
    for (let i = 0; i < 40; i++) {
        const got = await limitNotices();
        if (got.length >= n) return got;
        await new Promise(r => setTimeout(r, 100));
    }
    return limitNotices();
};

await test('a published tool_limits reads back as written over REST, MCP and the CLI handler', async () => {
    const pub = await post('limit-seat', 'publish', { doc: limitDef('watch') });
    assert(pub.status === 200 && pub.body.data.revision === 1, `publish: ${pub.status} ${JSON.stringify(pub.body?.error ?? pub.body?.data)}`);
    const r = await crewRead('limit-seat');
    assert(sameJson(r.body.data.published.doc, limitDef('watch')), `stored: ${JSON.stringify(r.body.data.published.doc)}`);
    assert(r.body.data.crew_runtime.features.includes('tool_limits'), `features: ${JSON.stringify(r.body.data.crew_runtime)}`);
    const got = await callTool(await openSession(BASE, limitSeat.token), 'aimeat_crew_get', { target_agent_name: 'limit-seat' });
    assert(sameJson(got.data?.published?.doc?.tool_limits, LIMITS), `aimeat_crew_get: ${got.text.slice(0, 300)}`);
    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_crew_get');
    const out = await cli!.handler({ client: new AimeatClient(BASE, limitSeat.token), config: {} as never, agentPath: 'e2e' },
        { target_agent_name: 'limit-seat' }) as any;
    assert(sameJson(out?.data?.published?.doc?.tool_limits, LIMITS), `CLI handler: ${JSON.stringify(out).slice(0, 300)}`);
    // A runtime that never declared the feature is not offered it.
    assert(!(await crewRead('budget-seat')).body.data.crew_runtime.features.includes('tool_limits'), 'budget-seat never declared it');
});

await test('the runtime reads as the agent itself that the node sends the notice', async () => {
    const r = await crewRead('limit-seat', authLimit);
    assert(r.status === 200 && r.body.data.node_features?.includes('tool_limit_notice'), `node_features: ${r.status} ${JSON.stringify(r.body?.data?.node_features)}`);
});

await test('a run whose limit refused a call carries the mark, and the other runs stay as they were', async () => {
    await writeRuns([runOf(1), runOf(2, { web: { limit: 5, used: 5, refused: 0 } }), runOf(3, { ...WEB_FULL, 'mcp:orders': 'broken' })]);
    const runs = (await crewRead('limit-seat')).body.data.consumption.runs;
    assert(sameJson(runs[0].tool_limits, WEB_FULL) && runs[0].outcome === 'ok', `marked: ${JSON.stringify(runs[0])}`);
    assert(!('tool_limits' in runs[1]) && !('tool_limits' in runs[2]), `unmarked: ${JSON.stringify(runs.slice(1))}`);
});

await test('the owner gets one notice per revision, only for a run the runtime left to the node', async () => {
    // The write above had a refused call and no tool_limits_notice: the runtime tells that itself. Here
    // a run of a revision that is not live is not told either.
    await writeRuns([runOf(3, WEB_FULL), runOf(4, WEB_FULL, 9)]);
    await writeRuns([runOf(3, WEB_FULL), runOf(4, WEB_FULL, 9), runOf(5, WEB_FULL, 1)]);
    const first = await noticesAt(1);
    assert(first.length === 1, `one notice: ${JSON.stringify(first)}`);
    assert(first[0].title.includes('limit-seat') && first[0].body.includes('web (5)') && !first[0].body.includes('mcp:orders'), `words: ${first[0].title} | ${first[0].body}`);
    assert(first[0].source?.kind === 'agent' && first[0].link.includes('agent=limit-seat'), `sender and link: ${JSON.stringify(first[0])}`);
    // More runs of the same revision say nothing new; the next revision does.
    await writeRuns([runOf(5, WEB_FULL, 1), runOf(6, WEB_FULL, 1)]);
    const pub = await post('limit-seat', 'publish', { doc: limitDef('watch more') });
    assert(pub.status === 200 && pub.body.data.revision === 2, `publish 2: ${pub.status} ${JSON.stringify(pub.body?.error ?? pub.body?.data)}`);
    await writeRuns([runOf(6, WEB_FULL, 1), runOf(7, WEB_FULL, 2)]);
    const second = await noticesAt(2);
    assert(second.length === 2, `one more for revision 2, none for the runs between: ${JSON.stringify(second)}`);
    assert((await limitNotices(authB)).length === 0, 'the other owner got nothing');
});

for (const d of daemons) d.close();
finish();
