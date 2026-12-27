/**
 * @file test/e2e-agent-propose-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent proposed from a chat (aimeat_agent_propose) followed to its end (Rule 2b): the
 *   proposal creates nothing, the proposing agent and another owner cannot approve it, and the owner's
 *   own approval (POST /v1/agents/v2/agent-proposals/:id/approve) creates the agent, which the owner's
 *   GET /v1/agents then lists (routes/agents-v2/agent-proposals.ts).
 *
 *   No connector is named here, so the answer's `attached` is false; e2e-agent-connectors proves an
 *   approval that reaches the machine a proposal names.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-propose-mcp
 * @version-history
 *   2026-12-26 — A proposal's `schedule` becomes the agent's schedule at the approval, and the
 *     approver may take it away or is refused a broken one.
 *   2026-12-21 — `crew_file`: an agent that runs a crew file is proposed and approved with no
 *     definition and no "needs a crew definition"; with a crew_def it is refused (crewfive recommendation 08).
 *   2026-12-14 — Initial, moved out of e2e-agent-connectors.ts, which crossed the 800-line limit (Rule 2b,
 *     stub scan round 2 B13).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const NAME = `watcher${STAMP}`;
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
};

let A: RegisteredOwner;
let B: RegisteredOwner;
let seat: McpAgent;
let proposalId = '';

const agentNamed = async (name: string) =>
    ((await json(`/v1/agents?owner=${A.name}`, { headers: auth(A.token) })).body.data.agents as any[]).find((x) => x.name === name);
const approve = (token: string) => json(`/v1/agents/v2/agent-proposals/${proposalId}/approve`, { method: 'POST', headers: auth(token), body: '{}' });

console.log('\n=== An agent proposed over MCP, approved by its owner ===\n');

await test('setup: two owners, and an agent of the first proposes a new agent over MCP; nothing is created', async () => {
    await registerOwner(BASE, `apop${STAMP}`);   // the node's operator, so A and B are plain owners
    A = await registerOwner(BASE, `apa${STAMP}`);
    B = await registerOwner(BASE, `apb${STAMP}`);
    seat = await makeAgent(BASE, A, ['*'], `apseat${STAMP}`);
    const s = await openSession(BASE, seat.token, 'agent-propose');
    const r = await callTool(s, 'aimeat_agent_propose', { name: NAME, purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: DEF });
    assert(!r.isError && typeof r.data.proposal?.id === 'string', `aimeat_agent_propose: ${r.text.slice(0, 300)}`);
    proposalId = r.data.proposal.id;
    assert(!(await agentNamed(NAME)), 'no agent exists before the approval');
});

await test('the proposing agent and another owner cannot approve it, and nothing is created', async () => {
    const self = await approve(seat.token);
    assert(self.status === 403, `the proposing agent approved its own proposal: ${self.status} ${JSON.stringify(self.body.error)}`);
    const other = await approve(B.token);
    expectRefusal(other, 404, 'NOT_FOUND');
    assert(!(await agentNamed(NAME)), 'the refused approvals created nothing');
});

await test('the owner approves: created, and the owner\'s /v1/agents lists the new agent; a second approval is refused', async () => {
    const ok = await approve(A.token);
    assert(ok.status === 200 && ok.body.data.created === true, `the owner's approval: ${ok.status} ${JSON.stringify(ok.body.data ?? ok.body.error)}`);
    const made = await agentNamed(NAME);
    assert(!!made && made.owner === A.name, `the owner's /v1/agents lists the new agent: ${JSON.stringify(made)}`);
    expectRefusal(await approve(A.token), 409, 'ALREADY_SETTLED');
});

const proposeOnClock = async (name: string) => {
    const s = await openSession(BASE, seat.token, `agent-propose-${name}`);
    const r = await callTool(s, 'aimeat_agent_propose', {
        name, purpose: 'Reads the orders of the day and lists the open ones.', scopes: ['memory:read'], crew_def: DEF, schedule: '0 7 * * 1-5',
    });
    assert(!r.isError && typeof r.data.proposal?.id === 'string', `aimeat_agent_propose with a schedule: ${r.text.slice(0, 300)}`);
    return r.data.proposal.id as string;
};
const approveWith = (id: string, body: unknown) =>
    json(`/v1/agents/v2/agent-proposals/${id}/approve`, { method: 'POST', headers: auth(A.token), body: JSON.stringify(body) });
const schedulesOf = async (name: string) =>
    ((await json(`/v1/agents/${name}/schedules`, { headers: auth(A.token) })).body.data.managed ?? []) as any[];

await test('a proposal that names a rhythm gets its schedule from the approval, whoever approves it and from where', async () => {
    const name = `clocked${STAMP}`;
    // The home's waiting list sends no rhythm of its own, only the reader's time zone.
    const ok = await approveWith(await proposeOnClock(name), { timezone: 'Europe/Helsinki' });
    assert(ok.status === 200 && ok.body.data.created === true, `approve: ${ok.status} ${JSON.stringify(ok.body.data ?? ok.body.error)}`);
    const made = await schedulesOf(name);
    assert(made.length === 1, `one schedule was made: ${JSON.stringify(made)}`);
    assert(made[0].cron === '0 7 * * 1-5' && made[0].timezone === 'Europe/Helsinki' && made[0].enabled !== false,
        `the proposal's rhythm on the person's clock: ${JSON.stringify(made[0])}`);
    assert(ok.body.data.schedule?.id === made[0].id, `the answer names it: ${JSON.stringify(ok.body.data.schedule)}`);
});

await test('the approver may take the rhythm away, and a broken rhythm creates nothing', async () => {
    const name = `unclocked${STAMP}`;
    const id = await proposeOnClock(name);
    expectRefusal(await approveWith(id, { schedule: 'every morning' }), 400, 'INVALID_INPUT');
    expectRefusal(await approveWith(id, { timezone: 'Mars/Olympus' }), 400, 'INVALID_INPUT');
    assert(!(await agentNamed(name)), 'the refused approvals created nothing');
    const ok = await approveWith(id, { schedule: null });
    assert(ok.status === 200 && ok.body.data.schedule === null, `approve without a schedule: ${JSON.stringify(ok.body.data ?? ok.body.error)}`);
    assert((await schedulesOf(name)).length === 0, 'no schedule was made');
});

const FILE_NAME = `filed${STAMP}`;
const proposalsOf = async () => ((await json('/v1/agents/v2/agent-proposals', { headers: auth(A.token) })).body.data.proposals ?? []) as any[];

await test('crew_file with a crew_def is refused, and nothing is proposed', async () => {
    const s = await openSession(BASE, seat.token, 'agent-propose-file');
    const r = await callTool(s, 'aimeat_agent_propose', { name: `both${STAMP}`, purpose: 'Runs its crew file and has a definition too.', scopes: ['memory:read'], crew_def: DEF, crew_file: true });
    assert(r.isError && r.text.includes('crew_def or crew_file'), `aimeat_agent_propose: ${r.text.slice(0, 300)}`);
    assert(!(await proposalsOf()).some((p) => p.name === `both${STAMP}`), 'no proposal was written');
});

await test('an agent that runs a crew file is proposed with no definition, and its approval does not ask for one', async () => {
    // crewfive recommendation 08: the computer runs the crew file of the agent's name, so the node's
    // "It needs a crew definition before it can run" was false for it.
    const s = await openSession(BASE, seat.token, 'agent-propose-file');
    const r = await callTool(s, 'aimeat_agent_propose', { name: FILE_NAME, purpose: 'Runs the crew file of its name on the computer.', scopes: ['memory:read'], crew_file: true });
    assert(!r.isError && r.data.proposal?.crew_file === true && r.data.proposal?.crew_def === null, `aimeat_agent_propose: ${r.text.slice(0, 300)}`);
    const stored = (await proposalsOf()).find((p) => p.name === FILE_NAME);
    assert(stored?.crew_file === true, `read back: ${JSON.stringify(stored?.crew_file)}`);
    const ok = await json(`/v1/agents/v2/agent-proposals/${stored.id}/approve`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(ok.status === 200 && ok.body.data.created === true, `approve: ${ok.status} ${JSON.stringify(ok.body.data ?? ok.body.error)}`);
    const step = String(ok.body.data.next_step);
    assert(step.includes('crew file') && !step.includes('needs a crew definition'), `next_step: ${step}`);
    assert(!!(await agentNamed(FILE_NAME)), 'the agent exists');
    const crew = await json(`/v1/agents/${FILE_NAME}/crew`, { headers: auth(A.token) });
    assert(crew.status === 200 && crew.body.data.published === null, `no definition was written: ${crew.status} ${JSON.stringify(crew.body?.data?.published)?.slice(0, 120)}`);
});

finish();
