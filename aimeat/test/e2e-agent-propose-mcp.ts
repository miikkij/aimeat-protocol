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

finish();
