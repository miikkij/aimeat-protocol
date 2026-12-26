/**
 * @file test/e2e-proposal-scope-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed agent's permissions are counted by the connected crew runtime from its
 *   `crew.menu` (services/agent/internal/proposal-scope-check.ts; crewfive recommendation 05).
 *
 *   The runtime here is the tunnel harness on a computer that says it runs crew definitions. It
 *   accepts every definition (`crew.validate`) and answers `crew.menu` the way crewaimeat 57bc663 does:
 *   `required_scopes`, a row per tool with its `scopes`, `selector_tools`, `field_scopes`. Covered, each
 *   read back: with no runtime the proposal keeps the node's fallback list and says SCOPES_NOT_COUNTED;
 *   with the runtime, a definition naming `dm` and `schedule` is proposed with the four words they need,
 *   and the owner's approval gives them; proposed again, the waiting uncounted proposal is counted; an
 *   approval whose `seen_scopes` lacks a word the proposal now asks is refused 409 SCOPES_CHANGED with
 *   nothing created; an agent proposing over MCP cannot give a tool word it does not hold (left out and
 *   named, SCOPES_LEFT_OUT); another owner cannot approve the proposal (404, still waiting); a runtime
 *   whose menu has no tool words leaves the proposal uncounted.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-proposal-scope-check
 * @version-history
 *   2026-12-20 — Initial (crewfive recommendation 05).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { TunnelClient } from './helpers/tunnel-harness.js';

const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const defFor = (name: string, tools: string[]) => ({
    agent_name: name,
    agents: [{ name: 'worker', role: 'Helper', goal: 'Answer the inbox', backstory: 'A careful helper.', tools }],
    tasks: [{ id: 'answer', description: 'Handle: {{ctx.prompt}}', expected_output: 'A reply', agent: 'worker' }],
});

/** crewaimeat 57bc663's crew.menu, the part this suite reads (crew_invoke.py). */
const MENU = {
    spec: 'aimeat.crew-menu/1',
    required_scopes: ['memory:read', 'memory:write'],
    tools: [
        { id: 'memory', purpose: 'p', scopes: ['memory:read', 'memory:write'] },
        { id: 'dm', purpose: 'p', scopes: ['messages:read', 'messages:send'] },
        { id: 'schedule', purpose: 'p', scopes: ['workflow:read', 'task:write'] },
    ],
    selector_tools: { mcp: { scopes: ['mcp:use'], because: 'b' } },
    field_scopes: { record_spaces: { scopes: ['organism:read'], because: 'b' } },
};
const OLD_MENU = { spec: 'aimeat.crew-menu/1', required_scopes: ['memory:write'], tools: [{ id: 'dm', purpose: 'p' }, { id: 'schedule', purpose: 'p' }] };
const TOOL_WORDS = ['messages:read', 'messages:send', 'workflow:read', 'task:write'];

let A: RegisteredOwner;
let runtime: McpAgent;
let tunnel: TunnelClient | null = null;
let menu: unknown = MENU;

const propose = (name: string, tools: string[]) => json('/v1/agents/v2/agent-proposals', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ name, purpose: 'Answers the inbox for recommendation 05.', scopes: ['memory:read'], crew_def: defFor(name, tools) }),
});
const proposals = async () => ((await json('/v1/agents/v2/agent-proposals', { headers: auth(A.token) })).body.data.proposals ?? []) as any[];
const approve = (id: string, body: Record<string, unknown>) => json(`/v1/agents/v2/agent-proposals/${encodeURIComponent(id)}/approve`, {
    method: 'POST', headers: auth(A.token), body: JSON.stringify(body),
});
const agentNamed = async (name: string) =>
    ((await json(`/v1/agents?owner=${A.name}`, { headers: auth(A.token) })).body.data.agents as any[]).find((x) => x.name === name);
const has = (list: unknown, words: string[]) => Array.isArray(list) && words.every((w) => list.includes(w));

console.log('\n=== A proposed agent\'s permissions are counted by the connected crew runtime ===\n');

await test('setup: an owner and an agent that a crew runtime will run', async () => {
    await registerOwner(BASE, `pscop${STAMP}`);   // the node's operator, so A is a plain owner
    A = await registerOwner(BASE, `psca${STAMP}`);
    runtime = await makeAgent(BASE, A, ['*'], `pscrt${STAMP}`);
});

await test('with no crew runtime connected, the proposal keeps the fallback list and says nothing counted it', async () => {
    const name = `pscnone${STAMP}`;
    const r = await propose(name, ['dm', 'schedule']);
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const p = r.body.data.proposal;
    assert(p.scope_check?.checked === false && p.scope_check?.reason === 'no_runtime', `scope_check: ${JSON.stringify(p.scope_check)}`);
    assert(!p.scopes.includes('messages:read'), `the fallback list only: ${JSON.stringify(p.scopes)}`);
    assert((p.warnings as any[]).some((w) => w.code === 'SCOPES_NOT_COUNTED'), `warnings: ${JSON.stringify(p.warnings)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.scope_check?.checked === false, `read back: ${JSON.stringify(stored?.scope_check)}`);
});

await test('setup: the crew runtime connects and answers crew.validate and crew.menu', async () => {
    tunnel = await TunnelClient.connect(BASE, runtime.token, { installId: `inst-psc-${STAMP}`, installName: 'Crew computer', features: 'crew_def' });
    await tunnel.waitForBacklog(1000);
    tunnel.onInvoke((f: any) => {
        if (f.capability === 'crew.validate') return { ok: true, result: { errors: [] } };
        if (f.capability === 'crew.menu') return { ok: true, result: menu };
        return { ok: false, result: { code: 'UNSUPPORTED' } };
    });
});

let counted: any;
await test('the runtime counts the tools\' words into the proposal, and the owner\'s approval gives them', async () => {
    const name = `psccount${STAMP}`;
    const r = await propose(name, ['dm', 'schedule']);
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    counted = r.body.data.proposal;
    assert(has(counted.scopes, TOOL_WORDS), `scopes: ${JSON.stringify(counted.scopes)}`);
    assert(counted.scope_check?.checked === true && counted.scope_check?.by === runtime.gaii, `scope_check: ${JSON.stringify(counted.scope_check)}`);
    assert(has(counted.scope_check.added, TOOL_WORDS), `added: ${JSON.stringify(counted.scope_check.added)}`);
    assert(!(counted.warnings as any[]).some((w) => w.code === 'SCOPES_NOT_COUNTED'), `warnings: ${JSON.stringify(counted.warnings)}`);
    const shown = (await proposals()).find((x) => x.name === name);
    assert(has(shown?.holds, TOOL_WORDS), `the page's list: ${JSON.stringify(shown?.holds)}`);
    const ok = await approve(counted.id, { seen_scopes: shown.holds });
    assert(ok.status === 200, `approve: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    const agent = await agentNamed(name);
    const held = agent?.default_scopes ?? agent?.scopes;
    assert(has(held, TOOL_WORDS), `the agent holds: ${JSON.stringify(held)}`);
});

await test('proposed again once the runtime is connected, the waiting uncounted proposal is counted and its warning goes', async () => {
    const name = `pscnone${STAMP}`;
    const r = await propose(name, ['dm', 'schedule']);
    assert(r.status === 201 && r.body.data.already_waiting === true, `propose again: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data?.already_waiting)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.scope_check?.checked === true && has(stored?.scopes, TOOL_WORDS), `read back: ${JSON.stringify({ c: stored?.scope_check, s: stored?.scopes })}`);
    assert(!((stored?.warnings ?? []) as any[]).some((w) => w.code === 'SCOPES_NOT_COUNTED'), `warnings read back: ${JSON.stringify(stored?.warnings)}`);
});

await test('an approval from a page that did not show a word the proposal now asks is refused, and nothing is made', async () => {
    const name = `pscnone${STAMP}`;
    const waiting = (await proposals()).find((x) => x.name === name);
    const r = await approve(waiting.id, { seen_scopes: ['memory:read', 'memory:write'] });
    assert(r.status === 409 && r.body?.error?.code === 'SCOPES_CHANGED', `approve: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes('messages:read'), `names the new words: ${r.body.error.message}`);
    assert(!(await agentNamed(name)), 'no agent was made');
    const after = (await proposals()).find((x) => x.name === name);
    assert(after?.state === 'proposed', `still waiting: ${after?.state}`);
});

await test('an agent proposing over MCP cannot give a tool word it does not hold: left out and named', async () => {
    const seat = await makeAgent(BASE, A, ['memory:read', 'memory:write', 'messages:read', 'messages:send'], `pscseat${STAMP}`);
    const s = await openSession(BASE, seat.token, 'proposal-scope-check');
    const name = `pscnarrow${STAMP}`;
    const r = await callTool(s, 'aimeat_agent_propose', {
        name, purpose: 'Answers the inbox and calls an attached server.', scopes: ['memory:read'], crew_def: defFor(name, ['dm', 'mcp:orders']),
    });
    const p = r.data?.proposal ?? r.data?.data?.proposal;
    assert(p, `propose over MCP: ${JSON.stringify(r).slice(0, 300)}`);
    assert(has(p.scopes, ['messages:read', 'messages:send']) && !p.scopes.includes('mcp:use'), `scopes: ${JSON.stringify(p.scopes)}`);
    assert(JSON.stringify(p.scope_check?.left_out) === '["mcp:use"]', `left_out: ${JSON.stringify(p.scope_check)}`);
    assert((p.warnings as any[]).some((w) => w.code === 'SCOPES_LEFT_OUT' && String(w.message).includes('mcp:use')), `warnings: ${JSON.stringify(p.warnings)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored && !stored.scopes.includes('mcp:use') && JSON.stringify(stored.scope_check?.left_out) === '["mcp:use"]',
        `read back: ${JSON.stringify({ s: stored?.scopes, c: stored?.scope_check })}`);
});

await test('another owner cannot approve the proposal, and it stays waiting', async () => {
    const B = await registerOwner(BASE, `pscb${STAMP}`);
    const waiting = (await proposals()).find((x) => x.name === `pscnone${STAMP}`);
    const r = await json(`/v1/agents/v2/agent-proposals/${encodeURIComponent(waiting.id)}/approve`, {
        method: 'POST', headers: auth(B.token), body: JSON.stringify({ seen_scopes: waiting.holds }),
    });
    assert(r.status === 404 && r.body?.error?.code === 'NOT_FOUND', `approve as another owner: ${r.status} ${JSON.stringify(r.body?.error)}`);
    // Nor can an agent of the same owner: approving is the owner's own press.
    const byAgent = await json(`/v1/agents/v2/agent-proposals/${encodeURIComponent(waiting.id)}/approve`, {
        method: 'POST', headers: auth(runtime.token), body: JSON.stringify({ seen_scopes: waiting.holds }),
    });
    assert(byAgent.status === 403, `approve as the owner's agent: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
    const after = (await proposals()).find((x) => x.name === `pscnone${STAMP}`);
    assert(after?.state === 'proposed' && !(await agentNamed(`pscnone${STAMP}`)), `still waiting, no agent: ${after?.state}`);
});

await test('a runtime whose menu has no tool words leaves the proposal uncounted', async () => {
    menu = OLD_MENU;
    const name = `pscold${STAMP}`;
    const r = await propose(name, ['dm', 'schedule']);
    menu = MENU;
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const p = r.body.data.proposal;
    assert(p.scope_check?.checked === false && p.scope_check?.reason === 'old_runtime', `scope_check: ${JSON.stringify(p.scope_check)}`);
    assert(!p.scopes.includes('messages:read'), `scopes: ${JSON.stringify(p.scopes)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.scope_check?.reason === 'old_runtime' && !stored.scopes.includes('messages:read'), `read back: ${JSON.stringify(stored?.scope_check)}`);
});

// Assigned inside a test callback, which the compiler does not follow, so the type is restated here.
await (tunnel as TunnelClient | null)?.close();
finish();
